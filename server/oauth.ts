import { createHash, randomBytes } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { db, hash, id, Problem, transaction } from './db.ts'
import { body } from './objects.ts'

const endpoints = {
  google: {
    authorize: 'https://accounts.google.com/o/oauth2/v2/auth',
    token: 'https://oauth2.googleapis.com/token',
    profile: 'https://openidconnect.googleapis.com/v1/userinfo',
    scope: 'openid email profile',
  },
  github: {
    authorize: 'https://github.com/login/oauth/authorize',
    token: 'https://github.com/login/oauth/access_token',
    profile: 'https://api.github.com/user',
    scope: 'user:email',
  },
}
type Provider = keyof typeof endpoints
const providers: Provider[] = ['google', 'github']
const random = () => randomBytes(32).toString('hex')

db.exec(`
  CREATE TABLE IF NOT EXISTS oauth_identities(
    provider TEXT NOT NULL, subject TEXT NOT NULL, owner TEXT NOT NULL REFERENCES users,
    created INTEGER NOT NULL, PRIMARY KEY(provider,subject), UNIQUE(owner,provider));
  CREATE TABLE IF NOT EXISTS oauth_flows(
    browser TEXT PRIMARY KEY, state TEXT UNIQUE, provider TEXT NOT NULL,
    owner TEXT REFERENCES users, session TEXT, destination TEXT NOT NULL, expires INTEGER NOT NULL,
    subject TEXT, email TEXT, name TEXT);
  CREATE INDEX IF NOT EXISTS oauth_expiry ON oauth_flows(expires);
`)

function origin() {
  const url = URL.parse(process.env.OAUTH_ORIGIN || '')
  if (process.env.PUBLIC_MODE === '1' && url?.protocol !== 'https:') return
  if (!url || url.username || url.password || url.pathname !== '/' || url.search || url.hash) return
  if (
    url.protocol === 'https:' ||
    (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
  )
    return url.origin
}

function client(provider: Provider) {
  const prefix = provider.toUpperCase()
  const client_id = process.env[prefix + '_CLIENT_ID']?.trim()
  const client_secret = process.env[prefix + '_CLIENT_SECRET']?.trim()
  const base = origin()
  if (base && client_id && client_secret)
    return { client_id, client_secret, redirect_uri: base + '/api/oauth/' + provider + '/callback' }
}

class UnverifiedEmail extends Error {}

async function exchange(
  provider: Provider,
  credentials: NonNullable<ReturnType<typeof client>>,
  code: string,
  verifier: string,
) {
  const endpoint = endpoints[provider]
  const signal = AbortSignal.timeout(12000)
  const headers = { Accept: 'application/json', 'User-Agent': 'PixelPier' }
  const result = await fetch(endpoint.token, {
    method: 'POST',
    signal,
    redirect: 'error',
    headers,
    body: new URLSearchParams({
      ...credentials,
      grant_type: 'authorization_code',
      code,
      code_verifier: verifier,
    }),
  })
  if (!result.ok) throw Error()
  const token = await result.json()
  if (typeof token?.access_token !== 'string' || !token.access_token) throw Error()
  async function read(url: string) {
    const response = await fetch(url, {
      signal,
      redirect: 'error',
      headers: { ...headers, Authorization: 'Bearer ' + token.access_token },
    })
    if (!response.ok) throw Error()
    return response.json()
  }
  const user = await read(endpoint.profile)
  let subject: string, verified: unknown
  if (provider === 'google') {
    if (typeof user?.sub !== 'string' || !user.sub || user.sub.length > 255) throw Error()
    subject = user.sub
    if (user.email_verified === true) verified = user.email
  } else {
    if (!Number.isSafeInteger(user?.id) || user.id < 1) throw Error()
    subject = String(user.id)
    const emails = await read('https://api.github.com/user/emails?per_page=100')
    if (Array.isArray(emails))
      verified = emails.find((row) => row?.primary === true && row.verified === true)?.email
  }
  const email = typeof verified === 'string' ? verified.trim().toLowerCase() : ''
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 120) throw new UnverifiedEmail()
  const name =
    Array.from(
      String(user.name || user.login || '新玩家')
        .replace(/[\u0000-\u001f\u007f]/g, '')
        .trim(),
    )
      .slice(0, 18)
      .join('') || '新玩家'
  return { subject, email, name }
}

interface Ready {
  owner: string | null
  session: string | null
  provider: Provider
  destination: string
  subject: string
  email: string
  name: string
}

// The provider callback is cross-site. Only the subsequent same-origin POST can rely on the Strict session cookie.
function finish(flow: Ready, owner: string | undefined, token: string) {
  if ((owner ?? null) !== flow.owner || (flow.owner && flow.session !== token))
    throw new Problem(409, '登录状态已改变，请重新授权')
  const identity = db
    .prepare('SELECT owner FROM oauth_identities WHERE provider=? AND subject=?')
    .get(flow.provider, flow.subject)
  let uid = owner || (identity?.owner as string | undefined)
  if (identity && identity.owner !== uid) throw new Problem(409, '此第三方账号已绑定其他账号')
  if (!identity) {
    const account = db.prepare('SELECT id FROM users WHERE email=?').get(flow.email)
    if (account && account.id !== owner)
      throw new Problem(
        409,
        owner ? '该邮箱属于其他账号，无法绑定' : '该邮箱已有账号，请先登录原账号，再到个人资料绑定',
      )
    if (uid) {
      if (
        db
          .prepare('SELECT 1 FROM oauth_identities WHERE owner=? AND provider=?')
          .get(uid, flow.provider)
      )
        throw new Problem(409, '该平台已绑定其他账号')
    } else {
      uid = id()
      // Match the local password record format without issuing a usable password.
      db.prepare('INSERT INTO users(id,name,email,password) VALUES(?,?,?,?)').run(
        uid,
        flow.name,
        flow.email,
        id() + ':' + randomBytes(64).toString('hex'),
      )
    }
    db.prepare('INSERT INTO oauth_identities(provider,subject,owner,created) VALUES(?,?,?,?)').run(
      flow.provider,
      flow.subject,
      uid,
      Date.now(),
    )
  }
  const sessionKey = random()
  db.prepare('DELETE FROM sessions WHERE token=? OR expires<=?').run(token, Date.now())
  db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(
    hash(sessionKey),
    uid!,
    Date.now() + 604800000,
  )
  return sessionKey
}

export async function oauthRoute(
  req: IncomingMessage,
  res: ServerResponse,
  owner: string | undefined,
  token: string,
) {
  const url = new URL(req.url!, 'http://localhost')
  const post = req.method === 'POST'
  const get = req.method === 'GET'
  const base = origin()
  const secure = base?.startsWith('https:') ? '; Secure' : ''
  const verifier =
    req.headers.cookie?.match(/(?:^|;\s*)pier_oauth=([a-f0-9]{64})(?:;|$)/)?.[1] || ''
  const browser = hash(verifier)
  const cookie = (value: string) =>
    'pier_oauth=' +
    value +
    '; HttpOnly; Path=/api/oauth/; SameSite=Lax; Max-Age=' +
    (value ? 300 : 0) +
    secure
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('Referrer-Policy', 'no-referrer')
  function send(value: unknown) {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify(value))
  }
  function redirect(status: string) {
    res.writeHead(303, { Location: '/?oauth=' + status })
    res.end()
  }
  const canLink =
    !!owner && !!db.prepare("SELECT 1 FROM users WHERE id=? AND email<>'demo@pier.test'").get(owner)
  if (get && url.pathname === '/api/oauth/providers') {
    const active = providers
      .filter((key) => client(key))
      .map((key) => {
        const link = owner
          ? db
              .prepare('SELECT created FROM oauth_identities WHERE owner=? AND provider=?')
              .get(owner, key)
          : undefined
        return { id: key, linked: !!link, linkedAt: link?.created }
      })
    return send({ providers: active, canLink, origin: active.length ? base : undefined })
  }
  if (post && (!base || req.headers.origin !== base))
    throw new Problem(403, '请使用已配置的站点地址登录')
  if (post && url.pathname === '/api/oauth/finish') {
    const flow = db
      .prepare(
        'DELETE FROM oauth_flows WHERE browser=? AND subject IS NOT NULL AND expires>? RETURNING *',
      )
      .get(browser, Date.now()) as unknown as Ready | undefined
    if (!flow || !client(flow.provider)) throw new Problem(400, '授权已过期，请重新登录')
    res.setHeader('Set-Cookie', cookie(''))
    const key = transaction(() => finish(flow, owner, token))
    res.setHeader('Set-Cookie', [
      cookie(''),
      'pier=' + key + '; Path=/; HttpOnly; SameSite=Strict; Max-Age=604800' + secure,
    ])
    return send({ after: flow.destination, linked: !!flow.owner })
  }

  const match = /^\/api\/oauth\/(google|github)\/(start|callback)$/.exec(url.pathname)
  if (!match) throw new Problem(404, '接口不存在')
  const provider = match[1] as Provider
  const credentials = client(provider)
  if (!credentials) throw new Problem(503, '此登录方式暂未配置')
  if (post && match[2] === 'start') {
    if (!req.headers['content-type']?.startsWith('application/json'))
      throw new Problem(415, '需要 JSON')
    const raw = await body(req, 2048)
    let data
    try {
      data = JSON.parse(raw.toString())
    } catch {
      throw new Problem(400, '数据格式错误')
    }
    if (data?.intent !== (owner ? 'link' : 'login'))
      throw new Problem(409, '登录状态已改变，请刷新后重试')
    if (owner && !canLink) throw new Problem(403, '演示账号无法绑定第三方账号')
    const destination =
      typeof data.after === 'string' &&
      /^(?:home|mine|create|favorites|(?:task|game|play|create|remix|detail)\/[a-z0-9-]{1,64})$/.test(
        data.after,
      )
        ? data.after
        : 'home'
    const state = random()
    const proof = random()
    const now = Date.now()
    db.prepare('DELETE FROM oauth_flows WHERE expires<=? OR browser=?').run(now, browser)
    db.prepare(
      'INSERT INTO oauth_flows(browser,state,provider,owner,session,destination,expires) VALUES(?,?,?,?,?,?,?)',
    ).run(
      hash(proof),
      hash(state),
      provider,
      owner || null,
      owner ? token : null,
      destination,
      now + 300000,
    )
    const authorize = new URL(endpoints[provider].authorize)
    authorize.search = new URLSearchParams({
      client_id: credentials.client_id,
      redirect_uri: credentials.redirect_uri,
      scope: endpoints[provider].scope,
      state,
      code_challenge: createHash('sha256').update(proof).digest('base64url'),
      code_challenge_method: 'S256',
      ...(provider === 'google' ? { response_type: 'code' } : {}),
    }).toString()
    res.setHeader('Set-Cookie', cookie(proof))
    return send({ url: authorize.toString() })
  }

  if (get && match[2] === 'callback') {
    const state = url.searchParams.get('state') || ''
    const code = url.searchParams.get('code')
    // Consume state before network I/O so duplicate callbacks cannot reuse a code.
    const used = db
      .prepare(
        'UPDATE oauth_flows SET state=NULL WHERE browser=? AND state=? AND provider=? AND expires>?',
      )
      .run(browser, hash(state), provider, Date.now())
    if (!used.changes) return redirect('expired')
    if (url.searchParams.get('error') === 'access_denied') return redirect('cancelled')
    if (!code || url.searchParams.has('error')) return redirect('failed')
    try {
      const profile = await exchange(provider, credentials, code, verifier)
      const now = Date.now()
      const ready = db
        .prepare(
          'UPDATE oauth_flows SET subject=?,name=?,email=?,expires=min(expires,?) WHERE browser=? AND expires>?',
        )
        .run(profile.subject, profile.name, profile.email, now + 60000, browser, now)
      return redirect(ready.changes ? 'ready' : 'expired')
    } catch (e) {
      return redirect(e instanceof UnverifiedEmail ? 'unverified' : 'failed')
    }
  }
  throw new Problem(404, '接口不存在')
}

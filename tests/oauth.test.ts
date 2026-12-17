import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { createHash } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'

function cookie(response: Response, name = 'pier') {
  const raw = response.headers.getSetCookie().find((c) => c.startsWith(name + '='))
  assert.ok(raw)
  assert.match(raw, /HttpOnly/)
  assert.match(raw, name === 'pier' ? /SameSite=Strict/ : /SameSite=Lax/)
  return raw.split(';')[0]
}

test('OAuth · simulated Google and GitHub, isolated SQLite and loopback API', async (t) => {
  Object.assign(process.env, {
    DATA_DIR: mkdtempSync('.test-oauth-'),
    API_URL: 'http://127.0.0.1:0',
    BIND: '127.0.0.1',
    GOOGLE_CLIENT_ID: 'test-google',
    GOOGLE_CLIENT_SECRET: 'test-google-secret',
    GITHUB_CLIENT_ID: 'test-github',
    GITHUB_CLIENT_SECRET: 'test-github-secret',
    PROVIDER: 'local',
    MODEL_API_KEY: '',
  })
  const { serveApi, demo } = await import('../server/api.ts')
  const { db } = await import('../server/db.ts')
  await demo()
  const api = serveApi()
  await once(api, 'listening')
  t.after(() => {
    api.close()
    db.close()
  })
  const origin = 'http://127.0.0.1:' + (api.address() as AddressInfo).port
  const localFetch = globalThis.fetch
  const call = (path: string, cookies = '', data?: object, source = origin) =>
    localFetch(origin + '/api/' + path, {
      method: data ? 'POST' : 'GET',
      redirect: 'manual',
      headers: {
        'X-Pier': '1',
        Origin: source,
        'Content-Type': 'application/json',
        Cookie: cookies,
      },
      body: JSON.stringify(data),
    })
  const person = {
    sub: 'google-321',
    id: 123,
    email: 'primary@example.test',
    email_verified: true,
    name: '小北',
  }
  const challenges = new Map<string, string>()
  let exchanges = 0
  // The client uses captured fetch for loopback. No provider requests leave this process.
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const headers = new Headers(init.headers)
    assert.equal(init.redirect, 'error')
    if (
      url === 'https://oauth2.googleapis.com/token' ||
      url === 'https://github.com/login/oauth/access_token'
    ) {
      const key = url.includes('github') ? 'github' : 'google'
      const values = init.body as URLSearchParams
      assert.equal(init.method, 'POST')
      assert.equal(values.get('client_secret'), 'test-' + key + '-secret')
      assert.equal(values.get('redirect_uri'), origin + '/api/oauth/' + key + '/callback')
      const challenge = createHash('sha256')
        .update(values.get('code_verifier')!)
        .digest('base64url')
      assert.equal(challenge, challenges.get(values.get('code')!))
      exchanges++
      if (values.get('code') === 'bad')
        return Response.json({ error: 'secret-in-error' }, { status: 400 })
      return Response.json({ access_token: 'test-bearer' })
    }
    assert.equal(headers.get('Authorization'), 'Bearer test-bearer')
    if (url === 'https://openidconnect.googleapis.com/v1/userinfo') return Response.json(person)
    if (url === 'https://api.github.com/user')
      return Response.json({ id: person.id, login: 'nori', email: 'wrong@example.test' })
    if (url === 'https://api.github.com/user/emails?per_page=100')
      return Response.json([
        { primary: false, verified: true, email: 'secondary@example.test' },
        { primary: true, verified: person.email_verified, email: person.email },
      ])
    throw Error('Unexpected upstream endpoint')
  })
  async function start(provider = 'google', session = '', after = 'mine', code = 'demo-code') {
    const response = await call('oauth/' + provider + '/start', session, {
      intent: session ? 'link' : 'login',
      after,
    })
    assert.equal(response.status, 200)
    const flowCookie = cookie(response, 'pier_oauth')
    const { url } = await response.json()
    const authorize = new URL(url)
    assert.equal(authorize.hostname, provider === 'google' ? 'accounts.google.com' : 'github.com')
    assert.ok(!url.includes('secret'))
    const params = authorize.searchParams
    assert.equal(params.get('code_challenge_method'), 'S256')
    const state = params.get('state')!
    assert.match(state, /^[a-f0-9]{64}$/)
    challenges.set(code, params.get('code_challenge')!)
    const path = 'oauth/' + provider + '/callback?state=' + state
    return {
      ticket: flowCookie,
      callback: (cookies = flowCookie, p = path + '&code=' + code) => call(p, cookies),
      cancel: () => call(path + '&error=access_denied', flowCookie),
      finish: (current = session) =>
        call('oauth/finish', [flowCookie, current].filter(Boolean).join('; '), {}),
    }
  }
  async function grant(provider: string, session = '', after = 'mine') {
    const flow = await start(provider, session, after)
    const callback = await flow.callback()
    assert.equal(callback.status, 303)
    assert.equal(callback.headers.get('location'), '/?oauth=ready')
    return flow
  }
  const me = async (session: string) => (await (await call('me', session)).json()).user
  await t.test(
    'disables invalid sites and incomplete credentials, enforces origin and request intent',
    async () => {
      process.env.OAUTH_ORIGIN = 'http://example.com'
      assert.deepEqual((await (await call('oauth/providers')).json()).providers, [])
      process.env.OAUTH_ORIGIN = origin
      process.env.GITHUB_CLIENT_SECRET = ''
      assert.deepEqual((await (await call('oauth/providers')).json()).providers, [
        { id: 'google', linked: false },
      ])
      assert.equal((await call('oauth/github/start', '', { intent: 'login' })).status, 503)
      process.env.GITHUB_CLIENT_SECRET = 'test-github-secret'
      assert.equal(
        (await call('oauth/google/start', '', { intent: 'login' }, 'https://other.example')).status,
        403,
      )
      assert.equal((await call('oauth/google/start', '', { intent: 'link' })).status, 409)
      const demoSession = cookie(
        await call('login', '', { email: 'demo@pier.test', password: 'pixel2026' }),
      )
      assert.equal((await call('oauth/google/start', demoSession, { intent: 'link' })).status, 403)
    },
  )

  await t.test(
    'binds state to browser, rejects replay and external destinations, reuses stable Google subject',
    async () => {
      const flow = await start('google', '', '//other.example')
      assert.equal((await flow.callback('')).headers.get('location'), '/?oauth=expired')
      assert.equal(exchanges, 0)
      assert.equal((await flow.callback()).headers.get('location'), '/?oauth=ready')
      assert.equal((await flow.callback()).headers.get('location'), '/?oauth=expired')
      assert.equal(exchanges, 1)
      const login = await flow.finish()
      assert.deepEqual(await login.json(), { after: 'home', linked: false })
      assert.equal((await flow.finish()).status, 400)
      const user = await me(cookie(login))
      assert.equal(user.email, person.email)
      assert.equal(
        (await call('login', '', { email: user.email, password: 'pixel2026' })).status,
        401,
      )
      person.email = 'new@example.test'
      assert.equal((await me(cookie(await (await grant('google')).finish()))).id, user.id)
    },
  )

  await t.test(
    'requires explicit linking to an existing account and the original authenticated session',
    async () => {
      const local = cookie(
        await call('register', '', { name: '原账号', email: person.email, password: 'pass-12345' }),
      )
      const user = await me(local)
      const collision = await (await grant('github')).finish()
      assert.equal(collision.status, 409)
      const switched = await grant('github', local)
      assert.equal((await switched.finish('')).status, 409)
      assert.equal((await switched.finish(local)).status, 400)
      const flow = await grant('github', local)
      const accepted = await flow.finish()
      assert.deepEqual(await accepted.json(), { after: 'mine', linked: true })
      const linked = cookie(accepted)
      assert.equal(await me(local), null)
      assert.equal((await me(linked)).id, user.id)
      const info = await (await call('oauth/providers', linked)).json()
      const bound = info.providers[1].linkedAt
      assert.ok(Number.isSafeInteger(bound) && bound > 0 && bound <= Date.now())
      assert.deepEqual(info.providers, [
        { id: 'google', linked: false },
        { id: 'github', linked: true, linkedAt: bound },
      ])
      assert.equal((await (await call('oauth/providers')).json()).providers[1].linkedAt, undefined)
      assert.equal((await me(cookie(await (await grant('github')).finish()))).id, user.id)
      assert.equal((await (await grant('google', linked)).finish()).status, 409)
    },
  )

  await t.test(
    'handles cancelled, expired, unverified and failed grants without leaking upstream errors',
    async () => {
      assert.equal((await (await start()).cancel()).headers.get('location'), '/?oauth=cancelled')
      const expired = await start()
      db.exec('UPDATE oauth_flows SET expires=0')
      assert.equal((await expired.callback()).headers.get('location'), '/?oauth=expired')
      person.email_verified = false
      for (const provider of ['google', 'github']) {
        assert.equal(
          (await (await start(provider)).callback()).headers.get('location'),
          '/?oauth=unverified',
        )
      }
      const error = await (await start('google', '', 'mine', 'bad')).callback()
      assert.equal(error.headers.get('location'), '/?oauth=failed')
      assert.equal(await error.text(), '')
    },
  )
})

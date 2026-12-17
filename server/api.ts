import { createServer, type IncomingMessage } from 'node:http'
import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import {
  db,
  id,
  hash,
  enqueue,
  publish,
  taskDetails,
  listRevisions,
  catalog,
  Problem,
  type Task,
} from './db.ts'
import { oauthRoute } from './oauth.ts'
import { community, linkRemix } from './community.ts'
import { moderator, reportGame, reviewQueue, review } from './moderation.ts'
import { checkQuota, insights, reserveUpload, saveEvent } from './usage.ts'
import { composeIdea } from './ideas.ts'
import { body, store } from './objects.ts'

const publicSite = process.env.PUBLIC_MODE === '1'
const secure = publicSite || process.env.OAUTH_ORIGIN?.startsWith('https:') ? '; Secure' : ''
const demoEmail = 'demo@pier.test'
const derive = promisify(scrypt)
async function password(value: string, salt: string) {
  return ((await derive(value, salt, 64)) as Buffer).toString('hex')
}
async function register(email: string, pass: string, name: string) {
  const salt = id()
  const encoded = salt + ':' + (await password(pass, salt))
  const owner = id()
  if (
    !db.prepare('INSERT OR IGNORE INTO users VALUES(?,?,?,?)').run(owner, name, email, encoded)
      .changes
  )
    throw new Problem(409, '此邮箱已注册')
  return owner
}
export async function demo() {
  if (!db.prepare('SELECT 1 FROM users WHERE email=?').get(demoEmail))
    await register(demoEmail, publicSite ? randomBytes(32).toString('hex') : 'pixel2026', '星野')
  if (publicSite)
    db.prepare('DELETE FROM sessions WHERE owner IN (SELECT id FROM users WHERE email=?)').run(
      demoEmail,
    )
}
function session(req: IncomingMessage) {
  const token = req.headers.cookie?.match(/(?:^|;\s*)pier=([a-f0-9]{64})/)?.[1] || ''
  return hash(token)
}
async function input(req: IncomingMessage) {
  if (!req.headers['content-type']?.startsWith('application/json'))
    throw new Problem(415, '需要 JSON')
  const raw = await body(req, 16384)
  try {
    const data = JSON.parse(raw.toString())
    if (!data || typeof data !== 'object') throw Error()
    return (key: string) => (typeof data[key] === 'string' ? String(data[key]) : '')
  } catch {
    throw new Problem(400, '数据格式错误')
  }
}
const rates = new Map<string, number[]>()
function limit(key: string, n: number) {
  const now = Date.now()
  const times = (rates.get(key) || []).filter((t) => now - t < 60000)
  if (times.length >= n) throw new Problem(429, '操作过于频繁，请稍后重试')
  rates.set(key, [...times, now])
  if (rates.size > 10000) rates.delete(rates.keys().next().value!)
}
export function serveApi() {
  return createServer(async (req, res) => {
    const path = req.url!.split('?')[0]
    const post = req.method === 'POST'
    const get = req.method === 'GET'
    const send = (data: unknown, status = 200) => {
      res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      })
      res.end(JSON.stringify(data))
    }
    res.on('finish', () => console.log(req.method, path, res.statusCode))
    try {
      if (post && req.headers['x-pier'] !== '1') throw new Problem(403, '请求来源无效')
      if (get && path === '/api/health') return send({ ok: true })
      const token = session(req)
      const user = db
        .prepare(
          'SELECT id,name,email FROM users JOIN sessions ON sessions.owner=users.id WHERE token=? AND expires>?',
        )
        .get(token, Date.now())
      if (publicSite && user?.email === demoEmail) throw new Problem(403, '云端演示账号已关闭')
      const owner = user?.id as string
      if (path.startsWith('/api/oauth/')) {
        if (post) limit('oauth:' + req.headers['x-client'], 30)
        return await oauthRoute(req, res, owner, token)
      }
      if (get && path === '/api/me')
        return send({
          demoEnabled: !publicSite,
          user: user ? { ...user, moderator: moderator(owner) } : null,
          provider: process.env.PROVIDER === 'model' ? 'model' : 'local',
        })
      if (post && path === '/api/logout') {
        db.prepare('DELETE FROM sessions WHERE token=?').run(token)
        res.setHeader('Set-Cookie', 'pier=; Path=/; Max-Age=0; HttpOnly; SameSite=Strict' + secure)
        return send({ ok: true })
      }
      if (post && ['/api/login', '/api/register'].includes(path)) {
        limit('account:' + req.headers['x-client'], 25)
        const field = await input(req)
        const email = field('email').trim().toLowerCase(),
          pass = field('password')
        if (
          !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
          email.length > 120 ||
          pass.length < 8 ||
          pass.length > 128
        )
          throw new Problem(400, '请输入有效邮箱和 8 至 128 位密码')
        if (publicSite && email === demoEmail)
          throw new Problem(403, '请注册个人账号或使用第三方登录')
        let uid
        if (path === '/api/register') {
          const name = field('name').trim()
          if (!name || name.length > 18) throw new Problem(400, '昵称需为 1 至 18 字')
          uid = await register(email, pass, name)
        } else {
          const row = db.prepare('SELECT * FROM users WHERE email=?').get(email)
          const [salt, expected] = String(row?.password || 'invalid:' + '0'.repeat(128)).split(':')
          if (
            !timingSafeEqual(Buffer.from(await password(pass, salt)), Buffer.from(expected)) ||
            !row
          )
            throw new Problem(401, '邮箱或密码有误')
          uid = row.id
        }
        const sessionKey = randomBytes(32).toString('hex')
        db.prepare('DELETE FROM sessions WHERE token=? OR expires<=?').run(token, Date.now())
        db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(
          hash(sessionKey),
          uid,
          Date.now() + 604800000,
        )
        res.setHeader(
          'Set-Cookie',
          'pier=' + sessionKey + '; Path=/; HttpOnly; SameSite=Strict; Max-Age=604800' + secure,
        )
        return send({ ok: true })
      }
      if (await community(req, path, owner, send, limit)) return
      const versionRoute = path.match(
        /^\/api\/versions\/([a-f0-9-]+)(?:\/(manifest\.json|game\.js|scene\.png|sprite\.png|events))?$/,
      )
      if (versionRoute) {
        const [, version, file] = versionRoute
        const meta = db
          .prepare(
            catalog +
              ' WHERE v.id=? AND ((g.id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM holds WHERE game=g.id)) OR t.owner=?)',
          )
          .get(version, owner || '')
        if (!meta) throw new Problem(404, '作品不存在或尚未发布')
        if (get && !file) {
          const { owner: authorId, ...visible } = meta
          return send(visible)
        }
        if (post && file === 'events') {
          limit('event:' + req.headers['x-client'], 180)
          const field = await input(req)
          const kind = field('kind')
          if (!['start', 'loaded', 'failed', 'win', 'lose'].includes(kind))
            throw new Problem(400, '未知事件')
          saveEvent(version, kind, field)
          return send({ ok: true })
        }
        if (get && file && file !== 'events') {
          const object = await store.get(version + '-' + file)
          const etag = '"' + hash(object) + '"'
          res.setHeader('ETag', etag)
          res.setHeader('Cache-Control', 'private, no-store')
          res.setHeader('X-Object-Key', version + '-' + file)
          if (req.headers['if-none-match'] === etag) return res.writeHead(304).end()
          res.writeHead(200, {
            'Content-Type': 'application/octet-stream',
            'X-Content-Type-Options': 'nosniff',
          })
          return res.end(object)
        }
      }
      if (!owner) throw new Problem(401, '请先登录')
      if (get && path === '/api/insights') return send(insights(owner))
      if (get && path === '/api/review') return send(reviewQueue(owner))
      const moderation = path.match(/^\/api\/games\/([a-f0-9-]+)\/(report|review)$/)
      if (post && moderation) {
        limit('moderation:' + owner, 20)
        const handler = moderation[2] === 'review' ? review : reportGame
        return send(handler(owner, moderation[1], await input(req)))
      }
      if (post && path === '/api/ideas') {
        limit('idea:' + owner, 60)
        return send(composeIdea((await input(req))('turns')))
      }
      if (post && path === '/api/assets') {
        limit('image:' + owner, 12)
        const image = await body(req, 2 * 1024 * 1024)
        if (
          image.length < 45 ||
          image.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' ||
          image.toString('ascii', 12, 16) !== 'IHDR' ||
          !image.readUInt32BE(16) ||
          !image.readUInt32BE(20) ||
          image.readUInt32BE(16) > 2048 ||
          image.readUInt32BE(20) > 2048 ||
          image.toString('ascii', image.length - 8, image.length - 4) !== 'IEND'
        )
          throw new Problem(400, '请使用有效 PNG 图片，最大 2048 × 2048')
        const digest = hash(image)
        const prior = db
          .prepare('SELECT id FROM assets WHERE owner=? AND digest=?')
          .get(owner, digest)
        if (prior) {
          const old = await store.get(prior.id + '.png').catch(() => null)
          if (old?.equals(image)) return send({ id: prior.id }, 201)
        }
        const asset = id()
        reserveUpload(asset, owner, image.length)
        try {
          await store.put(asset + '.png', image)
          db.prepare('INSERT INTO assets VALUES(?,?,?)').run(asset, owner, digest)
        } catch (error) {
          db.prepare('DELETE FROM uploads WHERE asset=?').run(asset)
          throw error
        }
        return send({ id: asset }, 201)
      }
      if (get && path === '/api/tasks') return send(listRevisions(owner))
      if (post && path === '/api/tasks') {
        limit('task:' + owner, 12)
        const field = await input(req)
        if (field('source') && (field('remix') || field('remixVersion')))
          throw new Problem(400, '不能同时修改和改编')
        const brief = field('turns') ? composeIdea(field('turns')) : null
        const provider = process.env.PROVIDER === 'model' ? 'model' : 'local'
        const prompt = brief?.prompt || field('prompt').trim(),
          title = field('title').trim()
        if (!prompt || prompt.length > 500 || title.length > 24)
          throw new Problem(400, '创意需为 1 至 500 字，标题最多 24 字')
        const task = enqueue(
          owner,
          prompt,
          title,
          field('asset') || null,
          provider,
          id(),
          field('source'),
          (taskId, root) => {
            checkQuota(owner, provider)
            linkRemix(taskId, root, field('remix'), field('remixVersion'))
            if (brief)
              db.prepare('INSERT INTO briefs VALUES(?,?)').run(
                taskId,
                JSON.stringify(brief.transcript),
              )
          },
        )
        return send({ id: task }, 202)
      }
      const taskRoute = path.match(/^\/api\/tasks\/([a-z0-9-]+)(?:\/(publish|retry))?$/)
      if (taskRoute) {
        const [, task, action] = taskRoute
        if (get && !action) return send(taskDetails(owner, task))
        const row = db
          .prepare('SELECT * FROM tasks WHERE id=? AND owner=?')
          .get(task, owner) as unknown as Task
        if (!row) throw new Problem(404, '未找到该任务')

        if (post && action === 'retry') {
          limit('task:' + owner, 12)
          if (row.status !== 'failed') throw new Problem(409, '仅失败任务可以重试')
          const existing = db
            .prepare(
              "SELECT r.task FROM retries r JOIN tasks t ON t.id=r.task WHERE r.parent=? AND t.status IN ('pending','running','succeeded') ORDER BY t.created DESC LIMIT 1",
            )
            .get(task)
          if (existing) return send({ id: existing.task }, 202)
          return send(
            {
              id: enqueue(
                owner,
                row.prompt,
                row.title,
                row.asset,
                row.provider,
                id(),
                task,
                (next) => {
                  checkQuota(owner, row.provider)
                  db.prepare('INSERT INTO retries(task,parent) VALUES(?,?)').run(next, task)
                  db.prepare(
                    'INSERT INTO checkpoints SELECT ?,signature,plan,waves FROM checkpoints WHERE task=?',
                  ).run(next, task)
                  db.prepare('INSERT INTO briefs SELECT ?,transcript FROM briefs WHERE task=?').run(
                    next,
                    task,
                  )
                },
              ),
            },
            202,
          )
        }
        if (post && action === 'publish') {
          const expected = req.headers['content-type'] ? (await input(req))('release') : ''
          const version = db.prepare('SELECT * FROM versions WHERE task=?').get(task)
          if (!version) throw new Problem(409, '生成完成后再发布')
          const manifest = await store.get(version.id + '-manifest.json')
          if (hash(manifest) !== version.digest) throw new Problem(409, '清单校验失败')
          for (const [name, digest] of Object.entries(JSON.parse(manifest.toString()).files)) {
            if (hash(await store.get(version.id + '-' + name)) !== digest)
              throw new Problem(409, '文件校验失败')
          }
          return send(publish(owner, task, expected))
        }
      }
      throw new Problem(404, '未找到接口')
    } catch (e) {
      if (e instanceof Problem) send({ error: e.message }, e.status)
      else if (e instanceof RangeError) send({ error: '文件或输入过大' }, 413)
      else {
        console.error(path, (e as Error).message)
        send({ error: '服务暂时不可用，请重试' }, 503)
      }
    }
  }).listen(
    Number(new URL(process.env.API_URL || 'http://127.0.0.1:4381').port),
    process.env.BIND || '127.0.0.1',
  )
}

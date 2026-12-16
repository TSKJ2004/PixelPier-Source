import { test, after } from 'node:test'
import { strict as assert } from 'node:assert'
import { mkdtempSync, readFileSync } from 'node:fs'

const data = mkdtempSync('.test-community-')
Object.assign(process.env, {
  DATA_DIR: data,
  OBJECT_DIR: data + '/objects',
  STORE_TOKEN: crypto.randomUUID(),
  STORE_URL: 'http://127.0.0.1:15382',
  API_URL: 'http://127.0.0.1:15381',
  BIND: '127.0.0.1',
  PROVIDER: 'local',
  MODEL_API_KEY: '',
})
const { db } = await import('../server/db.ts')
const { serveObjects, store } = await import('../server/objects.ts')
const { serveApi } = await import('../server/api.ts')
const { processOne, localPlan } = await import('../server/agent.ts')
const objects = await serveObjects()
const api = serveApi()
after(() => {
  api.close()
  objects.close()
  db.close()
})

function client() {
  let cookie = ''
  return async (path: string, data?: unknown, expected = 200) => {
    const binary = Buffer.isBuffer(data)
    const res = await fetch(process.env.API_URL + '/api/' + path, {
      method: data === undefined ? 'GET' : 'POST',
      headers: { cookie, 'content-type': binary ? 'image/png' : 'application/json', 'x-pier': '1' },
      body: binary ? data : JSON.stringify(data),
    })
    if (res.headers.has('set-cookie')) cookie = res.headers.get('set-cookie')!.split(';')[0]
    const result = await res.json()
    assert.equal(res.status, expected, path + ' ' + JSON.stringify(result))
    return result
  }
}

async function account(name: string) {
  const call = client()
  await call('register', {
    name,
    email: crypto.randomUUID() + '@pier.test',
    password: crypto.randomUUID(),
  })
  return call
}
async function publish(call: ReturnType<typeof client>, fields: object) {
  const { id } = await call('tasks', fields, 202)
  await processOne(id)
  const task = await call('tasks/' + id)
  assert.equal(task.status, 'succeeded', task.error)
  return call('tasks/' + id + '/publish', { release: task.release })
}
const like = { kind: 'like', active: true }
const save = { kind: 'favorite', active: true }
const hold = (game: string) =>
  db.prepare('INSERT INTO holds VALUES(?,?,?)').run(game, 'test', Date.now())
const restore = (game: string) => db.prepare('DELETE FROM holds WHERE game=?').run(game)

test('guest details, private favorites and idempotent likes survive a release', async () => {
  const author = await account('作者'),
    viewer = await account('读者'),
    guest = client()
  const original = await publish(author, { prompt: '森林收集 5 颗星星' })
  const path = 'games/' + original.game,
    reaction = path + '/reaction'
  await guest('favorites', undefined, 401)
  await guest(reaction, like, 401)
  await guest(path + '/remix', undefined, 401)
  await viewer(reaction, { kind: 'like', active: 'true' }, 400)
  await viewer(reaction, { kind: 'play', active: true }, 400)
  await viewer('games/' + original.id + '/reaction', like, 404)
  await Promise.all([viewer(reaction, like), viewer(reaction, like)])
  assert.deepEqual(await viewer(reaction, save), { likes: 1, liked: 1, favorite: 1 })
  await viewer(reaction, save)
  assert.equal((await viewer('favorites')).length, 1)
  assert.deepEqual(await author('favorites'), [])
  const events = 'versions/' + original.id + '/events'
  await guest(events, { kind: 'start' })
  await guest(events, { kind: 'win' })
  const game = await guest(path)
  for (const key of ['owner', 'email', 'prompt', 'asset', 'password']) assert.ok(!(key in game))
  assert.equal(game.plays, 1)
  assert.equal(game.wins, 1)
  assert.equal(game.likes, 1)
  assert.equal(game.liked, 0)
  assert.equal(game.favorite, 0)
  const update = await publish(author, { source: original.task, prompt: '海边点击 5 枚金币' })
  const [saved] = await viewer('favorites')
  assert.equal(saved.game, original.game)
  assert.equal(saved.id, update.id)
  assert.equal(saved.plays, 0)
  assert.equal(saved.liked, 1)
  assert.equal(saved.favorite, 1)
  assert.equal((await author(reaction, like)).likes, 2)
  assert.equal((await viewer(reaction, { ...like, active: false })).likes, 1)
  assert.equal((await viewer(reaction, { ...like, active: false })).likes, 1)
  hold(original.game)
  await guest(path, undefined, 404)
  await viewer(reaction, like, 404)
  await viewer(reaction, { ...save, active: false }, 404)
  assert.deepEqual(await viewer('favorites'), [])
  assert.ok(!(await viewer('games')).some((g) => g.game === original.game))
  restore(original.game)
  assert.equal((await viewer('favorites')).length, 1)
  await viewer(reaction, { ...save, active: false })
  assert.deepEqual(await viewer('favorites'), [])
})

test('remix only uses public rules, keeps independent ownership and credits the source through edits', async () => {
  const author = await account('原作作者'),
    creator = await account('改编作者'),
    guest = client()
  const { id: asset } = await author('assets', readFileSync('web/art/space.png'), 201)
  const secret = 'private-note-' + crypto.randomUUID()
  const prompt = '海边快速收集 5 颗波浪水晶，2 条命。' + secret
  const source = await publish(author, { title: '潮汐', asset, prompt })
  const path = 'games/' + source.game
  const draft = await creator(path + '/remix')
  assert.deepEqual(Object.keys(draft).sort(), [
    'author',
    'origin',
    'prompt',
    'remix',
    'remixVersion',
    'title',
  ])
  assert.equal(draft.remix, source.game)
  assert.equal(draft.remixVersion, source.id)
  assert.equal(draft.author, '原作作者')
  assert.equal(draft.origin, '潮汐')
  assert.ok(!JSON.stringify(draft).includes(secret))
  assert.ok(!JSON.stringify(draft).includes(asset))
  assert.deepEqual(localPlan(draft.prompt), localPlan(prompt))
  await creator('tasks/' + source.task, undefined, 404)
  await creator('tasks', { ...draft, asset }, 400)
  await creator('tasks', { ...draft, remixVersion: '' }, 400)
  await creator('tasks', { ...draft, remixVersion: crypto.randomUUID() }, 409)
  assert.deepEqual(await creator('tasks'), [])
  const copy = await publish(creator, { ...draft, author: '伪造作者', origin: '伪造原作' })
  assert.notEqual(copy.game, source.game)
  assert.equal((await creator('tasks/' + copy.task)).asset, null)
  await author('tasks/' + copy.task, undefined, 404)
  assert.equal((await guest(path)).id, source.id)
  assert.equal((await guest(path)).remixes, 1)
  await creator('tasks', { ...draft, source: copy.task }, 400)
  const updated = await publish(creator, { source: copy.task, prompt: '太空闪避 8 秒' })
  const copyPath = 'games/' + copy.game
  const detail = await guest(copyPath)
  assert.equal(detail.id, updated.id)
  assert.equal(detail.author, '改编作者')
  assert.equal(detail.originGame, source.game)
  assert.equal(detail.originTitle, '潮汐')
  assert.equal(detail.originAuthor, '原作作者')
  assert.equal((await guest(path)).remixes, 1)
  hold(copy.game)
  assert.equal((await guest(path)).remixes, 0)
  restore(copy.game)
  hold(source.game)
  const masked = await guest(copyPath)
  assert.equal(masked.originGame, null)
  assert.equal(masked.originTitle, null)
  assert.equal(masked.originAuthor, null)
  await creator(path + '/remix', undefined, 404)
  await creator('tasks', draft, 404)
  restore(source.game)
  const next = await publish(author, {
    source: source.task,
    prompt: '月夜跳跃 4 次',
    title: '月光',
  })
  assert.equal((await guest(copyPath)).originTitle, next.title)
  await creator('tasks', draft, 409)
  assert.equal((await creator('tasks')).length, 2)
  const key = next.id + '-manifest.json'
  const manifest = await store.get(key)
  await store.put(key, Buffer.from('{}'))
  await creator(path + '/remix', undefined, 409)
  await store.put(key, manifest)
})

test('reported games leave every public path while held and only a moderator can restore', async () => {
  const author = await account('作者'),
    viewer = await account('访客'),
    mod = await account('审核')
  process.env.MODERATOR_ID = (await mod('me')).user.id
  const turns = JSON.stringify(['森林收集 5 颗星星', '改到海边，目标 7 个'])
  const brief = await author('ideas', { turns })
  const g = await publish(author, { turns })
  assert.deepEqual((await author('tasks/' + g.task)).transcript, brief.transcript)
  const path = 'games/' + g.game
  const report = { reason: '需核验', version: g.id }
  await viewer(path + '/report', report)
  await viewer(path + '/report', report, 409)
  await viewer('review', undefined, 403)
  const queue = await mod('review')
  const action = { ...report, action: 'hold', through: String(queue.pending[0].seq) }
  await viewer(path + '/review', action, 403)
  await mod(path + '/review', { ...action, version: 'obsolete' }, 409)
  await mod(path + '/review', action)
  assert.equal((await mod('review')).pending.length, 0)
  assert.equal(
    (await viewer('games')).some((row) => row.game === g.game),
    false,
  )
  await viewer(path, undefined, 404)
  await viewer('versions/' + g.id + '/game.js', undefined, 404)
  await author('tasks/' + g.task + '/publish', {}, 403)
  assert.equal((await author('tasks/' + g.task)).hold, '需核验')
  await mod(path + '/review', { ...action, action: 'restore' })
  assert.equal((await viewer(path)).id, g.id)
  assert.equal((await mod('review')).log.length, 2)
})

test('a failed design resumes with only one design call; a failed upload resumes with zero model calls', async (t) => {
  const author = await account('恢复验证')
  const other = await account('其他作者')
  const owner = (await author('me')).user.id
  const { enqueue } = await import('../server/db.ts')
  const id = enqueue(owner, '在森林收集 3 颗宝石', '', null, 'model')
  const calls: string[] = []
  let failDesign = true
  const model: import('../server/model.ts').ModelCall = async (_, { plan }: any) => {
    calls.push(plan ? 'design' : 'plan')
    if (plan && failDesign) throw Error('模拟关卡服务断开')
    return {
      stats: 'fixture',
      result: plan
        ? { waves: [40, 50, 60].map((lane) => ({ lane, tempo: 100, drift: 0 })) }
        : localPlan('在森林收集 3 颗宝石'),
    }
  }
  await processOne(id, model)
  assert.deepEqual(calls, ['plan', 'design'])
  assert.equal((await author('tasks/' + id)).checkpoint, 'plan')
  await other('tasks/' + id + '/retry', {}, 404)
  const [a, b] = await Promise.all([
    author('tasks/' + id + '/retry', {}, 202),
    author('tasks/' + id + '/retry', {}, 202),
  ])
  assert.equal(a.id, b.id)
  failDesign = false
  const put = store.put
  const offline = t.mock.method(store, 'put', async (key: string, value: Buffer) => {
    if (key.endsWith('manifest.json')) throw Error('模拟清单上传失败')
    return put(key, value)
  })
  await processOne(a.id, model)
  offline.mock.restore()
  assert.deepEqual(calls, ['plan', 'design', 'design'])
  const second = await author('tasks/' + a.id)
  assert.equal(second.parent, id)
  assert.equal(second.status, 'failed')
  assert.equal(second.checkpoint, 'level')
  assert.equal(second.version, undefined)
  const next = await author('tasks/' + a.id + '/retry', {}, 202)
  await processOne(next.id, model)
  const final = await author('tasks/' + next.id)
  assert.equal(final.status, 'succeeded')
  assert.equal(final.parent, a.id)
  assert.equal(final.checkpoint, undefined)
  assert.ok(final.steps.some((s) => s.stage === '恢复'))
  assert.ok(final.steps.some((s) => s.stage === '试玩检查'))
  assert.deepEqual(calls, ['plan', 'design', 'design'])
  const edit = await author('tasks', { source: next.id, prompt: '改为闪避 5 秒' }, 202)
  assert.equal((await author('tasks/' + edit.id)).checkpoint, undefined)
})
test('a late worker cannot replace the recovered version or its checkpoints', async () => {
  const author = await account('租约验证')
  const owner = (await author('me')).user.id
  const { enqueue } = await import('../server/db.ts')
  const id = enqueue(owner, '收集 3 颗', '', null, 'model')
  const { promise: slow, resolve: finish } = Promise.withResolvers<void>()
  const { promise: entered, resolve: start } = Promise.withResolvers<void>()
  const old = processOne(id, async () => {
    start()
    await slow
    return { stats: 'stale', result: localPlan('海边闪避 10 秒') }
  })
  await entered
  db.prepare('UPDATE tasks SET lease=0 WHERE id=?').run(id)
  try {
    await processOne(id, async (_, { plan }: any) => ({
      stats: 'new',
      result: plan
        ? { waves: [40, 50, 60].map((lane) => ({ lane, tempo: 100, drift: 0 })) }
        : localPlan('森林收集 3 颗宝石'),
    }))
  } finally {
    finish()
    await old
  }
  const row = await author('tasks/' + id)
  assert.equal(row.version.theme, 'forest')
  assert.equal(row.attempt, 2)
  assert.equal(row.checkpoint, undefined)
  assert.equal(row.steps.filter((s) => s.stage === '上传').length, 1)
})
test('conditional object access requires current authorization and verifies stored contents', async () => {
  const author = await account('校验账号'),
    moderator = await account('平台管理')
  const game = await publish(author, { prompt: '在海边点击 3 颗星星' })
  const key = game.id + '-game.js'
  const url = process.env.API_URL + '/api/versions/' + game.id + '/game.js'
  const first = await fetch(url)
  const bytes = Buffer.from(await first.arrayBuffer())
  const headers = { 'If-None-Match': first.headers.get('etag')! }
  assert.match(headers['If-None-Match'], /^"[0-9a-f]{64}"$/)
  const hit = await fetch(url, { headers })
  assert.equal(hit.status, 304)
  assert.equal(hit.headers.get('x-object-key'), key)
  assert.equal((await hit.arrayBuffer()).byteLength, 0)
  await store.put(key, Buffer.from('corrupted test object'))
  assert.equal((await fetch(url, { headers })).status, 200)
  await store.put(key, bytes)
  const v = 'versions/' + game.id + '/events'
  const sample = {
    kind: 'loaded',
    manifestMs: '4',
    bundleMs: '6',
    bootMs: '17',
    bytes: '20',
    reused: '130',
  }
  await author(v, { ...sample, bytes: '-1' }, 400)
  await author(v, sample)
  assert.deepEqual((await author('insights')).performance, {
    samples: 1,
    avgMs: 27,
    bytes: 20,
    reused: 130,
  })
  process.env.MODERATOR_ID = (await moderator('me')).user.id
  await moderator('games/' + game.game + '/review', {
    action: 'hold',
    reason: '权限测试',
    version: game.id,
  })
  assert.equal((await fetch(url, { headers })).status, 404)
})

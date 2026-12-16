import { test, after } from 'node:test'
import { strict as assert } from 'node:assert'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { once } from 'node:events'

Object.assign(process.env, {
  DATA_DIR: mkdtempSync('.test-api-'),
  STORE_TOKEN: crypto.randomUUID(),
  STORE_URL: 'http://127.0.0.1:14582',
  API_URL: 'http://127.0.0.1:14581',
  MODEL_NAME: 'contract-test',
  MODEL_API_KEY: 'fixture',
  MODEL_ENDPOINT: 'http://127.0.0.1:14583/',
  PROVIDER: 'local',
})
const { serveObjects, store } = await import('../server/objects.ts')
const { db, enqueue, publish, currentRelease } = await import('../server/db.ts')
const { seed, processOne, localPlan } = await import('../server/agent.ts')
const { serveApi } = await import('../server/api.ts')
const objects = await serveObjects()
await seed()
const api = serveApi()
const fixture = createServer((req, res) => {
  let input = ''
  req.on('data', (chunk) => (input += chunk))
  req.on('end', () => {
    const payload = JSON.parse(input)
    if (req.url === '/v1/responses') {
      if (
        req.headers.authorization !== 'Bearer fixture' ||
        payload.model !== 'gpt-6.2-sol' ||
        payload.input?.[0].role !== 'developer' ||
        payload.stream !== true ||
        req.headers.accept !== 'text/event-stream' ||
        payload.store !== false ||
        payload.messages
      )
        return res.writeHead(400).end()
      const info = JSON.parse(payload.input[1].content[0].text)
      if (info.idea === 'expired') return res.writeHead(401).end('private-error-text')
      const value = info.plan
        ? { waves: [23, 60, 80].map((lane) => ({ lane, tempo: 110, drift: 0 })) }
        : info.feedback
          ? localPlan(info.idea)
          : { mode: 'unknown' }
      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8')
      res.write(
        'data: ' +
          JSON.stringify({ type: 'response.output_text.delta', delta: JSON.stringify(value) }) +
          '\n\n',
      )
      return res.end(
        'data: ' +
          JSON.stringify({
            type: 'response.completed',
            response: {
              status: 'completed',
              output: [
                { type: 'reasoning' },
                {
                  type: 'message',
                  content: [{ type: 'output_text', text: JSON.stringify(value) }],
                },
              ],
              usage: { total_tokens: 123 },
            },
          }) +
          '\n\n',
      )
    }
    const info = JSON.parse(payload.messages[1].content)
    const result = info.plan
      ? { waves: [15, 40, 85].map((lane) => ({ lane, tempo: 105, drift: 0 })) }
      : info.feedback && info.idea === 'repair'
        ? localPlan('收集 5 颗星星')
        : { mode: 'unknown' }
    res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(result) } }] }))
  })
}).listen(14583, '127.0.0.1')
await once(fixture, 'listening')
after(() => {
  api.close()
  objects.close()
  fixture.close()
  db.close()
})

function client() {
  let cookie = ''
  return async function call(path: string, data?: unknown, status = 200) {
    const binary = Buffer.isBuffer(data)
    const res = await fetch(process.env.API_URL + '/api/' + path, {
      method: data === undefined ? 'GET' : 'POST',
      headers: { cookie, 'x-pier': '1', 'content-type': binary ? 'image/png' : 'application/json' },
      body: binary ? data : JSON.stringify(data),
    })
    if (res.headers.has('set-cookie')) cookie = res.headers.get('set-cookie')!.split(';')[0]
    const body = await res.json()
    assert.equal(res.status, status, JSON.stringify(body))
    return body
  }
}
test('seed survives restart and remote objects exist', async () => {
  const call = client()
  const initial = await call('games')
  assert.equal(initial.length, 6)
  await seed()
  assert.deepEqual(await call('games'), initial)
  for (const v of initial)
    assert.equal(JSON.parse((await store.get(v.id + '-manifest.json')).toString()).version, v.id)
})
test('guest, owner and another account · upload, preview, publish and repeat', async () => {
  const a = client(),
    b = client()
  await a('tasks', {}, 401)
  const credentials = { name: 'a', email: 'a@pier.test', password: 'pass1234' }
  await a('register', credentials)
  await a('logout', {})
  await a('login', { ...credentials, password: 'badpass1' }, 401)
  await a('login', credentials)
  await b('register', { ...credentials, email: 'b@pier.test' })
  await a('assets', Buffer.from('not a png'), 400)
  const { id: asset } = await a('assets', readFileSync('web/art/space.png'), 201)
  await b('tasks', { asset, prompt: '森林' }, 400)
  const { id } = await a('tasks', { asset, prompt: '森林接住 8 颗星星' }, 202)
  assert.equal((await a('tasks/' + id)).status, 'pending')
  await b('tasks/' + id, undefined, 404)
  await a('tasks/' + id + '/publish', {}, 409)
  await processOne()
  const { version } = await a('tasks/' + id)
  await b('versions/' + version.id + '/game.js', undefined, 404)
  await b('tasks/' + id + '/publish', {}, 404)
  const key = version.id + '-game.js'
  const data = await store.get(key)
  const storedPath = process.env.DATA_DIR + '/objects/' + key
  writeFileSync(storedPath, 'corrupt')
  await a('tasks/' + id + '/publish', {}, 409)
  assert.equal((await b('games')).length, 6)
  writeFileSync(storedPath, data)
  await Promise.all([a('tasks/' + id + '/publish', {}), a('tasks/' + id + '/publish', {})])
  assert.equal((await b('games')).length, 7)
  assert.equal((await b('versions/' + version.id)).id, version.id)
})
test('model adapter with local fixture · repair once, stop after two repairs', async () => {
  for (const prompt of ['repair', 'fail']) {
    const task = enqueue('artist-凌川', prompt, '', null, 'model')
    await processOne(task)
    const result = db.prepare('SELECT * FROM tasks WHERE id=?').get(task)
    assert.equal(result?.status, prompt === 'repair' ? 'succeeded' : 'failed')
    assert.equal(
      db.prepare("SELECT * FROM steps WHERE task=? AND stage='修复'").all(task).length,
      prompt === 'repair' ? 1 : 2,
    )
    if (prompt === 'fail') assert.throws(() => publish('artist-凌川', task))
  }
})
test('Responses pipeline repairs invalid rules, reports usage and rejects expired keys', async () => {
  const { MODEL_ENDPOINT, MODEL_NAME } = process.env
  process.env.MODEL_ENDPOINT = 'http://127.0.0.1:14583/v1/responses'
  process.env.MODEL_NAME = 'gpt-6.2-sol'
  const owner = 'artist-凌川'
  try {
    const id = enqueue(owner, '太空飞船闪避 12 秒，3 条命', '', null, 'model')
    await processOne(id)
    const version = db.prepare('SELECT id FROM versions WHERE task=?').get(id)
    assert.ok(version)
    const { rules, waves } = JSON.parse((await store.get(version.id + '-manifest.json')).toString())
    assert.deepEqual([rules.mode, rules.theme, rules.goal, rules.lives], ['dodge', 'space', 12, 3])
    assert.equal(waves.length, 3)
    const calls = db
      .prepare("SELECT detail FROM steps WHERE task=? AND stage='模型调用' ORDER BY seq")
      .all(id)
    assert.equal(calls.length, 3)
    assert.ok(calls.every((row) => String(row.detail).includes('123 tokens')))
    assert.match(String(calls.at(-1)?.detail), /关卡 · Responses/)
    const failed = enqueue(owner, 'expired', '', null, 'model')
    await processOne(failed)
    const trace = db.prepare('SELECT * FROM steps WHERE task=?').all(failed)
    assert.match(JSON.stringify(trace), /401/)
    assert.doesNotMatch(JSON.stringify(trace), /private-error-text|fixture|修复/)
    assert.equal(db.prepare('SELECT status FROM tasks WHERE id=?').get(failed)?.status, 'failed')
    assert.equal(db.prepare('SELECT id FROM versions WHERE task=?').get(failed), undefined)
  } finally {
    process.env.MODEL_ENDPOINT = MODEL_ENDPOINT
    process.env.MODEL_NAME = MODEL_NAME
  }
})
test('ordinary worker rejects public plaintext endpoints before sending credentials', async () => {
  const { modelConfig, modelLeaseMs, modelTimeoutMs } = await import('../server/model.ts')
  assert.ok(modelLeaseMs > 6 * modelTimeoutMs)
  const previous = process.env.MODEL_ENDPOINT
  try {
    process.env.MODEL_ENDPOINT = 'http://example.invalid/v1/responses'
    assert.throws(() => modelConfig(), /HTTPS/)
    process.env.MODEL_ENDPOINT = 'https://example.invalid/v1'
    assert.throws(() => modelConfig(), /补全/)
    delete process.env.MODEL_ENDPOINT
    assert.throws(() => modelConfig(), /MODEL_ENDPOINT/)
  } finally {
    process.env.MODEL_ENDPOINT = previous
  }
})
test('expired lease is reclaimed, output changes with intent', async () => {
  const owner = 'artist-凌川'
  const task = enqueue(owner, '在太空中闪避 12 秒', '', null, 'local')
  db.prepare("UPDATE tasks SET status='running',attempt=1,lease=1 WHERE id=?").run(task)
  await processOne(task)
  assert.equal(db.prepare('SELECT attempt FROM tasks WHERE id=?').get(task)?.attempt, 2)
  const version = publish(owner, task)!
  const plan = JSON.parse((await store.get(version.id + '-manifest.json')).toString()).rules
  assert.equal(plan.mode, 'dodge')
  assert.equal(plan.goal, 12)
  assert.equal(plan.theme, 'space')
  assert.equal(localPlan('收集 8 颗星星').goal, 8)
})

test('a work keeps its URL across edits, stale publishes, rollback and restart', async () => {
  const creator = client(),
    guest = client(),
    other = client()
  await creator('register', { name: 'Editor', email: 'edit@pier.test', password: 'editing7' })
  await other('register', { name: 'Viewer', email: 'other@pier.test', password: 'pass1234' })
  const { id: first } = await creator('tasks', { prompt: '月下接住 4 颗星星' }, 202)
  await processOne(first)
  const work = await creator('tasks/' + first + '/publish', {})
  const before = await creator('tasks/' + first)
  const count = (await guest('games')).length
  const change = { source: first, prompt: '海边点击 10 枚金币' }
  await other('tasks', change, 404)
  const { id: second } = await creator('tasks', change, 202)
  await processOne(second)
  const preview = await creator('tasks/' + second)
  const link = 'games/' + work.game
  assert.equal((await guest(link)).id, work.id)
  await guest('versions/' + preview.version.id, undefined, 404)
  const update = await creator('tasks/' + second + '/publish', { release: preview.release })
  assert.equal((await guest(link)).id, update.id)
  assert.equal((await guest('games')).length, count)
  await guest('versions/' + work.id, undefined, 404)
  await creator('tasks/' + first + '/publish', { release: before.release }, 409)
  const previous = await creator('tasks/' + first)
  assert.equal(previous.revisions.length, 2)
  assert.ok(previous.revisions.find((r) => r.id === first).lastPublished)
  await creator('tasks/' + first + '/publish', { release: previous.release })
  assert.equal((await guest(link)).id, work.id)
  await creator('tasks/' + second + '/publish', { release: preview.release }, 409)
  await seed()
  assert.equal((await guest('games')).length, count)
  assert.equal((await guest(link)).id, work.id)
})
test('startup seeding preserves a newer release of a built-in game', async () => {
  const root = 'seed-5'
  const owner = String(db.prepare('SELECT owner FROM tasks WHERE id=?').get(root)!.owner)
  const before = currentRelease(root)!
  const task = enqueue(owner, '太空闪避 8 秒', '漫游新版', null, 'local', undefined, root)
  await processOne(task)
  const updated = publish(owner, task, String(before.seq))!
  await seed()
  assert.equal(updated.game, before.game)
  assert.equal((await client()('games/' + updated.game)).id, updated.id)
  assert.notEqual(updated.id, before.version)
})

test('catch balance bounds keyboard travel across the initial spawn and the loop', async () => {
  const { balanceWaves } = await import('../server/agent.ts')
  const plan = localPlan('太空中快速收集 5 颗折线水晶')
  assert.equal(plan.theme, 'space')
  plan.speed = 5
  plan.interval = 550
  const waves = [95, 5, 95, 5, 5].map((lane) => ({ lane, tempo: 135, drift: 20 }))
  assert.ok(balanceWaves(plan, waves) > 0)
  let previous = 50
  for (const wave of [...waves, waves[0]]) {
    assert.equal(wave.tempo, 100)
    assert.equal(wave.drift, 0)
    const move = Math.abs(wave.lane - previous) * 4.8 + 76
    assert.ok(move <= 310 * 0.55)
    previous = wave.lane
  }
})

test('the archived Create release installs once, with original models steps, bytes and zero local plays', async () => {
  const { demo } = await import('../server/api.ts')
  const { installShowcase } = await import('../server/showcase.ts')
  const { hash } = await import('../server/db.ts')
  const record = JSON.parse(readFileSync('server/showcase/record.json', 'utf8'))
  const guest = client()
  const before = (await guest('games')).length
  await demo()
  await installShowcase()
  await installShowcase()
  assert.equal((await guest('games')).length, before + 1)
  const game = await guest('games/' + record.game)
  assert.equal(game.task, record.task)
  assert.equal(game.provider, 'model')
  assert.equal(game.id, record.version)
  assert.equal(game.plays, 0)
  assert.equal(hash(await store.get(game.id + '-manifest.json')), record.digest)
  const author = client()
  await author('login', { email: 'demo@pier.test', password: 'pixel2026' })
  const original = await author('tasks/' + record.task)
  assert.equal(original.steps.filter((s) => s.stage === '模型调用').length, 2)
  assert.equal(original.revisions.length, 1)
  const { id } = await author('tasks', { prompt: '月下跳跃 5 次', source: record.task }, 202)
  await processOne(id)
  const updated = await author('tasks/' + id + '/publish', { release: original.release })
  await installShowcase()
  assert.equal((await guest('games/' + record.game)).id, updated.id)
})

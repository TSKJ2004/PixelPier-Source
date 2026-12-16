import { strict as assert } from 'node:assert'
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { once } from 'node:events'
import { setTimeout as wait } from 'node:timers/promises'

const local = process.argv.includes('--node')
const project = 'pier-check-' + randomUUID().slice(0, 12)
const temp = mkdtempSync('.test-boot-')
const envFile = temp + '/empty.env'
writeFileSync(envFile, '')
const env = {
  ...process.env,
  PORT: '15480',
  PROVIDER: 'local',
  STORE_TOKEN: randomUUID(),
  MODEL_NAME: '',
  MODEL_API_KEY: '',
  MODEL_ENDPOINT: '',
  GOOGLE_CLIENT_SECRET: '',
  GITHUB_CLIENT_SECRET: '',
  GOOGLE_CLIENT_ID: '',
  GITHUB_CLIENT_ID: '',
  MODERATOR_ID: '',
  API_URL: 'http://127.0.0.1:15481',
  STORE_URL: 'http://127.0.0.1:15482',
  BIND: '127.0.0.1',
  DATA_DIR: temp,
  OBJECT_DIR: temp + '/objects',
}
const children: ChildProcess[] = []
function compose(...args: string[]) {
  execFileSync(
    'docker',
    ['compose', '--env-file', envFile, '-p', project, '-f', 'compose.yaml', ...args],
    { stdio: 'inherit', env },
  )
}
async function ready(url: string) {
  for (let i = 0; i < 120; i++) {
    if (
      await fetch(url, { signal: AbortSignal.timeout(1800) }).then(
        (r) => r.ok,
        () => false,
      )
    )
      return
    await wait(250)
  }
  throw Error('Service timeout ' + url)
}
const base = 'http://127.0.0.1:' + env.PORT + '/api/'
async function boot(first = false) {
  if (local) {
    for (const role of ['objects', 'api', 'worker', 'web']) {
      const child = spawn(process.execPath, ['server/start.ts'], {
        env: { ...env, ROLE: role },
        stdio: ['ignore', 'ignore', 'inherit'],
      })
      children.push(child)
      if (role === 'objects') await ready(env.STORE_URL + '/health')
      if (role === 'api') await ready(env.API_URL + '/api/health')
    }
  } else {
    compose('up', '-d', ...(first ? ['--build'] : []), '--wait', '--wait-timeout', '120')
    compose('ps')
  }
  await ready(base + 'health')
}
async function stop(final = false) {
  if (!local) return compose('down', ...(final ? ['--volumes', '--rmi', 'local'] : []))
  for (const child of children.splice(0).reverse()) {
    if (child.exitCode == null && child.signalCode == null) {
      const exit = once(child, 'exit')
      child.kill()
      await exit
    }
  }
}
let cookie = ''
async function call(path: string, body?: object) {
  const res = await fetch(base + path, {
    method: body ? 'POST' : 'GET',
    headers: { 'content-type': 'application/json', 'x-pier': '1', cookie },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(8000),
  })
  if (res.headers.has('set-cookie')) cookie = res.headers.get('set-cookie')!.split(';')[0]
  assert.ok(res.ok, path + ' HTTP ' + res.status)
  return res.json()
}
async function verify(meta: { id: string; digest: string }) {
  const get = async (name: string, digest: string) => {
    const response = await fetch(base + 'versions/' + meta.id + '/' + name, { headers: { cookie } })
    assert.equal(response.status, 200)
    const bytes = Buffer.from(await response.arrayBuffer())
    assert.equal(createHash('sha256').update(bytes).digest('hex'), digest)
    return bytes
  }
  const manifest = JSON.parse((await get('manifest.json', meta.digest)).toString())
  assert.equal(manifest.rules.goal, 7)
  for (const [file, digest] of Object.entries<string>(manifest.files)) await get(file, digest)
}
try {
  await boot(true)
  const initial = await call('games')
  assert.equal(initial.length, 7)
  await call('register', {
    name: '云帆',
    password: randomUUID(),
    email: randomUUID() + '@example.test',
  })
  const { id } = await call('tasks', {
    turns: JSON.stringify(['在森林收集 3 颗星星', '调整目标到 7 个']),
  })
  let task
  for (let i = 0; i < 100; i++) {
    task = await call('tasks/' + id)
    if (task.version || task.status === 'failed') break
    await wait(250)
  }
  assert.equal(task.status, 'succeeded', task.error)
  await verify(task.version)
  const game = await call('tasks/' + id + '/publish', { release: task.release })
  cookie = ''
  await verify(await call('games/' + game.game))
  console.log(
    'PASS',
    local ? 'Node four processes' : 'Compose',
    'register, 7 seeds, create, preview, publish, guest manifest and file hashes',
  )
  await stop()
  await boot()
  assert.equal((await call('games')).length, 8)
  await verify(await call('games/' + game.game))
  console.log('PASS restart, persisted database, objects and guest access')
} finally {
  await stop(true)
}

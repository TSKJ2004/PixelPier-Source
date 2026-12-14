import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { mkdtempSync } from 'node:fs'
import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { setTimeout as pause } from 'node:timers/promises'

const url = 'http://127.0.0.1:14780/api/'
const store = 'http://127.0.0.1:14782'
const data = mkdtempSync('.test-services-')
const children = new Set<ChildProcess>()
function start(role: string) {
  const child = spawn(process.execPath, ['server/start.ts'], {
    env: {
      ...process.env,
      DATA_DIR: data,
      ROLE: role,
      PROVIDER: 'local',
      PORT: '14780',
      STORE_URL: store,
      OBJECT_DIR: data + '/objects',
      STORE_TOKEN: 'test-only',
      API_URL: 'http://127.0.0.1:14781',
      BIND: '127.0.0.1',
      MODEL_API_KEY: '',
    },
    stdio: ['ignore', 'ignore', 'inherit'],
  })
  children.add(child)
  child.on('exit', () => children.delete(child))
  return child
}
async function stop(child: ChildProcess) {
  const done = once(child, 'exit')
  child.kill()
  await done
}
async function ready(address: string) {
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(address)).ok) return
    } catch {}
    await pause(100)
  }
  throw Error('Startup timeout ' + address)
}
test('four processes · storage outage, task retry, publish failure and recovery', async () => {
  try {
    const objects = start('objects')
    await ready(store + '/health')
    start('api')
    await ready('http://127.0.0.1:14781/api/health')
    start('worker')
    start('web')
    await ready(url + 'health')
    const headers = { 'x-pier': '1', 'content-type': 'application/json', cookie: '' }
    const post = (path: string, data = {}) =>
      fetch(url + path, { method: 'POST', headers, body: JSON.stringify(data) })
    const login = await post('login', { email: 'demo@pier.test', password: 'pixel2026' })
    assert.equal(login.status, 200)
    headers.cookie = login.headers.get('set-cookie')!.split(';')[0]
    async function finish(id: string) {
      for (let i = 0; i < 80; i++) {
        const task = await (await fetch(url + 'tasks/' + id, { headers })).json()
        if (['succeeded', 'failed'].includes(task.status)) return task
        await pause(100)
      }
      throw Error('Task timeout')
    }
    await stop(objects)
    const { id } = await (await post('tasks', { prompt: '海边点击 4 枚金币' })).json()
    assert.equal((await finish(id)).status, 'failed')
    const restored = start('objects')
    await ready(store + '/health')
    const retry = await (await post('tasks/' + id + '/retry')).json()
    assert.equal((await finish(retry.id)).status, 'succeeded')
    await stop(restored)
    const publishPath = 'tasks/' + retry.id + '/publish'
    assert.equal((await post(publishPath)).status, 503)
    assert.equal((await (await fetch(url + 'games')).json()).length, 6)
    start('objects')
    await ready(store + '/health')
    assert.equal((await post(publishPath)).status, 200)
    assert.equal((await (await fetch(url + 'games')).json()).length, 7)
  } finally {
    await Promise.all(Array.from(children, stop))
  }
})

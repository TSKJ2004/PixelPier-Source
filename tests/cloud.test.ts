import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { configureCloud } from '../server/cloud.ts'
import { checkSite } from '../scripts/verify-cloud.ts'

test('Cloud · require persistent storage, HTTPS and private internal listeners', () => {
  assert.throws(
    () => configureCloud({ RAILWAY_PROJECT_ID: 'test', CLOUD_DATA_DIR: '.' }),
    /persistent/,
  )
  assert.throws(() => configureCloud({ RAILWAY_VOLUME_MOUNT_PATH: '/tmp' }), /mount/)
  assert.throws(
    () =>
      configureCloud({ RAILWAY_VOLUME_MOUNT_PATH: '/data', OAUTH_ORIGIN: 'http://example.test' }),
    /HTTPS/,
  )
  const env: NodeJS.ProcessEnv = {
    RAILWAY_VOLUME_MOUNT_PATH: '/data',
    PORT: '4381',
    RAILWAY_PUBLIC_DOMAIN: 'site.example.test',
    PROVIDER: 'model',
    MODEL_API_KEY: 'ignored',
  }
  configureCloud(env)
  assert.equal(env.OAUTH_ORIGIN, 'https://site.example.test')
  assert.equal(env.BIND, '127.0.0.1')
  assert.equal(env.WEB_BIND, '0.0.0.0')
  assert.equal(env.API_URL, 'http://127.0.0.1:4382')
  assert.equal(env.STORE_URL, 'http://127.0.0.1:4383')
  assert.equal(env.MODEL_API_KEY, '')
  assert.equal(env.PROVIDER, 'local')
})

test('Cloud · app restart with same volume, public demo lock, secure sessions and OAuth callback', async () => {
  const dir = mkdtempSync('.test-cloud-')
  const site = 'http://127.0.0.1:15680'
  const origin = 'https://review.example.test'
  const data = { email: 'player@example.test', password: 'fixture-only', name: 'Cloud' }
  const env: NodeJS.ProcessEnv = {
    CLOUD_DATA_DIR: dir,
    PORT: '15680',
    OAUTH_ORIGIN: origin,
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot,
  }
  configureCloud(env)
  Object.assign(env, {
    WEB_BIND: '127.0.0.1',
    API_URL: 'http://127.0.0.1:15681',
    STORE_URL: 'http://127.0.0.1:15682',
  })
  const call = (path: string, body: object) =>
    fetch(site + '/api/' + path, {
      method: 'POST',
      headers: { Origin: origin, 'X-Pier': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
  for (const restart of [false, true]) {
    if (restart)
      Object.assign(env, { GITHUB_CLIENT_ID: 'test-id', GITHUB_CLIENT_SECRET: 'test-private' })
    const child = spawn(process.execPath, ['server/start.ts'], {
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let log = ''
    for (const output of [child.stdout, child.stderr])
      output.on('data', (buf) => {
        log += buf
      })
    try {
      for (let i = 0; i < 160 && child.exitCode === null && !log.includes('PixelPier http'); i++)
        await delay(100)
      assert.match(log, /PixelPier http/)
      if (!restart) {
        assert.deepEqual(await checkSite(site), { games: 7, configured: [] })
        assert.equal(
          (await call('login', { ...data, email: 'demo@pier.test', password: 'pixel2026' })).status,
          403,
        )
        assert.equal((await call('register', data)).status, 200)
        assert.ok(existsSync(join(dir, 'pixelpier', 'pier.db')))
      } else {
        const login = await call('login', data)
        assert.equal(login.status, 200)
        assert.match(
          login.headers.get('set-cookie') || '',
          /HttpOnly; SameSite=Strict; Max-Age=604800; Secure/,
        )
        const start = await call('oauth/github/start', { intent: 'login' })
        const cookie = start.headers.get('set-cookie') || ''
        assert.match(cookie, /SameSite=Lax; Max-Age=300; Secure/)
        const auth = new URL((await start.json()).url)
        assert.equal(auth.searchParams.get('redirect_uri'), origin + '/api/oauth/github/callback')
        assert.ok(!auth.href.includes('test-private'))
        const callback = await fetch(
          site +
            '/api/oauth/github/callback?state=' +
            auth.searchParams.get('state') +
            '&error=access_denied',
          { headers: { Cookie: cookie.split(';')[0] }, redirect: 'manual' },
        )
        assert.equal(callback.headers.get('location'), '/?oauth=cancelled')
        assert.doesNotMatch(log, /test-private|state=/)
      }
    } finally {
      if (child.exitCode === null) {
        const ended = once(child, 'exit')
        child.kill()
        await ended
      }
    }
  }
})

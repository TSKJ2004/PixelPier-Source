import { mkdirSync, lstatSync, chownSync } from 'node:fs'
import { join } from 'node:path'

// Single-instance hosting behind a platform-managed HTTPS proxy.
// Expose the Web listener only. Both internal HTTP services stay on loopback.
export function configureCloud(env: NodeJS.ProcessEnv) {
  const port = Number(env.PORT || 8080)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('Invalid public port')
  const volume = env.RAILWAY_VOLUME_MOUNT_PATH || (!env.RAILWAY_PROJECT_ID && env.CLOUD_DATA_DIR)
  if (!volume) throw Error('Mount persistent storage at /data before starting the public service')
  if (env.RAILWAY_VOLUME_MOUNT_PATH && volume !== '/data')
    throw Error('Railway volume must mount at /data')
  const dir = join(volume, 'pixelpier')
  const domain = env.RAILWAY_PUBLIC_DOMAIN
  const origin = env.OAUTH_ORIGIN?.trim() || (domain ? 'https://' + domain : '')
  if (origin) {
    const url = new URL(origin)
    if (url.protocol !== 'https:' || origin !== url.origin)
      throw Error('OAUTH_ORIGIN must be a canonical HTTPS origin without a trailing slash')
  }
  if (!origin && (env.GOOGLE_CLIENT_SECRET || env.GITHUB_CLIENT_SECRET))
    throw Error('Configure the public HTTPS origin for sign-in')
  const [api, store] = [4381, 4382, 4383].filter((n) => n !== port)
  Object.assign(env, {
    ROLE: 'all',
    PUBLIC_MODE: '1',
    PORT: String(port),
    BIND: '127.0.0.1',
    WEB_BIND: '0.0.0.0',
    PROVIDER: 'local',
    MODEL_API_KEY: '',
    OAUTH_ORIGIN: origin,
    DATA_DIR: dir,
    OBJECT_DIR: join(dir, 'objects'),
    API_URL: 'http://127.0.0.1:' + api,
    STORE_URL: 'http://127.0.0.1:' + store,
  })
}

if (import.meta.main) {
  configureCloud(process.env)
  const dir = process.env.DATA_DIR!
  if (process.getuid?.() === 0 && dir !== '/data/pixelpier')
    throw Error('Cloud container requires /data')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  if (!lstatSync(dir).isDirectory()) throw Error('Invalid storage directory')
  if (process.getuid?.() === 0) {
    chownSync(dir, 1000, 1000)
    process.setgroups!([])
    process.setgid!(1000)
    process.setuid!(1000)
  }
  await import('./start.ts')
}

import { fork } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createServer, request } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname } from 'node:path'

const role = process.env.ROLE || 'all'
const api = process.env.API_URL || 'http://127.0.0.1:4381'
function frontend() {
  const types: Record<string, string> = {
    '.html': 'text/html',
    '.js': 'text/javascript',
    '.css': 'text/css',
    '.png': 'image/png',
  }
  const port = Number(process.env.PORT || 4380)
  createServer(async (req, res) => {
    const path = req.url!.split('?')[0]
    res.on('finish', () => console.log('web', req.method, path, res.statusCode))
    if (path.startsWith('/api/')) {
      const proxy = request(
        api + req.url!,
        { method: req.method, headers: { ...req.headers, 'x-client': req.socket.remoteAddress } },
        (upstream) => {
          res.writeHead(upstream.statusCode!, upstream.headers)
          upstream.pipe(res)
        },
      )
      proxy.on('error', () => res.writeHead(502).end('{"error":"API 暂不可用"}'))
      req.pipe(proxy)
      return
    }
    if (path === '/favicon.ico') return res.writeHead(204).end()
    const file = path === '/' ? '/index.html' : path
    if (!/^\/(art\/)?[a-z0-9-]+\.(html|css|js|png)$/.test(file)) return res.writeHead(404).end()
    try {
      const data = await readFile(new URL('../web' + file, import.meta.url))
      res.writeHead(200, {
        'Content-Type': types[extname(file)],
        'X-Frame-Options': 'DENY',
        'Referrer-Policy': 'no-referrer',
        'X-Content-Type-Options': 'nosniff',
      })
      res.end(data)
    } catch {
      res.writeHead(404).end()
    }
  }).listen(port, process.env.WEB_BIND || process.env.BIND || '127.0.0.1', () =>
    console.log('PixelPier http://localhost:' + port),
  )
}
if (role === 'all') process.env.DATA_DIR ||= '.data/local'
if (role === 'all') process.env.STORE_TOKEN ||= randomUUID()
if (role === 'objects' || role === 'all') await (await import('./objects.ts')).serveObjects()
if (role === 'api' || role === 'all') {
  const { serveApi, demo } = await import('./api.ts')
  const { seed } = await import('./agent.ts')
  await demo()
  await seed()
  const { installShowcase } = await import('./showcase.ts')
  await installShowcase()
  serveApi()
}

if (role === 'all') {
  const workerEnv: NodeJS.ProcessEnv = { ...process.env, ROLE: 'worker' }
  for (const key of [
    'GOOGLE_CLIENT_ID',
    'GOOGLE_CLIENT_SECRET',
    'GITHUB_CLIENT_ID',
    'GITHUB_CLIENT_SECRET',
  ])
    delete workerEnv[key]
  const child = fork(new URL('./start.ts', import.meta.url), [], {
    env: workerEnv,
    execArgv: [],
  })
  child.on('exit', (code) => process.exit(code || 0))
  process.on('exit', () => child.kill())
}
if (role === 'worker' && process.send) process.on('disconnect', () => process.exit())
if (role === 'worker') await (await import('./agent.ts')).worker()
if (role === 'web' || role === 'all') frontend()

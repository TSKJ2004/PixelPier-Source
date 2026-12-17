import { createServer, type IncomingMessage } from 'node:http'
import { mkdir, readFile, writeFile, rename, unlink } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'

const secret = process.env.STORE_TOKEN
const base = process.env.STORE_URL || 'http://127.0.0.1:4382'
export async function body(req: IncomingMessage, max: number) {
  const chunks: Buffer[] = []
  let length = 0
  for await (const chunk of req) {
    length += chunk.length
    if (length > max) throw new RangeError('超过大小限制')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}
// Windows may briefly lock the destination after a read. Keep replacement atomic.
async function replaceObject(path: string, bytes: Buffer) {
  const tmp = path + '.' + randomUUID() + '.tmp'
  try {
    await writeFile(tmp, bytes)
    for (let retry = 0; ; retry++) {
      try {
        await rename(tmp, path)
        return
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        if (process.platform !== 'win32' || retry >= 5 || (code !== 'EPERM' && code !== 'EBUSY'))
          throw error
        await delay(10 * 2 ** retry)
      }
    }
  } catch (error) {
    await unlink(tmp).catch(() => {})
    throw error
  }
}

export async function serveObjects() {
  if (!secret) throw Error('Missing STORE_TOKEN')
  const dir = process.env.OBJECT_DIR || join(process.env.DATA_DIR || '.data', 'objects')
  await mkdir(dir, { recursive: true })
  return createServer(async (req, res) => {
    if (req.url === '/health') return res.end('ok')
    const key = req.url?.slice(1)
    if (
      req.headers.authorization !== 'Bearer ' + secret ||
      !key ||
      !/^[a-z0-9-]+\.(json|js|png)$/.test(key)
    )
      return res.writeHead(403).end()
    try {
      const path = join(dir, key)
      if (req.method === 'GET') res.end(await readFile(path))
      else if (req.method === 'PUT') {
        await replaceObject(path, await body(req, 3 * 1024 * 1024))
        res.writeHead(201).end()
      } else res.writeHead(405).end()
    } catch (e) {
      res.writeHead((e as NodeJS.ErrnoException).code === 'ENOENT' ? 404 : 500).end()
    }
  }).listen(Number(new URL(base).port), process.env.BIND || '127.0.0.1')
}
async function request(key: string, value?: Buffer) {
  const response = await fetch(base + '/' + key, {
    method: value ? 'PUT' : 'GET',
    body: value ? new Uint8Array(value) : undefined,
    headers: { Authorization: 'Bearer ' + secret },
    signal: AbortSignal.timeout(5000),
  })
  if (!response.ok) throw Error('对象服务错误 ' + response.status)
  return Buffer.from(await response.arrayBuffer())
}
export const store = {
  get: (key: string) => request(key),
  async put(key: string, value: Buffer) {
    await request(key, value)
    if (!(await request(key)).equals(value)) throw Error('上传回读校验失败')
  },
}

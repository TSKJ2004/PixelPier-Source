async function digest(bytes) {
  const raw = await crypto.subtle.digest('SHA-256', bytes)
  return [...new Uint8Array(raw)].map((b) => b.toString(16).padStart(2, '0')).join('')
}
function base64(bytes) {
  let text = ''
  const data = new Uint8Array(bytes)
  for (let i = 0; i < data.length; i += 8192)
    text += String.fromCharCode(...data.subarray(i, i + 8192))
  return btoa(text)
}
// Only keep digest-verified bytes in this tab. A hit still requires an authorized 304 from the server.
const cache = new Map()
const maxCacheBytes = 6 * 1024 * 1024
let used = 0
export function clearPlayerCache() {
  cache.clear()
  used = 0
}
function remember(digest, bytes) {
  if (cache.has(digest)) {
    used -= cache.get(digest).byteLength
    cache.delete(digest)
  }
  cache.set(digest, bytes)
  used += bytes.byteLength
  while (used > maxCacheBytes || cache.size > 32) {
    const oldest = cache.keys().next().value
    used -= cache.get(oldest).byteLength
    cache.delete(oldest)
  }
}
export async function mount(container, meta, signal, report) {
  const root = '/api/versions/' + meta.id + '/'
  const timeout = AbortSignal.timeout(15000)
  const combined = AbortSignal.any([signal, timeout])
  const start = performance.now()
  const elapsed = () => Math.round(performance.now() - start)
  const objects = []
  const loader = container.querySelector('.loader')
  const loading = (text) => {
    if (loader) loader.textContent = text
  }
  async function file(name, expected) {
    if (!/^[a-f0-9]{64}$/.test(expected)) throw Error('清单缺少有效摘要 · ' + name)
    const previous = cache.get(expected)
    const headers = previous ? { 'If-None-Match': '"' + expected + '"' } : {}
    const response = await fetch(root + name, { signal: combined, cache: 'no-store', headers })
    const reused =
      !!previous && response.status === 304 && response.headers.get('etag') === '"' + expected + '"'
    if (!response.ok && !reused) throw Error('读取 ' + name + ' 失败 · HTTP ' + response.status)
    const bytes = reused ? previous : await response.arrayBuffer()
    if ((await digest(bytes)) !== expected) throw Error(name + ' 完整性校验失败')
    combined.throwIfAborted()
    remember(expected, bytes)
    objects.push({
      name,
      key: response.headers.get('X-Object-Key'),
      digest: expected,
      size: bytes.byteLength,
      reused,
    })
    return bytes
  }
  loading('正在核对版本清单…')
  const manifest = JSON.parse(new TextDecoder().decode(await file('manifest.json', meta.digest)))
  if (manifest.protocol !== 1 || manifest.version !== meta.id) throw Error('游戏协议不兼容')
  const { files } = manifest
  const manifestMs = elapsed()
  loading('正在读取游戏脚本和图片，核验 SHA-256…')
  const [code, scene, sprite] = await Promise.all(
    ['game.js', 'scene.png', 'sprite.png'].map((name) =>
      name === 'sprite.png' && !files[name] ? null : file(name, files[name]),
    ),
  )
  if (combined.aborted) throw Error('读取超时')
  const ready = elapsed()
  loading('正在启动独立游戏环境…')
  const frame = document.createElement('iframe')
  frame.title = meta.title
  frame.sandbox = 'allow-scripts'
  const nonce = crypto.randomUUID()
  const picture = (id, data) =>
    `<img hidden id="${id}" src="data:image/png;base64,${base64(data)}">`
  // No interpolated user text in the document. The bundle and images are base64 only.
  frame.srcdoc = `<!doctype html><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
    <style>*{margin:0}canvas{width:100vw;height:100vh;display:block;touch-action:none;image-rendering:pixelated}</style>
    <canvas width="480" height="216" tabindex="0" aria-label="游戏画面，按空格开始"></canvas>${picture('bg', scene)}${sprite ? picture('sprite', sprite) : ''}
    <script nonce="${nonce}">
      Promise.all(Array.from(document.images,img=>img.decode())).then(()=>{
        const entry=document.createElement('script')
        entry.nonce='${nonce}'
        entry.src='data:text/javascript;base64,${base64(code)}'
        document.body.append(entry)
      }).catch(()=>parent.postMessage({kind:'failed'},'*'))
    </script>`
  let loaded = false
  await new Promise((resolve, reject) => {
    combined.addEventListener('abort', () => reject(Error('初始化超时')), { once: true })
    window.addEventListener(
      'message',
      (e) => {
        if (e.source !== frame.contentWindow || e.origin !== 'null') return
        const kind = e.data?.kind
        if (kind === 'failed') return reject(Error('图片无法解码'))
        if (kind === 'loaded' && !loaded) {
          loaded = true
          resolve()
        }
        if (loaded && ['start', 'win', 'lose'].includes(kind)) report(kind)
      },
      { signal },
    )
    container.append(frame)
  })
  const metrics = {
    manifestMs,
    bundleMs: ready - manifestMs,
    bootMs: elapsed() - ready,
    bytes: 0,
    reused: 0,
  }
  for (const file of objects) metrics[file.reused ? 'reused' : 'bytes'] += file.size
  if (!signal.aborted) report('loaded', metrics)
  loader?.remove()
  return { rules: manifest.rules, waves: manifest.waves, metrics, objects }
}

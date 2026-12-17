import { createHash } from 'node:crypto'

// Never follow redirects, attach cookies or initiate a provider login.
export async function checkSite(base: string) {
  const url = URL.parse(base)
  if (
    !url ||
    (url.protocol !== 'https:' && !(url.protocol === 'http:' && url.hostname === '127.0.0.1')) ||
    (base !== url.origin && base !== url.origin + '/')
  )
    throw Error('请只输入完整 HTTPS 站点地址，例如 https://example.up.railway.app')
  async function read(path: string) {
    const res = await fetch(url!.origin + '/api/' + path, {
      redirect: 'error',
      credentials: 'omit',
      signal: AbortSignal.timeout(20000),
    })
    if (!res.ok) throw Error('请求 ' + path + ' 返回 HTTP ' + res.status)
    return res
  }
  if (!(await (await read('health')).json()).ok) throw Error('API 未就绪')
  const me = await (await read('me')).json()
  if (me.demoEnabled !== false || me.user !== null || me.provider !== 'local')
    throw Error('请检查云端入口、演示账号及推理配置')
  const games = await (await read('games')).json()
  if (!Array.isArray(games) || games.length < 3) throw Error('首页公开作品不足 3 款')
  const game = games.find((g) => g.provider === 'model') || games[0]
  if (!/^[a-f0-9-]{36}$/.test(game.id)) throw Error('作品版本无效')
  const bytes = await (await read('versions/' + game.id + '/manifest.json')).arrayBuffer()
  if (createHash('sha256').update(Buffer.from(bytes)).digest('hex') !== game.digest)
    throw Error('作品清单校验失败')
  const oauth = await (await read('oauth/providers')).json()
  if (oauth.providers.length && oauth.origin !== url.origin)
    throw Error('OAUTH_ORIGIN 与访问网址不同')
  const configured = ['github', 'google'].filter((id) =>
    oauth.providers.some((p: { id: string }) => p.id === id),
  )
  return { games: games.length, configured }
}
if (import.meta.main) {
  try {
    const base = (process.argv[2] || '').replace(/\/$/, '')
    const { games, configured } = await checkSite(base)
    console.log('站点可用，公开作品 ' + games + ' 款，抽检清单通过，共享账号关闭。')
    for (const id of ['github', 'google'])
      console.log(
        id,
        configured.includes(id) ? '入口已开启' : '未配置',
        base + '/api/oauth/' + id + '/callback',
      )
    console.log('以上仅检查入口。真实授权请在浏览器登录、退出、重新登录并核对账号。')
  } catch (e) {
    console.error(e instanceof Error ? e.message : '站点检查失败')
    process.exitCode = 1
  }
}

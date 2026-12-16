import type { IncomingMessage } from 'node:http'
import { catalog, db, hash, Problem, transaction } from './db.ts'
import { body, store } from './objects.ts'
import { validate } from './agent.ts'

// A reaction follows the work through new releases. Attribution follows the
// derivative's project through edits, while retaining its exact source version.
db.exec(`
  CREATE TABLE IF NOT EXISTS reactions(
    owner TEXT NOT NULL REFERENCES users, game TEXT NOT NULL REFERENCES games,
    kind TEXT NOT NULL CHECK (kind IN ('like','favorite')), time INTEGER NOT NULL,
    PRIMARY KEY(owner,game,kind));
  CREATE INDEX IF NOT EXISTS game_reactions ON reactions(game,kind);
  CREATE INDEX IF NOT EXISTS saved_games ON reactions(owner,kind,time);
  CREATE TABLE IF NOT EXISTS derivations(
    root TEXT PRIMARY KEY REFERENCES tasks, game TEXT NOT NULL REFERENCES games,
    version TEXT NOT NULL REFERENCES versions);
  CREATE INDEX IF NOT EXISTS source_games ON derivations(game);
`)

const visible = `WITH visible AS NOT MATERIALIZED (
  ${catalog} WHERE g.id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM holds WHERE game=g.id)
)`

// Use the current public title for attribution, never a withdrawn version's
// private metadata. Only published, visible derivatives count towards remixes.
const listing =
  visible +
  `
SELECT v.game,v.published,v.id,v.task,v.title,v.summary,v.mode,v.theme,v.digest,
  v.created,v.author,v.provider,v.plays,
  (SELECT count(*) FROM events WHERE version=v.id AND kind='win') wins,
  (SELECT count(*) FROM reactions WHERE game=v.game AND kind='like') likes,
  EXISTS (SELECT 1 FROM reactions WHERE game=v.game AND owner=$viewer AND kind='like') liked,
  saved.game IS NOT NULL favorite,
  (SELECT count(*) FROM derivations child
    JOIN revisions edits ON edits.root=child.root
    JOIN versions cv ON cv.task=edits.task
    JOIN games cg ON cg.version=cv.id
    WHERE child.game=v.game AND NOT EXISTS (SELECT 1 FROM holds WHERE game=cg.id)) remixes,
  original.game originGame,original.title originTitle,original.author originAuthor
FROM visible v
JOIN revisions r ON r.task=v.task
LEFT JOIN derivations source ON source.root=r.root
LEFT JOIN visible original ON original.game=source.game
LEFT JOIN reactions saved ON saved.owner=$viewer AND saved.kind='favorite' AND saved.game=v.game`

function publicGame(game: string, viewer = '') {
  const result = db.prepare(listing + ' WHERE v.game=$game').get({ viewer, game })
  if (!result) throw new Problem(404, '作品不存在或已下架')
  return result
}
function checkSource(game: string, version: string) {
  const current = db.prepare(visible + ' SELECT id FROM visible WHERE game=?').get(game)
  if (!current) throw new Problem(404, '找不到公开原作')
  if (current.id !== version) throw new Problem(409, '原作已更新，请重新打开改编页')
}

// Called inside enqueue's transaction. A stale source cannot leave an orphan task.
export function linkRemix(task: string, root: string, game: string, version: string) {
  if (!game && !version) return
  if (!game || !version || task !== root) throw new Problem(400, '改编需要指定公开版本并创建新作品')
  checkSource(game, version)
  db.prepare('INSERT INTO derivations(root,game,version) VALUES(?,?,?)').run(root, game, version)
}

async function remixDraft(game: string) {
  const source = publicGame(game)
  const version = String(source.id)
  const data = await store.get(version + '-manifest.json')
  checkSource(game, version)
  if (hash(data) !== source.digest) throw new Problem(409, '原作清单校验失败')
  const manifest = JSON.parse(data.toString())
  if (manifest.protocol !== 1 || manifest.version !== version)
    throw new Problem(409, '原作协议不匹配')

  // Only validated public mechanics enter the prompt. No original prompt,
  // uploaded file, generated code, free-form title or creator text is reused.
  const p = validate(manifest.rules)
  const scene: Record<string, string> = {
    moon: '月夜',
    forest: '森林',
    neon: '霓虹',
    sea: '海湾',
    desert: '沙漠',
    space: '太空',
  }
  const objects: Record<string, string> = { star: '星星', gem: '宝石', coin: '金币', heart: '爱心' }
  const actions: Record<string, string> = {
    jump: `跳过 ${p.goal} 个障碍`,
    catch: `接住 ${p.goal} 个${objects[p.object]}`,
    dodge: `避开障碍，坚持 ${p.goal} 秒`,
    tap: `点击 ${p.goal} 个${objects[p.object]}`,
  }
  const motion: Record<string, string> = { straight: '直线', wave: '波浪', zigzag: '折线' }
  return {
    title: ('新编 · ' + source.title).slice(0, 24).replace(/[\uD800-\uDBFF]$/, ''),
    prompt: `${scene[p.theme]}主题，${actions[p.mode]}，${p.lives} 条命。${motion[p.motion]}移动，速度 ${p.speed}，间隔 ${p.interval} 毫秒出现一个。`,
    origin: source.title,
    author: source.author,
    remix: game,
    remixVersion: version,
  }
}

async function react(req: IncomingMessage, game: string, owner: string) {
  if (!req.headers['content-type']?.startsWith('application/json'))
    throw new Problem(415, '需要 JSON')
  const raw = await body(req, 1024)
  let data
  try {
    data = JSON.parse(raw.toString())
  } catch {
    throw new Problem(400, '数据格式错误')
  }
  if (!['like', 'favorite'].includes(data?.kind) || typeof data.active !== 'boolean')
    throw new Problem(400, '请指定点赞或收藏及目标状态')
  const { kind, active } = data
  return transaction(() => {
    // Setting a state twice is harmless and does not reorder favorites.
    if (active) {
      if (!db.prepare(visible + ' SELECT 1 FROM visible WHERE game=?').get(game))
        throw new Problem(404, '作品不存在或已下架')
      db.prepare('INSERT INTO reactions VALUES(?,?,?,?) ON CONFLICT DO NOTHING').run(
        owner,
        game,
        kind,
        Date.now(),
      )
    } else
      db.prepare('DELETE FROM reactions WHERE owner=? AND game=? AND kind=?').run(owner, game, kind)
    const { likes, liked, favorite } = publicGame(game, owner)
    return { likes, liked, favorite }
  })
}

export async function community(
  req: IncomingMessage,
  path: string,
  owner: string | undefined,
  send: (data: unknown) => void,
  limit: (key: string, count: number) => void,
) {
  const get = req.method === 'GET'
  const route = path.match(/^\/api\/games\/([a-f0-9-]+)(?:\/(remix|reaction))?$/)
  if (get && path === '/api/games') {
    send(
      db
        .prepare(listing + " ORDER BY v.task LIKE 'seed-%',v.published DESC")
        .all({ viewer: owner || '' }),
    )
  } else if (get && path === '/api/favorites') {
    if (!owner) throw new Problem(401, '请先登录')
    send(
      db
        .prepare(
          listing + ' WHERE saved.game IS NOT NULL ORDER BY saved.time DESC,saved.rowid DESC',
        )
        .all({ viewer: owner }),
    )
  } else if (get && route && !route[2]) {
    send(publicGame(route[1], owner))
  } else if (get && route?.[2] === 'remix') {
    if (!owner) throw new Problem(401, '请先登录')
    limit('remix:' + owner, 60)
    send(await remixDraft(route[1]))
  } else if (req.method === 'POST' && route?.[2] === 'reaction') {
    if (!owner) throw new Problem(401, '请先登录')
    limit('reaction:' + owner, 90)
    send(await react(req, route[1], owner))
  } else return false
  return true
}

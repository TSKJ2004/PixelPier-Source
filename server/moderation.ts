import { db, Problem, transaction } from './db.ts'

export function moderator(owner?: string) {
  return (
    !!owner &&
    process.env.MODERATOR_ID?.trim() === owner &&
    !!db.prepare("SELECT 1 FROM users WHERE id=? AND email!='demo@pier.test'").get(owner)
  )
}
function reason(value: string) {
  const text = value.trim()
  if (!text || text.length > 160) throw new Problem(400, '请填写 1 至 160 字的原因')
  return text
}
type Field = (key: string) => string
export function reportGame(owner: string, game: string, field: Field) {
  return transaction(() => {
    const row = db
      .prepare(
        'SELECT version FROM games WHERE id=? AND NOT EXISTS(SELECT 1 FROM holds WHERE game=games.id)',
      )
      .get(game)
    if (!row) throw new Problem(404, '作品已不可用')
    if (field('version') !== row.version) throw new Problem(409, '游戏已更新，请重新打开后再举报')
    const changed = db
      .prepare('INSERT OR IGNORE INTO reports(game,version,owner,reason,time) VALUES(?,?,?,?,?)')
      .run(game, row.version, owner, reason(field('reason')), Date.now()).changes
    if (!changed) throw new Problem(409, '已收到你的举报，请等待处理')
    return { ok: true }
  })
}

export function reviewQueue(owner: string) {
  if (!moderator(owner)) throw new Problem(403, '需要审核权限')
  return {
    games: db
      .prepare(
        `SELECT g.id,g.version,v.title,u.name author,h.reason held,
      (SELECT count(*) FROM reports r WHERE r.game=g.id AND r.resolved IS NULL) pending
      FROM games g JOIN versions v ON g.version=v.id JOIN tasks t ON t.id=v.task
      JOIN users u ON u.id=t.owner LEFT JOIN holds h ON h.game=g.id
      ORDER BY pending DESC,h.time DESC,g.published DESC`,
      )
      .all(),
    pending: db
      .prepare(
        `SELECT seq,game,version,reason,time FROM reports WHERE resolved IS NULL ORDER BY seq DESC`,
      )
      .all(),
    log: db
      .prepare(
        `SELECT d.action,d.time,d.reason,u.name,v.title FROM decisions d
      JOIN users u ON d.actor=u.id JOIN versions v ON d.version=v.id ORDER BY seq DESC LIMIT 30`,
      )
      .all(),
  }
}
export function review(owner: string, game: string, field: Field) {
  if (!moderator(owner)) throw new Problem(403, '需要审核权限')
  const action = field('action'),
    text = reason(field('reason'))
  if (!['hold', 'restore', 'dismiss'].includes(action)) throw new Problem(400, '无效的审核操作')
  return transaction(() => {
    const current = db.prepare('SELECT version FROM games WHERE id=?').get(game)
    if (!current || current.version !== field('version'))
      throw new Problem(409, '作品版本已变化，请刷新再审核')
    const held = !!db.prepare('SELECT 1 FROM holds WHERE game=?').get(game)
    if ((action === 'restore') !== held) throw new Problem(409, '作品状态已变化，请刷新再审核')
    const now = Date.now()
    if (action === 'hold') db.prepare('INSERT INTO holds VALUES(?,?,?)').run(game, text, now)
    if (action === 'restore') db.prepare('DELETE FROM holds WHERE game=?').run(game)
    const { lastInsertRowid } = db
      .prepare('INSERT INTO decisions(game,version,actor,action,reason,time) VALUES(?,?,?,?,?,?)')
      .run(game, current.version, owner, action, text, now)
    // Leave reports filed after the moderator opened this view pending.
    const through = Number(field('through'))
    const resolved = db
      .prepare('UPDATE reports SET resolved=? WHERE game=? AND resolved IS NULL AND seq<=?')
      .run(lastInsertRowid, game, Number.isSafeInteger(through) ? through : 0)
    if (action === 'dismiss' && !resolved.changes) throw new Problem(409, '没有可处理的举报')
    return { ok: true }
  })
}

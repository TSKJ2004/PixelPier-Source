import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { randomUUID, createHash } from 'node:crypto'
import { join } from 'node:path'

export const id = randomUUID
export const hash = (data: string | Buffer) => createHash('sha256').update(data).digest('hex')
const folder = process.env.DATA_DIR || '.data'
mkdirSync(folder, { recursive: true })
export const db = new DatabaseSync(join(folder, 'pier.db'))
db.exec(`
PRAGMA busy_timeout=5000;
PRAGMA journal_mode=WAL;
PRAGMA foreign_keys=ON;
CREATE TABLE IF NOT EXISTS users(
 id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT UNIQUE, password TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sessions(
 token TEXT PRIMARY KEY, owner TEXT REFERENCES users, expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS assets(
 id TEXT PRIMARY KEY, owner TEXT REFERENCES users, digest TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS tasks(
 id TEXT PRIMARY KEY, owner TEXT REFERENCES users, prompt TEXT NOT NULL, title TEXT,
 asset TEXT REFERENCES assets, provider TEXT NOT NULL, created INTEGER NOT NULL,
 status TEXT DEFAULT 'pending', lease INTEGER DEFAULT 0, attempt INTEGER DEFAULT 0,
 error TEXT, finished INTEGER);
CREATE TABLE IF NOT EXISTS steps(
 seq INTEGER PRIMARY KEY, task TEXT REFERENCES tasks, stage TEXT, detail TEXT, time INTEGER);
CREATE INDEX IF NOT EXISTS task_steps ON steps(task,seq);
CREATE TABLE IF NOT EXISTS versions(
 id TEXT PRIMARY KEY, task TEXT UNIQUE REFERENCES tasks, title TEXT, summary TEXT, theme TEXT,
 mode TEXT, digest TEXT, created INTEGER);
CREATE TABLE IF NOT EXISTS games(
 id TEXT PRIMARY KEY, version TEXT UNIQUE REFERENCES versions, published INTEGER);
CREATE TABLE IF NOT EXISTS revisions(
 task TEXT PRIMARY KEY REFERENCES tasks, root TEXT NOT NULL REFERENCES tasks);
CREATE INDEX IF NOT EXISTS project_tasks ON revisions(root);
CREATE TABLE IF NOT EXISTS releases(
 seq INTEGER PRIMARY KEY, root TEXT NOT NULL REFERENCES tasks, game TEXT NOT NULL REFERENCES games,
 version TEXT NOT NULL REFERENCES versions, time INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS project_releases ON releases(root,seq);
CREATE INDEX IF NOT EXISTS version_releases ON releases(version,time);
CREATE TABLE IF NOT EXISTS checkpoints(
 task TEXT PRIMARY KEY REFERENCES tasks, signature TEXT NOT NULL, plan TEXT NOT NULL, waves TEXT);
CREATE TABLE IF NOT EXISTS retries(
 task TEXT PRIMARY KEY REFERENCES tasks, parent TEXT NOT NULL REFERENCES tasks);
CREATE INDEX IF NOT EXISTS retries_by_parent ON retries(parent);
CREATE TABLE IF NOT EXISTS briefs(
 task TEXT PRIMARY KEY REFERENCES tasks, transcript TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS holds(
 game TEXT PRIMARY KEY REFERENCES games, reason TEXT NOT NULL, time INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS reports(
 seq INTEGER PRIMARY KEY, game TEXT NOT NULL REFERENCES games, version TEXT NOT NULL REFERENCES versions,
 owner TEXT NOT NULL REFERENCES users, reason TEXT NOT NULL, time INTEGER NOT NULL, resolved INTEGER);
CREATE UNIQUE INDEX IF NOT EXISTS pending_reports ON reports(version,owner) WHERE resolved IS NULL;
CREATE TABLE IF NOT EXISTS decisions(
 seq INTEGER PRIMARY KEY, game TEXT NOT NULL REFERENCES games, version TEXT NOT NULL REFERENCES versions,
 actor TEXT NOT NULL REFERENCES users, action TEXT NOT NULL, reason TEXT NOT NULL, time INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS model_usage(
 seq INTEGER PRIMARY KEY, task TEXT NOT NULL REFERENCES tasks, stage TEXT, model TEXT, time INTEGER,
 duration INTEGER, input INTEGER, output INTEGER, total INTEGER, usd REAL);
CREATE INDEX IF NOT EXISTS task_usage ON model_usage(task);
CREATE INDEX IF NOT EXISTS owner_tasks ON tasks(owner,created);
CREATE TABLE IF NOT EXISTS uploads(
 asset TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES users, bytes INTEGER, time INTEGER);
CREATE INDEX IF NOT EXISTS owner_uploads ON uploads(owner,time);
CREATE TABLE IF NOT EXISTS events(
 seq INTEGER PRIMARY KEY, version TEXT REFERENCES versions, kind TEXT, time INTEGER);
CREATE TABLE IF NOT EXISTS load_metrics(
 event INTEGER PRIMARY KEY REFERENCES events, manifestMs INTEGER NOT NULL, bundleMs INTEGER NOT NULL,
 bootMs INTEGER NOT NULL, bytes INTEGER NOT NULL, reused INTEGER NOT NULL);
`)
export function transaction<T>(fn: () => T): T {
  db.exec('BEGIN IMMEDIATE')
  try {
    const value = fn()
    db.exec('COMMIT')
    return value
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}
// Older databases have one task per work. Backfill once per missing row, including existing publications.
transaction(() => {
  db.exec(`
    CREATE INDEX IF NOT EXISTS version_events ON events(version,kind);
    INSERT OR IGNORE INTO revisions(task,root) SELECT id,id FROM tasks;
    INSERT INTO releases(root,game,version,time)
      SELECT r.root,g.id,v.id,g.published FROM games g JOIN versions v ON v.id=g.version
      JOIN revisions r ON r.task=v.task
      WHERE NOT EXISTS (SELECT 1 FROM releases WHERE root=r.root);
  `)
})
export class Problem extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}
export interface Task {
  id: string
  owner: string
  title: string
  prompt: string
  asset: string | null
  provider: string
  status: string
  attempt: number
}
export function enqueue(
  owner: string,
  prompt: string,
  title: string,
  asset: string | null,
  provider: string,
  taskId: string = id(),
  source?: string,
  onCreate?: (taskId: string, root: string) => void,
) {
  if (asset && !db.prepare('SELECT 1 FROM assets WHERE id=? AND owner=?').get(asset, owner))
    throw new Problem(400, '素材不可用')
  return transaction(() => {
    let root = taskId
    if (source) {
      const original = db
        .prepare(
          'SELECT root FROM revisions JOIN tasks ON tasks.id=revisions.task WHERE task=? AND owner=?',
        )
        .get(source, owner)
      if (!original) throw new Problem(404, '找不到原作品')
      root = String(original.root)
    }
    db.prepare(
      'INSERT INTO tasks(id,owner,prompt,title,asset,provider,created) VALUES(?,?,?,?,?,?,?)',
    ).run(taskId, owner, prompt, title, asset, provider, Date.now())
    db.prepare('INSERT INTO revisions(task,root) VALUES(?,?)').run(taskId, root)
    onCreate?.(taskId, root)
    return taskId
  })
}
export function step(task: string, stage: string, detail: string) {
  db.prepare('INSERT INTO steps(task,stage,detail,time) VALUES(?,?,?,?)').run(
    task,
    stage,
    detail,
    Date.now(),
  )
  console.info(JSON.stringify({ task, stage, detail }))
}
export const catalog = `SELECT g.id game,g.published,v.*,u.name author,t.owner,t.provider,
 (SELECT count(*) FROM events e WHERE e.version=v.id AND kind='start') plays
 FROM versions v JOIN tasks t ON t.id=v.task JOIN users u ON u.id=t.owner
 LEFT JOIN games g ON g.version=v.id`
export function taskDetails(owner: string, task: string) {
  return transaction(() => {
    const row = db.prepare('SELECT * FROM tasks WHERE id=? AND owner=?').get(task, owner)
    if (!row) throw new Problem(404, '未找到该任务')
    return {
      ...row,
      parent: db.prepare('SELECT parent FROM retries WHERE task=?').get(task)?.parent,
      checkpoint: db
        .prepare(
          "SELECT CASE WHEN waves IS NULL THEN 'plan' ELSE 'level' END AS stage FROM checkpoints WHERE task=?",
        )
        .get(task)?.stage,
      transcript: JSON.parse(
        String(
          db.prepare('SELECT transcript FROM briefs WHERE task=?').get(task)?.transcript ?? '[]',
        ),
      ),
      usage: db
        .prepare(
          'SELECT stage,model,duration,input,output,total,usd FROM model_usage WHERE task=? ORDER BY seq',
        )
        .all(task),
      hold: db
        .prepare('SELECT reason FROM holds WHERE game=?')
        .get(currentRelease(task)?.game ?? '')?.reason,
      revisions: listRevisions(owner, task),
      release: String(currentRelease(task)?.seq ?? 0),
      steps: db.prepare('SELECT * FROM steps WHERE task=? ORDER BY seq').all(task),
      version: db.prepare(catalog + ' WHERE t.id=?').get(task),
    }
  })
}

export function currentRelease(task: string) {
  return db
    .prepare(
      `SELECT l.* FROM releases l JOIN revisions r ON r.root=l.root
    WHERE r.task=? ORDER BY l.seq DESC LIMIT 1`,
    )
    .get(task)
}
export function listRevisions(owner: string, task?: string) {
  return db
    .prepare(
      `SELECT t.*,
    r.root,v.id version,v.theme,v.title displayTitle,v.summary,g.published,
    EXISTS(SELECT 1 FROM holds h WHERE h.game=g.id) held,
    (SELECT max(time) FROM releases WHERE releases.version=v.id) lastPublished,
    (SELECT count(*) FROM events e WHERE e.version=v.id AND kind='start') plays,
    (SELECT count(*) FROM events e WHERE e.version=v.id AND kind='win') wins
    FROM tasks t JOIN revisions r ON r.task=t.id
    LEFT JOIN versions v ON v.task=t.id LEFT JOIN games g ON g.version=v.id
    WHERE t.owner=? AND (? IS NULL OR r.root=(SELECT root FROM revisions WHERE task=?))
    ORDER BY t.created DESC,t.rowid DESC`,
    )
    .all(owner, task || null, task || null)
}
export function publish(owner: string, task: string, expected = '') {
  return transaction(() => {
    const version = db.prepare(catalog + ' WHERE t.id=? AND t.owner=?').get(task, owner)
    if (!version) throw new Problem(404, '没有可发布的版本')
    const previous = currentRelease(task)
    if (previous && db.prepare('SELECT 1 FROM holds WHERE game=?').get(previous.game))
      throw new Problem(403, '作品已下架，恢复后才可以发布或回滚')
    if (version.game) return version
    // The sequence also detects A → B → A while the creator's preview is open.
    if ((previous || expected) && String(previous?.seq ?? 0) !== expected)
      throw new Problem(409, '线上版本已变化，请刷新预览后再发布')
    const root = db.prepare('SELECT root FROM revisions WHERE task=?').get(task)!.root
    const game = previous?.game ?? id()
    const now = Date.now()
    if (previous)
      db.prepare('UPDATE games SET version=?,published=? WHERE id=?').run(version.id, now, game)
    else db.prepare('INSERT INTO games VALUES(?,?,?)').run(game, version.id, now)
    db.prepare('INSERT INTO releases(root,game,version,time) VALUES(?,?,?,?)').run(
      root,
      game,
      version.id,
      now,
    )
    step(task, '发布', (previous ? '更新线上版本' : '已写入首页') + ' · ' + version.id)
    return db.prepare(catalog + ' WHERE v.id=?').get(version.id)
  })
}

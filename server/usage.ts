import { db, Problem, transaction } from './db.ts'
import type { Usage } from './model.ts'

function nonnegative(value?: number) {
  return value != null && Number.isSafeInteger(value) && value >= 0 ? value : null
}
function price(value?: string) {
  return value?.trim() &&
    Number.isFinite(Number(value)) &&
    Number(value) >= 0 &&
    Number(value) <= 1_000_000
    ? Number(value)
    : null
}
export function recordUsage(task: string, stage: string, usage: Usage) {
  const input = nonnegative(usage.input),
    output = nonnegative(usage.output)
  const complete = input !== null && output !== null
  const total = nonnegative(usage.total) ?? (complete ? input + output : null)
  const rateIn = price(process.env.MODEL_INPUT_USD_PER_M),
    rateOut = price(process.env.MODEL_OUTPUT_USD_PER_M)
  const usd =
    complete && rateIn !== null && rateOut !== null
      ? (input * rateIn + output * rateOut) / 1e6
      : null
  db.prepare(
    'INSERT INTO model_usage(task,stage,model,time,duration,input,output,total,usd) VALUES(?,?,?,?,?,?,?,?,?)',
  ).run(task, stage, usage.model, Date.now(), usage.duration, input, output, total, usd)
}

function positive(value: string | undefined, defaultValue: number) {
  const n = Number(value)
  return Number.isSafeInteger(n) && n > 0 ? n : defaultValue
}
const day = 86_400_000
export function limits(owner: string) {
  const since = Date.now() - day
  const row = db
    .prepare(
      `SELECT count(*) FILTER (WHERE status IN ('pending','running')) active,
    count(*) FILTER (WHERE provider='model' AND created>=?) models FROM tasks WHERE owner=?`,
    )
    .get(since, owner)!
  const bytes = db
    .prepare('SELECT coalesce(sum(bytes),0) n FROM uploads WHERE owner=? AND time>=?')
    .get(owner, since)!.n
  return {
    active: Number(row.active),
    maxActive: positive(process.env.MAX_ACTIVE_TASKS, 3),
    models: Number(row.models),
    maxModels: positive(process.env.MAX_MODEL_TASKS_24H, 20),
    bytes: Number(bytes),
    maxBytes: positive(process.env.MAX_UPLOAD_MB_24H, 32) * 1024 * 1024,
  }
}
// Called inside enqueue's write transaction. The new task is already counted.
export function checkQuota(owner: string, provider: string) {
  const q = limits(owner)
  if (q.active > q.maxActive) throw new Problem(429, '同时生成的作品过多，请等现有任务完成')
  if (provider === 'model' && q.models > q.maxModels)
    throw new Problem(429, '已达到过去 24 小时的模型任务上限')
}

// A crashed upload occupies its reservation for at most 24 hours.
export function reserveUpload(asset: string, owner: string, bytes: number) {
  transaction(() => {
    db.prepare('DELETE FROM uploads WHERE time<?').run(Date.now() - day)
    const q = limits(owner)
    if (q.bytes + bytes > q.maxBytes) throw new Problem(429, '已达到过去 24 小时的素材上传上限')
    db.prepare('INSERT INTO uploads VALUES(?,?,?,?)').run(asset, owner, bytes, Date.now())
  })
}
// Optional timings are client observations. Keep self-reports separate from billing.
export function saveEvent(version: string, kind: string, field: (key: string) => string) {
  const values = ['manifestMs', 'bundleMs', 'bootMs', 'bytes', 'reused'].map((k) => field(k))
  const measured = kind === 'loaded' && values.some(Boolean)
  if (
    measured &&
    values.some((v, i) => !/^\d{1,8}$/.test(v) || Number(v) > (i < 3 ? 60000 : 8 * 1024 * 1024))
  )
    throw new Problem(400, '加载统计字段无效')
  transaction(() => {
    const { lastInsertRowid } = db
      .prepare('INSERT INTO events(version,kind,time) VALUES(?,?,?)')
      .run(version, kind, Date.now())
    if (measured)
      db.prepare('INSERT INTO load_metrics VALUES(?,?,?,?,?,?)').run(
        lastInsertRowid,
        ...values.map(Number),
      )
  })
}
export function insights(owner: string) {
  const query = (sql: string) => db.prepare(sql).get(owner)
  return {
    quota: limits(owner),
    generation: query(`SELECT count(*) finished,round(avg(finished-created)) avgMs
      FROM tasks WHERE owner=? AND finished IS NOT NULL AND status IN ('succeeded','failed')`),
    performance:
      query(`SELECT count(*) AS samples,round(avg(m.manifestMs+m.bundleMs+m.bootMs)) AS avgMs,
      sum(m.bytes) AS bytes,sum(m.reused) AS reused FROM load_metrics m JOIN events e ON m.event=e.seq
      JOIN versions v ON v.id=e.version JOIN tasks t ON t.id=v.task WHERE t.owner=?`),
    loading: query(`SELECT count(*) attempts,count(*) FILTER (WHERE e.kind='loaded') loaded
      FROM events e JOIN versions v ON v.id=e.version JOIN tasks t ON v.task=t.id
      WHERE t.owner=? AND e.kind IN ('loaded','failed')`),
    usage:
      query(`SELECT count(*) calls,count(m.total) metered,sum(m.total) tokens,count(m.usd) priced,sum(m.usd) usd
      FROM model_usage m JOIN tasks t ON t.id=m.task WHERE t.owner=?`),
  }
}

import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { mkdtempSync } from 'node:fs'
process.env.DATA_DIR = mkdtempSync('.test-studio-')
const { db, enqueue } = await import('../server/db.ts')
const { localPlan } = await import('../server/agent.ts')
const { composeIdea } = await import('../server/ideas.ts')
const { trial, reviewLevel } = await import('../server/playability.ts')
const { recordUsage, reserveUpload, limits, insights, checkQuota } =
  await import('../server/usage.ts')

test('conversation keeps selected fields and respects later corrections', () => {
  const turns = [
    '太空收集 9 颗波浪宝石，4 条命',
    '换到海边，速度 3，间隔 950 毫秒',
    '目标改成 12 个，少一条命，再快一点',
  ]
  const brief = composeIdea(JSON.stringify(turns))
  assert.equal(brief.transcript.length, 3)
  assert.deepEqual(localPlan(brief.prompt), {
    ...localPlan('海边收集 12 颗宝石'),
    goal: 12,
    speed: 4,
    motion: 'wave',
    lives: 3,
    interval: 950,
  })
  assert.throws(() => composeIdea('[""]'))
  assert.throws(() => composeIdea(JSON.stringify(Array(11).fill('a'))))
})
test('simulation adjusts an idle dodge level, then clears at both frame rates', () => {
  const p = localPlan('太空闪避 1 秒，速度 1，1 条命')
  const waves = Array.from({ length: 4 }, () => ({ lane: 10, tempo: 85, drift: 0 }))
  const log: string[] = []
  reviewLevel(p, waves, (stage) => log.push(stage))
  assert.deepEqual(log, ['试玩检查', '关卡调整', '试玩检查'])
  assert.equal(trial(p, waves, 60, true).won, false)
  for (const fps of [30, 60] as const) assert.equal(trial(p, waves, fps).won, true)
})
test('quota failures roll back entire task; incomplete usage is never priced as zero', () => {
  const owner = 'quota'
  db.prepare('INSERT INTO users VALUES(?,?,?,?)').run(owner, owner, 'a@pier.test', '')
  Object.assign(process.env, {
    MAX_ACTIVE_TASKS: '1',
    MAX_UPLOAD_MB_24H: '1',
    MAX_MODEL_TASKS_24H: '1',
    MODEL_INPUT_USD_PER_M: '1',
    MODEL_OUTPUT_USD_PER_M: '2',
  })
  const start = () =>
    enqueue(owner, '收集', '', null, 'model', undefined, undefined, () =>
      checkQuota(owner, 'model'),
    )
  const id = start()
  assert.throws(start, /同时生成/)
  db.prepare("UPDATE tasks SET status='failed' WHERE id=?").run(id)
  assert.throws(start, /模型任务上限/)
  assert.equal(limits(owner).models, 1)
  reserveUpload('one', owner, 1048576)
  assert.throws(() => reserveUpload('two', owner, 1), /上传上限/)
  recordUsage(id, '规划', { model: 'test', duration: 5, input: 70, output: 15 })
  recordUsage(id, '关卡', { model: 'test', duration: 6, total: 60 })
  const { usage } = insights(owner)
  assert.equal(usage?.usd, 0.0001)
  assert.equal(usage?.tokens, 145)
  assert.equal(usage?.priced, 1)
})

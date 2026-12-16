import { localPlan } from './agent.ts'
import { Problem } from './db.ts'

const names: Record<string, string> = {
  moon: '月夜',
  forest: '森林',
  sea: '海边',
  desert: '沙漠',
  neon: '霓虹城市',
  space: '太空',
  jump: '跳过',
  catch: '接住',
  tap: '点击',
  dodge: '闪避',
  star: '星星',
  coin: '金币',
  heart: '爱心',
  gem: '宝石',
  straight: '直线',
  wave: '波浪',
  zigzag: '折线',
}
type Plan = ReturnType<typeof localPlan>
function describe(p: Plan) {
  const suffix = p.mode === 'dodge' ? '秒' : p.mode === 'jump' ? '个障碍' : '颗' + names[p.object]
  return (
    '在' +
    names[p.theme] +
    names[p.mode] +
    ' ' +
    p.goal +
    ' ' +
    suffix +
    '，' +
    p.lives +
    ' 条命，速度 ' +
    p.speed +
    '，间隔 ' +
    p.interval +
    ' 毫秒，' +
    names[p.motion] +
    '轨迹'
  )
}
function apply(p: Plan, turn: string) {
  const next = localPlan(turn)
  const updates: Partial<Plan> = {}
  if (
    /森林|草地|树|蘑菇|forest|霓虹|城市|赛博|neon|海边|海岸|海湾|海洋|大海|海底|鱼|水下|ocean|沙漠|夕阳|沙丘|desert|宇宙|星际|太空|space|月|夜空|屋顶|moon/i.test(
      turn,
    )
  )
    updates.theme = next.theme
  if (
    /跳|跑酷|跨|jump|run|点击|点按|tap|click|接住|接满|收集|接星|catch|躲|闪避|避开|坚持|dodge/i.test(
      turn,
    )
  )
    updates.mode = next.mode
  if (/宝石|水晶|钻|金币|钱|爱心|心形|星星|星辰/.test(turn)) updates.object = next.object
  if (/直线|笔直|波浪|摇摆|左右晃|折线|曲折/.test(turn)) updates.motion = next.motion
  const objective = turn.replace(
    /间隔\s*(?:为|是|[:：=])?\s*\d+(?:\.\d+)?\s*(?:毫秒|ms|秒|s)?/gi,
    '',
  )
  const goal = objective.match(/目标[^\d，。]{0,6}(\d+)/)
  if (goal) updates.goal = Number(goal[1])
  else if (
    /\d+\s*(?:颗|个|次(?!机会)|秒|枚|分|朵|只|stars?|coins?)|(?:接满|收集|跳过|坚持|接住|闪避|点击)\s*\d+/i.test(
      objective,
    )
  )
    updates.goal = Number(turn.match(/(?:闪避|点击)\s*(\d+)/)?.[1] ?? next.goal)
  if (/(?:多|加|增加)\s*[一1]\s*条命/.test(turn)) updates.lives = p.lives + 1
  else if (/(?:少|减|减少)\s*[一1]\s*条命/.test(turn)) updates.lives = p.lives - 1
  else if (/(?:生命|命数)[^\d，。]{0,4}\d+|\d+\s*(?:条命|点生命|次机会)/.test(turn))
    updates.lives = Number(turn.match(/(?:生命|命数)[^\d，。]{0,4}(\d+)/)?.[1] ?? next.lives)
  if (/快一?点|加快|提速|更快|再快/.test(turn)) updates.speed = p.speed + 1
  else if (/慢一?点|减速|放慢|更慢|再慢/.test(turn)) updates.speed = p.speed - 1
  else if (/速度|极快|困难|hard|慢|简单|slow|加速|快速|fast/i.test(turn))
    updates.speed = Number(turn.match(/速度[^\d，。]{0,4}(\d+)/)?.[1] ?? next.speed)
  if (/间隔\s*(?:为|是|[:：=])?\s*\d|密集|频繁|毫秒/.test(turn))
    updates.interval = Number(turn.match(/(\d+)\s*毫秒/)?.[1] ?? next.interval)
  Object.assign(p, updates)
  p.speed = Math.min(5, Math.max(1, p.speed))
  p.lives = Math.min(5, Math.max(1, p.lives))
  p.goal = Math.min(60, Math.max(1, p.goal))
  p.interval = Math.min(2000, Math.max(550, p.interval))
  return Object.keys(updates).length > 0
}

// Only the user's turns are accepted. Rebuild the brief on submission to avoid trusting client state.
export function composeIdea(raw: string) {
  let turns: unknown
  try {
    turns = JSON.parse(raw)
  } catch {
    throw new Problem(400, '创意记录格式无效')
  }
  if (
    !Array.isArray(turns) ||
    !turns.length ||
    turns.length > 10 ||
    !turns.every((t) => typeof t === 'string' && t.trim() && t.length <= 500) ||
    turns.join('').length > 1800
  )
    throw new Problem(400, '最多讨论 10 轮，每轮 1 至 500 字，合计不超过 1800 字。可以撤回后修改。')
  const plan = localPlan('')
  const transcript = turns.map((input) => {
    const recognized = apply(plan, input)
    const reply =
      (recognized ? '' : '没识别到新的规则，可以试试“目标改为 6 个”。当前方案为 ') + describe(plan)
    return { input, reply }
  })
  const prompt = describe(plan)
  return { prompt, transcript }
}

import { readFileSync } from 'node:fs'
import { Script } from 'node:vm'
import type { Plan, Wave } from './agent.ts'

type Point = { x: number; y: number }
type Item = Point & { age: number; origin: number; wave: Wave }
type State = Point & { items: Item[]; lives: number; points: number; running: boolean }
type Tick = (dt: number, direction?: number, click?: Point) => State

// Only run the checked-in engine. Validated rules are data, never part of this script.
// Use the game's input, collision and scoring paths without rendering or emitting play events.
const runtime = readFileSync(new URL('./runtime.js', import.meta.url), 'utf8')
const simulator = new Script(
  `
const canvasStub = { getContext: () => ({}) }
const document = { querySelector: () => canvasStub }
const window = {}, parent = { postMessage() {} }, performance = { now: () => 0 }
function requestAnimationFrame() {}
Math.random = () => ((seed = (1664525 * seed + 1013904223) >>> 0) / 4294967296)
${runtime}
act(-100, -100)
;((dt, direction, click) => {
  keys.clear()
  if (direction) keys.add(direction > 0 ? 'ArrowRight' : 'ArrowLeft')
  if (click) act(click.x, click.y)
  update(dt)
  return { x, y, items, lives, points, running }
})
`,
  { filename: 'runtime-trial.js' },
)

function dodgeDirection(state: State, plan: Plan, stride: number) {
  // Seek the nearest open lane, reserving space for lateral motion before impact.
  const approaching = state.items.filter((item) => {
    const fallSpeed = ((45 + 24 * plan.speed) * item.wave.tempo) / 100
    return item.y < 186 && item.y + fallSpeed * 0.5 >= 144
  })
  const sway = plan.motion === 'straight' ? 0 : plan.motion === 'wave' ? 24 : 38
  for (let distance = 0; distance < 480; distance += stride) {
    for (const dir of [-1, 1]) {
      const x = state.x + distance * dir
      if (x < 14 || x > 466) continue
      if (
        approaching.every(
          (item) => Math.abs(x - item.origin) >= 24 + sway + Math.abs(item.wave.drift),
        )
      )
        return distance ? dir : 0
    }
  }
  return 0
}

export function trial(plan: Plan, waves: Wave[], fps: 30 | 60, idle = false) {
  const tick: Tick = simulator.runInNewContext(
    { rules: { ...plan, waves }, seed: fps },
    { contextCodeGeneration: { strings: false, wasm: false }, timeout: 500 },
  )
  const dt = 1 / fps
  const stride = 310 * dt
  let state = tick(dt)
  const cursor = { x: 240, y: 108 }
  let cooldown = 0
  // At most 60 targets, one per 2 / 0.75 s at the slowest cadence, plus travel time.
  for (let frame = 1; state.running && frame < 180 * fps; frame++) {
    const target = state.items[0]
    let direction = 0
    let click: Point | undefined
    if (!idle && target) {
      if (plan.mode === 'catch') {
        const dx = target.x - state.x
        if (Math.abs(dx) > stride / 2) direction = Math.sign(dx)
      } else if (plan.mode === 'dodge') {
        direction = dodgeDirection(state, plan, stride)
      } else if (plan.mode === 'jump') {
        const speed = 125 + 35 * plan.speed
        if (
          state.y === 165 &&
          state.items.some((i) => i.x > state.x && i.x - state.x < speed * 0.34)
        )
          click = cursor
      } else if (target.age >= 0.15 && cooldown <= 0) {
        // The pointer has a finite travel speed and reaction delay, even for moving targets.
        const dx = target.x - cursor.x
        const dy = target.y - cursor.y
        const distance = Math.hypot(dx, dy)
        const rate = Math.min(1, (700 * dt) / distance)
        cursor.x += dx * rate
        cursor.y += dy * rate
        if (distance < 700 * dt + 12) {
          click = cursor
          cooldown = 0.15
        }
      }
    }
    state = tick(dt, direction, click)
    cooldown -= dt
  }
  const { points, lives, running } = state
  return { won: !running && lives > 0 && points >= plan.goal, points, lives }
}

function adjust(plan: Plan, waves: Wave[], missed: boolean) {
  if (plan.mode === 'jump') {
    plan.interval = Math.max(plan.interval, 1100)
    for (const wave of waves) wave.tempo = 100
    return '统一障碍节奏，出场间隔 ' + plan.interval + ' 毫秒'
  }
  if (plan.mode !== 'dodge' || missed) {
    for (const wave of waves) {
      wave.lane = 50 + Math.round((wave.lane - 50) / 4)
      wave.tempo = 100
      wave.drift = 0
    }
    if (plan.mode !== 'dodge') return '缩短目标之间的横向距离，统一出场节奏'
  }
  // Aim one hazard at the starting position at player height. For extremely short levels
  // prefer the local event's tempo and raise global speed only if tempo alone cannot work.
  const first = waves[0]
  const before = plan.speed
  const needed = 177 / (plan.goal - 0.05)
  while (plan.speed < 5 && (45 + 24 * plan.speed) * 1.35 < needed) plan.speed++
  const speed = 45 + 24 * plan.speed
  first.tempo = Math.max(first.tempo, Math.ceil((100 * needed) / speed))
  first.drift = 0
  const phase = Math.sin((4 * 17700) / (speed * first.tempo))
  const sway = plan.motion === 'straight' ? 0 : plan.motion === 'wave' ? phase : Math.asin(phase)
  first.lane = Math.round((240 - 24 * sway) / 4.8)
  return (
    (missed ? '收窄障碍分布并' : '') +
    '让首个障碍经过起点' +
    (before !== plan.speed ? '，速度由 ' + before + ' 调至 ' + plan.speed : '')
  )
}

export function reviewLevel(
  plan: Plan,
  waves: Wave[],
  log: (stage: string, detail: string) => void,
) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const runs = [trial(plan, waves, 30), trial(plan, waves, 60)]
    const missed = runs.some((r) => !r.won)
    const unchallenged = plan.mode === 'dodge' && trial(plan, waves, 60, true).lives === plan.lives
    const scores = runs.map((r) => r.points + '/' + plan.goal + '，余命 ' + r.lives).join(' · ')
    const reason = missed ? '模拟未通关' : unchallenged ? '静止全程无碰撞' : '模拟通过'
    log('试玩检查', reason + ' · 30 / 60 帧每秒 · ' + scores)
    if (!missed && !unchallenged) return
    if (attempt === 1) throw Error('关卡调整后复检未通过 · ' + reason)
    log('关卡调整', adjust(plan, waves, missed))
  }
}

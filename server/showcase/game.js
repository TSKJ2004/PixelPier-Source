const rules = {"theme":"moon","mode":"dodge","goal":12,"lives":3,"speed":3,"object":"heart","motion":"straight","interval":950,"title":"月夜屋顶守夜人","waves":[{"lane":10,"tempo":95,"drift":0},{"lane":90,"tempo":95,"drift":0},{"lane":19,"tempo":98,"drift":0},{"lane":82,"tempo":98,"drift":0},{"lane":27,"tempo":100,"drift":0},{"lane":74,"tempo":105,"drift":0},{"lane":34,"tempo":110,"drift":0},{"lane":67,"tempo":116,"drift":0},{"lane":41,"tempo":122,"drift":0},{"lane":59,"tempo":129,"drift":0}]};
// Bundle input: rules, the canvas and its already decoded resource images.
const canvas = document.querySelector('canvas')
const ctx = canvas.getContext('2d')
const bg = document.querySelector('#bg')
const sprite = document.querySelector('#sprite')
const { mode, goal, speed, motion, interval } = rules
const jump = mode === 'jump'
const tap = mode === 'tap'
const dodge = mode === 'dodge'
const keys = new Set()
const post = (kind) => parent.postMessage({ kind }, '*')
let x, y, velocity, lives, points, elapsed, next, items, running, last, flash, pointer
let ended = false
let sequence = 0
function reset() {
  x = jump ? 84 : 240
  y = 165
  velocity = points = elapsed = flash = 0
  lives = rules.lives
  items = []
  sequence = 0
  next = 0
  pointer = null
  running = false
  keys.clear()
}
function box(x, y, w, h, color) {
  ctx.fillStyle = color
  ctx.fillRect(Math.round(x), Math.round(y), w, h)
}
function player() {
  if (tap || (flash > 0 && Math.floor(flash * 12) % 2)) return
  if (sprite && (jump || dodge)) {
    ctx.drawImage(sprite, x - 13, y - 13, 26, 26)
    return
  }
  const ink = '#191330'
  box(x - 11, y - 10, 22, 16, ink)
  box(x - 10, y - 14, 5, 6, ink)
  box(x + 5, y - 14, 5, 6, ink)
  box(x - 8, y - 6, 16, 5, '#705582')
  for (const dx of [-4, 4]) box(x + dx, y - 5, 2, 3, '#fff884')
  box(x - 7, y + 4, 14, 7, ink)
  box(x - 9, y + 3, 18, 3, '#ff3a59')
  box(x - 19, y + 2 + Math.round(Math.sin(elapsed * 14) * 2), 12, 3, '#ff3a59')
  box(x - 7, y + 10, 5, 4, ink)
  box(x + 3, y + 10, 5, 4, ink)
}
function drawItem(item) {
  const { x, y } = item
  if (jump || dodge) {
    box(x - 9, y - 9, 18, 18, '#50132b')
    box(x - 7, y - 7, 14, 14, '#ff395e')
    box(x - 4, y - 4, 3, 5, 'white')
    box(x + 2, y - 4, 3, 5, 'white')
  } else if (sprite) ctx.drawImage(sprite, x - 12, y - 12, 24, 24)
  else {
    ctx.font = 'bold 24px sans-serif'
    ctx.textAlign = 'center'
    ctx.fillStyle = { star: '#ffe672', coin: '#ffc03c', heart: '#ff5b82', gem: '#4dffef' }[rules.object]
    ctx.lineWidth = 3
    ctx.strokeStyle = '#382556'
    const symbol = { star: '★', heart: '♥', gem: '◆', coin: '●' }[rules.object]
    ctx.strokeText(symbol, x, y + 8)
    ctx.fillText(symbol, x, y + 8)
  }
}
function damage() {
  lives--
  flash = 0.35
}
function update(dt) {
  elapsed += dt
  flash -= dt
  if (jump) {
    velocity += 950 * dt
    y = Math.min(165, y + velocity * dt)
    if (y === 165) velocity = 0
  } else {
    const dir =
      Number(keys.has('ArrowRight') || keys.has('d')) - Number(keys.has('ArrowLeft') || keys.has('a'))
    if (dir) x += dir * 310 * dt
    else if (pointer !== null) x += Math.sign(pointer - x) * Math.min(Math.abs(pointer - x), 360 * dt)
    x = Math.min(466, Math.max(14, x))
  }
  if (elapsed >= next) {
    const wave = rules.waves[sequence++ % rules.waves.length]
    const origin = wave.lane * 4.8
    items.push({
      wave,
      x: jump ? 495 : origin,
      origin,
      y: jump ? 169 : tap ? 42 + Math.random() * 148 : -12,
      age: 0,
    })
    next = elapsed + Math.max(jump ? 0.9 : 0.55, ((interval / 1000) * 100) / wave.tempo)
  }
  for (const item of items) {
    item.age += dt
    const factor = item.wave.tempo / 100
    if (jump) item.x -= (125 + speed * 35) * dt
    else if (!tap) item.y += (45 + speed * 24) * dt * factor
    if (!jump && motion !== 'straight') {
      const phase = item.age * 4
      const delta = motion === 'wave' ? Math.sin(phase) : Math.asin(Math.sin(phase))
      item.x = Math.max(
        12,
        Math.min(468, item.origin + delta * 24 + item.wave.drift * Math.sin(item.age * 2)),
      )
    }
    if (tap) {
      if (item.age > (3.3 - speed * 0.34) / factor) {
        damage()
        item.done = true
      }
    } else if (Math.abs(item.x - x) < 19 && Math.abs(item.y - y) < 21) {
      if (jump || dodge) damage()
      else points++
      item.done = true
    } else if (jump && item.x < x - 20) {
      points++
      item.done = true
    } else if (item.y > 226) {
      if (!dodge) damage()
      item.done = true
    }
  }
  items = items.filter((item) => !item.done)
  if (dodge) points = Math.floor(elapsed)
  if (lives <= 0 || points >= goal) {
    running = false
    ended = true
    post(lives <= 0 ? 'lose' : 'win')
  }
}
function text(label, y, size, color = 'white') {
  ctx.textAlign = 'center'
  ctx.font = 'bold ' + size + 'px sans-serif'
  ctx.fillStyle = color
  ctx.fillText(label, 240, y)
}
function frame(now) {
  const dt = Math.min(0.04, (now - last) / 1000)
  last = now
  if (running) update(dt)
  ctx.drawImage(bg, 0, 0, 480, 216)
  if (jump) box(0, 179, 480, 3, '#ffd7c4')
  player()
  items.forEach(drawItem)
  box(8, 7, 103, 21, '#0b092bcc')
  ctx.font = 'bold 12px monospace'
  ctx.textAlign = 'left'
  ctx.fillStyle = '#fff'
  ctx.fillText(points + '/' + goal + (dodge ? 's' : ''), 15, 22)
  ctx.fillStyle = '#ff7999'
  ctx.fillText('♥'.repeat(Math.max(0, lives)), 64, 22)
  if (!running) {
    box(0, 0, 480, 216, '#0c072a80')
    text(ended ? (lives <= 0 ? '再试一次' : '挑战成功') : '点击开始', 101, 21)
    text(
      ended
        ? '点击重新开始'
        : jump
          ? '轻触画面或按空格跳跃'
          : tap
            ? '点击目标，别让它消失'
            : '移动鼠标、滑动或使用方向键',
      129,
      11,
      '#ffe4b8',
    )
  }
  requestAnimationFrame(frame)
}
function act(px, py) {
  if (!running) {
    if (ended) reset()
    ended = false
    running = true
    post('start')
    return
  }
  if (jump && y === 165) velocity = -333
  if (tap) {
    const hit = items.find((i) => Math.hypot(i.x - px, i.y - py) < 22)
    if (hit) {
      items.splice(items.indexOf(hit), 1)
      points++
    }
  }
}
canvas.onpointermove = (e) => {
  pointer = (e.offsetX * 480) / canvas.clientWidth
}
canvas.onpointerdown = (e) => {
  window.focus()
  canvas.onpointermove(e)
  act(pointer, (e.offsetY * 216) / canvas.clientHeight)
}
window.onkeydown = (e) => {
  if (e.key === ' ' || e.key.startsWith('Arrow')) e.preventDefault()
  if (e.key === ' ' && !e.repeat) act(-100, -100)
  keys.add(e.key)
  pointer = null
}
window.onkeyup = (e) => keys.delete(e.key)
window.onblur = () => keys.clear()
ctx.imageSmoothingEnabled = false
reset()
last = performance.now()
requestAnimationFrame(frame)
post('loaded')

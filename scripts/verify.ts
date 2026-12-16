import { chromium } from 'playwright'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { setTimeout as wait } from 'node:timers/promises'
import { mkdirSync, mkdtempSync, writeFileSync, readdirSync, copyFileSync } from 'node:fs'
import { strict as assert } from 'node:assert'
import { DatabaseSync } from 'node:sqlite'
import ffmpeg from '@ffmpeg-installer/ffmpeg'
import { PNG } from 'pngjs'

const dir = mkdtempSync('.test-ui-')
const out = dir + '/evidence/'
mkdirSync(out, { recursive: true })
const url = 'http://127.0.0.1:14680/'
const env = {
  ...process.env,
  DATA_DIR: dir,
  OBJECT_DIR: dir + '/objects',
  PROVIDER: 'local',
  PORT: '14680',
  API_URL: 'http://127.0.0.1:14681',
  STORE_URL: 'http://127.0.0.1:14682',
  ROLE: 'all',
  MODEL_API_KEY: '',
}
const server = spawn(process.execPath, ['server/start.ts'], {
  env,
  stdio: ['ignore', 'pipe', 'inherit'],
})
let log = ''
server.stdout.on('data', (chunk) => (log += chunk.toString()))
const record = process.argv.includes('--record')
let browser, video
try {
  for (let i = 0; i < 80 && !log.includes('PixelPier http'); i++) await wait(100)
  assert.match(log, /PixelPier http/)
  browser = await chromium.launch({
    headless: true,
    args: [
      '--disable-gpu',
      '--disable-features=CalculateNativeWinOcclusion',
      '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding',
      '--disable-background-timer-throttling',
    ],
    channel: process.env.BROWSER_CHANNEL || 'msedge',
  })
  const page = await browser.newPage({ viewport: { width: 1360, height: 840 } })
  const errors: string[] = []
  page.on('pageerror', (error) => {
    errors.push(error.message)
    console.error(error.message)
  })
  page.on('console', (m) => {
    if (m.type() === 'error') console.log(m.text().slice(0, 180))
  })
  page.setDefaultTimeout(8000)
  const shot = async (name: string) => page.screenshot({ path: out + name + '.png' })
  const click = async (selector: string) => page.locator(selector).first().click()
  const pause = async (ms = 1400) => {
    if (record) await wait(ms)
  }
  const keys: string[] = []
  page.on('response', (r) => {
    const key = r.headers()['x-object-key']
    if (key) keys.push(key)
  })
  await page.goto(url)
  await page.waitForSelector('.card')
  assert.equal(await page.locator('.card').count(), 7)
  await page
    .locator('.card')
    .filter({ hasText: '月下守夜人' })
    .getByText('闪避 · AI 生成')
    .waitFor()
  await shot('home')
  if (record) {
    video = spawn(
      ffmpeg.path,
      [
        '-loglevel',
        'error',
        '-y',
        '-f',
        'image2pipe',
        '-r',
        '10',
        '-i',
        '-',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-preset',
        'veryfast',
        '-movflags',
        '+faststart',
        out + 'demo.mp4',
      ],
      { stdio: ['pipe', 'ignore', 'inherit'] },
    )
    const writer = video
    const start = Date.now()
    void (async () => {
      let count = 0
      while (video) {
        const frame = await page.screenshot({ type: 'jpeg', quality: 90 })
        if (!video) break
        do {
          writer.stdin.write(frame)
          count++
        } while (count * 100 < Date.now() - start)
        await wait(Math.max(5, start + count * 100 - Date.now()))
      }
    })().catch((e) => {
      if (video) errors.push(e.message)
    })
  }
  await pause()
  await click('.auth')
  await pause()
  await click('#demo')
  await page.locator('nav .auth').filter({ hasText: '星野' }).waitFor()
  await pause()
  await click('a[href="#create"]')
  await page.fill('[name=title]', '流星信使')
  await page.fill('textarea', '在太空中躲避 3 秒，使用我的像素飞船，有 8 条命')
  const sprite = new PNG({ width: 24, height: 24 })
  for (let y = 2; y < 22; y++)
    for (let x = 0; x < 24; x++) {
      if (Math.abs(x - 12) <= y / 2)
        sprite.data.writeUInt32BE(
          y > 18 ? 0xff6934ff : Math.abs(x - 12) < 2 ? 0x42deffff : 0xffebcaff,
          (y * 24 + x) * 4,
        )
    }
  await page.setInputFiles('input[type=file]', {
    name: 'rocket.png',
    mimeType: 'image/png',
    buffer: PNG.sync.write(sprite),
  })
  await shot('create')
  await pause(2500)
  await click('#idea .primary')
  await page.waitForSelector('#publish:enabled')
  const task = page.url().split('/').pop()!
  await shot('preview')
  await pause()
  await click('#runtime summary')
  await page
    .locator('#runtime')
    .evaluate((el) => window.scrollTo(0, el.getBoundingClientRect().top + scrollY - 95))
  await shot('runtime-first')
  await pause(2400)
  await click('#runtime summary')
  await page
    .locator('.steps')
    .evaluate((el) => window.scrollTo(0, el.getBoundingClientRect().top + scrollY - 95))
  assert.equal(await page.locator('.flow-done').count(), 4)
  await shot('workflow')
  await pause(2100)
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight))
  await pause(3000)
  await shot('steps')
  await page.reload()
  await page.waitForSelector('#publish:enabled')
  await pause()
  await click('#publish')
  await page.locator('.card').first().getByText('流星信使').waitFor()
  await pause(2300)
  await shot('published')
  await click('.card')
  await page.waitForSelector('.screen iframe')
  await page.waitForSelector('.loader', { state: 'detached' })
  const game = page.url().split('/').pop()!
  const readLive = async () => (await page.request.get(url + 'api/games/' + game)).json()
  const version = (await readLive()).id
  assert.ok(keys.includes(version + '-sprite.png'))
  await pause()
  await page.bringToFront()
  const canvas = page.frameLocator('iframe').locator('canvas')
  await canvas.focus()
  const db = new DatabaseSync(dir + '/pier.db', { readOnly: true })
  const events = () =>
    db
      .prepare('SELECT kind FROM events WHERE version=? ORDER BY seq')
      .all(version)
      .map((e) => e.kind)
  for (let attempt = 0; attempt < 3 && !events().includes('start'); attempt++) {
    if (attempt === 0) await canvas.click({ delay: 80 })
    else {
      await canvas.focus()
      await canvas.press('Space', { delay: 80 })
    }
    for (let i = 0; i < 12 && !events().includes('start'); i++) await wait(100)
  }
  assert.ok(events().includes('start'), 'No game start event')
  await page.keyboard.down('ArrowRight')
  await wait(480)
  await page.keyboard.up('ArrowRight')
  await shot('play')
  for (let i = 0; i < 140 && !events().includes('win'); i++) await wait(100)
  assert.ok(events().includes('win'), JSON.stringify(events()))
  await shot('win')
  await pause()
  await click('#runtime summary')
  await page
    .locator('#runtime')
    .evaluate((el) => window.scrollTo(0, el.getBoundingClientRect().top + scrollY - 95))
  await shot('runtime')
  await pause(3300)
  const loads = db
    .prepare(
      'SELECT m.* FROM load_metrics m JOIN events e ON e.seq=m.event WHERE e.version=? ORDER BY m.event',
    )
    .all(version)
  assert.ok(loads.some((row) => Number(row.bytes) > 0 && row.reused === 0))
  assert.ok(
    loads.some((row) => Number(row.reused) > 0 && row.bytes === 0),
    JSON.stringify(loads),
  )
  const row = db
    .prepare(
      `SELECT t.id task,t.status,t.provider,t.asset,v.title,v.id version,g.id game,g.published
    FROM tasks t JOIN versions v ON t.id=v.task JOIN games g ON v.id=g.version WHERE t.id=?`,
    )
    .get(task)
  assert.equal(row?.version, version)
  const steps = db.prepare('SELECT stage,detail FROM steps WHERE task=?').all(task)
  assert.ok(steps.some((s) => s.stage === '修复'))
  await click('a[href="#mine"]')
  await page.waitForSelector('.metrics')
  await pause(3300)
  await shot('library')
  await click('.row')
  await page.waitForSelector('.edit')
  await click('.edit')
  await page.waitForSelector('#idea')
  assert.equal(await page.inputValue('[name=title]'), '流星信使')
  await page.getByText(/已沿用原图/).waitFor()
  await page.fill('[name=title]', '流星信使 · 进阶')
  await page.fill('textarea', '霓虹城市中快速闪避 12 秒，3 条命')
  await pause(2000)
  await click('#idea .primary')
  await page.waitForSelector('#publish:enabled')
  const secondTask = page.url().split('/').pop()!
  assert.notEqual(secondTask, task)
  assert.equal((await readLive()).id, version)
  const second = db
    .prepare('SELECT v.id,t.asset FROM versions v JOIN tasks t ON t.id=v.task WHERE t.id=?')
    .get(secondTask)!
  assert.equal(second.asset, row!.asset)
  assert.ok(keys.includes(second.id + '-sprite.png'))
  await page.locator('.history').scrollIntoViewIfNeeded()
  await shot('versions')
  await pause(2500)
  page.once('dialog', (dialog) => dialog.accept())
  await click('#publish')
  await page.locator('.card').first().getByText('流星信使 · 进阶', { exact: true }).waitFor()
  assert.equal((await readLive()).id, second.id)
  assert.equal(await page.locator('.card').count(), 8)
  await pause()
  await click('a[href="#mine"]')
  await click('.row')
  await click('.revision[href="#task/' + task + '"]')
  await page.getByRole('button', { name: '回滚到此版' }).waitFor()
  await page.waitForSelector('#publish:enabled')
  await pause(2200)
  page.once('dialog', (dialog) => dialog.accept())
  await click('#publish')
  await page.locator('.card').first().getByText('流星信使', { exact: true }).waitFor()
  assert.equal((await readLive()).id, version)
  assert.equal(await page.locator('.card').count(), 8)
  const releases = db
    .prepare('SELECT seq,game,version FROM releases WHERE game=? ORDER BY seq')
    .all(game)
  assert.deepEqual(
    releases.map((r) => r.version),
    [version, second.id, version],
  )
  await pause()
  const evidence = {
    row,
    steps,
    releases,
    loads,
    events: events(),
    objects: Array.from(new Set(keys.filter((k) => k.startsWith(version)))),
  }
  db.close()
  console.log(JSON.stringify(evidence))
  writeFileSync(out + 'trace.json', JSON.stringify(evidence, null, 2))
  async function evidencePage(title: string, body: string, name: string) {
    await page.setContent(
      '<style>body{padding:54px 64px;background:#121222;color:#f7f6ff;font:22px Microsoft YaHei}h1{color:#c0aafa}pre{font:18px/1.56 Consolas,monospace;white-space:pre-wrap;overflow-wrap:anywhere}</style><h1></h1><pre></pre>',
    )
    await page.locator('h1').evaluate((el, t) => (el.textContent = t), title)
    await page.locator('pre').evaluate((el, t) => (el.textContent = t), body)
    await shot(name)
    await pause(4100)
  }
  await evidencePage(
    'SQLite · 本次生成、版本与发布记录',
    'tasks → versions → games\n\n' +
      JSON.stringify(row, null, 2) +
      '\n\nevents   ' +
      eventsText(evidence.events),
    'database',
  )
  function eventsText(values: unknown[]) {
    return values.join(' → ')
  }
  await evidencePage(
    'SQLite · 同一作品的发布、更新与回滚',
    JSON.stringify(releases, null, 2),
    'releases',
  )
  await evidencePage(
    '服务日志 · Web 和 API',
    log
      .split('\n')
      .filter((l) => l.match(/^(web |GET |POST )/) && l.includes('/api/'))
      .slice(-16)
      .join('\n'),
    'services',
  )
  await evidencePage(
    '对象请求 · X-Object-Key',
    Array.from(new Set(evidence.objects)).join('\n') +
      '\n\n' +
      steps.map((s) => s.stage + '   ' + s.detail).join('\n'),
    'objects',
  )
  if (video) {
    const proc = video
    video = null
    proc.stdin.end()
    assert.equal((await once(proc, 'close'))[0], 0)
  }
  await page.goto(url + '#play/' + version)
  await page.reload()
  await page.waitForSelector('iframe')
  await page.route('**/game.js', (route) => route.abort(), { times: 1 })
  await click('#restart')
  await page.getByText(/游戏加载失败/).waitFor()
  await shot('failure')
  await click('.loader button')
  await page.waitForSelector('iframe')
  await page.waitForSelector('.loader', { state: 'detached' })
  const visitor = await browser.newPage({ viewport: { width: 390, height: 844 } })
  await visitor.goto(url)
  await visitor.waitForSelector('.card')
  assert.equal(await visitor.locator('.card').count(), 8)
  assert.ok(await visitor.evaluate(() => document.body.scrollWidth <= innerWidth))
  await visitor.screenshot({ path: out + 'mobile.png' })
  const links = await visitor.locator('.card').evaluateAll((nodes) => nodes.map((n) => n.href))
  for (const link of links) {
    await visitor.goto(link)
    await visitor.waitForSelector('iframe')
    await visitor.waitForSelector('.loader', { state: 'detached', timeout: 5000 })
    await visitor.frameLocator('iframe').locator('canvas').click()
    await visitor.locator('.muted').click()
    await visitor.waitForSelector('.card')
  }
  assert.deepEqual(errors, [])
  console.log(
    'PASS login/create/reload/publish/play/win/edit/release/rollback/retry and 8 mobile launches',
  )
} finally {
  video?.kill()
  await browser?.close()
  server.kill()
  writeFileSync(out + 'services.log', log)
}
if (record) {
  mkdirSync('docs/evidence', {recursive:true})
  for (const name of readdirSync(out)) copyFileSync(out + name, 'docs/evidence/' + name)
}

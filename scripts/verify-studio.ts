import { chromium } from 'playwright'
import { randomUUID, scryptSync } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { strict as assert } from 'node:assert'
import { spawn } from 'node:child_process'
import { setTimeout as wait } from 'node:timers/promises'
const dir = mkdtempSync('.test-studio-ui-')
const output = process.argv.includes('--record') ? 'docs/evidence/' : dir + '/'
const url = 'http://127.0.0.1:15580/'
process.env.DATA_DIR = dir
const { db } = await import('../server/db.ts')
const owner = randomUUID(),
  password = randomUUID(),
  salt = randomUUID()
db.prepare('INSERT INTO users VALUES(?,?,?,?)').run(
  owner,
  '值班审核员',
  'review@pier.test',
  salt + ':' + scryptSync(password, salt, 64).toString('hex'),
)
db.close()
const server = spawn(process.execPath, ['server/start.ts'], {
  env: {
    ...process.env,
    PROVIDER: 'local',
    ROLE: 'all',
    BIND: '127.0.0.1',
    MODEL_API_KEY: '',
    GITHUB_CLIENT_SECRET: '',
    GOOGLE_CLIENT_SECRET: '',
    MODERATOR_ID: owner,
    OBJECT_DIR: dir + '/objects',
    PORT: '15580',
    API_URL: 'http://127.0.0.1:15581',
    STORE_URL: 'http://127.0.0.1:15582',
  },
  stdio: ['ignore', 'pipe', 'inherit'],
})
let log = ''
server.stdout.on('data', (c) => (log += c))
let browser
try {
  for (let i = 0; i < 100 && !log.includes('PixelPier http'); i++) await wait(100)
  assert.ok(log.includes('PixelPier http'))
  browser = await chromium.launch({
    channel: process.env.BROWSER_CHANNEL || 'msedge',
    headless: true,
  })
  const p = await browser.newPage({ viewport: { width: 1360, height: 920 } })
  const errors: string[] = []
  p.on('pageerror', (e) => errors.push(e.message))
  p.setDefaultTimeout(15000)
  const shot = async (name: string) => {
    await p.evaluate(() => Promise.all([...document.images].map((i) => i.decode())))
    assert.ok(
      await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      name + ' overflow',
    )
    await p.screenshot({ path: output + name + '.png' })
  }
  await p.goto(url)
  await p.click('.auth')
  await p.click('#demo')
  await p.locator('nav .auth').filter({ hasText: '星野' }).waitFor()
  const first = p.locator('.community-card').first()
  await first.locator('[data-reaction=like]').click()
  await first.locator('[data-reaction=like][aria-pressed=true]').waitFor()
  await first.locator('[data-reaction=favorite]').click()
  await first.locator('[data-reaction=favorite][aria-pressed=true]').waitFor()
  await shot('community')
  await first.locator('.more-link').click()
  await p.waitForSelector('.game-overview')
  await shot('detail')
  await p.click('.more-link')
  await p.waitForSelector('[data-favorites] .card')
  assert.equal(await p.locator('.card').count(), 1)
  await p.click('.more-link')
  await p.click('.remix-action')
  await p.waitForSelector('#idea .source')
  await p.fill('[name=title]', '星港拾光')
  await p.fill('[name=prompt]', '在太空接住 8 颗星星，3 条命')
  await p.click('#discuss')
  await p.waitForSelector('.answer')
  await p.fill('[name=prompt]', '换到海边，改成 6 颗波浪宝石，再快一点')
  await p.click('#discuss')
  await p.locator('.answer').nth(1).waitFor()
  assert.match(await p.locator('.answer').last().innerText(), /海边.*6.*波浪|海边.*6.*宝石/)
  await p.click('#undo')
  assert.match(await p.inputValue('textarea'), /海边/)
  await p.click('#discuss')
  await p.locator('.answer').nth(1).waitFor()
  await shot('conversation')
  const jpeg = await p.locator('.ideas img').first().screenshot({ type: 'jpeg' })
  await p.setInputFiles('input[type=file]', {
    name: '星光.jpg',
    mimeType: 'image/jpeg',
    buffer: jpeg,
  })
  await p.click('#idea .primary')
  await p.waitForSelector('#publish:enabled')
  const task = await (await p.request.get(url + 'api/tasks/' + p.url().split('/').pop())).json()
  assert.equal(task.transcript.length, 2)
  assert.ok(task.asset)
  assert.ok(task.steps.some((s) => s.stage === '试玩检查'))
  await p.click('#publish')
  await p.locator('.card').first().getByText('星港拾光').waitFor()
  await p.locator('.card').first().click()
  await p.waitForSelector('.remix-credit')
  await p.waitForSelector('.screen iframe')
  const gameLink = p.url()
  await p.locator('#runtime .trace-info').waitFor({ state: 'attached' })
  assert.equal(await p.locator('#runtime li span').filter({ hasText: '已复用' }).count(), 4)
  await p.click('#report')
  await p.fill('#decision textarea', '测试举报，检查素材授权')
  await p.click('#decision button')
  await p.waitForSelector('dialog', { state: 'hidden' })
  await p.click('.auth')
  await p.click('#logout')
  await p.getByRole('button', { name: '登录', exact: true }).click()
  await p.fill('#login [name=email]', 'review@pier.test')
  await p.fill('#login [name=password]', password)
  await p.click('#login .primary')
  await p.locator('.auth').filter({ hasText: '值班审核员' }).waitFor()
  await p.click('a[href="#mine"]')
  await p.click('a[href="#review"]')
  await p.waitForSelector('[data-action=dismiss]')
  await shot('review')
  for (const action of ['hold', 'restore']) {
    await p
      .locator('[data-action=' + action + ']')
      .first()
      .click()
    await p.fill('#decision textarea', '审核流程测试')
    await p.click('#decision button')
    await p.waitForSelector('dialog', { state: 'hidden' })
    const res = await p.request.get(url + 'api/games/' + gameLink.split('/').pop())
    assert.equal(res.status(), action === 'hold' ? 404 : 200)
  }
  await p.waitForSelector('#toast', { state: 'hidden' })
  await p.setViewportSize({ width: 390, height: 844 })
  await p.goto(url + '#home')
  await p.waitForSelector('.card')
  await shot('community-mobile')
  await p.locator('.more-link').first().click()
  await p.waitForSelector('.game-overview')
  await shot('detail-mobile')
  await p.click('.remix-action')
  await p.waitForSelector('#idea')
  await shot('remix-mobile')
  assert.deepEqual(errors, [])
  console.log(
    'PASS like, favorite, details, remix, two turns, undo, JPEG, publish, attribution, report, hold, restore and mobile',
  )
} finally {
  await browser?.close()
  server.kill()
}

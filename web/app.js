import { mount } from './player.js'

const $ = (s) => document.querySelector(s)
const main = $('main'),
  dialog = $('dialog')
const paths = {
  home: 'M3 12a9 9 0 1 0 18 0 9 9 0 1 0-18 0M15.8 8.2l-2.3 5.3-5.3 2.3 2.3-5.3z',
  create: 'M12 3l2.2 6.8L21 12l-6.8 2.2L12 21l-2.2-6.8L3 12l6.8-2.2zM20 2v4m-2-2h4',
  mine: 'M4 4v16m5-16v16m5-15 6 14',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0m-2 5 6 6',
  user: 'M16 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0M4 21v-2a8 5 0 0 1 16 0v2',
  arrow: 'M9 5l7 7-7 7',
  back: 'M15 5l-7 7 7 7',
  x: 'M6 6l12 12M18 6 6 18',
  play: 'M6 4l14 8-14 8z',
  full: 'M9 3H3v6m12-6h6v6M3 15v6h6m6 0h6v-6',
  retry: 'M3 11a9 9 0 1 1 3 8M3 4v7h7',
  game: 'M8 6h8q4 0 5 6l1 5q-1 5-6 0l-1-1H9l-1 1q-5 5-6 0l1-5q1-6 5-6M6 11h4m-2-2v4m7-1h.1m2-2h.1',
  upload: 'M12 15V3M7 8l5-5 5 5M4 14v6h16v-6',
  clock: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v5l3 2',
  star: 'M12 3l3 6 6 1-4.5 4.5 1 6L12 18l-5.5 2.5 1-6L3 10l6-1z',
}
const icon = (k, n = 18) =>
  `<svg aria-hidden="true" width="${n}" height="${n}" viewBox="0 0 24 24" fill="${['play', 'star'].includes(k) ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${paths[k]}"/></svg>`
const logo = `<a class="brand" href="#home"><svg width="38" height="33" viewBox="0 0 38 32" fill="#b6a1ff"><path d="M6 0h4v4H6zm22 0h4v4h-4zM10 4h4v4h10V4h4v4h4v4h4v13h-4v-5h-4v7h-4v-4H14v4h-4v-7H6v5H2V12h4V8h4zM6 27h4v4H6zm22 0h4v4h-4z"/><path fill="#12121a" d="M10 12h5v5h-5zm13 0h5v5h-5z"/></svg>PixelPier</a>`
const escape = (value) =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  )
const modes = { jump: '跑酷', catch: '收集', dodge: '闪避', tap: '点按' }
const statuses = { pending: '等待领取', running: '生成中', failed: '生成失败', succeeded: '可预览' }
const date = (t) =>
  new Date(t)
    .toLocaleDateString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' })
    .replaceAll('/', '.')
let user, provider, controller, toastTimer
async function request(url, data) {
  const image = data instanceof Blob
  const res = await fetch(
    '/api/' + url,
    data === undefined
      ? {}
      : {
          method: 'POST',
          headers: {
            'Content-Type': image ? 'image/png' : 'application/json',
            'X-Pier': '1',
          },
          body: image ? data : JSON.stringify(data),
        },
  )
  const result = await res.json()
  if (!res.ok) throw Error(result.error || '请求失败')
  return result
}
function toast(message) {
  const el = $('#toast')
  el.textContent = message
  el.hidden = false
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => (el.hidden = true), 3200)
}
function header(page) {
  $('nav').innerHTML =
    logo +
    `<div class="navlinks">${Object.entries({ home: '发现', create: '创作', mine: '我的作品' })
      .map(
        ([key, label]) =>
          `<a href="#${key}" class="${page === key ? 'active' : ''}">${icon(key)}${label}</a>`,
      )
      .join('')}</div>
    <label class="search">${icon('search')}<input type="search" placeholder="搜索游戏或作者" aria-label="搜索游戏或作者"></label>
    <button class="auth">${icon('user')}${user ? escape(user.name) : '登录'}</button>`
  $('.auth').onclick = () => (user ? account() : login())
  const search = $('.search input')
  search.onkeydown = (e) => {
    if (e.key === 'Enter') location.hash = 'home/' + encodeURIComponent(search.value.trim())
  }
  search.oninput = () => {
    if (page === 'home') filterGames()
  }
}
function modal(content) {
  dialog.innerHTML = `<button class="close round" aria-label="关闭">${icon('x')}</button>` + content
  $('.close').onclick = () => dialog.close()
  if (!dialog.open) dialog.showModal()
}
function account() {
  modal(
    `<h2>${escape(user.name)}</h2><p>${escape(user.email)}</p><button class="primary wide" id="logout">退出登录</button>`,
  )
  $('#logout').onclick = async () => {
    await request('logout', {})
    dialog.close()
    location.hash = 'home'
    await route()
  }
}
function login(after = '', register = false) {
  modal(`${logo}<h2>${register ? '注册账号' : '登录像素码头'}</h2>
    <form id="login">${register ? '<label>昵称<input name="name" required maxlength="18"></label>' : ''}
    <label>邮箱<input type="email" name="email" required autocomplete="email"></label>
    <label>密码<input type="password" name="password" minlength="8" maxlength="128" required autocomplete="${register ? 'new' : 'current'}-password"></label>
    <p class="error" role="alert"></p><button class="primary wide">${register ? '注册并登录' : '登录'}</button></form>
    <div class="footer"><button id="switch">${register ? '已有账号，去登录' : '注册账号'}</button>${register ? '' : '<button id="demo">使用演示账号</button>'}</div>`)
  $('#switch').onclick = () => login(after, !register)
  const form = $('#login')
  if (!register)
    $('#demo').onclick = () => {
      form.elements.email.value = 'demo@pier.test'
      form.elements.password.value = 'pixel2026'
      form.requestSubmit()
    }
  form.onsubmit = async (e) => {
    e.preventDefault()
    const btn = form.querySelector('button')
    btn.disabled = true
    try {
      await request(register ? 'register' : 'login', Object.fromEntries(new FormData(form)))
      dialog.close()
      if (after && location.hash !== '#' + after) location.hash = after
      else await route()
    } catch (error) {
      form.querySelector('.error').textContent = error.message
    } finally {
      btn.disabled = false
    }
  }
}
let games = [],
  category = 'all'
function filterGames() {
  const search = $('.search input').value.toLowerCase().trim()
  const list = games.filter(
    (g) =>
      (category === 'all' || g.mode === category) &&
      [g.title, g.author, g.summary, modes[g.mode]].join(' ').toLowerCase().includes(search),
  )
  $('.hero').hidden = !!search
  $('.cards').innerHTML =
    list
      .map(
        (g) => `<a class="card" href="#play/${g.id}">
    <div class="cover"><img alt="" src="/art/${g.theme}.png"><span class="pill">${modes[g.mode]}</span>
    <span class="playhover">${icon('play', 24)}</span></div>
    <div class="details"><h3>${escape(g.title)}</h3><p>${escape(g.summary)}</p>
    <div class="byline"><i>${escape(g.author.slice(0, 1))}</i>${escape(g.author)}<time>${date(g.published)}</time></div></div></a>`,
      )
      .join('') || '<p class="empty">没有匹配的游戏，试试其他关键词或分类。</p>'
}
async function home(query, signal) {
  const data = await request('games')
  if (signal.aborted) return
  games = data
  category = 'all'
  $('.search input').value = query || ''
  main.innerHTML = `<section class="hero"></section>
    <div class="bar"><h2>${icon('game', 26)}探索游戏</h2><div class="filters">${Object.entries({
      all: '全部',
      ...modes,
    })
      .map(
        ([key, name]) =>
          `<button data-mode="${key}" class="${key === 'all' ? 'selected' : ''}">${name}</button>`,
      )
      .join('')}</div></div>
    <section class="cards"></section>`
  const picks = ['seed-0', 'seed-1', 'seed-2']
    .map((id) => games.find((g) => g.task === id))
    .filter(Boolean)
  function feature(i) {
    const g = picks[i]
    if (!g) return
    $('.hero').innerHTML = `<img src="/art/${g.theme}.png" alt=""><div class="feature">
      <span class="eyebrow">${icon('star', 15)}编辑精选</span>
      <h1>${escape(g.title)}</h1><p>${['踏过月色下的屋檐，在樱花与灯火间纵身一跃。', '穿过幽静密林，接住摇曳的水晶。', '在霓虹街道上闪转腾挪，突破极限。'][i]}</p>
      <a class="primary" href="#play/${g.id}">${icon('play', 17)}立即游玩</a></div>
      <div class="slide">${picks.map((g, j) => `<button class="dot ${i === j ? 'on' : ''}" aria-label="${escape(g.title)}" data-index="${j}"></button>`).join('')}
      <button class="round" aria-label="上一个" data-index="${(i + picks.length - 1) % picks.length}">${icon('back')}</button>
      <button class="round" aria-label="下一个" data-index="${(i + 1) % picks.length}">${icon('arrow')}</button></div>`
    document
      .querySelectorAll('[data-index]')
      .forEach((btn) => (btn.onclick = () => feature(Number(btn.dataset.index))))
  }
  feature(0)
  document.querySelectorAll('[data-mode]').forEach(
    (btn) =>
      (btn.onclick = () => {
        $('.selected').classList.remove('selected')
        btn.classList.add('selected')
        category = btn.dataset.mode
        filterGames()
      }),
  )
  filterGames()
}
function create() {
  main.innerHTML = `<section class="studio">
    <div class="intro"><h1>创作游戏</h1><span class="pill">${provider === 'model' ? 'AI 模型规划' : '离线规则规划'}</span></div>
    <form class="panel" id="idea">
    <label>作品名称<input maxlength="24" name="title" placeholder="留空将根据玩法命名"></label>
    <label>游戏创意<textarea name="prompt" maxlength="500" required rows="5" placeholder="例如，在森林里接住 8 颗波浪形下落的宝石，有 3 条命。"></textarea></label>
    <div class="suggestions">${['月夜跳过 6 个障碍', '在森林接住 8 颗宝石', '在海边点击 5 枚金币', '在太空躲避 15 秒'].map((t) => `<button type="button">${t}</button>`).join('')}</div>
    <p>支持月夜、森林、霓虹、海边、沙漠和太空。目标 1–60，可指定速度、生命值和运动轨迹。</p>
    <label class="upload">${icon('upload', 22)}<span>上传 PNG 图片（可选）</span><input type="file" accept="image/png" name="image"></label>
    <p>最大 2 MB，边长不超过 2048 像素。接物和点按时作为目标，跑酷和闪避时作为角色。发布后图片公开。</p>
    <p role="alert" class="error"></p><button class="primary wide">${icon('create')}开始生成</button></form></section>`
  const form = $('#idea')
  document
    .querySelectorAll('.suggestions button')
    .forEach((btn) => (btn.onclick = () => (form.elements.prompt.value = btn.textContent)))
  form.elements.image.onchange = (e) =>
    ($('.upload span').textContent = e.target.files[0]?.name || '上传 PNG 图片（可选）')
  form.onsubmit = async (e) => {
    e.preventDefault()
    const btn = form.querySelector('.primary')
    btn.disabled = true
    try {
      const image = form.elements.image.files[0]
      if (image) {
        if (image.size > 2097152) throw Error('图片超过 2 MB')
        const decoded = await createImageBitmap(image)
        decoded.close()
      }
      const asset = image ? (await request('assets', image)).id : null
      const result = await request('tasks', {
        prompt: form.elements.prompt.value,
        title: form.elements.title.value,
        asset,
      })
      location.hash = 'task/' + result.id
    } catch (error) {
      form.querySelector('.error').textContent = error.message
    } finally {
      btn.disabled = false
    }
  }
}
async function mine(signal) {
  const list = await request('tasks')
  if (signal.aborted) return
  main.innerHTML = `<div class="bar"><h2>我的作品</h2><a class="primary" href="#create">${icon('create')}新建游戏</a></div>
    ${
      list
        .map(
          (t) => `<a class="row" href="#task/${t.id}"><img alt="" src="/art/${t.theme || 'moon'}.png">
      <div><h3>${escape(t.displayTitle || t.title || t.prompt)}</h3><p>${date(t.created)} · ${t.published ? '已发布' : statuses[t.status]}</p></div>${icon('arrow')}</a>`,
        )
        .join('') || '<p class="empty">还没有作品，从一个创意开始吧。</p>'
    }`
}
function logs(t) {
  return `<section class="panel steps"><h3>生成记录 · ${t.provider === 'model' ? '模型' : '离线规则'}</h3>
    <p>${escape(t.prompt)}</p><code>${t.id}</code>
    ${t.steps.map((s) => `<article><b>${escape(s.stage)}</b> <time>${new Date(s.time).toLocaleTimeString()}</time><p>${escape(s.detail)}</p></article>`).join('')}</section>`
}
async function task(id, signal) {
  while (!signal.aborted) {
    const t = await request('tasks/' + id)
    if (signal.aborted) return
    if (t.version) return play(t.version, signal, t)
    main.innerHTML = `<section class="studio"><h2>${statuses[t.status]}</h2>${logs(t)}
      ${t.status === 'failed' ? '<button class="primary" id="retry">重新生成</button>' : '<p>可前往「我的作品」查看进度。</p>'}</section>`
    if (t.status === 'failed') {
      $('#retry').onclick = async () => {
        const button = $('#retry')
        button.disabled = true
        try {
          location.hash = 'task/' + (await request('tasks/' + id + '/retry', {})).id
        } catch (error) {
          toast(error.message)
          button.disabled = false
        }
      }
      return
    }
    await new Promise((resolve) => setTimeout(resolve, 750))
  }
}
async function play(meta, signal, t) {
  if (signal.aborted) return
  const root = 'versions/' + meta.id
  main.innerHTML = `<section class="stage">
    <a class="muted" href="${t ? '#mine' : '#home'}">${icon('back')}${t ? '我的作品' : '返回发现'}</a>
    <div class="bar"><h2>${escape(meta.title)}</h2><div class="controls">
    <button class="round" id="restart" aria-label="重新开始">${icon('retry')}</button>
    <button class="round" id="full" aria-label="全屏">${icon('full')}</button>
    ${t && !meta.published ? '<button class="primary" disabled id="publish">发布游戏</button>' : ''}</div></div>
    <div class="screen"><div class="loader">正在加载并校验远端文件…</div></div>
    <p>${escape(meta.summary)} · ${escape(meta.author)} · ${meta.published ? '已发布' : '仅自己可见'}</p>
    <details><summary>运行信息</summary><code>版本 ${meta.id}<br>SHA-256 ${meta.digest}<br>/api/${root}/manifest.json</code></details>
    ${t ? logs(t) : ''}</section>`
  $('#restart').onclick = route
  $('#full').onclick = () =>
    $('.screen')
      .requestFullscreen()
      .catch(() => toast('当前浏览器不支持全屏'))
  const el = $('.screen')
  const report = (kind) => request(root + '/events', { kind }).catch(() => {})
  try {
    await mount(el, meta, signal, report)
    if (signal.aborted) return
    const publish = $('#publish')
    if (!publish) return
    publish.disabled = false
    publish.onclick = async () => {
      publish.disabled = true
      try {
        await request('tasks/' + t.id + '/publish', {})
        toast('已发布到发现页')
        location.hash = 'home'
      } catch (e) {
        toast(e.message)
        publish.disabled = false
      }
    }
  } catch (e) {
    if (signal.aborted) return
    report('failed')
    el.innerHTML = `<div class="loader">游戏加载失败 · ${escape(e.message)}<button class="primary">重试</button></div>`
    el.querySelector('button').onclick = route
  }
}
async function route() {
  controller?.abort()
  controller = new AbortController()
  const { signal } = controller
  const [page, arg] = location.hash.slice(1).split('/')
  main.innerHTML = '<p class="empty">正在加载…</p>'
  window.scrollTo(0, 0)
  try {
    const me = await request('me')
    if (signal.aborted) return
    user = me.user
    provider = me.provider
    header(page || 'home')
    if (!user && ['create', 'mine', 'task'].includes(page)) {
      history.replaceState(null, '', '#home')
      header('home')
      login(page + (arg ? '/' + arg : ''))
      return await home('', signal)
    }
    if (page === 'create') return create()
    if (page === 'mine') return await mine(signal)
    if (page === 'task') return await task(arg, signal)
    if (page === 'play') return await play(await request('versions/' + arg), signal)
    await home(decodeURIComponent(arg || ''), signal)
  } catch (e) {
    if (!signal.aborted)
      main.innerHTML = `<div class="empty">${escape(e.message)} <a href="#home">返回首页</a></div>`
  }
}
window.addEventListener('hashchange', route)
route()

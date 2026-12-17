import { oauthPanel, oauthResult } from './oauth.js'
import { communityUI } from './community.js'
import { studioUI } from './studio.js'
import { mount, clearPlayerCache } from './player.js'
import { workflow, runtimeTrace, describeStep } from './trace.js'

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
  edit: 'M4 16 16 4l4 4-12 12H4zM13 7l4 4',
  link: 'M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-2 2M14 11a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l2-2',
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
let user, provider, controller, toastTimer, demoEnabled
const ui = { main, request, escape, modes, date, toast, login, getUser: () => user, modal, dialog }
const social = communityUI(ui)
const studio = studioUI(ui)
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
    <button class="auth">${icon('user')}<span>${user ? escape(user.name) : '登录'}</span></button>`
  $('.auth').onclick = () => (user ? account() : login())
  const search = $('.search input')
  search.onkeydown = (e) => {
    if (e.key === 'Enter') location.hash = 'home/' + encodeURIComponent(search.value.trim())
  }
  search.oninput = () => {
    if (page === 'home' && $('.cards')) filterGames()
  }
}
function modal(content) {
  dialog.innerHTML = `<button class="close round" aria-label="关闭">${icon('x')}</button>` + content
  $('.close').onclick = () => dialog.close()
  if (!dialog.open) dialog.showModal()
}
function account() {
  modal(
    `<h2>${escape(user.name)}</h2><p>${escape(user.email)}</p><details><summary>账号 ID</summary><code>${escape(user.id)}</code></details><div class="footer"><a href="#favorites">我的收藏</a>${user.moderator ? '<a href="#review">作品审核</a>' : ''}</div><button class="primary wide" id="logout">退出登录</button>`,
  )
  oauthPanel(dialog, request, 'mine', true)
  dialog.querySelectorAll('a').forEach((a) => (a.onclick = () => dialog.close()))
  $('#logout').onclick = async () => {
    await request('logout', {})
    clearPlayerCache()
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
    <div class="footer"><button id="switch">${register ? '已有账号，去登录' : '注册账号'}</button>${register || !demoEnabled ? '' : '<button id="demo">使用演示账号</button>'}</div>`)
  oauthPanel(dialog, request, after)
  $('#switch').onclick = () => login(after, !register)
  const form = $('#login')
  if (!register && demoEnabled)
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
  if ($('.hero')) $('.hero').hidden = !!search
  $('.cards').innerHTML =
    list.map(social.card).join('') || '<p class="empty">没有匹配的游戏，试试其他关键词或分类。</p>'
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
  const descriptions = [
    '踏过月色下的屋檐，在樱花与灯火间纵身一跃。',
    '穿过幽静密林，接住摇曳的水晶。',
    '在霓虹街道上闪转腾挪，突破极限。',
  ]
  function feature(i) {
    const g = picks[i]
    if (!g) return
    $('.hero').innerHTML = `<img src="/art/${g.theme}.png" alt=""><div class="feature">
      <span class="eyebrow">${icon('star', 15)}编辑精选</span>
      <h1>${escape(g.title)}</h1><p>${descriptions[Number(g.task.slice(5))]}</p>
      <a class="primary" href="#game/${g.game}">${icon('play', 17)}立即游玩</a></div>
      <div class="slide">${picks.map((g, j) => `<button class="dot ${i === j ? 'on' : ''}" aria-label="${escape(g.title)}" data-index="${j}"></button>`).join('')}
      <button class="round" aria-label="上一个" data-index="${(i + picks.length - 1) % picks.length}">${icon('back')}</button>
      <button class="round" aria-label="下一个" data-index="${(i + 1) % picks.length}">${icon('arrow')}</button></div>`
    document
      .querySelectorAll('[data-index]')
      .forEach((btn) => (btn.onclick = () => feature(Number(btn.dataset.index))))
  }
  if (picks.length) feature(0)
  else $('.hero').remove()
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
async function create(source, signal, original) {
  const remix = original ? await request('games/' + original + '/remix') : null
  const previous = source ? await request('tasks/' + source) : null
  if (signal.aborted) return
  let asset = previous?.asset || null
  const inspirations = [
    ['moon', '月影跑酷', '在月夜屋顶跳过 6 个障碍，越来越快'],
    ['forest', '森林寻宝', '在森林接住 8 颗波浪形宝石，3 条命'],
    ['sea', '海湾点按', '在海边点击 5 枚金币'],
    ['space', '星际闪避', '在太空躲避 15 秒，快速'],
  ]
  main.innerHTML = `<section class="workshop">
    <div class="intro"><h1>${previous ? '修改游戏' : '创作游戏'}</h1><span class="pill">${provider === 'model' ? 'AI 模型规划' : '离线规则规划'}</span></div>
    <div class="editor">
    <form class="panel" id="idea">
    ${previous ? `<a class="source" href="#task/${source}">${icon('back')}基于《${escape(previous.version?.title || previous.title || '未命名')}》生成新草稿</a>` : ''}
    ${remix ? `<a class="source" href="#detail/${remix.remix}">改编自《${escape(remix.origin)}》 · ${escape(remix.author)}</a><p>仅沿用公开玩法，不复制原作者素材。</p>` : ''}
    <label>作品名称<input maxlength="24" name="title" placeholder="留空将根据玩法命名"></label>
    <div class="conversation" aria-live="polite" hidden></div>
    <label>游戏创意<textarea name="prompt" maxlength="500" required rows="4" placeholder="场景、玩法、胜利条件都可以写进来。"></textarea></label>
    <div class="chattools"><span>本地梳理 · 不调用模型</span><button type="button" id="undo" hidden>撤回</button><button type="button" id="discuss">发送想法 ↵</button></div>
    <p>可以直接生成，也可以先讨论几轮。目标 1–60，生命 1–5。</p>
    <label class="upload">${icon('upload', 22)}<span></span><input type="file" accept="image/png,image/jpeg,image/webp" name="image"></label>
    <button class="remove" type="button">移除图片</button>
    <p>图片及转成的 PNG 均不超过 2 MB，边长上限 2048 像素。接物和点按时作为目标，跑酷和闪避时作为角色。发布后图片公开。</p>
    <p role="alert" class="error"></p><button class="primary wide">${icon('create')}${previous ? '生成新版本' : '开始生成'}</button></form>
    <aside class="panel ideas"><h3>${icon('create')}灵感库</h3><p>选择一条创意填入编辑框，随时可以改写。</p>
    ${inspirations.map(([theme, name, text]) => `<button class="idea-option"><img src="/art/${theme}.png" alt=""><span><b>${name}</b><small>${text}</small></span></button>`).join('')}
    <p>还可以试试霓虹城市与落日沙漠。</p></aside></div></section>`
  const form = $('#idea')
  form.elements.title.value = previous?.version?.title || previous?.title || remix?.title || ''
  form.elements.prompt.value = previous?.prompt || remix?.prompt || ''
  const brief = studio.conversation(form)
  document.querySelectorAll('.idea-option').forEach(
    (btn, i) =>
      (btn.onclick = () => {
        form.elements.prompt.value = inspirations[i][2]
        form.elements.prompt.focus()
      }),
  )
  const imageInput = form.elements.image
  function showAsset() {
    $('.upload span').textContent =
      imageInput.files[0]?.name ||
      (asset ? '已沿用原图 · 点击替换' : '上传 PNG / JPG / WebP（可选）')
    $('.remove').hidden = !asset && !imageInput.files.length
  }
  $('.remove').onclick = () => {
    imageInput.value = ''
    asset = null
    showAsset()
  }
  imageInput.onchange = showAsset
  showAsset()
  form.onsubmit = async (e) => {
    e.preventDefault()
    const btn = form.querySelector('.primary')
    btn.disabled = true
    try {
      const idea = brief()
      const image = await studio.png(imageInput.files[0])
      const fileId = image ? (await request('assets', image)).id : asset
      if (signal.aborted) return
      const result = await request('tasks', {
        ...idea,
        remix: remix?.remix,
        remixVersion: remix?.remixVersion,
        title: form.elements.title.value,
        asset: fileId,
        source,
      })
      if (!signal.aborted) location.hash = 'task/' + result.id
    } catch (error) {
      form.querySelector('.error').textContent = error.message
    } finally {
      btn.disabled = false
    }
  }
}
const stateName = (t) =>
  t.held
    ? '已下架'
    : t.published
      ? '当前线上'
      : t.lastPublished
        ? '历史版本'
        : t.version
          ? '草稿'
          : statuses[t.status]
function metrics(items) {
  const sum = (field) => items.reduce((total, t) => total + t[field], 0)
  const completed = items.filter((t) => t.status === 'succeeded' || t.status === 'failed')
  const success = completed.filter((t) => t.status === 'succeeded').length
  return `<div class="metrics">${[
    ['已上线', items.filter((t) => t.published && !t.held).length + ' 款'],
    ['生成成功', completed.length ? success + ' / ' + completed.length : '—'],
    ['开局次数', sum('plays')],
    ['通关次数', sum('wins')],
  ]
    .map(([label, value]) => `<div><span>${label}</span><strong>${value}</strong></div>`)
    .join('')}</div>`
}
async function mine(signal) {
  const [list, stats] = await Promise.all([request('tasks'), request('insights')])
  if (signal.aborted) return
  const works = Map.groupBy(list, (t) => t.root)
  main.innerHTML = `<section class="library"><div class="bar"><h2>我的作品</h2><a class="primary" href="#create">${icon('create')}新建游戏</a></div>
    <div class="shortcuts"><a href="#favorites">我的收藏</a>${user.moderator ? '<a href="#review">作品审核</a>' : ''}</div>
    ${studio.insights(stats)}
    ${list.length ? metrics(list) + '<p class="note">生成成功按已结束的任务统计，包含示例。开局与通关包含预览和重复游玩。</p>' : ''}
    ${
      Array.from(works.values(), (versions) => {
        const latest = versions[0],
          live = versions.find((t) => t.published)
        return `<a class="row" href="#task/${latest.id}">
        <img alt="" src="/art/${latest.theme || live?.theme || 'moon'}.png">
        <div><h3>${escape(latest.displayTitle || latest.title || latest.prompt)}</h3>
        <p>${date(latest.created)} · ${versions.length} 次生成 · ${stateName(latest)}</p>
        ${live && !live.held && live !== latest ? `<p>线上作品 · ${escape(live.displayTitle)}</p>` : ''}</div>${icon('arrow')}</a>`
      }).join('') || '<p class="empty">还没有作品，从一个创意开始吧。</p>'
    }</section>`
}
function historyPanel(t) {
  return `<section class="panel history"><h3>版本记录</h3>
    ${t.revisions
      .map(
        (
          item,
        ) => `<a class="revision" href="#task/${item.id}" ${item.id === t.id ? 'aria-current="page"' : ''}>
    <div><b>${escape(item.displayTitle || item.title || item.prompt)}</b>
    <small>${escape(item.summary || statuses[item.status])}</small>
    <small>${new Date(item.created).toLocaleString()}${item.version ? ' · 开局 ' + item.plays + ' · 通关 ' + item.wins : ''}</small></div>
    <span class="pill ${item.published ? 'online' : ''}">${stateName(item)}</span></a>`,
      )
      .join('')}</section>`
}
function logs(t) {
  return `<section class="panel steps"><h3>生成记录 · ${t.provider === 'model' ? '模型' : '离线规则'}</h3>
    ${t.provider === 'model' ? '<p class="note">玩法规划决定胜负规则，关卡设计根据规则安排出场顺序。模型完成输出后再校验并构建。</p>' : ''}
    ${t.version ? workflow(t, escape) : ''}
    ${studio.history(t)}<p>${escape(t.prompt)}</p><code>${t.id}</code>
    ${t.steps.map((s) => `<article><b>${escape(s.stage)}</b> <time>${new Date(s.time).toLocaleTimeString()}</time>${describeStep(s, escape)}</article>`).join('')}</section>`
}
async function task(id, signal) {
  while (!signal.aborted) {
    const t = await request('tasks/' + id)
    if (signal.aborted) return
    if (t.version) return play(t.version, signal, t)
    main.innerHTML = `<section class="studio"><h2>${statuses[t.status]}</h2>${workflow(t, escape)}
      ${t.status === 'failed' ? '<button class="primary" id="retry">重试生成</button>' : '<p>可前往「我的作品」查看进度。</p>'}${logs(t)}${historyPanel(t)}</section>`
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
  const live = t?.revisions.find((item) => item.published)
  const current = t?.revisions.find((item) => item.id === t.id)
  const action = current?.lastPublished ? '回滚到此版' : live ? '发布更新' : '发布游戏'
  main.innerHTML = `<section class="stage">
    <a class="muted" href="${t ? '#mine' : '#home'}">${icon('back')}${t ? '我的作品' : '返回发现'}</a>
    <div class="bar"><h2>${escape(meta.title)}</h2><div class="controls">
    <button class="round" id="restart" aria-label="重新开始">${icon('retry')}</button>
    <button class="round" id="full" aria-label="全屏">${icon('full')}</button>
    ${meta.game && !t?.hold ? `<button class="round" id="share" title="复制作品链接" aria-label="复制作品链接">${icon('link')}</button>` : ''}
    ${t ? `<a class="edit" href="#create/${t.id}">${icon('edit', 16)}继续修改</a>` : ''}
    ${t && !t.hold && !meta.published ? `<button class="primary" disabled id="publish">${action}</button>` : ''}</div></div>
    <div class="screen"><div class="loader">正在加载并校验远端文件…</div></div>
    <p>${escape(meta.summary)} · ${meta.provider === 'model' ? 'AI 生成 · ' : ''}${escape(meta.author)} · ${t?.hold ? '已下架 · ' + escape(t.hold) : meta.published ? '已发布' : '仅自己可见'}</p>
    ${meta.game && !t ? '<button type="button" id="report">举报作品</button>' : ''}
    <div id="rules" hidden></div>
    <details id="runtime"><summary>运行信息</summary><code>版本 ${meta.id}<br>SHA-256 ${meta.digest}<br>/api/${root}/manifest.json</code></details>
    ${t ? historyPanel(t) + logs(t) : ''}</section>`
  if (meta.game && !t?.hold) social.attachPlay(meta)
  if ($('#report')) $('#report').onclick = () => studio.report(meta)
  if ($('#share'))
    $('#share').onclick = async () => {
      const url = location.origin + location.pathname + '#game/' + meta.game
      try {
        await navigator.clipboard.writeText(url)
        toast('已复制作品链接，始终打开线上版本')
      } catch {
        modal(`<h3>作品链接</h3><code>${escape(url)}</code>`)
      }
    }
  $('#restart').onclick = route
  $('#full').onclick = () =>
    $('.screen')
      .requestFullscreen()
      .catch(() => toast('当前浏览器不支持全屏'))
  const el = $('.screen')
  const report = (kind, metrics = {}) =>
    request(root + '/events', {
      kind,
      ...Object.fromEntries(Object.entries(metrics).map(([k, v]) => [k, String(v)])),
    }).catch(() => {})
  try {
    const { rules, waves, metrics, objects } = await mount(el, meta, signal, report)
    if (signal.aborted) return
    $('#runtime').innerHTML = runtimeTrace(meta, objects, metrics, escape)
    if (t) {
      const target = $('#rules')
      target.hidden = false
      target.innerHTML = `<span>${modes[rules.mode]}</span><span>目标 ${rules.goal}${rules.mode === 'dodge' ? ' 秒' : ''}</span><span>生命 ${rules.lives}</span><span>速度 ${rules.speed} / 5</span><span>${waves.length} 个事件</span>`
    }
    const publish = $('#publish')
    if (!publish) return
    publish.disabled = false
    publish.onclick = async () => {
      if (
        live &&
        !window.confirm(
          `${action}后，原作品链接将打开当前预览。确认替换《${live.displayTitle}》吗？`,
        )
      )
        return
      publish.disabled = true
      try {
        await request('tasks/' + t.id + '/publish', { release: t.release })
        if (signal.aborted) return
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
    demoEnabled = me.demoEnabled
    header(
      {
        task: 'mine',
        favorites: 'mine',
        review: 'mine',
        remix: 'create',
        detail: 'home',
        game: 'home',
        play: 'home',
      }[page] ||
        page ||
        'home',
    )
    if (!user && ['create', 'mine', 'task', 'remix', 'favorites', 'review'].includes(page)) {
      history.replaceState(null, '', '#home')
      header('home')
      login(page + (arg ? '/' + arg : ''))
      return await home('', signal)
    }
    if (page === 'review') return await studio.review(signal)
    if (page === 'detail') return await social.detail(arg, signal)
    if (page === 'favorites') return await social.favorites(signal)
    if (page === 'remix') return await create('', signal, arg)
    if (page === 'create') return await create(arg, signal)
    if (page === 'game') return await play(await request('games/' + arg), signal)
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
oauthResult(request, toast).finally(route)

const paths = {
  like: 'M12 21 3.6 12.5A5.7 5.7 0 0 1 12 4.8a5.7 5.7 0 0 1 8.4 7.7Z',
  favorite: 'M6 3h12v18l-6-4-6 4Z',
  play: 'M6 4l14 8-14 8z',
  back: 'M15 5l-7 7 7 7',
  next: 'M9 5l7 7-7 7',
  remix:
    'M4 3v4a5 5 0 0 0 5 5h6a5 5 0 0 1 5 5v4M4 21v-4a5 5 0 0 1 5-5m6 0a5 5 0 0 0 5-5V3m-3 3 3-3 3 3m-6 12 3 3 3-3',
}
const icon = (k, n = 17) =>
  `<svg aria-hidden="true" width="${n}" height="${n}" viewBox="0 0 24 24" fill="${k === 'play' ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${paths[k]}"/></svg>`

export function communityUI({ main, request, escape, modes, date, toast, login, getUser }) {
  const visible = new Map()
  const pending = new WeakSet()
  const badge = (g) =>
    `<span class="pill">${modes[g.mode]}${g.provider === 'model' ? ' · AI 生成' : ''}</span>`
  const byline = (g) =>
    `<div class="byline"><i>${escape(Array.from(g.author)[0])}</i><span>${escape(g.author)}</span><time>${date(g.published)}</time></div>`
  const origin = (g) =>
    g.originGame
      ? `<div class="remix-credit">改编自 <a href="#detail/${g.originGame}">《${escape(g.originTitle)}》 · ${escape(g.originAuthor)}</a></div>`
      : ''
  const remix = (g) =>
    `<a href="#remix/${g.game}" class="remix-action" title="由公开玩法开始新作品">${icon('remix')}改编</a>`
  function actions(g, place) {
    visible.set(g.game, g)
    const disabled = pending.has(g) ? 'disabled' : ''
    return `<div class="game-actions" data-game="${g.game}">
      <button type="button" data-reaction="like" aria-pressed="${!!g.liked}" aria-label="点赞" title="点赞" ${disabled}>${icon('like')}<span>${g.likes}</span></button>
      <button type="button" data-reaction="favorite" aria-pressed="${!!g.favorite}" aria-label="收藏" title="收藏" ${disabled}>${icon('favorite')}<span>${g.favorite ? '已收藏' : '收藏'}</span></button>
      ${place === 'play' ? remix(g) : ''}
      ${
        place === 'detail'
          ? '<a class="more-link" href="#favorites">我的收藏</a>'
          : `<a class="more-link" href="#detail/${g.game}">作品详情${icon('next', 14)}</a>`
      }
    </div>`
  }
  function card(g, index) {
    if (index === 0) visible.clear()
    return `<article class="community-card"><a class="card" href="#game/${g.game}">
      <div class="cover"><img alt="" src="/art/${g.theme}.png">${badge(g)}
      <span class="playhover">${icon('play', 24)}</span></div>
      <div class="details"><h3>${escape(g.title)}</h3><p>${escape(g.summary)}</p>${byline(g)}</div>
    </a>${actions(g, 'card')}</article>`
  }
  function collectionSize() {
    const shelf = main.querySelector('[data-favorites]')
    const count = shelf.querySelectorAll('.card').length
    shelf.querySelector('output').textContent = count
    shelf.querySelector('.empty').hidden = !!count
  }
  async function favorites(signal) {
    const rows = await request('favorites')
    if (signal.aborted) return
    main.innerHTML = `<section data-favorites>
      <div class="bar"><h2>${icon('favorite', 24)}我的收藏 <output></output></h2>
        <a class="muted" href="#home">发现游戏${icon('next', 14)}</a></div>
      <div class="cards">${rows.map(card).join('')}</div>
      <p class="empty">暂无收藏，点击游戏旁的收藏按钮即可加入。<br><a href="#home">去发现游戏</a></p>
    </section>`
    collectionSize()
  }
  async function detail(game, signal) {
    if (!/^[a-f0-9-]+$/.test(game)) throw Error('作品地址无效')
    const g = await request('games/' + game)
    if (signal.aborted) return
    visible.clear()
    main.innerHTML = `<section class="game-overview">
      <a href="#home" class="muted">${icon('back')}返回发现</a>
      <article>
        <a class="overview-art" href="#game/${g.game}" aria-label="开始游玩">
          <img src="/art/${g.theme}.png" alt="">${badge(g)}
        </a>
        <div class="overview-copy">
          <h1>${escape(g.title)}</h1>${byline(g)}${origin(g)}
          <p>${escape(g.summary)}</p>
          <div class="overview-links">
            <a class="primary" href="#game/${g.game}">${icon('play')}立即游玩</a>${remix(g)}
          </div>
          ${actions(g, 'detail')}
        </div>
      </article>
      <div class="metrics">
        <div><span>游玩次数</span><strong>${g.plays}</strong></div>
        <div><span>通关次数</span><strong>${g.wins}</strong></div>
        <div><span>获赞</span><strong data-likes>${g.likes}</strong></div>
        <div><span>公开改编作品</span><strong>${g.remixes}</strong></div>
      </div>
      <p class="note">游玩和通关次数统计当前版本，含作者预览。点赞和改编数量随作品保留。</p>
    </section>`
  }
  async function attachPlay(meta) {
    const screen = main.querySelector('.stage .screen')
    if (!meta.game || !screen) return
    let g = meta
    // Catalog entries already include the viewer's reactions. Private task
    // previews only resolve them for a currently published, visible version.
    if (g.likes === undefined) {
      try {
        g = await request('games/' + meta.game)
      } catch {
        return
      }
      if (!screen.isConnected || g.id !== meta.id) return
    }
    visible.clear()
    screen.insertAdjacentHTML('afterend', actions(g, 'play') + origin(g))
  }

  // One delegated listener covers catalog filters, the player and detail page.
  main.addEventListener('click', async (event) => {
    const button = event.target.closest('[data-reaction]')
    if (!button) return
    if (!getUser()) return login(location.hash.slice(1))
    const row = button.closest('[data-game]')
    const g = visible.get(row.dataset.game)
    if (!g || pending.has(g)) return
    const kind = button.dataset.reaction
    const active = button.getAttribute('aria-pressed') !== 'true'
    pending.add(g)
    row.querySelectorAll('button').forEach((b) => (b.disabled = true))
    try {
      const state = await request('games/' + g.game + '/reaction', { kind, active })
      Object.assign(g, state)
      if (visible.get(g.game) !== g) return
      const current = main.querySelector(`[data-game="${g.game}"]`)
      if (!current) return
      if (!g.favorite && current.closest('[data-favorites]')) {
        current.closest('.community-card').remove()
        collectionSize()
        return
      }
      const count = main.querySelector('[data-likes]')
      if (count) count.textContent = g.likes
      for (const b of current.querySelectorAll('[data-reaction]')) {
        const like = b.dataset.reaction === 'like'
        b.setAttribute('aria-pressed', String(!!(like ? g.liked : g.favorite)))
        b.querySelector('span').textContent = like ? g.likes : g.favorite ? '已收藏' : '收藏'
      }
    } catch (error) {
      if (row.isConnected) toast(error.message)
    } finally {
      pending.delete(g)
      if (visible.get(g.game) === g)
        main.querySelectorAll(`[data-game="${g.game}"] button`).forEach((b) => (b.disabled = false))
    }
  })
  return { card, detail, favorites, attachPlay }
}

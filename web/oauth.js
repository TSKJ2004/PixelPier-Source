const labels = { google: 'Google', github: 'GitHub' }

export async function oauthPanel(dialog, request, after, link = false) {
  const before = dialog.querySelector(link ? '#logout' : '.footer')
  if (!before) return
  let config
  try {
    config = await request('oauth/providers')
  } catch {
    // Optional providers must never block password login.
    return
  }
  if (!before.isConnected || !dialog.open || !config.providers?.length) return
  const panel = document.createElement('section')
  panel.className = 'oauth-panel'
  before.before(panel)
  const caption = document.createElement('p')
  caption.className = 'oauth-caption'
  panel.append(caption)
  if (link && !config.canLink) {
    caption.textContent = '演示账号不支持绑定，请使用个人账号。'
    return
  }
  if (config.origin !== location.origin) {
    caption.textContent = '请从 ' + config.origin + ' 进入以使用第三方登录。'
    return
  }
  caption.textContent = link ? '绑定后可直接使用以下账号登录' : '或使用其他账号继续'
  const choices = document.createElement('div')
  choices.className = 'oauth-choices'
  const status = document.createElement('p')
  status.className = 'error'
  status.setAttribute('role', 'alert')
  panel.append(choices, status)
  for (const { id, linked, linkedAt } of config.providers) {
    const button = document.createElement('button')
    button.type = 'button'
    button.textContent = link
      ? linked
        ? labels[id] + ' 已绑定'
        : '绑定 ' + labels[id]
      : labels[id]
    button.dataset.provider = id
    button.disabled = linked
    button.classList.toggle('oauth-linked', linked)
    button.onclick = async () => {
      if (choices.getAttribute('aria-busy') === 'true') return
      choices.setAttribute('aria-busy', 'true')
      status.textContent = ''
      try {
        const { url } = await request('oauth/' + id + '/start', {
          intent: link ? 'link' : 'login',
          after: after || location.hash.slice(1),
        })
        if (panel.isConnected && dialog.open) location.assign(url)
      } catch (error) {
        status.textContent = error.message
      } finally {
        choices.removeAttribute('aria-busy')
      }
    }
    choices.append(button)
    if (link && linked && linkedAt) {
      const note = document.createElement('p')
      note.className = 'oauth-caption'
      note.textContent =
        labels[id] +
        ' 首次授权绑定于 ' +
        new Date(linkedAt).toLocaleString('zh-CN', { hour12: false })
      panel.append(note)
    }
  }
}

export async function oauthResult(request, toast) {
  const status = new URLSearchParams(location.search).get('oauth')
  if (!status) return
  history.replaceState(null, '', '/')
  if (status !== 'ready') {
    const messages = new Map([
      ['cancelled', '已取消第三方授权'],
      ['expired', '授权已过期，请重新登录'],
      ['unverified', '请先在第三方平台验证主邮箱，再重新授权'],
    ])
    toast(messages.get(status) || '第三方授权失败，请稍后重试')
    return
  }
  try {
    const result = await request('oauth/finish', {})
    history.replaceState(null, '', '/#' + result.after)
    toast(result.linked ? '绑定成功，下次可以直接使用该账号登录' : '登录成功')
  } catch (error) {
    toast(error.message)
  }
}

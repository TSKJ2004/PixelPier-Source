const actions = { hold: '下架', restore: '恢复', dismiss: '驳回举报' }
const mb = (bytes) => Number((bytes / 1048576).toFixed(2))
function amount(usd) {
  return usd == null ? '未估算' : '$' + usd.toFixed(6)
}
async function png(image) {
  if (!image) return
  if (image.size > 2097152) throw Error('图片超过 2 MB')
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(image.type))
    throw Error('请上传 PNG、JPG 或 WebP 图片')
  const bitmap = await createImageBitmap(image).catch(() => {
    throw Error('无法读取这张图片，请换一张')
  })
  try {
    if (bitmap.width > 2048 || bitmap.height > 2048) throw Error('图片宽高均需在 2048 像素以内')
    if (image.type === 'image/png') return image
    const canvas = document.createElement('canvas')
    canvas.width = bitmap.width
    canvas.height = bitmap.height
    canvas.getContext('2d').drawImage(bitmap, 0, 0)
    const result = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'))
    if (!result || result.size > 2097152) throw Error('转成 PNG 后超过 2 MB，请缩小图片')
    return result
  } finally {
    bitmap.close()
  }
}
export function studioUI({ main, dialog, request, escape, modal, toast, login, getUser }) {
  function bubbles(rows) {
    return rows
      .map(
        ({ input, reply }) =>
          `<p class="turn">${escape(input)}</p><p class="answer">${escape(reply)}</p>`,
      )
      .join('')
  }
  function conversation(form) {
    const input = form.elements.prompt,
      box = form.querySelector('.conversation'),
      send = form.querySelector('#discuss'),
      undo = form.querySelector('#undo')
    const submit = form.querySelector('.primary'),
      error = form.querySelector('.error')
    let rows = []
    function render() {
      box.hidden = undo.hidden = input.required = !rows.length
      box.innerHTML = bubbles(rows)
      box.scrollTop = box.scrollHeight
      input.placeholder = rows.length
        ? '继续调整，比如“改到海边，再快一点”，或直接生成。'
        : '场景、玩法、胜利条件都可以写进来。'
      input.rows = rows.length ? 2 : 4
      error.textContent = ''
      input.focus()
    }
    function brief() {
      const text = input.value.trim()
      if (!rows.length) return { prompt: text }
      const turns = rows.map((r) => r.input)
      if (text) turns.push(text)
      return { turns: JSON.stringify(turns) }
    }
    undo.onclick = () => {
      const last = rows.pop()
      input.value = last.input + (input.value.trim() ? '，' + input.value.trim() : '')
      render()
    }
    send.onclick = async () => {
      if (!input.value.trim()) return input.focus()
      send.disabled = submit.disabled = undo.disabled = input.readOnly = true
      try {
        const turns = JSON.stringify([...rows.map((r) => r.input), input.value.trim()])
        rows = (await request('ideas', { turns })).transcript
        input.value = ''
        render()
      } catch (e) {
        error.textContent = e.message
      } finally {
        send.disabled = submit.disabled = undo.disabled = input.readOnly = false
      }
    }
    input.onkeydown = (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault()
        send.click()
      }
    }
    return brief
  }
  function history(t) {
    return (
      (t.transcript.length
        ? `<details><summary>创意讨论 · ${t.transcript.length} 轮</summary>${bubbles(t.transcript)}</details>`
        : '') +
      (t.usage.length
        ? `<details><summary>模型用量</summary>${t.usage.map((u) => `<p>${escape(u.stage)} · ${escape(u.model)} · ${u.duration} ms · ${u.total ?? '未知'} tokens · ${amount(u.usd)}</p>`).join('')}</details>`
        : '')
    )
  }
  function insights({ quota: q, loading: l, generation: g, usage: u, performance: perf }) {
    const rate = l.attempts ? Math.round((l.loaded / l.attempts) * 100) + '%' : '暂无数据'
    return `<details class="insights"><summary>生成与加载统计 · 账号额度</summary>
   <p>平均生成耗时 ${g.avgMs == null ? '暂无数据' : (g.avgMs / 1000).toFixed(2) + ' 秒'} · 加载成功率 ${rate}（${l.loaded} / ${l.attempts}）</p>
   ${perf.samples ? `<p>平均可玩耗时 ${perf.avgMs} ms（${perf.samples} 次成功采样） · 接收正文 ${perf.bytes.toLocaleString()} 字节 · 复用 ${perf.reused.toLocaleString()} 字节</p>` : ''}
   <p>模型响应 ${u.calls} 次 · ${u.metered} 次返回用量，共 ${u.tokens ?? '—'} tokens · 估算费用 ${amount(u.usd)}（已计价 ${u.priced} 次）</p>
   <p>排队或运行中 ${q.active} / ${q.maxActive} · 近 24 小时模型任务 ${q.models} / ${q.maxModels} · 上传 ${mb(q.bytes)} / ${mb(q.maxBytes)} MB</p>
   <small>耗时统计已结束任务，含排队。加载统计成功与失败事件。用量仅含启用记录后返回的响应，估算金额以服务商账单为准。</small></details>`
  }
  function reasonForm(title, action, submit) {
    modal(
      `<h2>${escape(action)} · ${escape(title)}</h2><form id="decision"><label>原因<textarea required name="reason" maxlength="160" rows="3"></textarea></label><p role="alert" class="error"></p><button class="primary wide">确认${escape(action)}</button></form>`,
    )
    const form = dialog.querySelector('form')
    form.onsubmit = async (e) => {
      e.preventDefault()
      const button = form.querySelector('button')
      button.disabled = true
      try {
        await submit(form.elements.reason.value)
        dialog.close()
      } catch (e) {
        form.querySelector('.error').textContent = e.message
        button.disabled = false
      }
    }
  }
  function report(g) {
    if (!getUser()) return login(location.hash.slice(1))
    reasonForm(g.title, '举报', async (reason) => {
      await request('games/' + g.game + '/report', { reason, version: g.id })
      toast('已提交举报，等待审核')
    })
  }
  async function review(signal) {
    const { games, pending, log } = await request('review')
    if (signal.aborted) return
    main.innerHTML = `<section class="library"><div class="bar"><h2>作品审核</h2><a href="#mine">我的作品</a></div>
  <p class="note">${pending.length} 条待处理 · 下架会关闭公开入口，作者仍可编辑草稿。</p>
  <details><summary>最近操作</summary>${log.map((d) => `<p>${new Date(d.time).toLocaleString()} · ${escape(d.name)} · ${actions[d.action]}《${escape(d.title)}》 · ${escape(d.reason)}</p>`).join('') || '<p>暂无记录</p>'}</details>
  ${games
    .map(
      (g, i) => `<article class="panel review"><h3>${escape(g.title)} · ${escape(g.author)}</h3>
  ${g.held ? `<p>已下架 · ${escape(g.held)}</p>` : `<a href="#game/${g.id}">打开作品 ↗</a>`}
  ${pending
    .filter((r) => r.game === g.id)
    .map((r) => `<p>${r.version === g.version ? '当前版本' : '旧版本'} · ${escape(r.reason)}</p>`)
    .join('')}
  <div class="shortcuts">${(g.held ? ['restore'] : g.pending ? ['hold', 'dismiss'] : ['hold']).map((a) => `<button data-review="${i}" data-action="${a}">${actions[a]}</button>`).join('')}</div></article>`,
    )
    .join('')}</section>`
    main.querySelectorAll('[data-review]').forEach(
      (btn) =>
        (btn.onclick = () => {
          const g = games[btn.dataset.review],
            action = btn.dataset.action
          reasonForm(g.title, actions[action], async (reason) => {
            await request('games/' + g.id + '/review', {
              action,
              reason,
              version: g.version,
              through: String(pending[0]?.seq || 0),
            })
            toast('审核已保存')
            await review(signal)
          })
        }),
    )
  }
  return { conversation, png, history, insights, report, review }
}

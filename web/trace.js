const format = (n) => Number(n).toLocaleString('zh-CN')
export function runtimeTrace(meta, objects, m, escape) {
  const duration = m.manifestMs + m.bundleMs + m.bootMs
  const order = ['manifest.json', 'game.js', 'scene.png', 'sprite.png']
  return `<summary>运行信息 · ${duration} ms · ${objects.length} 个文件已校验</summary>
 <div class="trace-info">
   <div class="trace-times">${[
     ['清单校验', m.manifestMs],
     ['资源读取', m.bundleMs],
     ['沙箱启动', m.bootMs],
   ]
     .map(([label, n]) => `<span>${label}<b>${format(n)} ms</b></span>`)
     .join('')}</div>
   <p>从加载清单到可操作 · 本次接收 ${format(m.bytes)} 字节，复用 ${format(m.reused)} 字节。只统计响应正文。</p>
   <p>版本 <code>${escape(meta.id)}</code></p>
   <p>清单地址 <code>/api/versions/${escape(meta.id)}/manifest.json</code></p>
   <h3>对象存储 · SHA-256</h3>
   <ul>${objects
     .sort((a, b) => order.indexOf(a.name) - order.indexOf(b.name))
     .map(
       (o) =>
         `<li><b>${escape(o.name)}</b><span>${o.reused ? '304 · 已复用' : '200 · 已下载'} · ${format(o.size)} B</span>
   <code>X-Object-Key　${escape(o.key || '未提供')}<br>SHA-256　${escape(o.digest)}</code></li>`,
     )
     .join('')}</ul>
 </div>`
}
const phases = ['玩法规划', '关卡设计', '自动试玩', '构建上传']
const stageIndex = {
  规划: 0,
  玩法规划: 0,
  校验: 1,
  关卡设计: 1,
  平衡: 2,
  试玩检查: 2,
  关卡调整: 2,
  关卡: 3,
  构建: 3,
  上传: 4,
  发布: 4,
}
export function workflow(t, escape) {
  const failed = t.status === 'failed'
  const resumed = t.steps.find((s) => s.stage === '恢复' && s.detail.startsWith('复用'))
  let phase = 0
  const steps = t.steps.filter((s) => s.stage !== '发布')
  for (const s of steps) {
    if (s.stage === '恢复' && s.detail.startsWith('复用'))
      phase = s.detail.includes('重新试玩') ? 2 : 1
    else if (stageIndex[s.stage] != null) phase = stageIndex[s.stage]
  }
  const done = t.status === 'succeeded'
  const waiting = t.status === 'pending'
  const start = t.created
  const elapsed = (Math.max(0, (t.finished || Date.now()) - start) / 1000).toFixed(1)
  const retry =
    t.checkpoint === 'level'
      ? '重试可沿用玩法和关卡，重新试玩、构建和上传。'
      : t.checkpoint === 'plan'
        ? '玩法已保存，重试可从关卡设计继续。'
        : '重试将从玩法规划开始。'
  const message = failed
    ? escape(t.error)
    : waiting
      ? '任务已进入队列'
      : done
        ? '已生成可玩版本'
        : escape(steps.at(-1)?.detail || '正在读取任务')
  const hasTrial = steps.some((s) => s.stage === '试玩检查')
  return `<div class="flow">
 <div class="flow-head"><b>${t.provider === 'model' ? '模型生成' : '本地生成'}</b><span>${done || failed ? '总用时' : '已等待'} ${elapsed} 秒 · 含排队</span></div>
 <ol>${phases
   .map((label, i) => {
     const state = waiting
       ? 'later'
       : i === 2 && !hasTrial && done
         ? 'absent'
         : done || i < phase
           ? 'done'
           : i === phase
             ? failed
               ? 'error'
               : 'active'
             : 'later'
     const hint = {
       later: '待执行',
       done: '通过',
       absent: '无记录',
       active: '进行中',
       error: '未完成',
     }[state]
     return `<li class="flow-${state}"><span>${label}</span><small>${hint}</small></li>`
   })
   .join('')}</ol>
 ${!done ? `<p role="status">${message}</p>` : ''}
 ${resumed ? `<p>${escape(resumed.detail)}</p>` : ''}
 ${failed ? `<p>${retry}</p>` : ''}
 ${t.parent ? `<a href="#task/${escape(t.parent)}">查看上一次失败记录 ↗</a>` : ''}
 </div>`
}

export function describeStep(s, escape) {
  const plain = '<p>' + escape(s.detail) + '</p>'
  if (s.stage !== '校验') return plain
  try {
    const plan = JSON.parse(s.detail)
    const mode = { jump: '跳跃', dodge: '闪避', catch: '收集', tap: '点按' }[plan.mode]
    const theme = {
      forest: '森林',
      space: '太空',
      sea: '海湾',
      desert: '沙漠',
      neon: '霓虹城市',
      moon: '月夜',
    }[plan.theme]
    if (!mode || !theme) return plain
    const summary = [
      theme,
      mode + ' ' + plan.goal + (plan.mode === 'dodge' ? ' 秒' : ' 次'),
      plan.lives + ' 条命',
      '速度 ' + plan.speed + ' / 5',
      '间隔 ' + plan.interval + ' 毫秒',
    ]
    return (
      '<p>交给关卡设计器的规则　' +
      escape(summary.join(' · ')) +
      '</p><details><summary>查看规则 JSON</summary><code>' +
      escape(s.detail) +
      '</code></details>'
    )
  } catch {
    return plain
  }
}

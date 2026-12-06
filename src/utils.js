// 前端公共纯工具函数（跨组件与 composables 共用）

export function perfNow() {
  return (typeof performance !== 'undefined' && typeof performance.now === 'function')
    ? performance.now()
    : Date.now()
}

export function toolResultText(value) {
  if (value == null) return ''
  if (typeof value === 'string') return value
  if (Array.isArray(value.content)) {
    return value.content.map(x => (x && typeof x.text === 'string' ? x.text : '')).filter(Boolean).join('\n')
  }
  try { return JSON.stringify(value, null, 2) } catch (_) { return String(value) }
}

export function extractSubagents(tools, isRunning) {
  const out = []
  for (const t of (tools || [])) {
    if (!t || t.name !== 'subagent') continue
    const text = toolResultText(t.result)
    let status = 'running'
    if (t.result != null) {
      status = t.isError ? 'error' : (/已取消/.test(text) ? 'cancelled' : 'done')
    } else if (!isRunning) {
      status = 'stopped'
    }
    out.push({
      id: t.id || ('sub-' + out.length),
      task: (t.args && (t.args.task || t.args.prompt)) || '',
      status,
      result: text,
      durationMs: t.durationMs || 0,
    })
  }
  return out
}

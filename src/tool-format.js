// 工具调用呈现与终端输出清洗（纯函数，零依赖）
// 统一输入摘要优先级，避免把完整 JSON 直接铺在对话流里

const PATH_KEYS = ['path', 'file_path', 'filePath', 'file']
const SEARCH_KEYS = ['pattern', 'query', 'q']
const SHELL_TOOLS = new Set(['bash', 'powershell'])
const SEARCH_TOOLS = new Set(['grep', 'find', 'search', 'glob'])

let ANSI_RE
try {
  // 宽度可选的 CSI / OSC / 字符集切换等常见终端序列
  ANSI_RE = new RegExp(
    [
      '[\\u001B\\u009B][[\\]()#;?]*(?:(?:(?:[a-zA-Z\\d]*(?:;[-a-zA-Z\\d\\/#&.:=?%@~_]+)*)?\\u0007)',
      '(?:(?:\\d{1,4}(?:;\\d{0,4})*)?[\\dA-PR-TZcf-nq-uy=><~]))',
      '|\\u001B\\][^\\u0007\\u001B]*(?:\\u0007|\\u001B\\\\)',
      '|\\u001B[P^_].*?\\u001B\\\\',
      '|\\u001B[@-Z\\\\-_]',
    ].join('|'),
    'g',
  )
} catch (_) {
  ANSI_RE = null
}

// 终端转义码清洗：保留换行与可读文本，避免把控制序列渲染进对话流
export function stripAnsi(text) {
  let s = String(text == null ? '' : text)
  if (ANSI_RE) s = s.replace(ANSI_RE, '')
  // 退格与回车：保留最终可见内容；\\r\\n 统一为 \\n
  s = s.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
  // 兜底清掉残余 ESC 与其它 C0 控制字符（保留 \\n \\t）
  s = s.replace(/\u001B/g, '')
  s = s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
  return s
}

// 隐私友好的路径缩写：不读取真实 home，只按常见形态把用户名段折叠为 ~
export function shortenHomePath(p) {
  const raw = String(p == null ? '' : p)
  if (!raw) return ''
  return raw
    .replace(/^([A-Za-z]:[\\/]Users[\\/][^\\/]+)(?=[\\/]|$)/, '~')
    .replace(/^\/(?:home|Users)\/[^/]+(?=\/|$)/, '~')
}

function isScalar(v) {
  return v == null || typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean'
}

function scalarText(v) {
  if (v == null) return 'null'
  return String(v)
}

function firstDefined(obj, keys) {
  for (const k of keys) {
    if (Object.prototype.hasOwnProperty.call(obj, k) && obj[k] != null && obj[k] !== '') return obj[k]
  }
  return undefined
}

// 工具输入单行摘要：grep/find 优先 pattern → command → path → query → 首个标量
export function toolInputPreview(tool) {
  const t = (tool && typeof tool === 'object') ? tool : {}
  const args = (t.args && typeof t.args === 'object' && !Array.isArray(t.args)) ? t.args : null
  const name = String(t.name || t.toolName || '')
  if (!args) return ''
  const pick = keys => {
    const v = firstDefined(args, keys)
    if (v === undefined) return undefined
    return Array.isArray(v) ? v.filter(isScalar).map(scalarText).join(' ') : scalarText(v)
  }

  let value
  if (SEARCH_TOOLS.has(name)) {
    value = pick(['pattern'])
      ?? pick(['command'])
      ?? pick(PATH_KEYS)
      ?? pick(SEARCH_KEYS)
  } else if (SHELL_TOOLS.has(name)) {
    value = pick(['command', 'script', 'cmd'])
  } else {
    value = pick(['command'])
      ?? pick(PATH_KEYS)
      ?? pick(SEARCH_KEYS)
  }

  if (value === undefined) {
    // 回退：首个标量或纯标量数组
    for (const v of Object.values(args)) {
      if (isScalar(v)) { value = scalarText(v); break }
      if (Array.isArray(v) && v.length && v.every(isScalar)) { value = v.map(scalarText).join(' '); break }
    }
  }
  if (value === undefined) return ''
  return shortenHomePath(String(value).replace(/\s+/g, ' ').trim()).slice(0, 180)
}

// 全标量对象 → 双列键值表；含嵌套对象/数组则返回 null（调用方回退完整 JSON）
export function extractScalarFields(args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return null
  const entries = Object.entries(args)
  if (!entries.length) return null
  const out = []
  for (const [key, value] of entries) {
    if (!isScalar(value)) return null
    out.push([key, value == null ? 'null' : String(value)])
  }
  return out
}

// 仅从成功的 write/edit 工具提取去重文件路径（绝不猜正文）
export function extractWrittenFiles(tools) {
  const out = []
  const seen = new Set()
  for (const t of (Array.isArray(tools) ? tools : [])) {
    if (!t || t.isError) continue
    const name = String(t.name || t.toolName || '')
    if (name !== 'write' && name !== 'edit') continue
    // 未产生结果的工具视为未完成，不计入本轮写入
    if (t.result === undefined || t.result === null) continue
    const args = (t.args && typeof t.args === 'object') ? t.args : {}
    const raw = firstDefined(args, PATH_KEYS)
    if (typeof raw !== 'string' || !raw.trim()) continue
    const p = raw.trim()
    if (seen.has(p)) continue
    seen.add(p)
    out.push(p)
    if (out.length >= 30) break
  }
  return out
}

// 进程/工具折叠策略：报错或中止且无正文时保持展开，避免隐藏排查线索
export function shouldCollapseProcess(msg, isRunningLast) {
  const m = (msg && typeof msg === 'object') ? msg : {}
  if (isRunningLast) return false
  const hasBody = !!(m.text && String(m.text).trim()) ||
    (Array.isArray(m.images) && m.images.length > 0) ||
    (Array.isArray(m.imagePaths) && m.imagePaths.length > 0)
  if (!hasBody && (m.error || m.aborted || m.interrupted)) return false
  return true
}

// 紧凑数字：1200 → 1.2k，8900 → 8.9k，1200000 → 1.2M
export function fmtCompactNumber(n) {
  const v = Number(n)
  if (!Number.isFinite(v) || v <= 0) return ''
  if (v >= 1000000) return (v / 1000000).toFixed(1).replace(/\.0$/, '') + 'M'
  if (v >= 1000) return (v / 1000).toFixed(1).replace(/\.0$/, '') + 'k'
  return String(Math.round(v))
}

export function fmtCost(n) {
  const v = Number(n)
  if (!Number.isFinite(v) || v <= 0) return ''
  if (v >= 1) return '$' + v.toFixed(2)
  if (v >= 0.01) return '$' + v.toFixed(3)
  return '$' + v.toFixed(4)
}

export function fmtDuration(ms) {
  const v = Number(ms)
  if (!Number.isFinite(v) || v <= 0) return ''
  if (v < 1000) return Math.round(v) + 'ms'
  const s = v / 1000
  return (s >= 100 ? Math.round(s) : s.toFixed(1).replace(/\.0$/, '')) + 's'
}

// 单条回复 Usage 行：[已停止 · ]↑输入 ↓输出 R缓存读 W缓存写 $费用 · 12s
export function formatUsageLine(usage, opts) {
  const o = opts || {}
  const u = (usage && typeof usage === 'object') ? usage : {}
  const parts = []
  const input = fmtCompactNumber(u.input)
  const output = fmtCompactNumber(u.output)
  const reasoning = fmtCompactNumber(u.reasoning)
  const cacheRead = fmtCompactNumber(u.cacheRead)
  const cacheWrite = fmtCompactNumber(u.cacheWrite)
  if (input) parts.push('↑' + input)
  if (output) parts.push('↓' + output)
  // R = 缓存读取（无缓存读时退化为 reasoning 展示），W = 缓存写入
  const read = cacheRead || reasoning
  if (read) parts.push('R' + read)
  if (cacheWrite) parts.push('W' + cacheWrite)
  const cost = fmtCost(u.cost && u.cost.total)
  if (cost) parts.push(cost)
  const dur = fmtDuration(o.durationMs)
  if (dur) parts.push(parts.length ? '· ' + dur : dur)
  if (!parts.length) return ''
  return (o.aborted ? '已停止 · ' : '') + parts.join(' ')
}

// 工具三态：running 中性色，结束按成败切绿/红；独立于消息重渲染
export function toolState(tool) {
  const t = (tool && typeof tool === 'object') ? tool : {}
  if (t.result === undefined || t.result === null) return 'running'
  return t.isError ? 'error' : 'ok'
}

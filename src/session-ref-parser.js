// 会话引用折叠块（<session-reference>）解析与预算规划（纯函数）
// 仅配对带属性的标签，按嵌套深度取最外层闭标签；与 /skill: 等参数共存

export const REF_CLOSE = '</session-reference>'
export const MAX_REF_CHARS = 16000
export const MAX_REF_TOTAL = 24000
export const MAX_REFS = 3

function decodeEntities(s) {
  return String(s || '')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
}

function escapeAttr(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

export function parseReferenceAttrs(attrText) {
  const attrs = {}
  const re = /([A-Za-z_][\w:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g
  let m
  while ((m = re.exec(String(attrText || ''))) !== null) {
    attrs[m[1].toLowerCase()] = decodeEntities(m[2] != null ? m[2] : m[3] != null ? m[3] : m[4])
  }
  return attrs
}

// 构造引用块：标题/id/messages 写入属性，正文保持可读；正文中的闭标签转义防止提前截断
export function buildSessionReference({ title, id, messageCount, excerpt }) {
  const t = escapeAttr(String(title || '历史会话').slice(0, 120))
  const safeId = escapeAttr(String(id || '').slice(0, 120))
  const count = Math.max(0, Number(messageCount) || 0)
  const body = String(excerpt || '').replace(/<\/session-reference>/gi, '&lt;/session-reference&gt;')
  return `<session-reference title="${t}" id="${safeId}" messages="${count}">\n${body}\n</session-reference>`
}

// 从文本中拆出引用块；未闭合/错配的标签保留在原文并记录 errors
export function splitSessionReferences(text) {
  const src = String(text == null ? '' : text)
  const references = []
  const errors = []
  const removeRanges = []
  const openRe = /<session-reference\b([^>]*)>/gi
  let depth = 0
  let outerStart = -1
  let outerAttrs = ''
  let pos = 0
  while (pos < src.length) {
    openRe.lastIndex = pos
    const om = openRe.exec(src)
    const cm = src.toLowerCase().indexOf(REF_CLOSE, pos)
    if (om && (cm < 0 || om.index < cm)) {
      if (/\/>\s*$/.test(om[0])) {
        if (depth === 0) errors.push({ type: 'self-closing', at: om.index })
        pos = om.index + om[0].length
        continue
      }
      if (depth === 0) { outerStart = om.index; outerAttrs = om[1] }
      depth++
      pos = om.index + om[0].length
      continue
    }
    if (cm < 0) break
    if (depth === 0) {
      errors.push({ type: 'unmatched-close', at: cm })
      pos = cm + REF_CLOSE.length
      continue
    }
    depth--
    const end = cm + REF_CLOSE.length
    if (depth === 0) {
      const attrs = parseReferenceAttrs(outerAttrs)
      const bodyStart = src.indexOf('>', outerStart) + 1
      references.push({
        title: attrs.title || '历史会话',
        id: attrs.id || '',
        messageCount: Number(attrs.messages) || 0,
        body: src.slice(bodyStart, cm).trim(),
        raw: src.slice(outerStart, end),
        start: outerStart,
        end,
      })
      removeRanges.push([outerStart, end])
    }
    pos = end
  }
  if (depth > 0) errors.push({ type: 'unclosed', at: outerStart })
  let rest = src
  for (let i = removeRanges.length - 1; i >= 0; i--) {
    const [a, b] = removeRanges[i]
    rest = rest.slice(0, a) + rest.slice(b)
  }
  rest = rest.replace(/\n{3,}/g, '\n\n').trim()
  return { references, text: rest, errors }
}

// 多引用总预算：单会话 16k，总量 24k，最多 3 个；超限按完整轮次截断由 excerptFor 负责
export function planReferenceBudget(list, opts) {
  const o = opts || {}
  const per = Math.max(500, Math.min(MAX_REF_CHARS, Number(o.perSession) || MAX_REF_CHARS))
  const total = Math.max(per, Math.min(MAX_REF_TOTAL, Number(o.total) || MAX_REF_TOTAL))
  const max = Math.max(1, Math.min(MAX_REFS, Number(o.max) || MAX_REFS))
  const selected = []
  const dropped = []
  let used = 0
  for (const item of (Array.isArray(list) ? list : [])) {
    if (selected.length >= max || used >= total) { dropped.push(item); continue }
    // 预算取「单会话上限 / 实际需要的字符 / 剩余总量」三者最小值
    const need = Number(item && item.chars) > 0 ? Number(item.chars) : per
    const budget = Math.min(per, need, total - used)
    if (budget < 200) { dropped.push(item); continue }
    selected.push({ ...item, budget })
    used += budget
  }
  return { selected, dropped, used, total }
}

// 从输入文本追加引用块：已有 /skill: 参数时把引用块放到参数之后，避免打断技能解析
export function appendSessionReference(draft, refBlock) {
  const text = String(draft == null ? '' : draft)
  const block = String(refBlock || '').trim()
  if (!block) return text
  if (!text.trim()) return block
  return `${text.trimEnd()}\n\n${block}`
}

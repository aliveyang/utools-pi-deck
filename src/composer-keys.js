// 输入区按键机（纯函数）：统一 IME 宽限、菜单优先级、发送键、历史回溯与运行结束防误触
export const RUN_END_CLICK_GUARD_MS = 600

// 光标前的 token 触发：/ 技能、@ 文件、# 会话引用
export function detectTokenTrigger(text, caret) {
  const v = String(text == null ? '' : text)
  const pos = Math.max(0, Math.min(v.length, Number.isFinite(caret) ? caret : v.length))
  const before = v.slice(0, pos)
  const m = /(?:^|[\s(（])([\/@#])([^\s]*)$/.exec(before)
  if (!m) return null
  const marker = m[1]
  const query = m[2] || ''
  const start = before.lastIndexOf(marker)
  return { kind: marker, query, start }
}

// 首字符 ! 进入 Shell 模式（其后整行作为命令）
export function isShellMode(text) {
  return String(text == null ? '' : text).startsWith('!')
}

export function shellCommandOf(text) {
  const v = String(text == null ? '' : text)
  return v.startsWith('!') ? v.slice(1).trim() : ''
}

function isComposing(e) {
  return !!(e && (e.isComposing || e.keyCode === 229))
}

// 运行刚结束的鼠标点击防误触；键盘激活永远放行
export function guardRunEndClick(lastRunEndAt, now, source) {
  if (source !== 'mouse') return false
  const last = Number(lastRunEndAt) || 0
  if (!last) return false
  return (Number(now) || Date.now()) - last < RUN_END_CLICK_GUARD_MS
}

// 返回动作：none | send | send-shell | cancel | menu-up | menu-down | menu-accept | menu-close | history-prev | history-next
export function resolveComposerKey(state, event) {
  const s = state || {}
  const e = event || {}
  const key = String(e.key || '')
  if (isComposing(e)) return { action: 'none', reason: 'ime' }

  const menuOpen = !!s.menuOpen
  const menuCount = Math.max(0, Number(s.menuCount) || 0)
  const menuIndex = Math.max(0, Number(s.menuIndex) || 0)

  if (key === 'Escape') {
    return { action: menuOpen ? 'menu-close' : 'cancel' }
  }
  if (menuOpen) {
    if (key === 'ArrowDown') return { action: 'menu-down', index: menuCount ? (menuIndex + 1) % menuCount : 0 }
    if (key === 'ArrowUp') return { action: 'menu-up', index: menuCount ? (menuIndex - 1 + menuCount) % menuCount : 0 }
    if (key === 'Tab') return { action: 'menu-accept', index: menuIndex }
    if (key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.metaKey) return { action: 'menu-accept', index: menuIndex }
    // 菜单展开时其余按键交给输入框（输入内容会实时过滤）
    return { action: 'none', reason: 'menu-open' }
  }

  const text = String(s.text == null ? '' : s.text)
  const ctrl = !!(e.ctrlKey || e.metaKey)
  const mode = s.sendKeyMode === 'enter' ? 'enter' : 'ctrl'

  if (key === 'Enter') {
    const wantsSend = mode === 'enter' ? (!e.shiftKey && !ctrl) : (ctrl && !e.shiftKey)
    if (wantsSend) {
      return { action: isShellMode(text) ? 'send-shell' : 'send' }
    }
    return { action: 'none' }
  }

  // 空草稿时上下键回溯历史
  if (!text.trim() && (key === 'ArrowUp' || key === 'ArrowDown')) {
    const len = Math.max(0, Number(s.historyLength) || 0)
    if (!len) return { action: 'none' }
    const idx = Number.isFinite(Number(s.historyIndex)) ? Number(s.historyIndex) : -1
    if (key === 'ArrowUp') {
      const next = idx < 0 ? 0 : Math.min(len - 1, idx + 1)
      return { action: 'history-prev', index: next }
    }
    const next = idx <= 0 ? -1 : idx - 1
    return { action: 'history-next', index: next }
  }
  return { action: 'none' }
}

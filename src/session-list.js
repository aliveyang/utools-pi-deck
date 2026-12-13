// 项目会话分页：默认 6 条，每次「展开更多」追加 20 条；当前会话始终可见
export const SESSION_PAGE = 6
export const SESSION_PAGE_STEP = 20

export function sessionPage(list, opts) {
  const o = opts || {}
  const all = Array.isArray(list) ? list : []
  const page = Number.isFinite(o.page) && o.page > 0 ? o.page : SESSION_PAGE
  const step = Number.isFinite(o.step) && o.step > 0 ? o.step : SESSION_PAGE_STEP
  const expanded = Math.max(0, Number(o.expanded) || 0)
  const activeId = o.activeId ? String(o.activeId) : ''
  const activeIndex = activeId ? all.findIndex(s => s && s.id === activeId) : -1
  const limit = Math.max(page + expanded * step, activeIndex >= 0 ? activeIndex + 1 : 0)
  const items = all.slice(0, limit)
  return {
    items,
    shown: items.length,
    total: all.length,
    remaining: Math.max(0, all.length - items.length),
  }
}

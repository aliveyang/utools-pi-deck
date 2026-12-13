import { describe, it, expect } from 'vitest'
import { sessionPage, SESSION_PAGE, SESSION_PAGE_STEP } from '../src/session-list.js'

const make = n => Array.from({ length: n }, (_, i) => ({ id: 's' + i }))

describe('项目会话分页', () => {
  it('默认展示 6 条并给出剩余数量', () => {
    const r = sessionPage(make(10))
    expect(SESSION_PAGE).toBe(6)
    expect(r.items).toHaveLength(6)
    expect(r.remaining).toBe(4)
  })

  it('每次展开追加 20 条', () => {
    const list = make(50)
    expect(SESSION_PAGE_STEP).toBe(20)
    expect(sessionPage(list, { expanded: 1 }).items).toHaveLength(26)
    expect(sessionPage(list, { expanded: 2 }).items).toHaveLength(46)
    expect(sessionPage(list, { expanded: 3 }).remaining).toBe(0)
  })

  it('当前会话排在折叠线之后时仍保持可见', () => {
    const list = make(30)
    const r = sessionPage(list, { activeId: 's12' })
    expect(r.items).toHaveLength(13)
    expect(r.items[12].id).toBe('s12')
    expect(r.remaining).toBe(17)
  })

  it('少于 6 条时不显示展开入口', () => {
    const r = sessionPage(make(3))
    expect(r.items).toHaveLength(3)
    expect(r.remaining).toBe(0)
  })
})

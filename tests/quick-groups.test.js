import { describe, it, expect, beforeEach } from 'vitest'
import { loadQuickGroups, saveQuickGroups, normalizeQuickGroup, newQuickGroup, resolveQuickModel } from '../src/quick/groups.js'

describe('quick/groups.js 快速分组的增删与规范化', () => {
  beforeEach(() => { localStorage.clear() })

  it('没有保存过分组时返回三个默认分组', () => {
    expect(loadQuickGroups().map(g => g.id)).toEqual(['q-chat', 'q-translate', 'q-image'])
  })

  it('保存后以用户列表为准，不再自动补回被删除的默认分组', () => {
    saveQuickGroups([
      { id: 'q-chat', kind: 'chat', name: '我的对话' },
      { id: 'q-custom', kind: 'translate', name: '技术翻译', targetLang: '英文' },
    ])
    const list = loadQuickGroups()
    expect(list.map(g => g.id)).toEqual(['q-chat', 'q-custom'])
    expect(list[1].targetLang).toBe('英文')
  })

  it('新建分组生成唯一 id，并按类型写入默认值', () => {
    const a = newQuickGroup('translate')
    const b = newQuickGroup('image')
    expect(a.kind).toBe('translate')
    expect(a.targetLang).toBe('中英互译')
    expect(b.kind).toBe('image')
    expect(b.size).toBe('1024x1024')
    expect(a.id).not.toBe(b.id)
  })

  it('规范化会裁剪名称、数量与未知类型/尺寸', () => {
    const g = normalizeQuickGroup({ id: 'q-x', kind: 'unknown', name: '  ' + 'a'.repeat(40), n: 9, size: 'bad' })
    expect(g.kind).toBe('chat')
    expect(g.name).toHaveLength(30)
    expect(g.n).toBe(4)
    expect(g.size).toBe('1024x1024')
  })

  it('模型解析：分组优先、供应商回落、生图单独字段', () => {
    const provider = { model: 'provider-chat', imageModel: 'provider-image' }
    expect(resolveQuickModel({ kind: 'chat', model: 'group-chat' }, provider)).toBe('group-chat')
    expect(resolveQuickModel({ kind: 'chat', model: '' }, provider)).toBe('provider-chat')
    expect(resolveQuickModel({ kind: 'translate', model: '  ' }, provider)).toBe('provider-chat')
    expect(resolveQuickModel({ kind: 'image', imageModel: 'group-image' }, provider)).toBe('group-image')
    expect(resolveQuickModel({ kind: 'image', model: 'group-chat' }, provider)).toBe('provider-image')
    expect(resolveQuickModel(null, null)).toBe('')
  })
})

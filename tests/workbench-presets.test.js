import { describe, it, expect } from 'vitest'
import { TOOL_PRESETS, PRESET_LABEL, PRESET_LIST, presetOf, makeTool } from '../src/workbench-presets.js'

describe('presetOf 反推预设名', () => {
  it('四个预设各归其位', () => {
    expect(presetOf(TOOL_PRESETS.text)).toBe('text')
    expect(presetOf(TOOL_PRESETS.read)).toBe('read')
    expect(presetOf(TOOL_PRESETS.edit)).toBe('edit')
    expect(presetOf(TOOL_PRESETS.full)).toBe('full')
  })

  it('任一字段偏离即自定义', () => {
    expect(presetOf({ ...TOOL_PRESETS.read, list: ['read'] })).toBe('custom')
    expect(presetOf({ ...TOOL_PRESETS.read, mcp: 'all' })).toBe('custom')
    expect(presetOf({ ...TOOL_PRESETS.read, trust: true })).toBe('custom')
    expect(presetOf(null)).toBe('read')
  })
})

describe('makeTool 预设工厂', () => {
  it('返回安全默认值且不共享数组', () => {
    const a = makeTool('read')
    const b = makeTool('read')
    expect(a.list).toEqual(TOOL_PRESETS.read.list)
    expect(a.mcp).toBe('off')
    expect(a.ext).toBe(false)
    expect(a.trust).toBe(false)
    a.list.push('bash')
    expect(b.list).not.toContain('bash')
  })

  it('未知预设回退只读', () => {
    expect(makeTool('unknown').list).toEqual(TOOL_PRESETS.read.list)
  })
})

describe('PRESET_LIST / PRESET_LABEL', () => {
  it('四档预设与自定义标签完整', () => {
    expect(PRESET_LIST.map(p => p.id)).toEqual(['text', 'read', 'edit', 'full'])
    expect(PRESET_LABEL.custom).toBe('自定义')
  })
})

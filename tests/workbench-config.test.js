import { describe, it, expect, beforeEach } from 'vitest'
import {
  DEFAULT_WORKBENCH_DEFAULTS, loadWorkbenchDefaults, saveWorkbenchDefaults,
  loadLastChoice, saveLastChoice, resolveNewSessionConfig, buildWorkbenchTool,
  normalizeWorkbenchDefaults,
} from '../src/workbench-config.js'

function makeStore() {
  const map = new Map()
  return {
    getItem: k => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)) },
    removeItem: k => { map.delete(k) },
  }
}

describe('工作台默认配置', () => {
  let store
  beforeEach(() => {
    store = makeStore()
    globalThis.window = { utools: { dbStorage: store } }
    globalThis.localStorage = store
  })

  it('缺省值安全：只读预设、标准审批、MCP 关闭', () => {
    const d = loadWorkbenchDefaults()
    expect(d).toEqual(DEFAULT_WORKBENCH_DEFAULTS)
    expect(d.toolPreset).toBe('read')
    expect(d.approvalMode).toBe('standard')
    expect(d.mcp).toBe('off')
  })

  it('保存往返并过滤非法枚举', () => {
    saveWorkbenchDefaults({ toolPreset: 'full', approvalMode: 'yolo', mcp: 'all', skills: 'bad', ext: true })
    const d = loadWorkbenchDefaults()
    expect(d.toolPreset).toBe('full')
    expect(d.approvalMode).toBe('yolo')
    expect(d.mcp).toBe('all')
    expect(d.skills).toBe(DEFAULT_WORKBENCH_DEFAULTS.skills)
    expect(d.ext).toBe(true)
    expect(normalizeWorkbenchDefaults({ toolPreset: 'nope' }).toolPreset).toBe('read')
  })

  it('最近选择优先于全局默认，清空后回落', () => {
    saveWorkbenchDefaults({ toolPreset: 'read', model: 'm-default', thinking: 'low', skills: 'all', mcp: 'off' })
    saveLastChoice({ toolPreset: 'edit', model: 'm-last', thinking: 'high', mcp: 'all' })
    const { config, overrides } = resolveNewSessionConfig('/ws')
    expect(config.cwd).toBe('/ws')
    expect(config.model).toBe('m-last')
    expect(config.thinking).toBe('high')
    expect(overrides.toolPreset).toBe('edit')
    expect(overrides.mcp).toBe('all')
    expect(config.tool.list).toContain('write')

    saveLastChoice({ toolPreset: '', model: '' })
    const next = resolveNewSessionConfig('/ws')
    expect(next.overrides.toolPreset).toBeUndefined()
    expect(next.config.model).toBe('m-default')
    expect(next.config.tool.list).not.toContain('write')
  })

  it('审批策略不随最近选择跨会话继承', () => {
    saveWorkbenchDefaults({ approvalMode: 'standard' })
    saveLastChoice({ approvalMode: 'yolo', toolPreset: 'edit' })
    const { config, overrides } = resolveNewSessionConfig('/ws')
    expect(overrides.approvalMode).toBeUndefined()
    expect(config.approvalMode).toBeUndefined()
    expect(loadWorkbenchDefaults().approvalMode).toBe('standard')
    // 全局默认显式设为完全自主时仍作为默认生效（由设置页二次确认）
    saveWorkbenchDefaults({ approvalMode: 'yolo' })
    expect(loadWorkbenchDefaults().approvalMode).toBe('yolo')
  })

  it('buildWorkbenchTool 合并全局高级项', () => {
    const t = buildWorkbenchTool({ ...DEFAULT_WORKBENCH_DEFAULTS, toolPreset: 'text', ext: true, context: true, templates: true })
    expect(t.list).toEqual([])
    expect(t.ext).toBe(true)
    expect(t.context).toBe(true)
    expect(t.templates).toBe(true)
    expect(t.trust).toBe(false)
  })
})

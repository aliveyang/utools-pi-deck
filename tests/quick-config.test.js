import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createQuickConfig, PROVIDER_PRESETS } from '../shared/quick-config.cjs'

let dir
let file
let cfg

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pideck-quickcfg-'))
  file = path.join(dir, 'quick.json')
  cfg = createQuickConfig({ file, now: () => 1700000000000 })
})
afterEach(() => {
  try { fs.rmSync(dir, { recursive: true, force: true }) } catch (_) {}
})

describe('quick-config', () => {
  it('首次加载预置四个供应商且不含密钥', () => {
    const state = cfg.getState()
    expect(state.providers).toHaveLength(PROVIDER_PRESETS.length)
    for (const id of ['openai', 'deepseek', 'openrouter', 'ollama']) {
      expect(state.providers.some(p => p.id === id)).toBe(true)
    }
    expect(state.providers.every(p => p.hasKey === false)).toBe(true)
    expect(fs.existsSync(file)).toBe(false) // 纯读取不落盘
  })

  it('保存 Key 后落盘但 state 永不回传原文', () => {
    const r = cfg.saveProvider({ id: 'deepseek', apiKey: 'sk-test-secret', model: 'deepseek-chat' })
    expect(r.ok).toBe(true)
    const raw = fs.readFileSync(file, 'utf8')
    expect(raw).toContain('sk-test-secret')
    expect(JSON.stringify(r)).not.toContain('sk-test-secret')
    expect(JSON.stringify(cfg.getState())).not.toContain('sk-test-secret')
    const ds = cfg.getState().providers.find(p => p.id === 'deepseek')
    expect(ds.hasKey).toBe(true)
    expect(ds.keyKind).toBe('literal')
    expect(cfg.getSecret('deepseek').apiKey).toBe('sk-test-secret')
  })

  it('留空 Key 保留旧值，clearKey 才清除', () => {
    cfg.saveProvider({ id: 'openai', apiKey: 'sk-1' })
    cfg.saveProvider({ id: 'openai', name: 'OpenAI 改名' })
    expect(cfg.getSecret('openai').apiKey).toBe('sk-1')
    cfg.saveProvider({ id: 'openai', clearKey: true })
    expect(cfg.getSecret('openai').apiKey).toBe('')
  })

  it('拒绝命令型凭证、非法 Base URL 与非法标识', () => {
    expect(cfg.saveProvider({ id: 'openai', apiKey: '!echo bad' }).ok).toBe(false)
    expect(cfg.saveProvider({ id: 'custom-1', baseUrl: 'file:///etc/passwd' }).ok).toBe(false)
    expect(cfg.saveProvider({ id: '../evil', baseUrl: 'https://x.test/v1' }).ok).toBe(false)
    expect(cfg.saveProvider({ id: 'custom-2', baseUrl: 'https://x.test/v1', model: '-bad' }).ok).toBe(true)
    expect(cfg.getSecret('custom-2').model).toBe('')
  })

  it('自定义供应商可删除，内置预设不可删除', () => {
    cfg.saveProvider({ id: 'custom-1', name: '中转站', baseUrl: 'https://relay.test/v1', apiKey: 'k' })
    expect(cfg.removeProvider('openai').ok).toBe(false)
    const r = cfg.removeProvider('custom-1')
    expect(r.ok).toBe(true)
    expect(r.state.providers.some(p => p.id === 'custom-1')).toBe(false)
  })

  it('setActive 只接受已存在的供应商', () => {
    expect(cfg.setActive('missing').ok).toBe(false)
    const r = cfg.setActive('deepseek')
    expect(r.ok).toBe(true)
    expect(r.state.activeId).toBe('deepseek')
  })

  it('默认供应商未配置时，保存已配置的供应商会自动接管默认', () => {
    expect(cfg.getState().activeId).toBe('openai')
    const r = cfg.saveProvider({ id: 'deepseek', apiKey: 'sk-test', model: 'deepseek-chat' })
    expect(r.ok).toBe(true)
    expect(r.state.activeId).toBe('deepseek')
  })

  it('默认供应商已配置时，编辑其他供应商不改变默认', () => {
    cfg.saveProvider({ id: 'openai', apiKey: 'sk-openai' })
    cfg.saveProvider({ id: 'deepseek', apiKey: 'sk-deepseek' })
    expect(cfg.getState().activeId).toBe('openai')
  })

  it('旧配置的默认供应商未配置时，加载会自动选用已配置的供应商', () => {
    cfg.saveProvider({ id: 'deepseek', apiKey: 'sk-deepseek' })
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
    raw.activeId = 'openai'
    fs.writeFileSync(file, JSON.stringify(raw))
    expect(cfg.getState().activeId).toBe('deepseek')
  })

  it('拒绝原型污染型供应商 id', () => {
    expect(cfg.removeKey('__proto__').ok).toBe(false)
    expect(cfg.setActive('__proto__').ok).toBe(false)
    expect(cfg.removeProvider('__proto__').ok).toBe(false)
    expect(cfg.getSecret('__proto__')).toBe(null)
    expect(Object.prototype.apiKey).toBeUndefined()
  })

  it('配置损坏时回退默认值而不是抛错', () => {
    fs.writeFileSync(file, '{bad json')
    const state = cfg.getState()
    expect(state.providers.length).toBe(PROVIDER_PRESETS.length)
  })

  it('自定义供应商数量受上限约束', () => {
    for (let i = 1; i <= 17; i++) {
      const r = cfg.saveProvider({ id: `c-${i}`, baseUrl: 'https://x.test/v1' })
      if (!r.ok) {
        expect(r.error).toContain('上限')
        return
      }
    }
    throw new Error('未触发供应商上限')
  })
})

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

  it('更换 Base URL 的协议 / 域名 / 端口时不沿用旧 Key，需重新填写', () => {
    cfg.saveProvider({ id: 'custom-1', baseUrl: 'https://a.test/v1', apiKey: 'k-a' })
    const r = cfg.saveProvider({ id: 'custom-1', baseUrl: 'https://b.test/v1' })
    expect(r.ok).toBe(false)
    expect(r.error).toContain('重新填写')
    expect(cfg.getSecret('custom-1').baseUrl).toBe('https://a.test/v1') // 拒绝时不落盘
    expect(cfg.getSecret('custom-1').apiKey).toBe('k-a')
    // 同 origin 仅改路径：允许
    expect(cfg.saveProvider({ id: 'custom-1', baseUrl: 'https://a.test/v2' }).ok).toBe(true)
    // 换端口、换协议同样算换 origin
    expect(cfg.saveProvider({ id: 'custom-1', baseUrl: 'https://a.test:8443/v1' }).ok).toBe(false)
    expect(cfg.saveProvider({ id: 'custom-1', baseUrl: 'http://a.test/v2' }).ok).toBe(false)
    // 重新填写 Key 或显式清除 Key 后可更换端点
    expect(cfg.saveProvider({ id: 'custom-1', baseUrl: 'https://b.test/v1', apiKey: 'k-b' }).ok).toBe(true)
    expect(cfg.getSecret('custom-1').apiKey).toBe('k-b')
    expect(cfg.saveProvider({ id: 'custom-1', baseUrl: 'https://c.test/v1', clearKey: true }).ok).toBe(true)
    expect(cfg.getSecret('custom-1').apiKey).toBe('')
    // 照提示重新填写同一个 Key 属于显式确认，应允许保存并更新端点
    cfg.saveProvider({ id: 'custom-3', baseUrl: 'https://x.test/v1', apiKey: 'k-same' })
    const same = cfg.saveProvider({ id: 'custom-3', baseUrl: 'https://y.test/v1', apiKey: 'k-same' })
    expect(same.ok).toBe(true)
    expect(cfg.getSecret('custom-3')).toMatchObject({ baseUrl: 'https://y.test/v1', apiKey: 'k-same' })
    // 只传空白仍视为未填写，不能借此更换端点
    expect(cfg.saveProvider({ id: 'custom-3', baseUrl: 'https://z.test/v1', apiKey: '   ' }).ok).toBe(false)
  })

  it('未填写 Key 的供应商（如 Ollama）可直接更换端点', () => {
    cfg.saveProvider({ id: 'ollama', apiKey: '' })
    expect(cfg.getSecret('ollama').apiKey).toBe('')
    expect(cfg.saveProvider({ id: 'ollama', baseUrl: 'http://192.168.1.8:11434/v1' }).ok).toBe(true)
    expect(cfg.getSecret('ollama').baseUrl).toBe('http://192.168.1.8:11434/v1')
  })

  it('快速模式不支持环境变量型 Key：保存被拒，旧配置里的 $VAR 视为未配置', () => {
    expect(cfg.saveProvider({ id: 'openai', apiKey: '$OPENAI_API_KEY' }).ok).toBe(false)
    expect(cfg.saveProvider({ id: 'openai', apiKey: '${OPENAI_API_KEY}' }).ok).toBe(false)
    expect(cfg.getState().providers.find(p => p.id === 'openai').hasKey).toBe(false)
    // 旧版本写入文件的环境变量型值不会被当作字面量发送
    cfg.saveProvider({ id: 'deepseek', apiKey: 'sk-real' })
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
    raw.providers.openai.apiKey = '$OPENAI_API_KEY'
    fs.writeFileSync(file, JSON.stringify(raw))
    const st = cfg.getState().providers.find(p => p.id === 'openai')
    expect(st.hasKey).toBe(false)
    expect(st.keyKind).toBe('none')
    expect(cfg.getSecret('openai').apiKey).toBe('')
  })

  it('拒绝包含换行或控制字符的 apiKey', () => {
    expect(cfg.saveProvider({ id: 'openai', apiKey: 'sk-1\r\nX-Test: 1' }).ok).toBe(false)
    expect(cfg.saveProvider({ id: 'openai', apiKey: 'sk-1\0bad' }).ok).toBe(false)
  })

  it('不命中 Object.prototype 键名（toString / valueOf / hasOwnProperty）', () => {
    expect(cfg.setActive('toString').ok).toBe(false)
    expect(cfg.removeProvider('valueOf').ok).toBe(false)
    expect(cfg.removeKey('hasOwnProperty').ok).toBe(false)
    expect(cfg.getSecret('toString')).toBe(null)
  })
})

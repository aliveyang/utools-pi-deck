// 快速模式供应商配置：保存在本机插件数据目录 quick.json，不进入云同步
// 安全约束：apiKey 只进不出（state 仅回传 hasKey/keyKind），写前原子替换、文件权限 0600
const fs = require('node:fs')
const path = require('node:path')
const localStore = require('./local-store.cjs')

const PROVIDER_ID_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/i
const FORBIDDEN_PROVIDER_IDS = new Set(['__proto__', 'constructor', 'prototype'])
const MAX_PROVIDERS = 20
const MAX_NAME_LEN = 40
const MAX_MODEL_LEN = 120
const MAX_KEY_LEN = 4096

// 内置预设只提供默认端点与建议模型，用户填 Key 即可使用；自定义端点可自由增删
const PROVIDER_PRESETS = [
  {
    id: 'openai', name: 'OpenAI', baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini', imageModel: 'gpt-image-1', vision: true,
    site: 'https://platform.openai.com/api-keys', note: '官方接口，支持视觉与生图',
  },
  {
    id: 'deepseek', name: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat', imageModel: '', vision: false,
    site: 'https://platform.deepseek.com/api_keys', note: '国内直连，价格低',
  },
  {
    id: 'openrouter', name: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1',
    model: '', imageModel: '', vision: true,
    site: 'https://openrouter.ai/keys', note: '一个 Key 可用多家模型',
  },
  {
    id: 'ollama', name: 'Ollama', baseUrl: 'http://127.0.0.1:11434/v1',
    model: 'qwen2.5:7b', imageModel: '', vision: false, optionalKey: true,
    site: 'https://ollama.com', note: '本机离线运行，无需真实 API Key',
  },
]

function isValidProviderId(id) {
  const s = String(id || '')
  return PROVIDER_ID_RE.test(s) && !FORBIDDEN_PROVIDER_IDS.has(s)
}

function keyKind(value) {
  if (typeof value !== 'string' || !value) return 'none'
  if (value.startsWith('!')) return 'command'
  if (/^\$\{?[A-Za-z_][A-Za-z0-9_]*\}?$/.test(value)) return 'env'
  return 'literal'
}

function cleanString(value, maxLen) {
  const s = typeof value === 'string' ? value.trim() : ''
  if (!s || /[\r\n\0]/.test(s)) return ''
  return s.slice(0, maxLen)
}

function cleanModel(value) {
  const s = cleanString(value, MAX_MODEL_LEN)
  if (!s || s.startsWith('-')) return ''
  return s
}

function normalizeBaseUrl(value) {
  const safe = localStore.isAllowedExternalUrl(value)
  if (!safe) return ''
  return safe.replace(/\/+$/, '')
}

// 端点的协议 + 域名 + 端口；用于判断更换 Base URL 时是否跨了 origin
function originOf(url) {
  try { return new URL(String(url || '')).origin } catch (_) { return '' }
}

function defaultProvider(preset) {
  return {
    id: preset.id,
    name: preset.name,
    baseUrl: preset.baseUrl,
    apiKey: '',
    model: preset.model || '',
    imageModel: preset.imageModel || '',
    vision: !!preset.vision,
    preset: true,
    optionalKey: !!preset.optionalKey,
    createdAt: 0,
    updatedAt: 0,
  }
}

function normalizeProvider(id, raw, now) {
  const src = (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw : {}
  const preset = PROVIDER_PRESETS.find(p => p.id === id)
  const name = cleanString(src.name, MAX_NAME_LEN) || (preset && preset.name) || id
  const baseUrl = normalizeBaseUrl(src.baseUrl) || (preset && preset.baseUrl) || ''
  const model = cleanModel(src.model) || (preset && preset.model) || ''
  const imageModel = cleanModel(src.imageModel) || (preset && preset.imageModel) || ''
  // 快速模式由本进程直接发起请求、不解析环境变量型凭证：$VAR / ${VAR} 视为未配置
  const apiKey = (typeof src.apiKey === 'string' && src.apiKey.length <= MAX_KEY_LEN
    && !src.apiKey.startsWith('!') && keyKind(src.apiKey) !== 'env')
    ? src.apiKey.trim()
    : ''
  return {
    id,
    name,
    baseUrl,
    apiKey,
    model,
    imageModel,
    vision: src.vision === undefined ? !!(preset && preset.vision) : !!src.vision,
    preset: !!preset,
    optionalKey: !!(preset && preset.optionalKey),
    createdAt: Number(src.createdAt) || now,
    updatedAt: Number(src.updatedAt) || now,
  }
}

function createQuickConfig(options) {
  const opts = options || {}
  const file = opts.file || path.join(require('node:os').homedir(), '.pideck', 'quick.json')
  const now = opts.now || Date.now

  function readRaw() {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
      return (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) ? parsed : null
    } catch (_) {
      return null
    }
  }

  function load() {
    const raw = readRaw()
    const saved = (raw && raw.providers && typeof raw.providers === 'object') ? raw.providers : null
    const providers = {}
    // 首次使用：预置四个内置供应商（无 Key），用户只需补 Key
    const source = saved || {}
    for (const preset of PROVIDER_PRESETS) {
      if (Object.prototype.hasOwnProperty.call(source, preset.id)) {
        providers[preset.id] = normalizeProvider(preset.id, source[preset.id], now())
      } else if (!saved) {
        providers[preset.id] = { ...defaultProvider(preset), createdAt: now(), updatedAt: now() }
      }
    }
    for (const [id, item] of Object.entries(source)) {
      if (providers[id] || !isValidProviderId(id)) continue
      if (Object.keys(providers).length >= MAX_PROVIDERS) break
      providers[id] = normalizeProvider(id, item, now())
    }
    const storedActive = (typeof raw?.activeId === 'string' && providers[raw.activeId])
      ? raw.activeId
      : (Object.keys(providers)[0] || '')
    // 兼容旧状态：默认供应商没有 Key 时，自动选用任意已配置的供应商
    let activeId = storedActive
    const active = providers[storedActive]
    const activeConfigured = !!active && (keyKind(active.apiKey) !== 'none' || !!active.optionalKey)
    if (!activeConfigured) {
      // 只回退到真正填了 Key 的供应商；Ollama 这类“无需 Key”的预设不参与自动接管
      const fallback = Object.values(providers).find(p => keyKind(p.apiKey) !== 'none')
      if (fallback) activeId = fallback.id
    }
    return { version: 1, activeId, providers }
  }

  function persist(state) {
    if (!localStore.writeJsonAtomic(file, state, { pretty: true, mode: 0o600 })) {
      throw new Error('写入快速模式配置失败')
    }
  }

  function save(state) {
    persist(state)
    return publicState(state)
  }

  function publicState(state) {
    const st = state || load()
    const providers = Object.values(st.providers).map(p => ({
      id: p.id,
      name: p.name,
      baseUrl: p.baseUrl,
      model: p.model,
      imageModel: p.imageModel,
      vision: !!p.vision,
      preset: !!p.preset,
      optionalKey: !!p.optionalKey,
      hasKey: keyKind(p.apiKey) !== 'none',
      keyKind: keyKind(p.apiKey),
      configured: keyKind(p.apiKey) !== 'none' || !!p.optionalKey,
      site: (PROVIDER_PRESETS.find(x => x.id === p.id) || {}).site || '',
      note: (PROVIDER_PRESETS.find(x => x.id === p.id) || {}).note || '',
    }))
    providers.sort((a, b) => (Number(b.preset) - Number(a.preset)) || a.name.localeCompare(b.name))
    return {
      version: 1,
      activeId: st.activeId,
      providers,
      presets: PROVIDER_PRESETS.map(p => ({ ...p })),
    }
  }

  function getState() {
    return publicState(load())
  }

  function saveProvider(input) {
    const req = (input && typeof input === 'object') ? input : {}
    let id = String(req.id || '').trim()
    const st = load()
    if (!id) {
      let n = 1
      while (st.providers['custom-' + n]) n++
      id = 'custom-' + n
    }
    if (!isValidProviderId(id)) return { ok: false, error: '供应商标识不合法（仅限字母、数字、横线、下划线）' }
    const existing = st.providers[id] || null
    if (!existing && Object.keys(st.providers).length >= MAX_PROVIDERS) {
      return { ok: false, error: `供应商数量已达上限（${MAX_PROVIDERS}）` }
    }
    const preset = PROVIDER_PRESETS.find(p => p.id === id)
    const name = cleanString(req.name, MAX_NAME_LEN) || (existing && existing.name) || (preset && preset.name) || id
    const baseUrl = normalizeBaseUrl(req.baseUrl) || (existing && existing.baseUrl) || (preset && preset.baseUrl) || ''
    if (!baseUrl) return { ok: false, error: 'Base URL 必须是合法的 http(s) 地址' }
    const model = req.model !== undefined ? cleanModel(req.model) : ((existing && existing.model) || '')
    const imageModel = req.imageModel !== undefined ? cleanModel(req.imageModel) : ((existing && existing.imageModel) || '')
    const apiKeyInput = req.apiKey
    let apiKey = (existing && existing.apiKey) || ''
    // 本次请求是否显式填写了 Key（照提示重填同一个 Key 也算重新确认）
    const providedKey = typeof apiKeyInput === 'string' && !!apiKeyInput.trim()
    if (providedKey) {
      const next = apiKeyInput.trim()
      if (next.startsWith('!')) return { ok: false, error: '安全限制：不支持以 ! 开头的命令型凭证' }
      if (keyKind(next) === 'env') return { ok: false, error: '快速模式不支持环境变量型 Key，请直接填写 API Key' }
      if (next.length > MAX_KEY_LEN) return { ok: false, error: 'API Key 过长' }
      apiKey = next
    }
    if (req.clearKey === true) apiKey = ''
    // 未重新填写 Key（沿用旧值）且端点的协议 / 域名 / 端口已变时拒绝，避免已保存的 Key 被发往新的地址
    if (existing && !providedKey && keyKind(apiKey) === 'literal'
      && originOf(baseUrl) !== originOf(existing.baseUrl)) {
      return { ok: false, error: 'Base URL 的协议、域名或端口已变更，请重新填写 API Key（已保存的 Key 不会发往新地址）' }
    }
    st.providers[id] = {
      id, name, baseUrl, apiKey, model, imageModel,
      vision: req.vision === undefined ? !!(existing && existing.vision) : !!req.vision,
      preset: !!preset,
      optionalKey: !!(preset && preset.optionalKey),
      createdAt: (existing && existing.createdAt) || now(),
      updatedAt: now(),
    }
    if (!st.activeId || !st.providers[st.activeId]) {
      st.activeId = id
    } else if (id !== st.activeId) {
      // 默认供应商还没配置 Key 时，保存一个已配置的供应商应自动接管默认，
      // 否则用户填完 Key/模型后仍会一直命中未配置的预设。
      const active = st.providers[st.activeId]
      const activeConfigured = keyKind(active.apiKey) !== 'none' || !!active.optionalKey
      const savedConfigured = keyKind(apiKey) !== 'none' || !!(preset && preset.optionalKey)
      if (!activeConfigured && savedConfigured) st.activeId = id
    }
    return { ok: true, state: save(st) }
  }

  function removeProvider(id) {
    const st = load()
    const key = String(id || '')
    if (!isValidProviderId(key)) return { ok: false, error: '供应商不存在' }
    const p = st.providers[key]
    if (!p) return { ok: false, error: '供应商不存在' }
    if (p.preset) return { ok: false, error: '内置预设不可删除，可清除 Key 或改用自定义端点' }
    delete st.providers[key]
    if (st.activeId === key) st.activeId = Object.keys(st.providers)[0] || ''
    return { ok: true, state: save(st) }
  }

  function removeKey(id) {
    const st = load()
    const key = String(id || '')
    if (!isValidProviderId(key)) return { ok: false, error: '供应商不存在' }
    const p = st.providers[key]
    if (!p) return { ok: false, error: '供应商不存在' }
    p.apiKey = ''
    p.updatedAt = now()
    return { ok: true, state: save(st) }
  }

  function setActive(id) {
    const st = load()
    if (!isValidProviderId(id) || !st.providers[String(id)]) return { ok: false, error: '供应商不存在' }
    st.activeId = String(id)
    return { ok: true, state: save(st) }
  }

  // 仅供主进程 API 客户端读取，绝不暴露给渲染层
  function getSecret(id) {
    const key = String(id || '')
    if (!isValidProviderId(key)) return null
    const p = load().providers[key]
    if (!p) return null
    return {
      id: p.id, name: p.name, baseUrl: p.baseUrl, apiKey: p.apiKey || '',
      model: p.model, imageModel: p.imageModel, vision: !!p.vision,
    }
  }

  return { file, getState, saveProvider, removeProvider, removeKey, setActive, getSecret, _load: load }
}

const defaultConfig = createQuickConfig()

module.exports = {
  ...defaultConfig,
  createQuickConfig,
  PROVIDER_PRESETS,
  isValidProviderId,
  keyKind,
  normalizeBaseUrl,
}

// 快速模式 API 客户端：OpenAI 兼容的流式对话、模型列表、连通性测试与生图
// 仅依赖 Node 内置 http/https；API Key 只存在于本模块入参，不写日志、不回传渲染层
const http = require('node:http')
const https = require('node:https')
const dns = require('node:dns')
const net = require('node:net')
const crypto = require('node:crypto')

const MAX_JSON_BYTES = 2 * 1024 * 1024
const MAX_IMAGE_BYTES = 20 * 1024 * 1024
const MAX_SSE_LINE_BYTES = 4 * 1024 * 1024
const RASTER_IMAGE_MIME = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif'])
const CONNECT_TIMEOUT_MS = 30 * 1000
const IDLE_TIMEOUT_MS = 120 * 1000
const TOTAL_TIMEOUT_MS = 10 * 60 * 1000
const IMAGE_TIMEOUT_MS = 5 * 60 * 1000

function joinUrl(baseUrl, subpath) {
  const base = String(baseUrl || '').replace(/\/+$/, '')
  return base + '/' + String(subpath || '').replace(/^\/+/, '')
}

function authHeaders(provider, extra) {
  const headers = { 'content-type': 'application/json', ...(extra || {}) }
  if (provider && provider.apiKey) headers.authorization = 'Bearer ' + provider.apiKey
  return headers
}

// 渲染层传入消息的规范化（由 preload 调用）：角色白名单、条数与体积上限，图片仅接受 data:image/
const MAX_QUICK_MESSAGES = 100
const MAX_QUICK_TEXT_CHARS = 200000
const MAX_QUICK_IMAGE_DATAURL = 30 * 1024 * 1024
function sanitizeMessages(messages) {
  if (!Array.isArray(messages)) return null
  const out = []
  for (const m of messages.slice(0, MAX_QUICK_MESSAGES)) {
    if (!m || typeof m !== 'object') continue
    const role = m.role === 'system' || m.role === 'assistant' ? m.role : 'user'
    if (typeof m.content === 'string') {
      if (m.content.length > MAX_QUICK_TEXT_CHARS) return null
      out.push({ role, content: m.content })
    } else if (Array.isArray(m.content)) {
      const parts = []
      for (const p of m.content.slice(0, 10)) {
        if (!p || typeof p !== 'object') continue
        if (p.type === 'text' && typeof p.text === 'string') {
          parts.push({ type: 'text', text: p.text.slice(0, 100000) })
        } else if (p.type === 'image_url' && p.image_url && typeof p.image_url.url === 'string' && /^data:image\//i.test(p.image_url.url)) {
          if (p.image_url.url.length <= MAX_QUICK_IMAGE_DATAURL) parts.push({ type: 'image_url', image_url: { url: p.image_url.url } })
        }
      }
      if (parts.length) out.push({ role, content: parts })
    }
  }
  return out
}

// 私有 / 回环 / 链路本地 / 运营商级 NAT / 云元数据地址
function isPrivateHost(hostname) {
  // 去掉 IPv6 方括号与末尾的 "."（"localhost." 等价于 "localhost"）
  const h = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '')
  if (!h || h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local')) return true
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h)
  if (v4) {
    const a = +v4[1], b = +v4[2]
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127)
      || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
      || (a === 198 && (b === 18 || b === 19)) || a >= 224
  }
  if (h.includes(':')) {
    if (h === '::' || h === '::1') return true
    const toV4 = (hi, lo) => `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`
    // IPv4 映射地址（::ffff:a.b.c.d / ::ffff:7f00:1）：还原成 IPv4 判定
    const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(h)
    if (mapped) return isPrivateHost(mapped[1])
    const mappedHex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(h)
    if (mappedHex) return isPrivateHost(toV4(parseInt(mappedHex[1], 16), parseInt(mappedHex[2], 16)))
    // IPv4 兼容地址（::127.0.0.1 / ::7f00:1）
    const compat = /^::(\d{1,3}(?:\.\d{1,3}){3})$/.exec(h)
    if (compat) return isPrivateHost(compat[1])
    const compatHex = /^::([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(h)
    if (compatHex) return isPrivateHost(toV4(parseInt(compatHex[1], 16), parseInt(compatHex[2], 16)))
    // IPv4 转换地址（::ffff:0:a.b.c.d / ::ffff:0:7f00:1）
    const translated = /^::ffff:0:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(h)
    if (translated) return isPrivateHost(translated[1])
    const translatedHex = /^::ffff:0:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(h)
    if (translatedHex) return isPrivateHost(toV4(parseInt(translatedHex[1], 16), parseInt(translatedHex[2], 16)))
    // NAT64（64:ff9b::/96、64:ff9b:1::/48）与 6to4（2002::/16）内嵌 IPv4，无法可靠确认公网归属
    if (/^64:ff9b:/.test(h) || /^2002:/.test(h)) return true
    // fc00::/7 唯一本地、fe80::/10 链路本地、fec0::/10 站点本地、ff00::/8 多播
    return /^f[cd]/.test(h) || /^fe[89ab]/.test(h) || /^fe[c-f]/.test(h) || /^ff/.test(h)
  }
  return false
}

// 生成图片的远程下载只放行：与供应商同源（协议 / 域名 / 端口均相同，本地 / 自建服务），或 https 公网主机
function isAllowedImageUrl(rawUrl, provider) {
  let u
  try { u = new URL(String(rawUrl || '')) } catch (_) { return false }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return false
  try {
    if (new URL(String((provider && provider.baseUrl) || '')).origin === u.origin) return true
  } catch (_) {}
  return u.protocol === 'https:' && !isPrivateHost(u.hostname)
}

// 把已校验的地址固定给本次请求，避免“校验后 DNS 再解析到内网”的重绑定窗口
function makePinnedLookup(addresses) {
  const list = addresses.map(a => ({ address: a.address, family: a.family }))
  return (hostname, options, cb) => {
    if (typeof options === 'function') { cb = options; options = {} }
    const family = options && Number(options.family)
    const candidates = family ? list.filter(a => a.family === family) : list
    if (!candidates.length) {
      const err = new Error('没有可用的图片下载地址')
      err.code = 'ENOTFOUND'
      return cb(err)
    }
    if (options && options.all) return cb(null, candidates)
    const pick = candidates[0]
    cb(null, pick.address, pick.family)
  }
}

// 识别 Clash / Mihomo / Sing-box 等透明代理的 RFC 2544 标准 Fake-IP 网段（198.18.0.0/15）
function isBenchmarkFakeIp(address) {
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(String(address || '').trim())
  if (!v4) return false
  const a = +v4[1], b = +v4[2]
  return a === 198 && (b === 18 || b === 19)
}

// 仅对可能用作 Fake-IP 池的私网/保留段返回子网池标识；回环主地址/链路本地/多播等高危地址返回 ''
function fakeIpPoolKey(address) {
  const addr = String(address || '').trim().toLowerCase()
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(addr)
  if (v4) {
    const a = +v4[1], b = +v4[2], c = +v4[3], d = +v4[4]
    if (a === 198 && (b === 18 || b === 19)) return 'v4:198.18/15'
    if (a === 127) return (b === 0 && c === 0 && d <= 1) ? '' : `v4:127.${b}/16`
    if ((a === 100 && b >= 64 && b <= 127) || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)) {
      return `v4:${a}.${b}/16`
    }
    return ''
  }
  if (addr.includes(':') && !addr.includes('.') && /^f[cd][0-9a-f]{0,2}:/.test(addr)) {
    const firstGroup = addr.split(':')[0]
    return `v6:${firstGroup}/16`
  }
  return ''
}

async function lookupWithTimeout(host, timeoutMs = 2000) {
  let timer = null
  try {
    const timeoutPromise = new Promise(resolve => {
      timer = setTimeout(() => resolve([]), timeoutMs)
      if (timer && typeof timer.unref === 'function') timer.unref()
    })
    const lookupPromise = dns.promises.lookup(host, { all: true, verbatim: true }).catch(() => [])
    const res = await Promise.race([lookupPromise, timeoutPromise])
    return Array.isArray(res) ? res : []
  } catch (_) {
    return []
  } finally {
    if (timer) clearTimeout(timer)
  }
}

// 判定解析出的私网地址是否来自透明代理 Fake-IP（通过两个随机 .example 域名验证同池递增/互异分配）
async function isFakeIpResolution(privateAddrs) {
  if (!Array.isArray(privateAddrs) || !privateAddrs.length) return false
  if (privateAddrs.every(a => isBenchmarkFakeIp(a.address))) return true
  const needProbe = privateAddrs.filter(a => !isBenchmarkFakeIp(a.address))
  if (needProbe.some(a => !fakeIpPoolKey(a.address))) return false
  const probeA = `pideck-fakeip-${crypto.randomBytes(6).toString('hex')}.example`
  const probeB = `pideck-fakeip-${crypto.randomBytes(6).toString('hex')}.example`
  const [resA, resB] = await Promise.all([lookupWithTimeout(probeA), lookupWithTimeout(probeB)])
  for (const t of needProbe) {
    const pool = fakeIpPoolKey(t.address)
    const matchA = resA.find(a => a.family === t.family && fakeIpPoolKey(a.address) === pool && a.address !== t.address)
    const matchB = resB.find(a => a.family === t.family && fakeIpPoolKey(a.address) === pool && a.address !== t.address && (!matchA || a.address !== matchA.address))
    if (!matchA || !matchB) return false
  }
  return true
}

// 公网域名的实际解析结果也必须是非内网地址（透明代理 Fake-IP 除外）；供应商同源地址不受 DNS 限制（本地 / 自建服务）
async function resolveAllowedImageUrl(rawUrl, provider) {
  let u
  try { u = new URL(String(rawUrl || '')) } catch (_) { return { ok: false, error: '供应商返回的图片地址不合法' } }
  if (!isAllowedImageUrl(rawUrl, provider)) {
    return { ok: false, error: '供应商返回的图片地址不被允许（仅支持 https 公网地址，或与供应商同源的地址）' }
  }
  let sameOrigin = false
  try { sameOrigin = new URL(String((provider && provider.baseUrl) || '')).origin === u.origin } catch (_) {}
  if (sameOrigin) return { ok: true, lookup: null }
  const host = String(u.hostname || '').replace(/^\[|\]$/g, '')
  if (!host || net.isIP(host)) return { ok: true, lookup: null } // 字面 IP 已由 isAllowedImageUrl 校验
  let addrs
  try { addrs = await dns.promises.lookup(host, { all: true, verbatim: true }) } catch (_) {
    return { ok: false, error: '图片域名解析失败，已拒绝下载' }
  }
  if (!addrs.length) {
    return { ok: false, error: '图片域名解析到内网地址，已拒绝下载' }
  }
  const privateAddrs = addrs.filter(a => isPrivateHost(a.address))
  if (privateAddrs.length && !(await isFakeIpResolution(privateAddrs))) {
    return { ok: false, error: '图片域名解析到内网地址，已拒绝下载' }
  }
  // 优先 IPv4，减少仅支持 IPv6 网络环境的失败
  const ordered = [...addrs.filter(a => a.family === 4), ...addrs.filter(a => a.family !== 4)]
  return { ok: true, lookup: makePinnedLookup(ordered) }
}

function sanitizeError(text, key) {
  let s = String(text || '').replace(/\s+/g, ' ').trim()
  if (key) s = s.split(key).join('***')
  if (s.length > 500) s = s.slice(0, 500) + '…'
  return s
}

function extractErrorMessage(body) {
  if (!body) return ''
  if (typeof body === 'string') {
    try {
      const parsed = JSON.parse(body)
      return extractErrorMessage(parsed)
    } catch (_) {
      return body.slice(0, 500)
    }
  }
  if (body && typeof body === 'object') {
    const err = body.error
    if (typeof err === 'string') return err
    if (err && typeof err.message === 'string') return err.message
    if (typeof body.message === 'string') return body.message
  }
  return ''
}

function mapHttpError(status, body, key) {
  const detail = sanitizeError(extractErrorMessage(body), key)
  let msg
  if (status === 401) msg = 'API Key 无效或已过期'
  else if (status === 403) msg = '没有访问权限（请检查 Key 权限或模型开通状态）'
  else if (status === 404) msg = '接口地址或模型不存在'
  else if (status === 429) msg = '请求过于频繁或额度不足，请稍后重试'
  else if (status >= 500) msg = `供应商服务异常（HTTP ${status}）`
  else if (status === 400 && /content|policy|safety|moderation/i.test(detail)) msg = '内容被供应商策略拒绝'
  else msg = `请求失败（HTTP ${status}）`
  return detail ? `${msg}：${detail}` : msg
}

function mapNetworkError(err, key) {
  const code = String((err && err.code) || '')
  const detail = sanitizeError((err && err.message) || err, key)
  if (code === 'ECONNREFUSED') return '无法连接供应商（请检查 Base URL 或本地服务是否启动）'
  if (code === 'ENOTFOUND') return '域名解析失败（请检查 Base URL 与网络）'
  if (/CERT|TLS|SSL/i.test(code)) return 'HTTPS 证书校验失败'
  if (code === 'ETIMEDOUT') return '连接供应商超时'
  return detail || '网络请求失败'
}

function normalizeUsage(raw) {
  const u = (raw && typeof raw === 'object') ? raw : {}
  const input = Number(u.prompt_tokens ?? u.input_tokens ?? 0) || 0
  const output = Number(u.completion_tokens ?? u.output_tokens ?? 0) || 0
  const total = Number(u.total_tokens ?? (input + output)) || 0
  const cost = (u.cost && typeof u.cost.total === 'number') ? { total: u.cost.total } : null
  return { input, output, totalTokens: total, cost }
}

function deltaText(content) {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    let out = ''
    for (const part of content) {
      if (typeof part === 'string') out += part
      else if (part && typeof part.text === 'string') out += part.text
      else if (part && typeof part.content === 'string') out += part.content
    }
    return out
  }
  return ''
}

function createSseParser(onRecord, maxLineBytes = MAX_SSE_LINE_BYTES) {
  let buf = ''
  const handleLine = line => {
    if (!line || line.startsWith(':')) return
    if (!line.startsWith('data:')) return
    let data = line.slice(5)
    if (data.startsWith(' ')) data = data.slice(1)
    if (data === '[DONE]') { onRecord({ done: true }); return }
    try {
      onRecord({ data: JSON.parse(data) })
    } catch (_) {}
  }
  return {
    push(chunk) {
      buf += chunk
      let idx
      while ((idx = buf.indexOf('\n')) >= 0) {
        let line = buf.slice(0, idx)
        buf = buf.slice(idx + 1)
        if (line.endsWith('\r')) line = line.slice(0, -1)
        if (line.length > maxLineBytes) {
          buf = ''
          onRecord({ error: '流式响应单行过大' })
          return
        }
        handleLine(line)
      }
      if (buf.length > maxLineBytes) {
        buf = ''
        onRecord({ error: '流式响应单行过大' })
      }
    },
    end() {
      if (buf) {
        const line = buf.endsWith('\r') ? buf.slice(0, -1) : buf
        buf = ''
        if (line.length > maxLineBytes) {
          onRecord({ error: '流式响应单行过大' })
          return
        }
        handleLine(line)
      }
    },
  }
}

function requestOnce(provider, options, cb) {
  const url = new URL(options.url)
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('仅支持 http/https 端点')
  }
  const mod = url.protocol === 'https:' ? https : http
  const req = mod.request(url, {
    method: options.method || 'GET',
    headers: options.headers || {},
    ...(options.lookup ? { lookup: options.lookup } : {}),
  }, cb)
  req.on('error', err => { if (!options.onError) return; options.onError(err) })
  if (options.body != null) req.write(options.body)
  req.end()
  return req
}

function bindResGuards(res, done, key, mapErr) {
  res.on('error', err => done({ ok: false, error: mapErr(err, key) }))
  res.on('close', () => { if (!res.complete) done({ ok: false, error: '连接意外中断' }) })
}

function createQuickApi() {
  function listModels(provider) {
    return new Promise(resolve => {
      const key = provider && provider.apiKey
      let settled = false
      let timer = null
      const done = result => {
        if (settled) return
        settled = true
        if (timer) { clearTimeout(timer); timer = null }
        resolve(result)
      }
      let req
      try {
        req = requestOnce(provider, {
          url: joinUrl(provider.baseUrl, 'models'),
          method: 'GET',
          headers: authHeaders(provider),
          onError: err => done({ ok: false, error: mapNetworkError(err, key) }),
        }, res => {
          bindResGuards(res, done, key, mapNetworkError)
          let body = ''
          res.setEncoding('utf8')
          res.on('data', c => {
            if (body.length + c.length > MAX_JSON_BYTES) {
              done({ ok: false, error: '模型列表响应过大' })
              try { req.destroy() } catch (_) {}
              return
            }
            body += c
          })
          res.on('end', () => {
            if (res.statusCode >= 200 && res.statusCode < 300) {
              try {
                const data = JSON.parse(body)
                const list = Array.isArray(data.data) ? data.data : Array.isArray(data.models) ? data.models : []
                const models = list.map(m => (typeof m === 'string' ? m : (m && (m.id || m.name)) || '')).filter(Boolean)
                done({ ok: true, models })
              } catch (_) {
                done({ ok: false, error: '模型列表解析失败' })
              }
            } else {
              done({ ok: false, status: res.statusCode, error: mapHttpError(res.statusCode, body, key) })
            }
          })
        })
      } catch (err) {
        done({ ok: false, error: mapNetworkError(err, key) })
        return
      }
      if (!settled) {
        timer = setTimeout(() => {
          done({ ok: false, error: '获取模型列表超时' })
          try { req.destroy() } catch (_) {}
        }, 20 * 1000)
      }
    })
  }

  function chat(provider, opts, handlers) {
    const h = handlers || {}
    const o = opts || {}
    const key = provider && provider.apiKey
    const model = String(o.model || (provider && provider.model) || '').trim()
    const messages = Array.isArray(o.messages) ? o.messages : []
    if (!provider || !provider.baseUrl) {
      queueMicrotask(() => h.onError && h.onError('未配置快速模式供应商'))
      return { cancel: () => {} }
    }
    if (!model) {
      queueMicrotask(() => h.onError && h.onError('请先选择或填写模型 ID'))
      return { cancel: () => {} }
    }
    if (!messages.length) {
      queueMicrotask(() => h.onError && h.onError('消息为空'))
      return { cancel: () => {} }
    }

    let settled = false
    let req = null
    let connectTimer = null
    let totalTimer = null
    let idleTimer = null
    let includeUsage = true
    let sawContent = false

    const cleanup = () => {
      clearTimeout(connectTimer)
      clearTimeout(totalTimer)
      clearTimeout(idleTimer)
      if (req) { try { req.destroy() } catch (_) {} }
    }
    const finish = payload => {
      if (settled) return
      settled = true
      cleanup()
      h.onDone && h.onDone(payload || { aborted: false })
    }
    const fail = msg => {
      if (settled) return
      settled = true
      cleanup()
      h.onError && h.onError(msg)
    }
    const bumpIdle = () => {
      clearTimeout(idleTimer)
      idleTimer = setTimeout(() => fail('响应超时（120 秒无数据），已中止'), IDLE_TIMEOUT_MS)
    }

    const start = () => {
      const body = {
        model,
        messages,
        stream: true,
        ...(includeUsage ? { stream_options: { include_usage: true } } : {}),
      }
      if (typeof o.temperature === 'number') body.temperature = o.temperature
      if (typeof o.maxTokens === 'number') body.max_tokens = o.maxTokens
      const payload = JSON.stringify(body)
      try {
        req = requestOnce(provider, {
          url: joinUrl(provider.baseUrl, 'chat/completions'),
          method: 'POST',
          headers: authHeaders(provider, { accept: 'text/event-stream' }),
          body: payload,
          onError: err => fail(mapNetworkError(err, key)),
        }, res => {
          clearTimeout(connectTimer)
          if (settled) {
            try { req.destroy() } catch (_) {}
            return
          }
          if (res.statusCode < 200 || res.statusCode >= 300) {
            let errBody = ''
            res.setEncoding('utf8')
            res.on('error', err => fail(mapNetworkError(err, key)))
            res.on('close', () => { if (!res.complete) fail('连接意外中断') })
            res.on('data', c => { if (errBody.length < MAX_JSON_BYTES) errBody += c })
            res.on('end', () => {
              if (settled) return
              const errText = extractErrorMessage(errBody)
              // 部分兼容端点不接受 stream_options：去掉后重试一次
              if (res.statusCode === 400 && includeUsage && /stream_options|stream options/i.test(errText)) {
                includeUsage = false
                clearTimeout(totalTimer)
                clearTimeout(idleTimer)
                start()
                return
              }
              fail(mapHttpError(res.statusCode, errBody, key))
            })
            return
          }
          bumpIdle()
          const parser = createSseParser(record => {
            if (settled) return
            if (record.error) {
              fail(record.error)
              try { req.destroy() } catch (_) {}
              return
            }
            if (record.done) return finish({ aborted: false })
            const obj = record.data
            if (!obj || typeof obj !== 'object') return
            if (obj.error) {
              fail(sanitizeError(extractErrorMessage(obj.error) || '供应商返回错误', key))
              return
            }
            if (obj.usage) h.onUsage && h.onUsage(normalizeUsage(obj.usage))
            const choice = Array.isArray(obj.choices) ? obj.choices[0] : null
            if (!choice) return
            const delta = (choice.delta && typeof choice.delta === 'object') ? choice.delta : {}
            const text = deltaText(delta.content)
            if (text) { sawContent = true; h.onText && h.onText(text) }
            const thinking = typeof delta.reasoning_content === 'string'
              ? delta.reasoning_content
              : (typeof delta.reasoning === 'string' ? delta.reasoning : '')
            if (thinking) { sawContent = true; h.onThinking && h.onThinking(thinking) }
          })
          res.setEncoding('utf8')
          res.on('data', chunk => { bumpIdle(); parser.push(chunk) })
          res.on('end', () => {
            parser.end()
            if (settled) return
            // 2xx 但没解析出任何内容：多半是供应商返回了非 SSE/空响应，不能当成功
            if (!sawContent) { fail('供应商未返回内容或响应格式不受支持'); return }
            finish({ aborted: false })
          })
          res.on('error', err => fail(mapNetworkError(err, key)))
          res.on('close', () => { if (!res.complete) fail('连接意外中断') })
        })
      } catch (err) {
        fail(mapNetworkError(err, key))
        return
      }
      connectTimer = setTimeout(() => {
        if (settled) return
        try { req.destroy() } catch (_) {}
        fail('连接供应商超时（30 秒）')
      }, CONNECT_TIMEOUT_MS)
      totalTimer = setTimeout(() => {
        if (settled) return
        try { req.destroy() } catch (_) {}
        fail('运行超时（10 分钟），已中止')
      }, TOTAL_TIMEOUT_MS)
    }

    start()
    return {
      cancel: () => {
        if (settled) return
        settled = true
        cleanup()
        h.onDone && h.onDone({ aborted: true })
      },
      get sawContent() { return sawContent },
    }
  }

  function complete(provider, opts) {
    return new Promise(resolve => {
      const key = provider && provider.apiKey
      const model = String((opts && opts.model) || (provider && provider.model) || '').trim()
      if (!provider || !provider.baseUrl || !model) {
        resolve({ ok: false, error: '供应商或模型未配置' })
        return
      }
      const body = JSON.stringify({
        model,
        messages: (opts && opts.messages) || [{ role: 'user', content: 'ping' }],
        max_tokens: (opts && opts.maxTokens) || 1,
        stream: false,
      })
      let settled = false
      let timer = null
      const done = result => {
        if (settled) return
        settled = true
        if (timer) { clearTimeout(timer); timer = null }
        resolve(result)
      }
      let req
      try {
        req = requestOnce(provider, {
          url: joinUrl(provider.baseUrl, 'chat/completions'),
          method: 'POST',
          headers: authHeaders(provider),
          body,
          onError: err => done({ ok: false, error: mapNetworkError(err, key) }),
        }, res => {
          bindResGuards(res, done, key, mapNetworkError)
          let text = ''
          res.setEncoding('utf8')
          res.on('data', c => {
            if (text.length + c.length > MAX_JSON_BYTES) {
              done({ ok: false, error: '响应体过大' })
              try { req.destroy() } catch (_) {}
              return
            }
            text += c
          })
          res.on('end', () => {
            if (res.statusCode >= 200 && res.statusCode < 300) {
              try {
                const data = JSON.parse(text)
                const content = deltaText(data?.choices?.[0]?.message?.content)
                done({ ok: true, text: content })
              } catch (_) {
                done({ ok: false, error: '响应解析失败' })
              }
            } else {
              done({ ok: false, status: res.statusCode, error: mapHttpError(res.statusCode, text, key) })
            }
          })
        })
      } catch (err) {
        done({ ok: false, error: mapNetworkError(err, key) })
        return
      }
      if (!settled) {
        timer = setTimeout(() => {
          done({ ok: false, error: '连接测试超时' })
          try { req.destroy() } catch (_) {}
        }, 30 * 1000)
      }
    })
  }

  async function test(provider) {
    const listed = await listModels(provider)
    if (listed.ok) return { ok: true, kind: 'models', models: listed.models }
    const chatRes = await complete(provider)
    if (chatRes.ok) return { ok: true, kind: 'chat' }
    return { ok: false, error: chatRes.error || listed.error || '连接测试失败' }
  }

  function fetchBinary(url, key, lookup, onReq) {
    return new Promise(resolve => {
      let settled = false
      let timer = null
      const done = r => {
        if (settled) return
        settled = true
        if (timer) { clearTimeout(timer); timer = null }
        resolve(r)
      }
      let req
      try {
        req = requestOnce({ baseUrl: url, apiKey: '' }, {
          url,
          method: 'GET',
          headers: {},
          lookup,
          onError: err => done({ ok: false, error: mapNetworkError(err, key) }),
        }, res => {
          bindResGuards(res, done, key, mapNetworkError)
          if (res.statusCode < 200 || res.statusCode >= 300) {
            // 消费响应体并释放连接，否则 keep-alive 与超时定时器会继续挂着
            try { res.resume() } catch (_) {}
            done({ ok: false, error: `下载生成图片失败（HTTP ${res.statusCode}）` })
            return
          }
          const rawCt = String(res.headers['content-type'] || 'image/png').split(';')[0].trim().toLowerCase()
          const mime = rawCt === 'image/jpg' ? 'image/jpeg' : rawCt
          if (!RASTER_IMAGE_MIME.has(mime)) {
            done({ ok: false, error: `不支持的图片响应类型：${mime || 'empty'}` })
            try { req.destroy() } catch (_) {}
            return
          }
          const chunks = []
          let size = 0
          res.on('data', c => {
            size += c.length
            if (size > MAX_IMAGE_BYTES) {
              done({ ok: false, error: '生成图片过大' })
              try { req.destroy() } catch (_) {}
              return
            }
            chunks.push(c)
          })
          res.on('end', () => done({ ok: true, buffer: Buffer.concat(chunks), contentType: mime || 'image/png' }))
        })
        if (onReq) onReq(req)
      } catch (err) {
        done({ ok: false, error: mapNetworkError(err, key) })
        return
      }
      if (!settled) {
        timer = setTimeout(() => {
          done({ ok: false, error: '下载生成图片超时' })
          try { req.destroy() } catch (_) {}
        }, 60 * 1000)
      }
    })
  }

  function generateImage(provider, opts, control) {
    return new Promise(resolve => {
      const key = provider && provider.apiKey
      const o = opts || {}
      const ctl = control || {}
      const model = String(o.model || (provider && provider.imageModel) || '').trim()
      const prompt = String(o.prompt || '').trim()
      if (!provider || !provider.baseUrl) return resolve({ ok: false, error: '未配置生图供应商' })
      if (!model) return resolve({ ok: false, error: '请先填写生图模型 ID（仅支持 OpenAI Images 兼容端点）' })
      if (!prompt) return resolve({ ok: false, error: '提示词不能为空' })
      const n = Math.min(4, Math.max(1, Number(o.n) || 1))
      const size = String(o.size || '1024x1024')
      const body = JSON.stringify({ model, prompt, n, size, response_format: 'b64_json' })
      let settled = false
      let timer = null
      let activeReq = null
      const done = r => {
        if (settled) return
        settled = true
        if (timer) { clearTimeout(timer); timer = null }
        ctl.cancel = null
        resolve(r)
      }
      let req
      try {
        req = requestOnce(provider, {
          url: joinUrl(provider.baseUrl, 'images/generations'),
          method: 'POST',
          headers: authHeaders(provider),
          body,
          onError: err => done({ ok: false, error: mapNetworkError(err, key) }),
        }, res => {
          bindResGuards(res, done, key, mapNetworkError)
          let text = ''
          res.setEncoding('utf8')
          res.on('data', c => {
            if (text.length + c.length > 64 * 1024 * 1024) {
              done({ ok: false, error: '生图响应过大' })
              try { req && req.destroy() } catch (_) {}
              return
            }
            text += c
          })
          res.on('end', async () => {
            if (settled) return
            if (res.statusCode < 200 || res.statusCode >= 300) {
              done({ ok: false, status: res.statusCode, error: mapHttpError(res.statusCode, text, key) })
              return
            }
            let data
            try { data = JSON.parse(text) } catch (_) { done({ ok: false, error: '生图响应解析失败' }); return }
            const items = (Array.isArray(data.data) ? data.data : []).slice(0, n)
            if (!items.length) { done({ ok: false, error: '供应商未返回图片' }); return }
            const images = []
            for (const item of items) {
              if (settled) return
              const revisedPrompt = (item && item.revised_prompt) || ''
              if (item && typeof item.b64_json === 'string' && item.b64_json) {
                images.push({ dataUrl: 'data:image/png;base64,' + item.b64_json, revisedPrompt })
                continue
              }
              if (item && typeof item.url === 'string' && /^https?:\/\//i.test(item.url)) {
                const target = await resolveAllowedImageUrl(item.url, provider)
                if (settled) return
                if (!target.ok) { done({ ok: false, error: target.error }); return }
                const bin = await fetchBinary(item.url, key, target.lookup, r => { activeReq = r })
                if (settled) return
                if (!bin.ok) { done({ ok: false, error: bin.error }); return }
                images.push({ dataUrl: `data:${bin.contentType};base64,${bin.buffer.toString('base64')}`, revisedPrompt })
              }
            }
            done(images.length ? { ok: true, images } : { ok: false, error: '供应商未返回可用图片' })
          })
        })
        activeReq = req
      } catch (err) {
        done({ ok: false, error: mapNetworkError(err, key) })
        return
      }
      ctl.cancel = () => {
        done({ ok: false, canceled: true })
        try { if (activeReq) activeReq.destroy() } catch (_) {}
      }
      if (!settled) {
        timer = setTimeout(() => {
          done({ ok: false, error: '生图超时（5 分钟）' })
          try { if (activeReq) activeReq.destroy() } catch (_) {}
        }, IMAGE_TIMEOUT_MS)
      }
    })
  }

  return { chat, complete, listModels, test, generateImage, sanitizeMessages }
}

const defaultApi = createQuickApi()

module.exports = {
  ...defaultApi,
  createQuickApi,
  normalizeUsage,
  deltaText,
  createSseParser,
  mapHttpError,
  sanitizeError,
  sanitizeMessages,
  isPrivateHost,
  isAllowedImageUrl,
  resolveAllowedImageUrl,
}

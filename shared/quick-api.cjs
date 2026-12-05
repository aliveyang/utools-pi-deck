// 快速模式 API 客户端：OpenAI 兼容的流式对话、模型列表、连通性测试与生图
// 仅依赖 Node 内置 http/https；API Key 只存在于本模块入参，不写日志、不回传渲染层
const http = require('node:http')
const https = require('node:https')

const MAX_JSON_BYTES = 2 * 1024 * 1024
const MAX_IMAGE_BYTES = 20 * 1024 * 1024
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

function createSseParser(onRecord) {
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
        handleLine(line)
      }
    },
    end() {
      if (buf) {
        const line = buf.endsWith('\r') ? buf.slice(0, -1) : buf
        buf = ''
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
  }, cb)
  req.on('error', err => { if (!options.onError) return; options.onError(err) })
  if (options.body != null) req.write(options.body)
  req.end()
  return req
}

function createQuickApi() {
  function listModels(provider) {
    return new Promise(resolve => {
      const key = provider && provider.apiKey
      let settled = false
      const done = result => { if (!settled) { settled = true; resolve(result) } }
      let req
      try {
        req = requestOnce(provider, {
          url: joinUrl(provider.baseUrl, 'models'),
          method: 'GET',
          headers: authHeaders(provider),
          onError: err => done({ ok: false, error: mapNetworkError(err, key) }),
        }, res => {
          let body = ''
          res.setEncoding('utf8')
          res.on('data', c => { if (body.length < MAX_JSON_BYTES) body += c })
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
        return { cancel: () => {} }
      }
      const timer = setTimeout(() => {
        try { req.destroy() } catch (_) {}
        done({ ok: false, error: '获取模型列表超时' })
      }, 20 * 1000)
      req.on('close', () => clearTimeout(timer))
      return { cancel: () => { try { req.destroy() } catch (_) {} } }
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
          if (res.statusCode < 200 || res.statusCode >= 300) {
            let errBody = ''
            res.setEncoding('utf8')
            res.on('data', c => { if (errBody.length < MAX_JSON_BYTES) errBody += c })
            res.on('end', () => {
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
      const done = result => { if (!settled) { settled = true; resolve(result) } }
      let req
      try {
        req = requestOnce(provider, {
          url: joinUrl(provider.baseUrl, 'chat/completions'),
          method: 'POST',
          headers: authHeaders(provider),
          body,
          onError: err => done({ ok: false, error: mapNetworkError(err, key) }),
        }, res => {
          let text = ''
          res.setEncoding('utf8')
          res.on('data', c => { if (text.length < MAX_JSON_BYTES) text += c })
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
      const timer = setTimeout(() => {
        try { req.destroy() } catch (_) {}
        done({ ok: false, error: '连接测试超时' })
      }, 30 * 1000)
      req.on('close', () => clearTimeout(timer))
    })
  }

  async function test(provider) {
    const listed = await listModels(provider)
    if (listed.ok) return { ok: true, kind: 'models', models: listed.models }
    const chatRes = await complete(provider)
    if (chatRes.ok) return { ok: true, kind: 'chat' }
    return { ok: false, error: chatRes.error || listed.error || '连接测试失败' }
  }

  function fetchBinary(url, key) {
    return new Promise(resolve => {
      let settled = false
      const done = r => { if (!settled) { settled = true; resolve(r) } }
      let req
      try {
        req = requestOnce({ baseUrl: url, apiKey: '' }, {
          url,
          method: 'GET',
          headers: {},
          onError: err => done({ ok: false, error: mapNetworkError(err, key) }),
        }, res => {
          if (res.statusCode < 200 || res.statusCode >= 300) {
            // 消费响应体并释放连接，否则 keep-alive 与超时定时器会继续挂着
            try { res.resume() } catch (_) {}
            done({ ok: false, error: `下载生成图片失败（HTTP ${res.statusCode}）` })
            return
          }
          const chunks = []
          let size = 0
          res.on('data', c => {
            size += c.length
            if (size > MAX_IMAGE_BYTES) { try { req.destroy() } catch (_) {}; done({ ok: false, error: '生成图片过大' }); return }
            chunks.push(c)
          })
          res.on('end', () => done({ ok: true, buffer: Buffer.concat(chunks), contentType: res.headers['content-type'] || '' }))
        })
      } catch (err) {
        done({ ok: false, error: mapNetworkError(err, key) })
        return
      }
      const timer = setTimeout(() => { try { req.destroy() } catch (_) {}; done({ ok: false, error: '下载生成图片超时' }) }, 60 * 1000)
      req.on('close', () => clearTimeout(timer))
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
      const done = r => {
        if (settled) return
        settled = true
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
          let text = ''
          res.setEncoding('utf8')
          res.on('data', c => { if (text.length < 64 * 1024 * 1024) text += c })
          res.on('end', async () => {
            if (res.statusCode < 200 || res.statusCode >= 300) {
              done({ ok: false, status: res.statusCode, error: mapHttpError(res.statusCode, text, key) })
              return
            }
            let data
            try { data = JSON.parse(text) } catch (_) { done({ ok: false, error: '生图响应解析失败' }); return }
            const items = Array.isArray(data.data) ? data.data : []
            if (!items.length) { done({ ok: false, error: '供应商未返回图片' }); return }
            const images = []
            for (const item of items) {
              const revisedPrompt = (item && item.revised_prompt) || ''
              if (item && typeof item.b64_json === 'string' && item.b64_json) {
                const mime = 'image/png'
                images.push({ dataUrl: `data:${mime};base64,${item.b64_json}`, revisedPrompt })
                continue
              }
              if (item && typeof item.url === 'string' && /^https?:\/\//i.test(item.url)) {
                const bin = await fetchBinary(item.url, key)
                if (!bin.ok) { done({ ok: false, error: bin.error }); return }
                const mime = (bin.contentType || 'image/png').split(';')[0] || 'image/png'
                images.push({ dataUrl: `data:${mime};base64,${bin.buffer.toString('base64')}`, revisedPrompt })
              }
            }
            done(images.length ? { ok: true, images } : { ok: false, error: '供应商未返回可用图片' })
          })
        })
      } catch (err) {
        done({ ok: false, error: mapNetworkError(err, key) })
        return
      }
      ctl.cancel = () => {
        try { req.destroy() } catch (_) {}
        done({ ok: false, canceled: true })
      }
      const timer = setTimeout(() => {
        try { req.destroy() } catch (_) {}
        done({ ok: false, error: '生图超时（5 分钟）' })
      }, IMAGE_TIMEOUT_MS)
      req.on('close', () => clearTimeout(timer))
    })
  }

  return { chat, complete, listModels, test, generateImage }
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
}

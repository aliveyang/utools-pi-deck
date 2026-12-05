import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import http from 'node:http'
import { createQuickApi } from '../shared/quick-api.cjs'

let server
let port
let api
let chatRequests = 0
let lastAuth = ''

function sseChunk(obj) {
  return `data: ${JSON.stringify(obj)}\n\n`
}

beforeAll(async () => {
  api = createQuickApi()
  server = http.createServer((req, res) => {
    let body = ''
    req.on('data', c => { body += c })
    req.on('end', () => {
      lastAuth = req.headers.authorization || ''
      const url = req.url || ''
      if (url === '/v1/models') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ data: [{ id: 'm1' }, { id: 'm2' }] }))
        return
      }
      if (url === '/401/chat/completions') {
        res.writeHead(401, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: { message: 'invalid key sk-secret-value' } }))
        return
      }
      if (url === '/400/chat/completions') {
        chatRequests++
        if (body.includes('stream_options')) {
          res.writeHead(400, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ error: { message: 'stream_options not supported' } }))
          return
        }
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        res.write(sseChunk({ choices: [{ delta: { content: 'ok' } }] }))
        res.write('data: [DONE]\n\n')
        res.end()
        return
      }
      if (url === '/slow/chat/completions') {
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        res.write(': keepalive\n\n')
        return // 不结束
      }
      if (url === '/v1/images/generations') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ data: [{ b64_json: Buffer.from('fake-png').toString('base64'), revised_prompt: 'r' }] }))
        return
      }
      if (url === '/v1/chat/completions') {
        chatRequests++
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        res.write(sseChunk({ choices: [{ delta: { reasoning_content: '思考' } }] }))
        res.write(sseChunk({ choices: [{ delta: { content: '你好' } }] }))
        res.write(sseChunk({ choices: [{ delta: { content: '，世界' } }], usage: { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 } }))
        res.write('data: [DONE]\n\n')
        res.end()
        return
      }
      res.writeHead(404, { 'content-type': 'application/json' })
      res.end('{"error":{"message":"not found"}}')
    })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  port = server.address().port
})

afterAll(() => {
  try { server.close() } catch (_) {}
})

function provider(pathPrefix = '/v1') {
  return { baseUrl: `http://127.0.0.1:${port}${pathPrefix}`, apiKey: 'sk-secret-value', model: 'm1' }
}

describe('quick-api', () => {
  it('流式对话按顺序回传思考、正文、用量并结束', async () => {
    const events = []
    await new Promise(resolve => {
      api.chat(provider(), { messages: [{ role: 'user', content: 'hi' }] }, {
        onText: d => events.push(['text', d]),
        onThinking: d => events.push(['think', d]),
        onUsage: u => events.push(['usage', u.totalTokens]),
        onDone: p => { events.push(['done', p.aborted]); resolve() },
        onError: e => { events.push(['error', e]); resolve() },
      })
    })
    expect(events).toEqual([
      ['think', '思考'],
      ['text', '你好'],
      ['usage', 7],
      ['text', '，世界'],
      ['done', false],
    ])
    expect(lastAuth).toBe('Bearer sk-secret-value')
  })

  it('401 错误映射不泄露 Key', async () => {
    const err = await new Promise(resolve => {
      api.chat(provider('/401'), { messages: [{ role: 'user', content: 'hi' }] }, {
        onError: resolve,
        onDone: () => resolve('unexpected done'),
      })
    })
    expect(err).toContain('API Key 无效')
    expect(err).not.toContain('sk-secret-value')
    expect(err).toContain('***')
  })

  it('stream_options 被拒时自动去掉重试一次', async () => {
    chatRequests = 0
    const text = await new Promise(resolve => {
      let out = ''
      api.chat(provider('/400'), { messages: [{ role: 'user', content: 'hi' }] }, {
        onText: d => { out += d },
        onDone: () => resolve(out),
        onError: e => resolve('ERR:' + e),
      })
    })
    expect(text).toBe('ok')
    expect(chatRequests).toBe(2)
  })

  it('取消后只回调一次 aborted，不回调错误', async () => {
    const events = []
    const handle = api.chat(provider('/slow'), { messages: [{ role: 'user', content: 'hi' }] }, {
      onDone: p => events.push(['done', p.aborted]),
      onError: e => events.push(['error', e]),
    })
    await new Promise(r => setTimeout(r, 60))
    handle.cancel()
    await new Promise(r => setTimeout(r, 60))
    expect(events).toEqual([['done', true]])
  })

  it('模型列表解析 data[].id', async () => {
    const r = await api.listModels(provider())
    expect(r).toEqual({ ok: true, models: ['m1', 'm2'] })
  })

  it('生图返回 data URL', async () => {
    const r = await api.generateImage(provider(), { model: 'img-1', prompt: 'cat', n: 1, size: '1024x1024' })
    expect(r.ok).toBe(true)
    expect(r.images[0].dataUrl.startsWith('data:image/png;base64,')).toBe(true)
    expect(Buffer.from(r.images[0].dataUrl.split(',')[1], 'base64').toString()).toBe('fake-png')
  })

  it('缺少模型时直接给出可操作错误', async () => {
    const err = await new Promise(resolve => {
      api.chat({ baseUrl: 'http://127.0.0.1:1/v1', apiKey: '' }, { messages: [{ role: 'user', content: 'hi' }] }, {
        onError: resolve,
        onDone: () => resolve('unexpected'),
      })
    })
    expect(err).toContain('模型')
  })
})

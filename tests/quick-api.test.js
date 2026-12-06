import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import http from 'node:http'
import dns from 'node:dns'
import {
  createQuickApi, isAllowedImageUrl, isPrivateHost, sanitizeMessages, resolveAllowedImageUrl,
} from '../shared/quick-api.cjs'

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
      if (url === '/img.png') {
        res.writeHead(200, { 'content-type': 'image/png' })
        res.end(Buffer.from('fake-png'))
        return
      }
      // 生图返回远程 url：与供应商同主机同端口
      if (url === '/urlgen/images/generations') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ data: [{ url: `http://127.0.0.1:${port}/img.png`, revised_prompt: 'r' }] }))
        return
      }
      // 生图返回远程 url：与供应商同主机但不同端口的内网地址
      if (url === '/urlbad/images/generations') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ data: [{ url: 'http://127.0.0.1:1/img.png' }] }))
        return
      }
      if (url === '/bad.svg') {
        res.writeHead(200, { 'content-type': 'image/svg+xml' })
        res.end('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')
        return
      }
      if (url === '/svg/images/generations') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ data: [{ url: `http://127.0.0.1:${port}/bad.svg` }] }))
        return
      }
      if (url === '/empty-ct.bin') {
        res.writeHead(200, { 'content-type': '; charset=utf-8' })
        res.end(Buffer.from('fake-bin'))
        return
      }
      if (url === '/emptyct/images/generations') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ data: [{ url: `http://127.0.0.1:${port}/empty-ct.bin` }] }))
        return
      }
      if (url === '/drop/models') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.write('{"data":')
        setTimeout(() => { try { req.socket.destroy() } catch (_) {} }, 20)
        return
      }
      if (url === '/drop-img.png') {
        res.writeHead(200, { 'content-type': 'image/png' })
        res.write('partial')
        setTimeout(() => { try { req.socket.destroy() } catch (_) {} }, 20)
        return
      }
      if (url === '/dropimg/images/generations') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ data: [{ url: `http://127.0.0.1:${port}/drop-img.png` }] }))
        return
      }
      if (url === '/drop-sse/chat/completions') {
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        res.write(sseChunk({ choices: [{ delta: { content: 'hi' } }] }))
        setTimeout(() => { try { req.socket.destroy() } catch (_) {} }, 20)
        return
      }
      if (url === '/huge-line/chat/completions') {
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        res.write('data: ' + 'x'.repeat(4 * 1024 * 1024 + 128))
        setTimeout(() => { try { res.end() } catch (_) {} }, 30)
        return
      }
      if (url === '/many/images/generations') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({
          data: [
            { b64_json: Buffer.from('p1').toString('base64') },
            { b64_json: Buffer.from('p2').toString('base64') },
            { b64_json: Buffer.from('p3').toString('base64') },
          ],
        }))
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

  it('生图 url 结果：与供应商同源可下载，其他内网地址被拒绝', async () => {
    const ok = await api.generateImage(provider('/urlgen'), { model: 'img-1', prompt: 'cat' })
    expect(ok.ok).toBe(true)
    expect(ok.images[0].dataUrl.startsWith('data:image/png;base64,')).toBe(true)
    const bad = await api.generateImage(provider('/urlbad'), { model: 'img-1', prompt: 'cat' })
    expect(bad.ok).toBe(false)
    expect(bad.error).toContain('不被允许')
  })

  it('isAllowedImageUrl 仅放行 https 公网主机或与供应商同源的地址', () => {
    const local = { baseUrl: 'http://192.168.1.8:11434/v1' }
    expect(isAllowedImageUrl('https://cdn.example.com/x.png', local)).toBe(true)
    expect(isAllowedImageUrl('http://192.168.1.8:11434/x.png', local)).toBe(true)
    expect(isAllowedImageUrl('http://192.168.1.8:8080/x.png', local)).toBe(false)
    // 同主机同端口但协议不同：不算同源，内网地址仍被拒绝
    expect(isAllowedImageUrl('http://192.168.1.8:11434/x.png', { baseUrl: 'https://192.168.1.8:11434/v1' })).toBe(false)
    // 真实路径：new URL() 会把 IPv4 映射地址规范成十六进制；带尾点的 localhost 仍是本机
    expect(isAllowedImageUrl('https://[::ffff:127.0.0.1]/x.png', local)).toBe(false)
    expect(isAllowedImageUrl('https://[::ffff:192.168.1.8]/x.png', local)).toBe(false)
    expect(isAllowedImageUrl('https://[::ffff:8.8.8.8]/x.png', local)).toBe(true)
    expect(isAllowedImageUrl('https://localhost./x.png', local)).toBe(false)
    expect(isAllowedImageUrl('http://169.254.169.254/latest/meta-data', local)).toBe(false)
    expect(isAllowedImageUrl('https://10.0.0.5/x.png', local)).toBe(false)
    expect(isAllowedImageUrl('https://[::1]/x.png', local)).toBe(false)
    expect(isAllowedImageUrl('https://[fd00::1]/x.png', local)).toBe(false)
    // IPv4 兼容 / 转换、NAT64、6to4 与站点本地：都会把内网 IPv4 藏进 IPv6 地址
    expect(isAllowedImageUrl('https://[::127.0.0.1]/x.png', local)).toBe(false)
    expect(isAllowedImageUrl('https://[::7f00:1]/x.png', local)).toBe(false)
    expect(isAllowedImageUrl('https://[::ffff:0:192.168.1.8]/x.png', local)).toBe(false)
    expect(isAllowedImageUrl('https://[64:ff9b::a9fe:a9fe]/x.png', local)).toBe(false)
    expect(isAllowedImageUrl('https://[2002:7f00:1::]/x.png', local)).toBe(false)
    expect(isAllowedImageUrl('https://[fec0::1]/x.png', local)).toBe(false)
    expect(isAllowedImageUrl('https://localhost/x.png', local)).toBe(false)
    expect(isAllowedImageUrl('file:///etc/passwd', local)).toBe(false)
    expect(isAllowedImageUrl('not a url', local)).toBe(false)

    expect(isPrivateHost('172.20.1.1')).toBe(true)
    expect(isPrivateHost('172.32.0.1')).toBe(false)
    expect(isPrivateHost('100.64.0.1')).toBe(true)
    expect(isPrivateHost('8.8.8.8')).toBe(false)
    expect(isPrivateHost('::ffff:192.168.1.1')).toBe(true)
    expect(isPrivateHost('::ffff:7f00:1')).toBe(true)
    expect(isPrivateHost('::ffff:808:808')).toBe(false)
    expect(isPrivateHost('localhost.')).toBe(true)
    expect(isPrivateHost('fe80::1')).toBe(true)
    expect(isPrivateHost('2606:4700::1111')).toBe(false)
  })

  it('远程图片域名解析结果必须是公网，并固定给本次请求', async () => {
    const lookup = vi.spyOn(dns.promises, 'lookup')
    try {
      lookup.mockResolvedValue([{ address: '169.254.169.254', family: 4 }])
      const blocked = await resolveAllowedImageUrl('https://cdn.example.com/x.png', { baseUrl: 'https://api.example.com/v1' })
      expect(blocked.ok).toBe(false)
      expect(blocked.error).toContain('内网')

      lookup.mockClear()
      lookup.mockResolvedValue([
        { address: '2606:4700::1111', family: 6 },
        { address: '93.184.216.34', family: 4 },
      ])
      const ok = await resolveAllowedImageUrl('https://cdn.example.com/x.png', { baseUrl: 'https://api.example.com/v1' })
      expect(ok.ok).toBe(true)
      const picked = await new Promise((resolve, reject) => {
        ok.lookup('cdn.example.com', {}, (err, address, family) => (err ? reject(err) : resolve({ address, family })))
      })
      expect(picked).toEqual({ address: '93.184.216.34', family: 4 })

      // 供应商同源地址不触发 DNS（本地 / 自建服务）
      lookup.mockClear()
      const same = await resolveAllowedImageUrl('https://cdn.example.com/x.png', { baseUrl: 'https://cdn.example.com/v1' })
      expect(same.ok).toBe(true)
      expect(lookup).not.toHaveBeenCalled()
    } finally {
      lookup.mockRestore()
    }
  })

  it('代理 Fake-IP 识别：标准 198.18/15 与同池递增 Fake-IP 放行固定，真实内网与静态同 IP 仍被拒绝', async () => {
    const lookup = vi.spyOn(dns.promises, 'lookup')
    const base = { baseUrl: 'https://api.example.com/v1' }
    const pick = res => new Promise((resolve, reject) => {
      res.lookup('cdn.example.com', {}, (err, address, family) => (err ? reject(err) : resolve({ address, family })))
    })
    try {
      // 1. 字面 IP 写法依然直接被 isAllowedImageUrl 拒绝
      expect(isAllowedImageUrl('https://198.18.0.5/x.png', base)).toBe(false)
      expect(isAllowedImageUrl('https://127.134.1.33/x.png', base)).toBe(false)

      // 2. 标准 198.18.0.0/15 直接放行并固定给本次请求
      lookup.mockResolvedValueOnce([{ address: '198.18.0.5', family: 4 }])
      const benchOk = await resolveAllowedImageUrl('https://cdn.example.com/x.png', base)
      expect(benchOk.ok).toBe(true)
      expect(await pick(benchOk)).toEqual({ address: '198.18.0.5', family: 4 })
      expect(lookup).toHaveBeenCalledTimes(1)

      // 3. 自定义 IPv4 Fake-IP 池（如 127.134.1.x）两次随机 .example 探测同池互异，放行并固定
      lookup.mockReset()
      lookup
        .mockResolvedValueOnce([{ address: '127.134.1.33', family: 4 }])
        .mockResolvedValueOnce([{ address: '127.134.1.34', family: 4 }])
        .mockResolvedValueOnce([{ address: '127.134.1.35', family: 4 }])
      const customV4 = await resolveAllowedImageUrl('https://cdn.example.com/x.png', base)
      expect(customV4.ok).toBe(true)
      expect(await pick(customV4)).toEqual({ address: '127.134.1.33', family: 4 })
      expect(lookup).toHaveBeenCalledTimes(3)
      expect(lookup.mock.calls[1][0]).toMatch(/^pideck-fakeip-[0-9a-f]{12}\.example$/)
      expect(lookup.mock.calls[2][0]).toMatch(/^pideck-fakeip-[0-9a-f]{12}\.example$/)

      // 4. 自定义 IPv6 ULA Fake-IP 池（如 fc00::/16）两次探测同池互异，放行并固定
      lookup.mockReset()
      lookup
        .mockResolvedValueOnce([{ address: 'fc00::5', family: 6 }])
        .mockResolvedValueOnce([{ address: 'fc00::6', family: 6 }])
        .mockResolvedValueOnce([{ address: 'fc00::7', family: 6 }])
      const customV6 = await resolveAllowedImageUrl('https://cdn.example.com/x.png', base)
      expect(customV6.ok).toBe(true)
      expect(await pick(customV6)).toEqual({ address: 'fc00::5', family: 6 })

      // 5. 高危地址（127.0.0.1 / 169.254.169.254 / ::1）直接拒绝，且不发起探测查询
      for (const highRisk of [
        [{ address: '127.0.0.1', family: 4 }],
        [{ address: '169.254.169.254', family: 4 }],
        [{ address: '::1', family: 6 }],
      ]) {
        lookup.mockReset()
        lookup.mockResolvedValueOnce(highRisk)
        const r = await resolveAllowedImageUrl('https://cdn.example.com/x.png', base)
        expect(r.ok).toBe(false)
        expect(r.error).toContain('内网')
        expect(lookup).toHaveBeenCalledTimes(1)
      }

      // 6. 探测域名返回 ENOTFOUND：拒绝
      for (const targetAddr of ['127.134.1.33', '192.168.1.10']) {
        lookup.mockReset()
        const enotfound = Object.assign(new Error('ENOTFOUND'), { code: 'ENOTFOUND' })
        lookup
          .mockResolvedValueOnce([{ address: targetAddr, family: 4 }])
          .mockRejectedValueOnce(enotfound)
          .mockRejectedValueOnce(enotfound)
        const r = await resolveAllowedImageUrl('https://cdn.example.com/x.png', base)
        expect(r.ok).toBe(false)
        expect(r.error).toContain('内网')
      }

      // 7. 池不匹配（目标为 192.168.1.10，探测返回 127.134.1.x）：拒绝
      lookup.mockReset()
      lookup
        .mockResolvedValueOnce([{ address: '192.168.1.10', family: 4 }])
        .mockResolvedValueOnce([{ address: '127.134.1.34', family: 4 }])
        .mockResolvedValueOnce([{ address: '127.134.1.35', family: 4 }])
      const mismatch = await resolveAllowedImageUrl('https://cdn.example.com/x.png', base)
      expect(mismatch.ok).toBe(false)
      expect(mismatch.error).toContain('内网')

      // 8. 静态泛解析返回同一个内网 IP（如全返回 10.0.0.5）：拒绝
      lookup.mockReset()
      lookup
        .mockResolvedValueOnce([{ address: '10.0.0.5', family: 4 }])
        .mockResolvedValueOnce([{ address: '10.0.0.5', family: 4 }])
        .mockResolvedValueOnce([{ address: '10.0.0.5', family: 4 }])
      const staticSame = await resolveAllowedImageUrl('https://cdn.example.com/x.png', base)
      expect(staticSame.ok).toBe(false)
      expect(staticSame.error).toContain('内网')
    } finally {
      lookup.mockRestore()
    }
  })

  it('sanitizeMessages 做角色白名单与体积限制，图片仅接受 data:image/', () => {
    // preload 调用的是 createQuickApi() 实例，实例必须暴露同一能力
    expect(typeof api.sanitizeMessages).toBe('function')
    expect(api.sanitizeMessages([{ role: 'user', content: 'hi' }])).toEqual([{ role: 'user', content: 'hi' }])
    expect(sanitizeMessages('x')).toBe(null)
    expect(sanitizeMessages([{ role: 'tool', content: 'hi' }, { role: 'assistant', content: [{ type: 'text', text: 'ok' }] }]))
      .toEqual([{ role: 'user', content: 'hi' }, { role: 'assistant', content: [{ type: 'text', text: 'ok' }] }])
    expect(sanitizeMessages([{ role: 'user', content: 'x'.repeat(200001) }])).toBe(null)
    const img = sanitizeMessages([{
      role: 'user',
      content: [
        { type: 'image_url', image_url: { url: 'https://evil.example/x.png' } },
        { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } },
        { type: 'other' },
      ],
    }])
    expect(img[0].content).toEqual([{ type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } }])
    expect(sanitizeMessages(Array.from({ length: 150 }, (_, i) => ({ role: 'user', content: String(i) })))).toHaveLength(100)
  })

  it('生图按 n 截断结果、拒绝 svg+xml 响应，且 isPrivateHost 拦截多播/保留网段', async () => {
    const many = await api.generateImage(provider('/many'), { model: 'img-1', prompt: 'cat', n: 1 })
    expect(many.ok).toBe(true)
    expect(many.images).toHaveLength(1)

    const svg = await api.generateImage(provider('/svg'), { model: 'img-1', prompt: 'cat', n: 1 })
    expect(svg.ok).toBe(false)
    expect(svg.error).toContain('不支持的图片响应类型')

    expect(isPrivateHost('224.0.0.1')).toBe(true)
    expect(isPrivateHost('240.0.0.1')).toBe(true)
    expect(isPrivateHost('198.18.0.1')).toBe(true)
    expect(isPrivateHost('ff02::1')).toBe(true)
  })

  it('拒绝空白 content-type（; charset=utf-8），并在对端中途断开连接时稳定收敛为失败', async () => {
    const emptyCt = await api.generateImage(provider('/emptyct'), { model: 'img-1', prompt: 'cat', n: 1 })
    expect(emptyCt.ok).toBe(false)
    expect(emptyCt.error).toContain('不支持的图片响应类型')

    const droppedList = await api.listModels(provider('/drop'))
    expect(droppedList.ok).toBe(false)
    expect(droppedList.error).toBeTruthy()

    const droppedImg = await api.generateImage(provider('/dropimg'), { model: 'img-1', prompt: 'cat', n: 1 })
    expect(droppedImg.ok).toBe(false)
    expect(droppedImg.error).toBeTruthy()
  })

  it('2xx SSE 非正常断连立即报错，超长无换行 SSE 行触发长度保护', async () => {
    const dropRes = await new Promise(resolve => {
      let text = ''
      api.chat(provider('/drop-sse'), { model: 'm1', messages: [{ role: 'user', content: 'hi' }] }, {
        onText: d => { text += d },
        onDone: () => resolve({ ok: true, text }),
        onError: err => resolve({ ok: false, error: err, text }),
      })
    })
    expect(dropRes.ok).toBe(false)
    expect(dropRes.error).toMatch(/aborted|中断/)

    const hugeRes = await new Promise(resolve => {
      api.chat(provider('/huge-line'), { model: 'm1', messages: [{ role: 'user', content: 'hi' }] }, {
        onDone: () => resolve({ ok: true }),
        onError: err => resolve({ ok: false, error: err }),
      })
    })
    expect(hugeRes.ok).toBe(false)
    expect(hugeRes.error).toContain('单行过大')
  })
})

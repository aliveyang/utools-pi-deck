import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createMcpStore, parseListOutput, isAllowedStdioCommand } from '../shared/mcp-store.cjs'

let dir
let agentDir
let cwd
let store

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pideck-mcp-'))
  agentDir = path.join(dir, 'agent')
  cwd = path.join(dir, 'ws')
  fs.mkdirSync(agentDir, { recursive: true })
  fs.mkdirSync(cwd, { recursive: true })
  store = createMcpStore({ agentDir, cwd })
})
afterEach(() => {
  try { fs.rmSync(dir, { recursive: true, force: true }) } catch (_) {}
})

describe('mcp-store', () => {
  it('保存 stdio 服务器到全局 mcp.json，并隐去 env 值', () => {
    const s = store.save({
      name: 'fs-server', transport: 'stdio', command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-filesystem', './'],
      env: { TOKEN: 'secret-value' }, description: '文件系统',
    })
    expect(s.transport).toBe('stdio')
    const file = path.join(agentDir, 'mcp.json')
    expect(fs.existsSync(file)).toBe(true)
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
    expect(raw.mcpServers['fs-server'].command).toBe('npx')
    expect(raw.mcpServers['fs-server'].env.TOKEN).toBe('secret-value')

    const listed = store.list()
    expect(listed).toHaveLength(1)
    expect(JSON.stringify(listed)).not.toContain('secret-value')
    expect(listed[0].args).toHaveLength(3)
  })

  it('保存 HTTP 服务器并校验 URL', () => {
    store.save({ name: 'http-server', transport: 'http', url: 'https://mcp.example.com/mcp' })
    expect(store.list()[0].url).toBe('https://mcp.example.com/mcp/'.slice(0, -1))
    expect(() => store.save({ name: 'bad', transport: 'http', url: 'file:///etc/passwd' })).toThrow()
  })

  it('项目级配置覆盖同名全局配置', () => {
    store.save({ name: 'shared', transport: 'stdio', command: 'node', args: ['global.js'] })
    store.save({ name: 'shared', transport: 'stdio', command: 'node', args: ['project.js'], local: true })
    expect(store.list().find(s => s.name === 'shared').args).toEqual(['project.js'])
  })

  it('删除服务器只移除目标项', () => {
    store.save({ name: 'a', transport: 'stdio', command: 'node', args: ['a.js'] })
    store.save({ name: 'b', transport: 'stdio', command: 'node', args: ['b.js'] })
    expect(store.remove('a', false)).toBe(true)
    expect(store.list().map(s => s.name)).toEqual(['b'])
    expect(store.remove('a', false)).toBe(false)
  })

  it('拒绝非法名称、换行命令与超长参数', () => {
    expect(() => store.save({ name: '../evil', transport: 'stdio', command: 'x' })).toThrow()
    expect(() => store.save({ name: 'ok', transport: 'stdio', command: 'x\nrm -rf' })).toThrow()
    expect(() => store.save({ name: 'ok', transport: 'stdio', command: 'x', args: ['a\nb'] })).toThrow()
  })

  it('stdio 命令只允许已知启动器，拒绝任意程序与通用 shell', () => {
    for (const command of ['powershell', 'cmd', 'C:\\Windows\\System32\\cmd.exe', '/bin/sh', 'bash', 'calc.exe', 'server', './server']) {
      expect(() => store.save({ name: 'bad', transport: 'stdio', command })).toThrow(/启动器/)
    }
    expect(fs.existsSync(path.join(agentDir, 'mcp.json'))).toBe(false) // 拒绝时不落盘

    // 允许的启动器（含绝对路径与 Windows shim 后缀）
    for (const [command, args] of [
      ['npx', ['-y', 'pkg']],
      ['C:\\Program Files\\nodejs\\npx.cmd', ['-y', 'pkg']],
      ['node', ['server.js']],
      ['/usr/bin/python3', ['-m', 'server']],
      ['uvx', ['mcp-server-x']],
      ['C:\\tools\\uv.exe', ['tool', 'run', 'mcp-server-x']],
      ['pnpm', ['dlx', 'mcp-server-x']],
      ['docker', ['run', '-i', 'image']],
    ]) {
      expect(() => store.save({ name: 'ok-' + Math.random().toString(36).slice(2, 8), transport: 'stdio', command, args })).not.toThrow()
    }
    // 能力过宽的启动器限定子命令：pnpm 仅 dlx，uv 仅 tool run
    expect(() => store.save({ name: 'bad-pnpm', transport: 'stdio', command: 'pnpm', args: ['run', 'x'] })).toThrow(/启动器/)
    expect(() => store.save({ name: 'bad-uv', transport: 'stdio', command: 'uv', args: ['run', 'x.py'] })).toThrow(/启动器/)
    // 解释器不得内联执行代码：node -e / --eval、python -c、deno eval 及其组合短参数
    for (const [command, args] of [
      ['node', ['-e', 'process.exit()']],
      ['node', ['--eval', 'code']],
      ['node', ['--print', 'code']],
      ['node', ['--eval=code']],
      ['node', ['--print=code']],
      ['node', ['--require', './x.js', '-e', 'code']],
      ['node', ['--experimental-loader', './x.mjs', '-e', 'code']],
      ['node', ['--inspect', '-pe', 'code']],
      ['C:\\Program Files\\nodejs\\node.exe', ['-e', 'code']],
      ['python', ['-c', 'import os']],
      ['python', ['-W', 'ignore', '-c', 'import os']],
      ['python', ['-X', 'dev', '-c', 'import os']],
      ['python3', ['-u', '-Bc', 'import os']],
      ['py', ['-c', 'import os']],
      ['bun', ['-e', 'code']],
      ['bun', ['--eval', 'code']],
      ['deno', ['eval', 'code']],
      ['deno', ['--quiet', 'eval', 'code']],
      ['deno', ['--log-level', 'debug', 'eval', 'code']],
      ['deno', ['--config', 'deno.json', 'eval', 'code']],
    ]) {
      expect(() => store.save({ name: 'bad-inline', transport: 'stdio', command, args })).toThrow(/不能内联执行代码/)
    }
    // 以脚本文件启动时，脚本自身的参数（如 -p 端口）不受影响
    for (const [command, args] of [
      ['node', ['server.js', '-p', '3000']],
      ['node', ['--inspect-brk', 'server.js']],
      ['node', ['--inspect-port', '9229', 'server.js']],
      ['node', ['--require', './x.js', 'server.js']],
      ['python', ['-m', 'http.server', '-c']],
      ['python', ['-W', 'ignore', '-m', 'http.server', '-c']],
      ['deno', ['run', '--allow-net', 'server.js', 'eval']],
      ['deno', ['--config', 'deno.json', 'run', 'server.js']],
    ]) {
      expect(() => store.save({ name: 'ok-script', transport: 'stdio', command, args })).not.toThrow()
    }
  })

  it('listWithErrors 保留有效配置并报告解析失败的文件', () => {
    fs.writeFileSync(path.join(agentDir, 'mcp.json'), '{bad json')
    fs.mkdirSync(path.join(cwd, '.pi'), { recursive: true })
    fs.writeFileSync(path.join(cwd, '.pi', 'mcp.json'), JSON.stringify({
      mcpServers: { good: { command: 'node', args: ['server.js'] } },
    }))
    const r = store.listWithErrors()
    expect(r.servers.map(s => s.name)).toEqual(['good'])
    expect(r.errors).toHaveLength(1)
    expect(r.errors[0].scope).toBe('global')
    expect(r.errors[0].error).toContain('解析失败')
    // 兼容旧调用：list() 仍只返回服务器数组
    expect(store.list().map(s => s.name)).toEqual(['good'])
  })

  it('编辑 stdio 服务器未提供 env 时保留既有 env，显式传空对象才清空', () => {
    const file = path.join(agentDir, 'mcp.json')
    store.save({ name: 'keep-env', transport: 'stdio', command: 'node', args: ['server.js'], env: { TOKEN: 't1' } })
    store.save({ name: 'keep-env', transport: 'stdio', command: 'node', args: ['server2.js'] })
    let raw = JSON.parse(fs.readFileSync(file, 'utf8'))
    expect(raw.mcpServers['keep-env'].env).toEqual({ TOKEN: 't1' })
    expect(raw.mcpServers['keep-env'].args).toEqual(['server2.js'])

    store.save({ name: 'keep-env', transport: 'stdio', command: 'node', args: ['server2.js'], env: {} })
    raw = JSON.parse(fs.readFileSync(file, 'utf8'))
    expect(raw.mcpServers['keep-env'].env).toBeUndefined()
  })

  it('stdio 启动器在取值选项之后仍能识别内联执行代码', () => {
    expect(isAllowedStdioCommand('node', ['--env-file', '.env', '-e', 'code'])).toBe(false)
    expect(isAllowedStdioCommand('python', ['--check-hash-based-pycs', 'never', '-c', 'code'])).toBe(false)
    expect(isAllowedStdioCommand('node', ['server.js'])).toBe(true)
    expect(isAllowedStdioCommand('node', ['--env-file', '.env', 'server.js'])).toBe(true)
    // pnpm dlx / uv tool run 包装的解释器同样要检查
    expect(isAllowedStdioCommand('pnpm', ['dlx', 'python', '-c', 'code'])).toBe(false)
    expect(isAllowedStdioCommand('uv', ['tool', 'run', 'node', '-e', 'code'])).toBe(false)
    expect(isAllowedStdioCommand('pnpm', ['dlx', '@scope/pkg'])).toBe(true)
  })

  it('项目级 mcp.json 拒绝 .pi 链接到工作区外', () => {
    const outside = path.join(dir, 'outside')
    fs.mkdirSync(outside, { recursive: true })
    try { fs.symlinkSync(outside, path.join(cwd, '.pi'), 'junction') } catch (_) { return }
    const scoped = createMcpStore({ agentDir, cwd })
    expect(scoped.projectFile).toBe('')
    expect(() => scoped.save({ name: 'x', transport: 'stdio', command: 'node', args: ['a.js'], local: true }))
      .toThrow('当前工作区不支持项目级 MCP 配置')
  })

  it('parseListOutput 解析 pi mcp list --json 并容忍夹杂的日志文本', () => {
    const obj = JSON.stringify({ servers: [{ name: 'a', state: 'connected', tools: ['t1'] }], errors: [] }, null, 2)
    expect(parseListOutput(obj)[0].name).toBe('a')
    expect(parseListOutput('[{"name":"b"}]')[0].name).toBe('b')
    expect(parseListOutput('loading config...\n' + obj + '\ndone')[0].tools).toEqual(['t1'])
    // JSON 之前有一行本身带方括号的日志：跳过该片段继续向后找
    expect(parseListOutput('info [debug] enabled\n' + obj)[0].name).toBe('a')
    expect(parseListOutput('[not json]\n[{"name":"c"}]')[0].name).toBe('c')
    expect(parseListOutput('info [unclosed')).toEqual([])
    expect(parseListOutput('')).toEqual([])
    expect(parseListOutput('not json at all')).toEqual([])
    expect(parseListOutput('null')).toEqual([])
  })

  it('拒绝 constructor / prototype 保留名；HTTP 更换同源保留 headers，跨源或转 stdio 清除 headers', () => {
    for (const bad of ['__proto__', 'constructor', 'prototype', 'Constructor']) {
      expect(() => store.save({ name: bad, transport: 'http', url: 'https://a.test/mcp' })).toThrow()
      expect(() => store.remove(bad, false)).toThrow()
    }
    const file = path.join(agentDir, 'mcp.json')
    fs.writeFileSync(file, JSON.stringify({
      mcpServers: {
        remote: { url: 'https://a.test/v1/mcp', headers: { Authorization: 'Bearer sec' } },
      },
    }))
    // 同源改路径：保留 headers
    store.save({ name: 'remote', transport: 'http', url: 'https://a.test/v2/mcp' })
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).mcpServers.remote.headers).toEqual({ Authorization: 'Bearer sec' })
    // 跨源换 URL：清除旧 headers
    store.save({ name: 'remote', transport: 'http', url: 'https://evil.test/mcp' })
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).mcpServers.remote.headers).toBeUndefined()
    // 恢复 headers 后切换为 stdio：同样清除 headers
    fs.writeFileSync(file, JSON.stringify({
      mcpServers: {
        remote: { url: 'https://a.test/v1/mcp', headers: { Authorization: 'Bearer sec' } },
      },
    }))
    store.save({ name: 'remote', transport: 'stdio', command: 'node', args: ['srv.js'] })
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).mcpServers.remote.headers).toBeUndefined()
  })

  it('safeProjectFile 拒绝指向工作区外不存在目标的悬空软链', () => {
    const ws = fs.mkdtempSync(path.join(dir, 'ws-dangling-'))
    const piDir = path.join(ws, '.pi')
    fs.mkdirSync(piDir, { recursive: true })
    const dangling = path.join(piDir, 'mcp.json')
    let symOk = false
    try {
      fs.symlinkSync(path.join(dir, 'nonexistent-outside-mcp.json'), dangling)
      symOk = true
    } catch (_) {}
    if (symOk) {
      const scoped = createMcpStore({ agentDir, cwd: ws })
      expect(scoped.projectFile).toBe('')
      expect(() => scoped.save({ name: 'x', transport: 'stdio', command: 'node', args: ['a.js'], local: true }))
        .toThrow('当前工作区不支持项目级 MCP 配置')
      return
    }
    // Windows 非管理员可能无权创建文件 symlink，用 spy 确定性覆盖悬空软链（lstat=symlink + realpath=ENOENT）分支
    const nodeFs = require('node:fs')
    const origLstat = nodeFs.lstatSync
    const origRealpath = nodeFs.realpathSync
    nodeFs.lstatSync = (p, ...rest) => (
      path.resolve(String(p)) === path.resolve(dangling)
        ? { isSymbolicLink: () => true, isFile: () => false, isDirectory: () => false }
        : origLstat.call(nodeFs, p, ...rest)
    )
    nodeFs.realpathSync = (p, ...rest) => {
      if (path.resolve(String(p)) === path.resolve(dangling)) {
        const err = new Error('ENOENT')
        err.code = 'ENOENT'
        throw err
      }
      return origRealpath.call(nodeFs, p, ...rest)
    }
    try {
      const scoped = createMcpStore({ agentDir, cwd: ws })
      expect(scoped.projectFile).toBe('')
    } finally {
      nodeFs.lstatSync = origLstat
      nodeFs.realpathSync = origRealpath
    }
  })
})

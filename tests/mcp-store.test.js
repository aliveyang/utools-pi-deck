import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createMcpStore } from '../shared/mcp-store.cjs'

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
    store.save({ name: 'shared', transport: 'stdio', command: 'global-cmd' })
    store.save({ name: 'shared', transport: 'stdio', command: 'project-cmd', local: true })
    expect(store.list().find(s => s.name === 'shared').command).toBe('project-cmd')
  })

  it('删除服务器只移除目标项', () => {
    store.save({ name: 'a', transport: 'stdio', command: 'x' })
    store.save({ name: 'b', transport: 'stdio', command: 'y' })
    expect(store.remove('a', false)).toBe(true)
    expect(store.list().map(s => s.name)).toEqual(['b'])
    expect(store.remove('a', false)).toBe(false)
  })

  it('拒绝非法名称、换行命令与超长参数', () => {
    expect(() => store.save({ name: '../evil', transport: 'stdio', command: 'x' })).toThrow()
    expect(() => store.save({ name: 'ok', transport: 'stdio', command: 'x\nrm -rf' })).toThrow()
    expect(() => store.save({ name: 'ok', transport: 'stdio', command: 'x', args: ['a\nb'] })).toThrow()
  })
})

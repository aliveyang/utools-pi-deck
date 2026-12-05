// MCP 配置管理：直接读写 ~/.pi/agent/mcp.json 与 <cwd>/.pi/mcp.json
// 不执行服务器命令；返回值隐去 env/headers 等敏感字段
const fs = require('node:fs')
const path = require('node:path')
const localStore = require('./local-store.cjs')

const NAME_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/i

function createMcpStore(options) {
  const opts = options || {}
  const agentDir = opts.agentDir || ''
  const cwd = opts.cwd || ''
  const globalFile = agentDir ? path.join(agentDir, 'mcp.json') : ''
  const projectFile = cwd ? path.join(cwd, '.pi', 'mcp.json') : ''

  function readObject(file) {
    try {
      const data = JSON.parse(fs.readFileSync(file, 'utf8'))
      return (data && typeof data === 'object' && !Array.isArray(data)) ? data : {}
    } catch (e) {
      if (e && e.code === 'ENOENT') return {}
      throw new Error('MCP 配置解析失败，已保留原文件：' + String((e && e.message) || e))
    }
  }

  function serverMap(file) {
    const data = readObject(file)
    const servers = (data.mcpServers && typeof data.mcpServers === 'object') ? data.mcpServers : {}
    const out = {}
    for (const [name, cfg] of Object.entries(servers)) {
      if (!NAME_RE.test(name) || !cfg || typeof cfg !== 'object') continue
      out[name] = cfg
    }
    return { data, servers: out }
  }

  function list() {
    const merged = new Map()
    for (const [scope, file] of [['global', globalFile], ['project', projectFile]]) {
      if (!file) continue
      let parsed
      try { parsed = serverMap(file) } catch (_) { continue }
      for (const [name, cfg] of Object.entries(parsed.servers)) {
        merged.set(name, {
          name,
          scope,
          enabled: cfg.enabled !== false,
          transport: cfg.url ? 'http' : 'stdio',
          url: typeof cfg.url === 'string' ? cfg.url : '',
          command: typeof cfg.command === 'string' ? cfg.command : '',
          args: Array.isArray(cfg.args) ? cfg.args.map(String) : [],
          description: typeof cfg.description === 'string' ? cfg.description : '',
        })
      }
    }
    return [...merged.values()]
  }

  function save(input) {
    const req = (input && typeof input === 'object') ? input : {}
    const name = String(req.name || '').trim()
    if (!NAME_RE.test(name)) throw new Error('服务名不合法（字母、数字、横线、下划线）')
    const local = req.local === true
    const file = local ? projectFile : globalFile
    if (!file) throw new Error(local ? '当前工作区不支持项目级 MCP 配置' : '未找到 pi 配置目录')
    const parsed = serverMap(file)
    const prev = (parsed.servers[name] && typeof parsed.servers[name] === 'object') ? { ...parsed.servers[name] } : {}
    const next = { ...prev }
    delete next.url
    delete next.command
    delete next.args
    delete next.env
    if (req.transport === 'http') {
      const url = localStore.isAllowedExternalUrl(req.url)
      if (!url) throw new Error('MCP HTTP 地址必须是合法 http(s) URL')
      next.url = url
    } else {
      const command = String(req.command || '').trim()
      if (!command || /[\r\n\0]/.test(command) || command.length > 500) {
        throw new Error('stdio 命令不能为空且不能包含换行')
      }
      next.command = command
      const args = Array.isArray(req.args) ? req.args : []
      const safeArgs = []
      for (const a of args.slice(0, 40)) {
        const s = String(a || '')
        if (/[\r\n\0]/.test(s) || s.length > 500) throw new Error('MCP 参数不合法')
        safeArgs.push(s)
      }
      if (safeArgs.length) next.args = safeArgs
      const env = (req.env && typeof req.env === 'object') ? req.env : {}
      const safeEnv = {}
      for (const [k, v] of Object.entries(env).slice(0, 30)) {
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k) || /[\r\n\0]/.test(String(v)) || String(v).length > 2000) {
          throw new Error('MCP 环境变量不合法')
        }
        safeEnv[k] = String(v)
      }
      if (Object.keys(safeEnv).length) next.env = safeEnv
    }
    if (typeof req.description === 'string' && req.description.trim()) {
      next.description = req.description.replace(/\s+/g, ' ').trim().slice(0, 200)
    }
    parsed.data.mcpServers = parsed.data.mcpServers && typeof parsed.data.mcpServers === 'object'
      ? parsed.data.mcpServers
      : {}
    parsed.data.mcpServers[name] = next
    if (!localStore.writeJsonAtomic(file, parsed.data, { pretty: true, mode: 0o600 })) {
      throw new Error('写入 MCP 配置失败')
    }
    return list().find(s => s.name === name) || { name }
  }

  function remove(name, local) {
    const id = String(name || '').trim()
    if (!NAME_RE.test(id)) throw new Error('服务名不合法')
    const file = local === true ? projectFile : globalFile
    if (!file) throw new Error('未找到 MCP 配置文件')
    const parsed = serverMap(file)
    if (!parsed.servers[id]) return false
    delete parsed.data.mcpServers[id]
    if (!localStore.writeJsonAtomic(file, parsed.data, { pretty: true, mode: 0o600 })) {
      throw new Error('写入 MCP 配置失败')
    }
    return true
  }

  return { list, save, remove, globalFile, projectFile }
}

module.exports = { createMcpStore, NAME_RE }

// MCP 配置管理：直接读写 ~/.pi/agent/mcp.json 与 <cwd>/.pi/mcp.json
// 不执行服务器命令；返回值隐去 env/headers 等敏感字段
const fs = require('node:fs')
const path = require('node:path')
const localStore = require('./local-store.cjs')

const NAME_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/i
const FORBIDDEN_NAMES = new Set(['__proto__', 'constructor', 'prototype'])
function isValidName(name) {
  const s = String(name || '')
  return NAME_RE.test(s) && !FORBIDDEN_NAMES.has(s.toLowerCase())
}

// stdio 服务器只允许经已知启动器（包管理器 / 解释器 / 容器）拉起，不直接写入 shell 或任意程序；
// 其他程序仍可手动写入 mcp.json（列表照常展示）。
// 注意：这是防止误配置的护栏，不是安全边界——npx / docker 等启动器本身就能运行任意包与镜像
const STDIO_LAUNCHERS = new Set([
  'npx', 'pnpm', 'uvx', 'uv', 'bun', 'bunx', 'deno', 'docker', 'node', 'python', 'python3', 'py',
])
// 能力过宽的启动器限定子命令：pnpm 仅 dlx，uv 仅 tool run（等价 uvx）
const LAUNCHER_ARG_RULES = {
  pnpm: args => args[0] === 'dlx',
  uv: args => args[0] === 'tool' && args[1] === 'run',
}
// 解释器不得内联执行代码（node -e / python -c / deno eval 等）：服务器应以包或脚本文件形式启动
const INLINE_CODE_RULES = {
  node: /^--(?:eval|print)(?:=|$)|^-[A-Za-z]*[ep][A-Za-z]*$/,
  bun: /^--eval(?:=|$)|^-[A-Za-z]*e[A-Za-z]*$/,
  python: /^-[A-Za-z]*c[A-Za-z]*$/,
}
// 这些选项的取值是独立参数：跳过取值，避免把取值误当作脚本入口而漏检后面的 -e / -c
const LAUNCHER_VALUE_OPTIONS = {
  node: new Set([
    '-r', '--require', '--loader', '--experimental-loader', '--import', '--inspect-port', '--debug-port',
    '--title', '--redirect-warnings', '--diagnostic-dir', '--report-directory', '--report-filename',
    '--icu-data-dir', '--openssl-config', '--experimental-policy', '--experimental-default-type',
    '--input-type', '--inspect-publish-uid', '--secure-heap', '--secure-heap-min',
    '--env-file', '--env-file-if-exists', '--experimental-config-file', '--disable-warning',
    '--conditions', '-C',
  ]),
  bun: new Set(['-r', '--preload', '--define', '--external', '--loader', '--tsconfig-override', '--cwd', '--env-file']),
  python: new Set(['-W', '-X', '-Q', '--check-hash-based-pycs']),
  python3: new Set(['-W', '-X', '-Q', '--check-hash-based-pycs']),
  py: new Set(['-W', '-X', '-Q', '--check-hash-based-pycs']),
}
// deno 的子命令在全局选项之后；这些全局选项的取值是独立参数
const DENO_VALUE_OPTIONS = new Set([
  '--config', '--import-map', '--lock', '--cert', '--log-level', '--location', '--seed', '--v8-flags', '--env-file',
])
function firstPositional(args, valueOptions) {
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if (a === '--') return args[i + 1] || ''
    if (!a.startsWith('-')) return a
    if (!a.includes('=') && valueOptions.has(a)) i++
  }
  return ''
}
function hasInlineCode(launcher, args) {
  if (launcher === 'deno') return firstPositional(args, DENO_VALUE_OPTIONS) === 'eval'
  const re = INLINE_CODE_RULES[launcher]
    || ((launcher === 'python3' || launcher === 'py') ? INLINE_CODE_RULES.python : null)
  if (!re) return false
  const valueOptions = LAUNCHER_VALUE_OPTIONS[launcher]
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if (!a.startsWith('-')) break // 第一个非选项参数起是脚本文件及其自身参数
    if (re.test(a)) return true
    if (valueOptions && !a.includes('=') && valueOptions.has(a)) i++
  }
  return false
}
function isAllowedStdioCommand(command, args) {
  const base = String(command || '').replace(/\\/g, '/').split('/').pop().toLowerCase().replace(/\.(cmd|exe|bat)$/, '')
  if (!STDIO_LAUNCHERS.has(base)) return false
  const list = (Array.isArray(args) ? args : []).map(String)
  const rule = LAUNCHER_ARG_RULES[base]
  if (rule && !rule(list)) return false
  if (hasInlineCode(base, list)) return false
  // pnpm dlx / uv tool run 之后的第一项才是真正被执行的程序：若是解释器，继续检查内联代码
  const inner = base === 'pnpm' ? (list[0] === 'dlx' ? list.slice(1) : null)
    : base === 'uv' ? (list[0] === 'tool' && list[1] === 'run' ? list.slice(2) : null)
      : null
  if (inner && inner.length) {
    const innerBase = String(inner[0] || '').replace(/\\/g, '/').split('/').pop().toLowerCase().replace(/\.(cmd|exe|bat)$/, '')
    if (hasInlineCode(innerBase, inner.slice(1))) return false
  }
  return true
}

// 解析 `pi mcp list --json` 的标准输出（{ servers: [...] } 或数组），兼容前后夹杂日志文本
function parseListOutput(text) {
  const s = String(text || '')
  const tryParse = v => {
    try {
      const d = JSON.parse(v)
      return Array.isArray(d) ? d : (d && Array.isArray(d.servers) ? d.servers : null)
    } catch (_) { return null }
  }
  const direct = tryParse(s)
  if (direct) return direct
  // 夹杂日志文本时：从首个括号起按字符串 / 括号配对截出一段完整 JSON；该段不是目标结构则继续向后找
  let from = 0
  for (;;) {
    const offset = s.slice(from).search(/[{[]/)
    if (offset < 0) return []
    const start = from + offset
    const end = jsonSegmentEnd(s, start)
    if (end < 0) return []
    const parsed = tryParse(s.slice(start, end))
    if (parsed) return parsed
    from = end
  }
}

// 返回从 start 起（s[start] 为 { 或 [）第一个配对闭合位置之后的下标；字符串内的括号不计入，未闭合返回 -1
function jsonSegmentEnd(s, start) {
  let depth = 0
  let inStr = false
  let esc = false
  for (let i = start; i < s.length; i++) {
    const c = s[i]
    if (inStr) {
      if (esc) esc = false
      else if (c === '\\') esc = true
      else if (c === '"') inStr = false
      continue
    }
    if (c === '"') inStr = true
    else if (c === '{' || c === '[') depth++
    else if (c === '}' || c === ']') {
      depth--
      if (depth === 0) return i + 1
    }
  }
  return -1
}

function createMcpStore(options) {
  const opts = options || {}
  const agentDir = opts.agentDir || ''
  const cwd = opts.cwd || ''
  const globalFile = agentDir ? path.join(agentDir, 'mcp.json') : ''
  // 项目级配置必须真实落在工作区内：.pi 是目录链接 / junction 或 mcp.json 本身指向工作区外时一律拒绝，
  // 避免已授权工作区里的链接把读写带到工作区之外。
  function safeProjectFile() {
    if (!cwd) return ''
    let realCwd
    try {
      realCwd = fs.realpathSync(cwd)
    } catch (_) {
      // 工作区尚未创建（默认工作区首次使用时）：此时不存在链接可逃逸，按原路径返回，写入时再创建目录
      return path.join(cwd, '.pi', 'mcp.json')
    }
    const piDir = path.join(realCwd, '.pi')
    let useDir = piDir
    try {
      const st = fs.lstatSync(piDir)
      if (st.isSymbolicLink()) {
        let realPi = ''
        try { realPi = fs.realpathSync(piDir) } catch (_) { return '' }
        if (!localStore.isPathWithinRoot(realPi, realCwd)) return ''
        useDir = realPi
      } else if (!st.isDirectory()) {
        return ''
      }
    } catch (_) {}
    const file = path.join(useDir, 'mcp.json')
    try {
      const lst = fs.lstatSync(file)
      if (lst.isSymbolicLink()) {
        // 悬空软链（realpathSync 抛 ENOENT）或指向工作区外的软链一律拒绝，绝不放行回退外层 catch
        let realFile = ''
        try { realFile = fs.realpathSync(file) } catch (_) { return '' }
        if (!localStore.isPathWithinRoot(realFile, realCwd)) return ''
        return realFile
      }
      if (!lst.isFile()) return ''
    } catch (e) {
      if (!e || e.code !== 'ENOENT') return ''
    }
    return file
  }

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
    const out = Object.create(null)
    for (const [name, cfg] of Object.entries(servers)) {
      if (!isValidName(name) || !cfg || typeof cfg !== 'object') continue
      out[name] = cfg
    }
    return { data, servers: out }
  }

  function listWithErrors() {
    const merged = new Map()
    const errors = []
    for (const [scope, file] of [['global', globalFile], ['project', safeProjectFile()]]) {
      if (!file) continue
      let parsed
      try { parsed = serverMap(file) } catch (e) {
        errors.push({ scope, error: String((e && e.message) || e) })
        continue
      }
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
    return { servers: [...merged.values()], errors }
  }

  function list() {
    return listWithErrors().servers
  }

  function save(input) {
    const req = (input && typeof input === 'object') ? input : {}
    const name = String(req.name || '').trim()
    if (!isValidName(name)) throw new Error('服务名不合法（字母、数字、横线、下划线）')
    const local = req.local === true
    const file = local ? safeProjectFile() : globalFile
    if (!file) throw new Error(local ? '当前工作区不支持项目级 MCP 配置' : '未找到 pi 配置目录')
    const parsed = serverMap(file)
    const prev = (Object.prototype.hasOwnProperty.call(parsed.servers, name) && parsed.servers[name] && typeof parsed.servers[name] === 'object')
      ? { ...parsed.servers[name] }
      : {}
    const next = { ...prev }
    delete next.url
    delete next.command
    delete next.args
    if (req.transport === 'http') {
      delete next.env
      const url = localStore.isAllowedExternalUrl(req.url)
      if (!url) throw new Error('MCP HTTP 地址必须是合法 http(s) URL')
      // 更换 HTTP 端点 origin（协议 / 域名 / 端口）时清除旧 headers，避免原认证头泄漏到新地址
      if (prev.url && localStore.originOf(prev.url) !== localStore.originOf(url)) {
        delete next.headers
      }
      next.url = url
    } else {
      delete next.headers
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
      if (!isAllowedStdioCommand(command, safeArgs)) {
        throw new Error('为防止误配置，stdio 命令仅支持 npx / pnpm dlx / uvx / uv tool run / python / node / bun / bunx / deno / docker 等启动器，且不能内联执行代码（如 node -e、python -c）；其他程序请手动编辑 mcp.json')
      }
      if (safeArgs.length) next.args = safeArgs
      if (req.env !== undefined) {
        delete next.env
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
    if (!isValidName(id)) throw new Error('服务名不合法')
    const file = local === true ? safeProjectFile() : globalFile
    if (!file) throw new Error('未找到 MCP 配置文件')
    const parsed = serverMap(file)
    if (!Object.prototype.hasOwnProperty.call(parsed.servers, id)) return false
    delete parsed.data.mcpServers[id]
    if (!localStore.writeJsonAtomic(file, parsed.data, { pretty: true, mode: 0o600 })) {
      throw new Error('写入 MCP 配置失败')
    }
    return true
  }

  return {
    list, listWithErrors, save, remove, globalFile,
    get projectFile() { return safeProjectFile() },
  }
}

module.exports = { createMcpStore, NAME_RE, isAllowedStdioCommand, parseListOutput }

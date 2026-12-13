// PiDeck 运行调度器：进程调度、并发上限与排队、审计包装、异步模型列表与终端登录
const childProcess = require('node:child_process')
const nodeFs = require('node:fs')
const nodePath = require('node:path')
const os = require('node:os')
const defaultCore = require('./pi-core.cjs')
const { quoteForShell, isValidProviderId } = require('./config.cjs')

const MAX_ACTIVE_RUNS = 2

function toolSummary(t) {
  if (!t) return '无工具'
  const bits = [(t.list || []).join(',') || '无内置工具']
  bits.push(t.mcp === 'off' ? 'MCP 关' : t.mcp === 'all' ? 'MCP 全部' : 'MCP ' + (t.mcpServers || '未指定'))
  if (t.ext) bits.push('扩展开')
  if (t.skills === 'off') bits.push('技能关')
  else if (t.skills === 'some') bits.push('技能 ' + (t.skillPaths || []).length + ' 个')
  if (t.context) bits.push('项目规范')
  if (t.trust) bits.push('项目配置')
  return bits.join(' · ')
}

function isRiskTool(name) {
  // 只读类之外的都算风险：覆盖 MCP / 扩展带来的写文件、执行命令等工具
  return !defaultCore.READ_TOOL_NAMES.includes(String(name || ''))
}

// 工具结果的规模（字符数），审计只记长度不记正文。
// 大对象不做全量 JSON.stringify：按节点数 / 字符预算遍历估算，避免 MB 级结果阻塞主线程。
const RESULT_SCAN_NODES = 20000
const RESULT_SCAN_CHARS = 1024 * 1024
function resultSize(value) {
  if (value == null) return 0
  if (typeof value === 'string') return value.length
  let total = 0
  let nodes = 0
  const walk = (v, depth) => {
    if (nodes >= RESULT_SCAN_NODES || total >= RESULT_SCAN_CHARS || depth > 12) return
    nodes++
    if (v == null) return
    const t = typeof v
    if (t === 'string') { total += v.length; return }
    if (t === 'number' || t === 'boolean' || t === 'bigint') { total += 8; return }
    if (Array.isArray(v)) {
      for (let i = 0; i < v.length; i++) {
        walk(v[i], depth + 1)
        if (nodes >= RESULT_SCAN_NODES || total >= RESULT_SCAN_CHARS) return
      }
      return
    }
    if (t === 'object') {
      for (const k of Object.keys(v)) {
        total += k.length + 2
        walk(v[k], depth + 1)
        if (nodes >= RESULT_SCAN_NODES || total >= RESULT_SCAN_CHARS) return
      }
    }
  }
  try { walk(value, 0) } catch (_) { return total }
  return total
}

function createRunner(deps = {}) {
  const core = deps.core || defaultCore
  const rpcEngine = deps.rpcEngine || null
  const auditRecord = deps.auditRecord || (() => false)
  const loadConfig = deps.loadConfig || (() => ({}))
  const tempDir = deps.tempDir || os.tmpdir()
  const spawn = deps.spawn || childProcess.spawn
  const execFile = deps.execFile || childProcess.execFile
  const fs = deps.fs || nodeFs
  const path = deps.path || nodePath
  const maxActive = deps.maxActive || MAX_ACTIVE_RUNS
  const prepareRun = deps.prepareRun || (() => ({}))

  const activeRuns = new Map() // runId -> { cancel, sessionId, startedAt }
  const queue = [] // { runId, opts, handlers, canceled, handle }
  let runSeq = 0
  let _modelsPromise = null
  let _modelsCache = null
  let _modelsAt = 0
  const MODELS_TTL = 60 * 1000

  // 包装 handlers：工具级立即落盘，运行结束补一条汇总（幂等收口）
  function wrapHandlers(opts, handlers, ctx, onSettled) {
    const h = handlers || {}
    const started = new Map()
    let usage = null
    let finished = false
    const settle = () => {
      if (finished) return
      finished = true
      if (onSettled) onSettled()
    }
    const base = {
      groupId: (opts && (opts.projectKey || opts.groupId)) || '',
      groupName: (opts && (opts.projectName || opts.groupName)) || '',
      cwd: (opts && opts.cwd) || '',
      perm: toolSummary(opts && opts.tool),
      promptPreview: (opts && opts.promptPreview) || '',
    }
    return {
      ...h,
      onUsage: u => { usage = u; h.onUsage && h.onUsage(u) },
      onQueue: info => { h.onQueue && h.onQueue(info) },
      onTool: (phase, name, payload, id, meta) => {
        const key = id || ('name:' + name)
        if (phase === 'start') {
          started.set(key, { args: payload, ts: Date.now() })
        } else {
          const s = started.get(key) || {}
          started.delete(key)
          // 审计只落定位信息与结果规模：args 由 audit.cjs 摘要化，result 正文不落盘
          auditRecord({
            type: 'tool', ...base, engine: ctx.engine, risk: isRiskTool(name),
            tool: {
              name, args: s.args, resultChars: resultSize(payload),
              isError: !!(meta && meta.isError), durationMs: s.ts ? Date.now() - s.ts : 0,
            },
          })
        }
        h.onTool && h.onTool(phase, name, payload, id, { isError: !!(meta && meta.isError), durationMs: Number(meta && meta.durationMs) || 0 })
      },
      onDone: payload => {
        if (finished) return
        auditRecord({ type: 'run', ...base, engine: ctx.engine, usage, aborted: !!(payload && payload.aborted) })
        settle()
        h.onDone && h.onDone(payload)
      },
      onError: msg => {
        if (finished) return
        auditRecord({ type: 'run', ...base, engine: ctx.engine, usage, error: String(msg || '') })
        settle()
        h.onError && h.onError(msg)
      },
    }
  }

  // 打开终端执行登录命令：Windows 写插件临时目录 .cmd 规避引号转义（转义 % 并拒绝换行），macOS 走 AppleScript
  function cleanupOldLoginScripts() {
    try {
      const cutoff = Date.now() - 10 * 60 * 1000
      for (const name of fs.readdirSync(tempDir)) {
        if (!/^pideck-login-.*\.cmd$/i.test(name)) continue
        const p = path.join(tempDir, name)
        try {
          if (fs.statSync(p).mtimeMs < cutoff) fs.unlinkSync(p)
        } catch (_) {}
      }
    } catch (_) {}
  }

  function launchTerminalCommand(command) {
    const safeCmd = String(command || '').trim()
    if (!safeCmd || /[\r\n\0]/.test(safeCmd)) return false
    try {
      if (process.platform === 'win32') {
        fs.mkdirSync(tempDir, { recursive: true })
        cleanupOldLoginScripts()
        const file = path.join(tempDir, `pideck-login-${process.pid}-${Date.now().toString(36)}.cmd`)
        if (/["\r\n\0&|<>^%!]/.test(file)) return false
        const batchCmd = safeCmd.replace(/%/g, '%%')
        fs.writeFileSync(file, `@echo off\r\n${batchCmd}\r\n`, { encoding: 'utf8', mode: 0o600 })
        // start 的第一个参数是窗口标题（空串）；启用 windowsVerbatimArguments 避免 libuv 二次转义破坏含空格路径
        const child = spawn('cmd.exe', ['/d', '/c', `start "" cmd.exe /k "${file}"`], {
          detached: true, stdio: 'ignore', windowsHide: false, windowsVerbatimArguments: true,
        })
        child.on('error', () => {})
        child.unref()
        return true
      }
      if (process.platform === 'darwin') {
        const script = `tell application "Terminal" to do script ${JSON.stringify(safeCmd)}`
        const child = spawn('osascript', ['-e', script], { detached: true, stdio: 'ignore' })
        child.on('error', () => {})
        child.unref()
        return true
      }
      return false
    } catch (_) { return false }
  }

  function openInstallTerminal() {
    return launchTerminalCommand(core.PI_INSTALL_CMD || defaultCore.PI_INSTALL_CMD)
  }

  function openLoginTerminal(provider) {
    const id = String(provider || '').trim()
    if (!isValidProviderId(id)) return false
    let cmd = `pi auth login ${id}`
    try {
      const { node, cli } = core.resolvePi()
      const qNode = quoteForShell(node)
      const qCli = quoteForShell(cli)
      if (qNode && qCli) cmd = `${qNode} ${qCli} auth login ${id}`
    } catch (_) {}
    return launchTerminalCommand(cmd)
  }

  function releaseRun(runId) {
    activeRuns.delete(runId)
    pump()
  }

  function pump() {
    if (!queue.length) return
    while (activeRuns.size < maxActive && queue.length) {
      const item = queue.shift()
      if (item.canceled) continue
      queue.forEach((q, i) => {
        try { q.handlers && q.handlers.onQueue && q.handlers.onQueue({ position: i + 1 }) } catch (_) {}
      })
      try {
        item.handle = startRun(item)
      } catch (e) {
        // startRun 已登记并发槽：异常时补释放，避免队列永久卡死
        activeRuns.delete(item.runId)
        try { item.handlers && item.handlers.onError && item.handlers.onError(String((e && e.message) || e)) } catch (_) {}
      }
      try { item.handlers && item.handlers.onStart && item.handlers.onStart(item.handle) } catch (_) {}
    }
  }

  function queueInfo() {
    return {
      active: activeRuns.size,
      max: maxActive,
      queue: queue.map((q, i) => ({ runId: q.runId, sessionId: q.opts.sessionId || '', position: i + 1 })),
    }
  }

  function startRun(item) {
    const { runId, opts } = item
    const handlers = item.handlers || {}
    const ctx = { engine: 'json' }
    let settled = false
    const release = () => {
      if (settled) return
      settled = true
      releaseRun(runId)
    }
    const wrapped = wrapHandlers(opts, handlers, ctx, release)
    const record = { cancel: null, sessionId: opts.sessionId || '', startedAt: Date.now() }
    activeRuns.set(runId, record)

    const safeOpts = core.applyLeanSystemPrompt(opts)
    let prepared = {}
    try { prepared = prepareRun(safeOpts) || {} } catch (_) { prepared = {} }
    const cfg = loadConfig() || {}
    const canRpc = !(rpcEngine && rpcEngine.hasNonImageFiles && rpcEngine.hasNonImageFiles(safeOpts.files))
    const rpcHasSession = (canRpc && rpcEngine && rpcEngine.hasSession)
      ? rpcEngine.hasSession(safeOpts.cwd, safeOpts, safeOpts.sessionId) : false
    const mustUseJson = !!safeOpts.hasLocalHistory && !rpcHasSession

    // 工作台显式要求 RPC（审批门/压缩/fork 依赖常驻进程），其余场景尊重旧 engine 偏好
    const wantRpc = safeOpts.requireRpc === true || cfg.engine === 'rpc'
    if (wantRpc && rpcEngine && canRpc && !mustUseJson) {
      if (!rpcEngine.isReady(safeOpts.cwd, safeOpts)) {
        // 懒预热：本条回退 JSON，后台建立长驻进程，下一条起零冷启动
        try { rpcEngine.prewarm(safeOpts.cwd, safeOpts).catch(() => {}) } catch (_) {}
      } else {
        try {
          ctx.engine = 'rpc'
          const handle = rpcEngine.prompt(safeOpts.cwd, safeOpts, {
            ...wrapped,
            onDone: payload => { wrapped.onDone && wrapped.onDone(payload) },
            onError: msg => { wrapped.onError && wrapped.onError(msg) },
          })
          record.cancel = handle.cancel
          return { runId, cancel: handle.cancel, mode: 'rpc', queued: false, ...prepared }
        } catch (_) {
          // RPC 不可用，静默回退 JSON
        }
      }
    }

    ctx.engine = 'json'
    // 该会话是否已落盘：RPC 产生历史没有磁盘文件，回退 JSON 时模型看不到旧上下文
    const sessionResumed = mustUseJson && core.hasPiSession ? core.hasPiSession(safeOpts.sessionId) : true
    let child
    try {
      const { node } = core.resolvePi()
      const args = core.buildArgs(safeOpts)
      const subTools = core.subagentToolsFor ? core.subagentToolsFor(safeOpts.tool).join(',') : ''
      // JSON fallback 与 RPC 使用同一审批策略，避免附件运行被静默降级为 standard
      const approvalMode = ['standard', 'auto-edit', 'yolo'].includes(safeOpts.approvalMode) ? safeOpts.approvalMode : 'standard'
      child = spawn(node, args, {
        cwd: core.effectiveCwd(safeOpts.cwd),
        env: { ...process.env, PIDECK_SUBAGENT_TOOLS: subTools, PIDECK_APPROVAL_MODE: approvalMode },
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    } catch (e) {
      // 启动前同步失败也必须释放并发槽，否则连续失败会占满队列
      release()
      wrapped.onError && wrapped.onError('启动 pi 失败：' + String((e && e.message) || e))
      return { runId, cancel: () => {}, mode: 'json', queued: false, ...prepared }
    }

    const buf = core.makeLineBuffer()
    let aborted = false
    const finish = (payload) => {
      wrapped.onDone && wrapped.onDone(payload)
    }

    child.stdout.on('data', chunk => {
      core.pushChunk(buf, chunk, rec => {
        const isDone = core.mapPiEvent(rec, wrapped)
        if (isDone) finish({ aborted: false })
      })
    })

    let stderr = ''
    const errStream = core.makeTextStream()
    child.stderr.on('data', c => {
      if (stderr.length < 16000) stderr += errStream.push(c).slice(0, 8000)
    })

    let timer = null
    const doJsonCancel = () => {
      aborted = true
      if (timer) { clearTimeout(timer); timer = null }
      try { child.kill() } catch (_) {}
      finish({ aborted: true })
    }
    record.cancel = doJsonCancel
    child.on('error', err => {
      if (timer) { clearTimeout(timer); timer = null }
      wrapped.onError && wrapped.onError(String(err && err.message || err))
    })
    child.on('close', code => {
      if (timer) { clearTimeout(timer); timer = null }
      if (aborted) return
      if (settled) return
      const msg = stderr.trim()
      wrapped.onError && wrapped.onError(msg ? `pi 退出（code ${code}）：${msg.slice(-1200)}` : `pi 退出（code ${code}）`)
    })

    // watchdog：15 分钟无结束则强杀
    timer = setTimeout(() => {
      if (!settled) {
        aborted = true
        try { child.kill() } catch (_) {}
        wrapped.onError && wrapped.onError('pi 运行超时（15 分钟），已终止')
      }
    }, 15 * 60 * 1000)
    if (timer.unref) timer.unref()

    return { runId, cancel: doJsonCancel, mode: 'json', sessionResumed, queued: false, ...prepared }
  }

  function run(opts, handlers) {
    const o = core.applyLeanSystemPrompt(opts || {})
    const h = handlers || {}
    const runId = 'run-' + (++runSeq)
    const item = { runId, opts: o, handlers: h, canceled: false, handle: null }

    if (activeRuns.size >= maxActive) {
      queue.push(item)
      const position = queue.length
      try { h.onQueue && h.onQueue({ position }) } catch (_) {}
      return {
        runId,
        queued: true,
        position,
        mode: 'queued',
        cancel: () => {
          item.canceled = true
          const i = queue.indexOf(item)
          if (i >= 0) {
            queue.splice(i, 1)
            pumpQueuedPositions()
          }
          if (item.handle && item.handle.cancel) { try { item.handle.cancel() } catch (_) {} }
          return true
        },
      }
    }
    const handle = startRun(item)
    item.handle = handle
    return handle
  }

  function cancel(runId) {
    if (runId) {
      for (const item of queue) {
        if (item.runId === runId) {
          item.canceled = true
          const i = queue.indexOf(item)
          if (i >= 0) queue.splice(i, 1)
          pumpQueuedPositions()
          return true
        }
      }
      const rec = activeRuns.get(runId)
      if (rec && rec.cancel) {
        try { rec.cancel(); return true } catch (_) { return false }
      }
      return false
    }
    // 全局停止：清空队列并取消所有运行
    let any = false
    for (const item of queue) { item.canceled = true; any = true }
    queue.length = 0
    for (const [, rec] of activeRuns) {
      if (rec.cancel) { try { rec.cancel(); any = true } catch (_) {} }
    }
    return any
  }

  function pumpQueuedPositions() {
    queue.forEach((q, i) => {
      try { q.handlers && q.handlers.onQueue && q.handlers.onQueue({ position: i + 1 }) } catch (_) {}
    })
  }

  function stopAll() { return cancel() }

  function resetModelsCache() {
    _modelsCache = null
    _modelsAt = 0
  }

  async function listModelsAsync(opts) {
    const force = !!(opts && opts.force)
    if (!force && _modelsCache && Date.now() - _modelsAt < MODELS_TTL) {
      return _modelsCache
    }
    if (!force && _modelsPromise) return _modelsPromise
    const runFetch = async () => {
      const { node, cli } = core.resolvePiAsync ? await core.resolvePiAsync() : core.resolvePi()
      return new Promise((resolve, reject) => {
        execFile(node, [cli, '--list-models'], { windowsHide: true, timeout: 30000, maxBuffer: 1024 * 1024 }, (err, stdout) => {
          if (err) return reject(err)
          const list = core.parseModelsOutput(stdout)
          _modelsCache = list
          _modelsAt = Date.now()
          resolve(list)
        })
      })
    }
    if (force) return runFetch()
    _modelsPromise = runFetch().finally(() => { _modelsPromise = null })
    return _modelsPromise
  }

  return {
    run, cancel, stopAll, queueInfo,
    listModelsAsync, resetModelsCache, openInstallTerminal, openLoginTerminal, wrapHandlers,
    _activeRuns: activeRuns, _queue: queue,
  }
}

module.exports = {
  toolSummary,
  isRiskTool,
  createRunner,
}

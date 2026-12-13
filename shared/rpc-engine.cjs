// RPC 长驻引擎：按 cwd + 权限 + systemPrompt 维护 pi --mode rpc 子进程，预热后发送零冷启动
// 失败/不存活/含非图片附件时由调用方回退 JSON 模式
const childProcess = require('node:child_process')
const defaultCore = require('./pi-core.cjs')
const { estimateBase64Bytes } = require('./local-store.cjs')

const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'svg', 'avif'])
const DEFAULT_MAX_IMAGE_BYTES = 20 * 1024 * 1024
// 只登记渲染层真正提供界面的方法；input/editor 交给扩展自身超时处理
const UI_DIALOG_METHODS = new Set(['select', 'confirm'])

function mimeTypeForExt(ext) {
  const e = String(ext || '').toLowerCase()
  if (e === 'jpg' || e === 'jpeg') return 'image/jpeg'
  if (e === 'svg') return 'image/svg+xml'
  return 'image/' + (e || 'png')
}

function isImageFile(f) {
  if (typeof f !== 'string' || !f) return false
  if (/^data:image\//i.test(f)) return true
  const m = /\.([a-zA-Z0-9]+)$/.exec(f)
  return !!(m && IMAGE_EXTS.has(m[1].toLowerCase()))
}

function hasNonImageFiles(files) {
  return Array.isArray(files) && files.some(f => f && !isImageFile(f))
}

function createRpcEngine(deps = {}) {
  const spawn = deps.spawn || childProcess.spawn
  const core = deps.core || defaultCore
  const IDLE_TTL = deps.idleTtl ?? (5 * 60 * 1000)
  const MAX_PROCS = deps.maxProcs ?? 5
  const CLEANUP_INTERVAL = deps.cleanupInterval ?? (60 * 1000)
  const MAX_IMAGE_BYTES = deps.maxImageBytes ?? DEFAULT_MAX_IMAGE_BYTES

  const processes = new Map() // key -> entry
  const pendingUi = new Map() // extension_ui_request id -> entry
  let seq = 0

  function scheduleForceKill(child) {
    if (!child) return
    let killed = false
    const timer = setTimeout(() => {
      if (killed) return
      killed = true
      try { child.kill() } catch (_) {}
    }, 3000)
    if (timer.unref) timer.unref()
    if (typeof child.once === 'function') {
      child.once('exit', () => {
        killed = true
        clearTimeout(timer)
      })
    }
  }

  function isBusy(e) {
    return !!(e && (e.listeners.size > 0 || e.pending.size > 0))
  }

  // 超出上限时只淘汰空闲且最久未使用的进程，避免误杀正在运行中的任务或刚创建的条目
  function evictOverflow(keepKey) {
    while (processes.size > MAX_PROCS) {
      let oldestKey = null, oldest = Infinity
      for (const [k, e] of processes) {
        if (k === keepKey || isBusy(e)) continue
        if (!e.lastUsed || e.lastUsed < oldest) { oldest = e.lastUsed || 0; oldestKey = k }
      }
      if (!oldestKey) break
      const e = processes.get(oldestKey)
      try { e.child.stdin.end() } catch (_) {}
      scheduleForceKill(e.child)
      processes.delete(oldestKey)
    }
  }

  function getEntry(key) {
    const e = processes.get(key)
    if (e && e.alive) { e.lastUsed = Date.now(); return e }
    if (e && !e.alive) processes.delete(key)
    return null
  }

  function keyOf(cwd, flags) {
    const f = flags || {}
    // 工作台按会话隔离进程：同一目录下两个会话可并行，互不串上下文
    // approvalMode 参与 key：切换审批策略后必须重建进程，避免旧策略残留
    return [core.effectiveCwd(cwd), core.buildPermArgs(f.tool, f).join('\0'), f.systemPrompt || '', f.sessionId || '', f.approvalMode || 'standard'].join('\x1f')
  }

  function send(e, cmdObj) {
    if (!e.alive) return Promise.reject(new Error('RPC 进程已退出'))
    const id = cmdObj.id || ('r' + (++seq))
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { e.pending.delete(id); reject(new Error('RPC 命令超时')) }, 60000)
      e.pending.set(id, {
        resolve: d => { clearTimeout(timer); resolve(d) },
        reject: err => { clearTimeout(timer); reject(err) },
      })
      try {
        e.child.stdin.write(JSON.stringify({ ...cmdObj, id }) + '\n')
      } catch (err) {
        clearTimeout(timer)
        e.pending.delete(id)
        reject(err)
      }
    })
  }

  // 启动/复用一个 key 对应的 RPC 进程；并发调用复用同一 readyPromise
  function ensure(cwd, flags) {
    const f = flags || {}
    const key = keyOf(cwd, f)
    const existing = getEntry(key)
    if (existing) return existing.readyPromise
    const { node, cli } = core.resolvePi()
    const args = [cli, '--mode', 'rpc']
    const sid = (f.sessionId && core.PI_SESSION_ID_RE && core.PI_SESSION_ID_RE.test(String(f.sessionId)))
      ? String(f.sessionId) : ''
    if (sid) args.push('--session-id', sid)
    else args.push('--no-session')
    args.push(...core.buildPermArgs(f.tool, f))
    if (Array.isArray(f.extensions)) {
      for (const ext of f.extensions) {
        const p = typeof ext === 'string' ? ext.trim() : ''
        if (!p || p.startsWith('-') || /[\r\n\0]/.test(p)) continue
        args.push('--extension', p)
      }
    }
    const sp = core.safeSystemPrompt ? core.safeSystemPrompt(f.systemPrompt) : f.systemPrompt
    if (sp) args.push('--system-prompt', sp)
    // 分组/会话模型：启动即带上，避免依赖 set_model（pi 的 set_model 需要 provider+modelId）
    const wantModel = typeof f.model === 'string' ? f.model.trim() : ''
    if (wantModel && !wantModel.startsWith('-') && !/[\r\n\0]/.test(wantModel)) args.push('--model', wantModel)
    const subTools = core.subagentToolsFor ? core.subagentToolsFor(f.tool).join(',') : ''
    const approvalMode = ['standard', 'auto-edit', 'yolo'].includes(f.approvalMode) ? f.approvalMode : 'standard'
    const child = spawn(node, args, {
      cwd: core.effectiveCwd(cwd),
      env: { ...process.env, PIDECK_SUBAGENT_TOOLS: subTools, PIDECK_APPROVAL_MODE: approvalMode },
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    // 进程退出后写入会异步触发 EPIPE error 事件，不监听会抛到 preload 进程
    if (child.stdin && typeof child.stdin.on === 'function') child.stdin.on('error', () => {})
    const e = {
      child, key, alive: true, ready: false, lastUsed: Date.now(),
      sessionId: sid,
      sessionFile: '',
      defaultModel: '', defaultModelName: '', defaultThinking: '',
      curModel: '', curThinking: '',
      lineBuf: core.makeLineBuffer(),
      pending: new Map(), listeners: new Set(),
      readyPromise: null,
    }
    processes.set(key, e)
    evictOverflow(key)

    const handle = rec => {
      if (rec.type === 'response' && rec.id && e.pending.has(rec.id)) {
        const { resolve, reject } = e.pending.get(rec.id)
        e.pending.delete(rec.id)
        rec.success === false ? reject(new Error(rec.error || 'RPC 命令失败')) : resolve(rec.data)
        return
      }
      // 扩展 UI 对话框：登记归属进程与原始请求，由渲染层应答后回写 extension_ui_response
      if (rec.type === 'extension_ui_request' && rec.id && UI_DIALOG_METHODS.has(rec.method)) {
        pendingUi.set(rec.id, { entry: e, request: rec })
      }
      for (const l of e.listeners) { try { l(rec) } catch (_) {} }
    }
    child.stdout.on('data', chunk => {
      core.pushChunk(e.lineBuf, chunk, handle)
    })
    child.stderr.on('data', () => {})
    const die = () => {
      e.alive = false; e.ready = false
      // 仅当 map 里还是本条目时才移除：延迟 kill 期间同 key 可能已重建新进程
      if (processes.get(key) === e) processes.delete(key)
      // 挂起中的 RPC 命令立即拒绝，不等 60s 超时；监听器一并清理
      for (const p of e.pending.values()) { try { p.reject(new Error('RPC 进程已退出')) } catch (_) {} }
      e.pending.clear()
      for (const [id, item] of pendingUi) { if (item && item.entry === e) pendingUi.delete(id) }
      e.listeners.clear()
    }
    child.on('error', die)
    child.on('exit', die)

    // get_state 探测就绪并记录默认模型/思考强度，便于切换回默认分组时复位
    e.readyPromise = send(e, { type: 'get_state' }).then(d => {
      const state = d || {}
      e.defaultModel = (state.model && state.model.id) || ''
      e.defaultModelName = (state.model && state.model.name) || ''
      e.defaultThinking = state.thinkingLevel || ''
      e.curModel = e.defaultModel
      e.curThinking = e.defaultThinking
      e.sessionFile = state.sessionFile || ''
      e.ready = true
      return e
    })
    // 防止无人 await 时触发 unhandledRejection
    e.readyPromise.catch(() => {})
    return e.readyPromise
  }

  // 发送 prompt，事件通过 handlers 回调等价格式（与 JSON 模式一致）
  // 前置条件不满足时同步抛错，确保调用方 try/catch 可立即回退 JSON 模式
  function prompt(cwd, opts, handlers) {
    const o = opts || {}
    const h = handlers || {}
    if (hasNonImageFiles(o.files)) throw new Error('RPC 模式不支持非图片文件')
    const key = keyOf(cwd, o)
    const entry = getEntry(key)
    if (!entry || !entry.alive || !entry.ready) throw new Error('RPC 未预热')
    if (isBusy(entry)) throw new Error('RPC 进程忙碌中')

    // 图片：在注册 listener / watchdog 前先同步校验大小并读取，超限或失败直接抛错触发上层回退 JSON
    const images = []
    for (const f of (o.files || [])) {
      if (f.startsWith('data:')) {
        const m = /^data:image\/([a-zA-Z0-9+.-]+);base64,(.*)$/s.exec(f)
        if (m) {
          const estBytes = estimateBase64Bytes(m[2])
          if (estBytes > MAX_IMAGE_BYTES) {
            throw new Error(`图片过大（${(estBytes / 1048576).toFixed(1)}MB），回退标准模式`)
          }
          images.push({ type: 'image', data: m[2], mimeType: mimeTypeForExt(m[1]) })
        }
      } else {
        const st = core.fs.statSync(f)
        if (st.size > MAX_IMAGE_BYTES) {
          throw new Error(`图片过大（${(st.size / 1048576).toFixed(1)}MB），回退标准模式`)
        }
        const data = core.fs.readFileSync(f)
        const ext = core.path.extname(f).slice(1).toLowerCase()
        images.push({ type: 'image', data: data.toString('base64'), mimeType: mimeTypeForExt(ext) })
      }
    }

    const applyCfg = async () => {
      // PiDeck 会话切换时先重置进程内对话；未传 sessionId 时也强制重置防止串上下文
      if (!o.sessionId || (entry.sessionId || '') !== (o.sessionId || '')) {
        await send(entry, { type: 'new_session' })
        entry.sessionId = o.sessionId || ''
      }
      const wantModel = o.model || entry.defaultModel
      if (wantModel && wantModel !== entry.curModel) {
        // pi 的 set_model 按 provider + modelId 查找；形如 provider/model 时拆开传
        const slash = String(wantModel).indexOf('/')
        const cmd = slash > 0
          ? { type: 'set_model', provider: String(wantModel).slice(0, slash), modelId: String(wantModel).slice(slash + 1) }
          : { type: 'set_model', model: wantModel }
        await send(entry, cmd)
          .then(() => { entry.curModel = wantModel })
          .catch(err => {
            try { console.warn('[PiDeck] set_model 失败:', wantModel, String((err && err.message) || err)) } catch (_) {}
          })
      }
      const wantThinking = o.thinking || entry.defaultThinking
      if (wantThinking && wantThinking !== entry.curThinking) {
        await send(entry, { type: 'set_thinking_level', level: wantThinking })
          .then(() => { entry.curThinking = wantThinking })
          .catch(err => {
            try { console.warn('[PiDeck] set_thinking_level 失败:', wantThinking, String((err && err.message) || err)) } catch (_) {}
          })
      }
    }

    let aborted = false
    let settled = false

    const cleanup = () => {
      clearTimeout(watchdog)
      entry.listeners.delete(listener)
      if (entry.child.off) entry.child.off('exit', onExit)
      else if (entry.child.removeListener) entry.child.removeListener('exit', onExit)
      entry.lastUsed = Date.now()
    }
    const finish = payload => {
      if (settled) return
      settled = true
      cleanup()
      h.onDone && h.onDone(payload)
    }
    const fail = msg => {
      if (settled) return
      settled = true
      cleanup()
      h.onError && h.onError(msg)
    }

    const listener = rec => {
      const done = core.mapPiEvent(rec, h)
      if (done && !aborted) finish({ aborted: false })
    }
    entry.listeners.add(listener)

    // 与 JSON 模式一致的 15 分钟看门狗：防止 RPC 卡死导致界面永远"运行中"
    const watchdog = setTimeout(() => {
      if (settled) return
      aborted = true
      send(entry, { type: 'abort' }).catch(() => {})
      fail('运行超时（15 分钟），已中止')
    }, 15 * 60 * 1000)

    // 进程中途退出：立即报错收口，不等 15 分钟 watchdog
    const onExit = () => fail('RPC 进程已退出，本次回答中断')
    entry.child.once('exit', onExit)

    applyCfg()
      .then(() => {
        if (settled) return
        return send(entry, { type: 'prompt', message: o.prompt || '', images })
      })
      .catch(err => fail(String((err && err.message) || err)))

    return {
      cancel: () => {
        aborted = true
        send(entry, { type: 'abort' }).catch(() => {})
        finish({ aborted: true })
      },
    }
  }

  function prewarm(cwd, flags) {
    return ensure(cwd, flags).then(() => true).catch(() => false)
  }

  function isReady(cwd, flags) {
    const e = getEntry(keyOf(cwd, flags))
    return !!(e && e.alive && e.ready)
  }

  function getCachedDefaults(cwd, flags) {
    const e = getEntry(keyOf(cwd, flags))
    if (!e || !e.alive || !e.ready) return null
    if (!e.defaultModel && !e.defaultModelName && !e.defaultThinking) return null
    return {
      modelId: e.defaultModel || '',
      modelName: e.defaultModelName || e.defaultModel || '',
      thinkingLevel: e.defaultThinking || '',
    }
  }

  // 该 key 的常驻进程当前是否正持有指定会话（用于判断历史会话能否走 RPC 续接）
  function hasSession(cwd, flags, sessionId) {
    if (!sessionId) return false
    const e = getEntry(keyOf(cwd, flags))
    return !!(e && e.alive && e.ready && e.sessionId === sessionId)
  }

  // 应答扩展 UI 对话框（审批门等）：select/input/editor 回 value，confirm 回 confirmed
  function respondUi(id, payload) {
    const key = String(id || '')
    const item = pendingUi.get(key)
    const entry = item && item.entry
    if (!entry || !entry.alive) { pendingUi.delete(key); return false }
    pendingUi.delete(key)
    const p = payload || {}
    const cmd = { type: 'extension_ui_response', id: key }
    if (p.cancelled === true) cmd.cancelled = true
    else if (typeof p.confirmed === 'boolean') cmd.confirmed = p.confirmed
    else cmd.value = p.value
    try {
      entry.child.stdin.write(JSON.stringify(cmd) + '\n')
      return true
    } catch (_) {
      return false
    }
  }

  // 读取挂起中的原始扩展 UI 请求（供审计使用，不改变挂起状态）
  function peekUiRequest(id) {
    const item = pendingUi.get(String(id || ''))
    return item ? item.request : null
  }

  // 通用 RPC 命令：仅对已就绪的常驻进程生效（不阻塞正在运行的 prompt）
  function command(cwd, flags, cmdObj) {
    const e = getEntry(keyOf(cwd, flags))
    if (!e || !e.alive || !e.ready) return Promise.reject(new Error('RPC 未预热'))
    return send(e, cmdObj)
  }

  function stop() {
    for (const [, e] of processes) {
      try { e.child.stdin.end() } catch (_) {}
      scheduleForceKill(e.child)
    }
    processes.clear()
    pendingUi.clear()
  }

  // 按会话停止常驻进程（会话级参数变更后需要重建）
  function stopSession(sessionId) {
    const sid = String(sessionId || '')
    if (!sid) return false
    let removed = 0
    for (const [key, e] of processes) {
      if ((e.sessionId || '') !== sid) continue
      try { e.child.stdin.end() } catch (_) {}
      scheduleForceKill(e.child)
      processes.delete(key)
      for (const [id, item] of pendingUi) { if (item && item.entry === e) pendingUi.delete(id) }
      removed++
    }
    return removed > 0
  }

  function cleanupIdle() {
    const now = Date.now()
    for (const [key, e] of processes) {
      if (e.alive && !isBusy(e) && now - e.lastUsed > IDLE_TTL) {
        try { e.child.stdin.end() } catch (_) {}
        // 对齐 stop/evict：stdin 关闭后 3s 仍不退出则强杀，避免孤儿进程滞留
        scheduleForceKill(e.child)
        processes.delete(key)
      }
    }
  }

  const cleanupTimer = setInterval(cleanupIdle, CLEANUP_INTERVAL)
  if (cleanupTimer.unref) cleanupTimer.unref()

  return {
    prewarm, isReady, getCachedDefaults, hasSession, prompt, stop, ensure, keyOf, cleanupIdle, isBusy,
    stopSession,
    respondUi, peekUiRequest, command, _processes: processes,
  }
}

const defaultEngine = createRpcEngine()

module.exports = {
  ...defaultEngine,
  createRpcEngine,
  hasNonImageFiles,
}

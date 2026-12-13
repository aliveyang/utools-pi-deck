// 工作台运行调度、流式输出缓冲、审批门交互、分叉/复制、插话与上下文压缩
import { ref, computed, reactive, shallowReactive } from 'vue'
import { TOOL_PRESETS } from '../workbench-presets.js'
import { buildWorkbenchTool, saveLastChoice, resolveNewSessionConfig } from '../workbench-config.js'
import { isRiskyTool, activeRiskSummary, parseApprovalTitle, PI_INSTALL_CMD } from '../constants.js'
import { extractSubagents } from '../utils.js'
import { createSession, updateSession, listSessions, titleFromText, newMsgId, branchTitle } from '../sessions.js'

function truncateToolResult(val) {  if (val == null) return val
  const MAX = 16000
  if (typeof val === 'string') return val.length > MAX ? val.slice(0, MAX) + '\n…（输出过长已截断）' : val
  try {
    const s = JSON.stringify(val)
    if (s.length <= MAX) return val
    return s.slice(0, MAX) + '\n…（输出过长已截断）'
  } catch (_) {
    const s = String(val)
    return s.length > MAX ? s.slice(0, MAX) + '\n…（输出过长已截断）' : s
  }
}

function buildPromptText(g, userText) {
  const prefix = (g && g.prompt && g.prompt.trim()) ? g.prompt.trim() : ''
  return prefix
    ? `${prefix}\n\n---\n\n${userText || '请处理上方附带的内容。'}`
    : (userText || '请描述这张图片。')
}

export function useWorkbenchRunner({
  mode, activeProject, workbenchDefaults, activeQuickGroup,
  currentSession, sessions, runStates, inputText, images, attachedFiles,
  errorMsg, notifyEnabled, envInfo, skills, composerEl, isPluginHidden,
  prewarmActive, showToast, scrollChat, scrollChatThrottled,
  refreshSessionsKeep, resetPaging, clearActiveDraft, clearAttachments,
  waitPendingImageReads, installPi, restartEngineForConfig,
}) {
  function projectCwd() {
    const p = activeProject && activeProject.value
    if (p && p.cwd) return p.cwd
    const c = currentSession.value && currentSession.value.config
    return (c && c.cwd) || ''
  }
  function projectName() {
    const p = activeProject && activeProject.value
    return (p && p.name) || ''
  }
  function normPath(p) {
    return String(p || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
  }
  function pickOverride(ov, key, fallback) {
    return Object.prototype.hasOwnProperty.call(ov || {}, key) && ov[key] !== '' ? ov[key] : fallback
  }
  const contextInfo = ref(null)
  const compacting = ref(false)
  const showForkPicker = ref(false)
  const forkMessages = ref([])
  const forkLoading = ref(false)
  const forking = ref(false)
  const cloning = ref(false)

  const sessionRiskConfirmed = ref(false)
  const pendingRiskConfirm = ref(false)
  const sessionConfirm = ref(null)
  const pendingApprovals = ref([])

  let pendingRegenerate = false
  let historyFallbackNotified = false
  let pendingConfigRestart = false
  let sending = false
  const lastApprovalNotifyAt = new Map()
  const pendingSessionRestart = new Set()

  function newRunState(session, assistant) {
    return shallowReactive({
      sessionId: session.id,
      session,
      assistant,
      phase: 'spawning',
      queuePos: 0,
      startedAt: Date.now(),
      pendingText: '',
      pendingThinking: '',
      rafId: 0,
      rafKind: '',
      cancelled: false,
      finalized: false,
      handle: null,
      gitSnapshot: null,
      widgets: reactive({}),
    })
  }

  function flushRunDeltas(state) {
    if (!state) return
    if (state.rafId) {
      if (state.rafKind === 'raf' && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(state.rafId)
      else clearTimeout(state.rafId)
      state.rafId = 0
      state.rafKind = ''
    }
    if (state.assistant && state.pendingText) {
      state.assistant.text += state.pendingText
      state.pendingText = ''
      if (currentSession.value && currentSession.value.id === state.sessionId) scrollChatThrottled()
    }
    if (state.assistant && state.pendingThinking) {
      state.assistant.thinking += state.pendingThinking
      state.pendingThinking = ''
    }
  }

  function scheduleRunFlush(state) {
    if (!state || state.rafId) return
    const textLen = (state.assistant && state.assistant.text ? state.assistant.text.length : 0) + state.pendingText.length
    const run = () => {
      state.rafId = 0
      state.rafKind = ''
      flushRunDeltas(state)
    }
    // 长回答时适当降低 Markdown 全量重解析频率（60ms 节流），短回答走 rAF 保持丝滑
    if (textLen > 4000 || typeof requestAnimationFrame !== 'function') {
      state.rafKind = 'timeout'
      state.rafId = setTimeout(run, textLen > 4000 ? 60 : 16)
    } else {
      state.rafKind = 'raf'
      state.rafId = requestAnimationFrame(run)
    }
  }

  function notifyBackground(session, body) {
    if (!notifyEnabled.value) return
    try {
      if (window.utools && window.utools.showNotification) {
        const fallback = (session && session.mode === 'quick') ? '快速会话' : '工作台会话'
        window.utools.showNotification(`${(session && session.title) || fallback} · ${body}`)
      }
    } catch (_) {}
  }

  function finalizeRun(sessionId, aborted, error) {
    const state = runStates.get(sessionId)
    if (!state || state.finalized) return
    state.finalized = true
    flushRunDeltas(state)
    const session = state.session
    if (state.assistant) {
      delete state.assistant.pending
      if (state.startedAt) state.assistant.durationMs = Math.max(0, Date.now() - state.startedAt)
      if (aborted) state.assistant.aborted = true
      else if (error) state.assistant.error = error
      // 进程异常退出 / 超时：标记中断，保留已产生转录与 diff，供下次恢复或重试
      const interrupted = !!(error && /退出|中断|超时|ECONN|EPIPE|RPC 进程/.test(String(error)))
      if (interrupted) {
        state.assistant.interrupted = true
        if (session) session.interrupted = { at: Date.now(), message: String(error).slice(0, 240) }
      } else if (session && session.interrupted) {
        delete session.interrupted
      }
    }
    runStates.delete(sessionId)
    // 运行期间切换过模型/权限/审批策略：等本次回答收口后再结束旧进程，避免中途杀进程
    if (pendingSessionRestart.has(sessionId)) {
      pendingSessionRestart.delete(sessionId)
      if (session && session.piSessionId && window.piBridge && window.piBridge.stopSessionRpc) {
        // 只有当前会话才用 prewarmActive（其 flags 取自 currentSession）；后台会话直接回收，
        // 下次发送时按其自身预设重新拉起，避免用错会话的工具/审批策略占用同一 session-id。
        const isCurrentSession = !!(currentSession.value && currentSession.value.id === sessionId)
        Promise.resolve()
          .then(() => window.piBridge.stopSessionRpc(session.piSessionId))
          .catch(() => {})
          .then(() => (isCurrentSession ? prewarmActive(session.piSessionId) : null))
          .catch(() => {})
      }
    }
    pendingApprovals.value = pendingApprovals.value.filter(a => a.sessionId !== sessionId)
    if (session) updateSession(session.id, { messages: session.messages, usage: session.usage, interrupted: session.interrupted || null })
    refreshSessionsKeep()
    const isCurrent = !!(currentSession.value && currentSession.value.id === sessionId)
    if (isCurrent) {
      if (!state.assistant && error) errorMsg.value = error
      if (state.assistant && state.assistant.interrupted) showToast('会话已中断，可重试或继续发送')
      scrollChat()
      if (session && session.mode === 'workbench') refreshContextStats()
    } else if (!state.cancelled) {
      notifyBackground(session, aborted ? '已停止' : error ? '运行失败' : '任务完成')
    }
    // 本轮文件变更：异步计算 diff，不阻塞收口
    if (session && session.mode === 'workbench' && state.gitSnapshot && state.assistant &&
        window.piBridge && window.piBridge.gitSummary) {
      const assistant = state.assistant
      const gitCwd = state.cwd || projectCwd()
      Promise.resolve()
        .then(() => window.piBridge.gitSummary(gitCwd, state.gitSnapshot))
        .then(summary => {
          if (!summary || !summary.ok || !summary.files || !summary.files.length) return
          assistant.gitChanges = summary
          assistant.gitSnapshot = state.gitSnapshot
          assistant.gitCwd = gitCwd
          updateSession(session.id, { messages: session.messages })
        })
        .catch(() => {})
    }
    if (pendingConfigRestart && runStates.size === 0) {
      pendingConfigRestart = false
      restartEngineForConfig()
    }
  }

  const currentQueuePosition = computed(() => {
    const s = currentSession.value ? runStates.get(currentSession.value.id) : null
    return s && s.phase === 'queued' ? s.queuePos : 0
  })
  const currentWidgets = computed(() => {
    const s = currentSession.value ? runStates.get(currentSession.value.id) : null
    if (!s || !s.widgets) return []
    return Object.values(s.widgets).flat()
  })

  const piCapabilities = computed(() => {
    const v = String((envInfo.value && envInfo.value.piVersion) || '')
    const m = /^(\d+)\.(\d+)\.(\d+)/.exec(v)
    if (!m) return { ok: false, reason: '无法检测 Pi 版本；扩展 UI、插话与上下文压缩可能不可用，请确认 pi CLI 已安装' }
    const major = +m[1], minor = +m[2]
    const ok = major > 1 || (major === 1 && minor >= 6)
    return { ok, reason: ok ? '' : `Pi ${v} 版本过低：扩展 UI、插话与上下文压缩需要 1.6.0 及以上，请升级 pi CLI` }
  })

  const currentChangeMsg = computed(() => {
    const msgs = (currentSession.value && currentSession.value.messages) || []
    for (let i = msgs.length - 1; i >= 0; i--) {
      if (!msgs[i] || msgs[i].role !== 'assistant') continue
      return msgs[i].gitChanges ? msgs[i] : null
    }
    return null
  })

  const currentSubagents = computed(() => {
    const s = currentSession.value
    if (!s || s.mode !== 'workbench') return []
    const isRunning = runStates.has(s.id)
    const out = []
    for (const m of (s.messages || [])) {
      out.push(...extractSubagents(m && m.tools, isRunning))
    }
    return out.reverse()
  })

  function toolForSession(session) {
    const s = session || currentSession.value
    const ov = (s && s.overrides) || {}
    const d = (workbenchDefaults && workbenchDefaults.value) || {}
    const preset = pickOverride(ov, 'toolPreset', d.toolPreset || 'read')
    const t = buildWorkbenchTool({
      ...d,
      ...ov,
      toolPreset: TOOL_PRESETS[preset] ? preset : (d.toolPreset || 'read'),
      skills: pickOverride(ov, 'skills', d.skills),
      mcp: pickOverride(ov, 'mcp', d.mcp),
    })
    t.skillPaths = t.skills === 'some'
      ? (t.skillNames || []).map(n => (skills.value.find(x => x.name === n) || {}).dir).filter(Boolean)
      : []
    return t
  }
  function modelForSession(session) {
    const s = session || currentSession.value
    const ov = (s && s.overrides) || {}
    const d = (workbenchDefaults && workbenchDefaults.value) || {}
    return ov.model || (s && s.config && s.config.model) || d.model || ''
  }
  function thinkingForSession(session) {
    const s = session || currentSession.value
    const ov = (s && s.overrides) || {}
    const d = (workbenchDefaults && workbenchDefaults.value) || {}
    return ov.thinking || (s && s.config && s.config.thinking) || d.thinking || ''
  }
  function approvalModeForSession(session) {
    const ov = (session && session.overrides) || {}
    const d = (workbenchDefaults && workbenchDefaults.value) || {}
    if (['standard', 'auto-edit', 'yolo'].includes(ov.approvalMode)) return ov.approvalMode
    return ['standard', 'auto-edit', 'yolo'].includes(d.approvalMode) ? d.approvalMode : 'standard'
  }
  function flagsForSession(session) {
    const s = session || currentSession.value
    return {
      tool: toolForSession(s),
      sessionId: (s && s.piSessionId) || '',
      approvalMode: approvalModeForSession(s),
    }
  }
  function snapshotConfig() {
    const d = (workbenchDefaults && workbenchDefaults.value) || {}
    return {
      prompt: d.prompt || '',
      model: modelForSession(currentSession.value),
      thinking: thinkingForSession(currentSession.value),
      cwd: projectCwd(),
      tool: toolForSession(currentSession.value),
    }
  }

  function cancelSubagent() {
    const s = currentSession.value
    if (!s || s.mode !== 'workbench') return
    if (!window.piBridge || !window.piBridge.cancelSubagent) return showToast('当前环境不支持取消子代理')
    const st = runStates.get(s.id)
    window.piBridge.cancelSubagent((st && st.cwd) || projectCwd(), (st && st.flags) || flagsForSession(s))
      .then(() => showToast('已中止本轮运行（含子代理）'))
      .catch(e => showToast('取消失败：' + String((e && e.message) || e)))
  }

  async function refreshContextStats() {
    const s = currentSession.value
    if (!s || s.mode !== 'workbench' || !s.piSessionId || !window.piBridge || !window.piBridge.workbenchCommand) {
      contextInfo.value = null
      return
    }
    const sid = s.id
    try {
      const data = await window.piBridge.workbenchCommand(
        projectCwd(),
        flagsForSession(s),
        'get_session_stats', {},
      )
      if (!currentSession.value || currentSession.value.id !== sid) return
      contextInfo.value = data && data.contextUsage ? data.contextUsage : null
      // get_session_stats 返回的是整个会话的累计 token 与费用；不要再用单轮 usage 冒充会话用量
      const t = data && data.tokens
      const c = data && data.cost
      if (t) {
        s.usage = {
          input: Number(t.input) || 0,
          output: Number(t.output) || 0,
          cacheRead: Number(t.cacheRead) || 0,
          cacheWrite: Number(t.cacheWrite) || 0,
          totalTokens: Number(t.total) || 0,
          cost: c != null ? { total: Number(c) || 0 } : null,
          scope: 'session',
        }
        // 累计用量也落盘，避免重启后抽屉退回上一轮的 per-turn 用量
        if (s.mode === 'workbench') updateSession(s.id, { usage: s.usage }, { touch: false })
      }
    } catch (_) {
      if (currentSession.value && currentSession.value.id === sid) contextInfo.value = null
    }
  }

  async function compactSession() {
    const s = currentSession.value
    if (!s || s.mode !== 'workbench' || !s.piSessionId) return
    if (runStates.has(s.id) || compacting.value) return
    compacting.value = true
    try {
      const r = await window.piBridge.workbenchCommand(
        projectCwd(),
        flagsForSession(s),
        'compact', {},
      )
      showToast(r && r.summary ? '上下文已压缩' : '压缩完成')
      await refreshContextStats()
    } catch (e) {
      showToast('压缩失败：' + String((e && e.message) || e))
    } finally {
      compacting.value = false
    }
  }

  async function sendSteer() {
    const s = currentSession.value
    const text = inputText.value.trim()
    if (!s || s.mode !== 'workbench' || !text || !runStates.has(s.id)) return false
    if (!piCapabilities.value.ok) { showToast(piCapabilities.value.reason || '当前 Pi 版本不支持插话'); return false }
    if (!window.piBridge || !window.piBridge.workbenchCommand) return false
    const st = runStates.get(s.id)
    try {
      await window.piBridge.workbenchCommand(
        (st && st.cwd) || projectCwd(),
        (st && st.flags) || flagsForSession(s),
        'steer', { message: text },
      )
      const msgs = s.messages
      let idx = -1
      for (let i = msgs.length - 1; i >= 0; i--) {
        if (msgs[i] && msgs[i].role === 'assistant') { idx = i; break }
      }
      const steerMsg = { id: newMsgId('u'), role: 'user', text, steered: true }
      if (idx >= 0) msgs.splice(idx, 0, steerMsg)
      else msgs.push(steerMsg)
      updateSession(s.id, { messages: s.messages })
      if (currentSession.value && currentSession.value.id === s.id && inputText.value.trim() === text) {
        inputText.value = ''
        clearActiveDraft()
      }
      showToast('已插话，将在当前工具回合结束后注入')
      return true
    } catch (e) {
      showToast('插话失败：' + String((e && e.message) || e))
      return false
    }
  }

  async function openForkPicker() {
    const s = currentSession.value
    if (!s || s.mode !== 'workbench' || !s.piSessionId || runStates.has(s.id)) {
      return showToast('请在会话空闲时操作')
    }
    showForkPicker.value = true
    forkLoading.value = true
    forkMessages.value = []
    try {
      const r = await window.piBridge.workbenchCommand(projectCwd(), flagsForSession(s), 'get_fork_messages', {})
      forkMessages.value = Array.isArray(r && r.messages) ? r.messages : []
    } catch (e) {
      showForkPicker.value = false
      showToast('读取分叉点失败：' + String((e && e.message) || e))
    } finally {
      forkLoading.value = false
    }
  }

  async function applyBranchResult(label, sourceMsg, targetSession, targetCwd) {
    const s = targetSession || currentSession.value
    if (!s) throw new Error('当前会话不存在')
    const oldPiId = s.piSessionId
    const cwd = targetCwd !== undefined ? targetCwd : projectCwd()
    const state = await window.piBridge.workbenchCommand(cwd, flagsForSession(s), 'get_state', {})
    const newId = state && state.sessionId ? String(state.sessionId) : ''
    if (!newId) throw new Error('未能获取新会话 ID')
    const next = createSession(s.projectKey || (activeProject.value && activeProject.value.key) || '', { ...(s.config || {}), cwd }, { mode: 'workbench' })
    let messages = (s.messages || []).map(m => ({ ...m }))
    let truncated = false
    if (label === '分叉' && sourceMsg) {
      let idx = -1
      const forkList = forkMessages.value || []
      const fi = sourceMsg.entryId ? forkList.findIndex(x => x.entryId === sourceMsg.entryId) : -1
      if (fi >= 0) {
        const userIndexes = []
        messages.forEach((m, i) => { if (m.role === 'user') userIndexes.push(i) })
        if (userIndexes.length) idx = userIndexes[Math.min(fi, userIndexes.length - 1)]
      }
      const target = String(sourceMsg.text || '').trim()
      if (idx < 0 && target) {
        for (let i = messages.length - 1; i >= 0; i--) {
          const m = messages[i]
          if (m.role !== 'user') continue
          const local = String(m.text || '').trim()
          if (local && (local === target || target.includes(local))) { idx = i; break }
        }
      }
      if (idx >= 0) { messages = messages.slice(0, idx + 1); truncated = true }
      else showToast('未能精确定位分叉点，已保留完整记录')
    }
    const overrides = { ...(s.overrides || {}) }
    next.messages = messages
    next.overrides = overrides
    const taken = new Set(listSessions({ mode: 'workbench' }).map(x => String(x.title || '')))
    next.title = branchTitle(s.title || '工作台会话', taken)
    updateSession(next.id, {
      piSessionId: newId, messages, overrides, title: next.title,
      config: { ...(s.config || {}), cwd },
    })
    currentSession.value = next
    sessions.value = mode.value === 'workbench'
      ? listSessions({ mode: 'workbench' })
      : sessions.value
    resetPaging()
    showForkPicker.value = false
    if (oldPiId && window.piBridge && window.piBridge.stopSessionRpc) {
      try { window.piBridge.stopSessionRpc(oldPiId) } catch (_) {}
    }
    showToast('已创建' + label + '会话' + (truncated ? '（已截断到分叉点）' : ''))
    refreshContextStats()
  }

  async function doFork(msg) {
    const s = currentSession.value
    if (!s || forking.value) return
    const cwd = projectCwd()
    forking.value = true
    try {
      await window.piBridge.workbenchCommand(cwd, flagsForSession(s), 'fork', { entryId: msg && msg.entryId })
      await applyBranchResult('分叉', msg, s, cwd)
    } catch (e) {
      showToast('分叉失败：' + String((e && e.message) || e))
    } finally {
      forking.value = false
    }
  }

  async function cloneCurrent() {
    const s = currentSession.value
    if (!s || s.mode !== 'workbench' || !s.piSessionId || runStates.has(s.id)) {
      return showToast('请在会话空闲时操作')
    }
    if (cloning.value) return
    const cwd = projectCwd()
    cloning.value = true
    try {
      await window.piBridge.workbenchCommand(cwd, flagsForSession(s), 'clone', {})
      await applyBranchResult('副本', null, s, cwd)
    } catch (e) {
      showToast('复制会话失败：' + String((e && e.message) || e))
    } finally {
      cloning.value = false
    }
  }

  const approvalCurrent = computed(() => {
    const sid = currentSession.value && currentSession.value.id
    return sid ? (pendingApprovals.value.find(a => a.sessionId === sid) || null) : null
  })

  function onExtensionUi(rec, sessionId) {
    if (!rec) return
    if (rec.method === 'notify') {
      if (rec.message) showToast(String(rec.message).slice(0, 200))
      return
    }
    if (rec.method === 'setWidget') {
      const state = sessionId ? runStates.get(sessionId) : null
      if (!state) return
      if (!state.widgets) state.widgets = {}
      const key = String(rec.widgetKey || 'default')
      if (Array.isArray(rec.widgetLines) && rec.widgetLines.length) {
        state.widgets[key] = rec.widgetLines.slice(0, 40).map(x => String(x))
      } else {
        delete state.widgets[key]
      }
      return
    }
    if (rec.method !== 'select' && rec.method !== 'confirm') return
    const state = sessionId ? runStates.get(sessionId) : null
    const parsedTitle = parseApprovalTitle(rec.title || rec.message || '')
    const item = {
      id: rec.id,
      method: rec.method,
      title: parsedTitle.title || rec.title || rec.message || 'Pi 请求执行高风险操作',
      tool: parsedTitle.tool,
      options: rec.method === 'confirm'
        ? ['允许', '拒绝']
        : (Array.isArray(rec.options) && rec.options.length
          ? rec.options
          : ['允许本次', '本会话允许同类', '本会话完全放行', '拒绝']),
      sessionId: sessionId || '',
      cwd: (state && state.cwd) || projectCwd(),
      sessionTitle: (state && state.session && state.session.title) || '',
      createdAt: Date.now(),
      expiresAt: Date.now() + 5 * 60 * 1000,
    }
    pendingApprovals.value.push(item)
    if (state) state.phase = 'awaiting_approval'
    // 后台隐藏且等待超过 3s 才提醒；同一会话 30s 内不重复打扰
    setTimeout(() => { notifyPendingApprovals() }, 3000)
  }

  // 插件隐藏到后台（onPluginOut(false) / document.hidden）时补发审批提醒
  function notifyPendingApprovals() {
    try {
      if (!notifyEnabled.value) return
      const hidden = (isPluginHidden && isPluginHidden()) ||
        (typeof document !== 'undefined' && document.hidden)
      if (!hidden) return
      const now = Date.now()
      for (const item of pendingApprovals.value.slice()) {
        if (!item || now - (Number(item.createdAt) || 0) < 3000) continue
        if (!pendingApprovals.value.some(a => a.id === item.id)) continue
        const sid = item.sessionId || '__global'
        const last = lastApprovalNotifyAt.get(sid) || 0
        if (now - last < 30000) continue
        lastApprovalNotifyAt.set(sid, now)
        if (window.utools && window.utools.showNotification) {
          window.utools.showNotification('PiDeck 等待审批：' + String(item.title).slice(0, 60))
        }
      }
    } catch (_) {}
  }

  function resolveApproval(choice, target) {
    const item = target || pendingApprovals.value[0]
    if (!item) return
    pendingApprovals.value = pendingApprovals.value.filter(a => a.id !== item.id)
    const payload = item.method === 'confirm'
      ? { confirmed: choice === '允许' || choice === 'allow' }
      : { value: choice }
    let ok = false
    try {
      ok = window.piBridge.respondExtensionUi(item.id, payload, {
        sessionId: item.sessionId,
        cwd: item.cwd || projectCwd(),
        tool: item.tool || '',
        title: item.title,
        decision: choice,
      })
    } catch (_) {}
    if (!ok) showToast('审批应答失败，Pi 可能已结束等待')
    const state = item.sessionId ? runStates.get(item.sessionId) : null
    if (state && state.phase === 'awaiting_approval') state.phase = 'generating'
  }

  const riskSummaryText = computed(() => activeRiskSummary(toolForSession(currentSession.value)))

  function resetSessionRisk() {
    sessionRiskConfirmed.value = false
    pendingRiskConfirm.value = false
    pendingRegenerate = false
    historyFallbackNotified = false
  }

  function cancelRiskSend() {
    pendingRiskConfirm.value = false
    pendingRegenerate = false
  }

  function dispatchRun(session, g, { prompt, promptPreview, sendFiles, hadHistory }, opts) {
    if (runStates.has(session.id)) return false
    const dispatchMode = approvalModeForSession(session)
    if ((dispatchMode === 'auto-edit' || dispatchMode === 'yolo') && !approvalGranted(dispatchMode)) {
      promptApprovalMode(dispatchMode)
      return false
    }
    const assistant = session.messages[session.messages.length - 1]
    const state = newRunState(session, assistant)
    state.cwd = projectCwd()
    // 运行期固定的进程参数：中途改审批/工具预设只影响下一次 spawn，插话/中止仍用当前进程
    state.flags = {
      tool: toolForSession(session),
      sessionId: session.piSessionId || '',
      approvalMode: approvalModeForSession(session),
    }
    runStates.set(session.id, state)
    scrollChat(true)
    composerEl.value && composerEl.value.focusInput()

    try {
      const model = modelForSession(session)
      const thinking = thinkingForSession(session)
      const tool = toolForSession(session)
      const handle = window.piBridge.run(
        {
          prompt, model, thinking, cwd: g.cwd || '', files: sendFiles,
          sessionId: session.piSessionId,
          tool,
          projectKey: session.projectKey || (activeProject.value && activeProject.value.key) || '',
          projectName: projectName(),
          promptPreview,
          hasLocalHistory: hadHistory,
          requireRpc: true,
          approvalMode: approvalModeForSession(session),
        },
        {
          onEvent: rec => {
            if (state.finalized) return
            if (rec.type === 'extension_ui_request') { onExtensionUi(rec, session.id); return }
            if (rec.type === 'compaction_start') { state.phase = 'compacting'; return }
            if (rec.type === 'compaction_end') { state.phase = 'generating'; return }
            if ((rec.type === 'agent_start' || rec.type === 'turn_start') && state.phase === 'spawning') {
              state.phase = 'connecting'
            }
          },
          onText: delta => {
            if (state.finalized || !state.assistant) return
            state.phase = 'generating'
            state.pendingText += delta
            scheduleRunFlush(state)
          },
          onThinking: delta => {
            if (state.finalized || !state.assistant) return
            if (state.phase !== 'generating') state.phase = 'generating'
            state.pendingThinking += delta
            scheduleRunFlush(state)
          },
          onTool: (phase, name, payload, id, extra) => {
            if (state.finalized || !state.assistant) return
            flushRunDeltas(state)
            if (phase === 'start') {
              state.assistant.tools.push({ id: id || ('t' + Date.now() + Math.random()), name, args: payload, startedAt: Date.now() })
            } else {
              const t = id
                ? state.assistant.tools.find(x => x.id === id && x.result === undefined)
                : [...state.assistant.tools].reverse().find(x => x.name === name && x.result === undefined)
              if (t) {
                t.result = truncateToolResult(payload)
                if (extra && extra.isError) t.isError = true
                if (extra && extra.durationMs) t.durationMs = extra.durationMs
              }
            }
          },
          onUsage: usage => {
            if (state.finalized) return
            session.usage = usage
            if (state.assistant) state.assistant.usage = usage
          },
          onQueue: info => {
            if (info && info.position) { state.phase = 'queued'; state.queuePos = info.position }
          },
          onStart: h => {
            if (h) state.handle = h
            if (state.phase === 'queued') state.phase = 'spawning'
            if (h && h.gitSnapshot) state.gitSnapshot = h.gitSnapshot
          },
          onDone: payload => finalizeRun(session.id, !!(payload && payload.aborted), ''),
          onError: msg => finalizeRun(session.id, state.cancelled, state.cancelled ? '' : msg),
        },
      )
      state.handle = handle
      if (handle && handle.gitSnapshot) state.gitSnapshot = handle.gitSnapshot
      if (handle && handle.queued) {
        state.phase = 'queued'
        state.queuePos = handle.position || state.queuePos
      }
      if (handle && handle.mode === 'json' && hadHistory && !historyFallbackNotified) {
        historyFallbackNotified = true
        showToast(handle.sessionResumed === false
          ? '该历史会话尚无 Pi 落盘记录，本条作为新对话开始'
          : '历史会话已切换为逐次启动续接上下文')
      }
      return true
    } catch (e) {
      if (opts && opts.rollbackOnSyncError) {
        runStates.delete(session.id)
        errorMsg.value = String(e.message || e)
        return false
      }
      finalizeRun(session.id, false, String(e.message || e))
      return false
    }
  }

  async function sendWorkbench(legacyReadOnly) {
    if (legacyReadOnly.value) {
      showToast('该历史会话仅可查看，请点击「新上下文继续」后再发送')
      return
    }
    // 会话里保存的 auto-edit / yolo 在插件重启后失效，发送前用同一确认弹层重新授权
    const runMode = approvalModeForSession(currentSession.value)
    if ((runMode === 'auto-edit' || runMode === 'yolo') && !approvalGranted(runMode)) {
      promptApprovalMode(runMode)
      return
    }
    if (currentSession.value && runStates.has(currentSession.value.id)) {
      if (inputText.value.trim()) return sendSteer()
      return
    }
    if (sending) return
    sending = true
    try {
      await waitPendingImageReads()
      if (currentSession.value && runStates.has(currentSession.value.id)) return
      if (!inputText.value.trim() && !images.value.length && !attachedFiles.value.length) return
      if (!window.piBridge || !window.piBridge.run) {
        errorMsg.value = 'preload 桥未加载，需在 uTools 中运行'
        return
      }
      const targetCwd = projectCwd()
      if (targetCwd && window.piBridge.isWorkspaceApproved && !window.piBridge.isWorkspaceApproved(targetCwd)) {
        errorMsg.value = `工作目录「${targetCwd}」尚未在本机授权，请点击顶部目录或设置中的「选择」重新授权`
        showToast('工作目录尚未在本机授权，请重新选择')
        return
      }
      const cur = currentSession.value
      const curCwd = cur && (cur.cwd || (cur.config && cur.config.cwd))
      if (!cur || cur.mode !== 'workbench' || (curCwd && normPath(curCwd) !== normPath(targetCwd))) {
        const { config: newConfig, overrides } = resolveNewSessionConfig(targetCwd)
        currentSession.value = createSession((activeProject.value && activeProject.value.key) || '', newConfig, { mode: 'workbench', overrides })
        sessions.value = listSessions({ mode: 'workbench' })
        resetPaging()
        resetSessionRisk()
      }
      if (isRiskyTool(toolForSession(currentSession.value)) && !sessionRiskConfirmed.value) {
        pendingRegenerate = false
        pendingRiskConfirm.value = true
        return
      }
      pendingRiskConfirm.value = false
      const userText = inputText.value.trim()
      const outImages = [...images.value]
      const outFiles = [...attachedFiles.value]
      const g = snapshotConfig()

      const sendFiles = [...outFiles]
      const imagePaths = []
      for (const img of outImages) {
        try { const p = window.piBridge.saveImage(img.dataUrl); imagePaths.push(p); sendFiles.push(p) }
        catch (e) {
          if (imagePaths.length && window.piBridge && window.piBridge.deleteImages) {
            try { window.piBridge.deleteImages(imagePaths) } catch (_) {}
          }
          errorMsg.value = String(e.message || e)
          return
        }
      }

      const session = currentSession.value
      if (runStates.has(session.id)) return
      const hadHistory = session.messages.length > 0

      const prompt = buildPromptText(g, userText)
      const fileNames = outFiles.map(f => String(f).split(/[\\/]/).pop()).filter(Boolean)
      const imageRefs = outImages.length ? { imageCount: outImages.length, imagePaths } : {}
      const fileRefs = fileNames.length ? { fileNames, filePaths: outFiles } : {}
      const fallbackUserText = outImages.length ? '(图片)' : '(附件)'
      session.messages.push({ id: newMsgId('u'), role: 'user', text: userText || fallbackUserText, ...imageRefs, ...fileRefs })
      if (session.title === '新对话') session.title = titleFromText(userText || fallbackUserText)
      session.messages.push({ id: newMsgId('a'), role: 'assistant', text: '', thinking: '', tools: [], error: '', aborted: false })
      updateSession(session.id, { config: { ...g }, messages: session.messages, title: session.title })

      inputText.value = ''
      clearAttachments()
      errorMsg.value = ''
      composerEl.value && composerEl.value.closeMenus()
      clearActiveDraft()

      await prewarmActive(session.piSessionId).catch(() => {})

      dispatchRun(session, g, {
        prompt,
        promptPreview: userText.slice(0, 80),
        sendFiles,
        hadHistory,
      })
    } finally {
      sending = false
    }
  }

  async function regenerateWorkbench(legacyReadOnly) {
    const session = currentSession.value
    if (!session) return
    if (legacyReadOnly && legacyReadOnly.value) {
      showToast('该历史会话为旧版同步副本（只读），请点「继续新会话」或新建对话')
      return
    }
    if (runStates.has(session.id) || sending) return
    if (!window.piBridge || !window.piBridge.run) return
    const targetCwd = projectCwd()
    if (targetCwd && window.piBridge.isWorkspaceApproved && !window.piBridge.isWorkspaceApproved(targetCwd)) {
      errorMsg.value = `工作目录「${targetCwd}」尚未在本机授权，请点击顶部目录或设置中的「选择」重新授权`
      showToast('工作目录尚未在本机授权，请重新选择')
      return
    }
    const msgs = session.messages || []
    let userIdx = -1
    for (let i = msgs.length - 1; i >= 0; i--) {
      if (msgs[i] && msgs[i].role === 'user') { userIdx = i; break }
    }
    if (userIdx < 0) return
    if (isRiskyTool(toolForSession(session)) && !sessionRiskConfirmed.value) {
      pendingRegenerate = true
      pendingRiskConfirm.value = true
      return
    }
    const userMsg = msgs[userIdx]
    const rawUserText = (userMsg.text === '(图片)' || userMsg.text === '(附件)') ? '' : (userMsg.text || '')
    const sendFiles = [...new Set([
      ...(Array.isArray(userMsg.filePaths) ? userMsg.filePaths : []),
      ...(Array.isArray(userMsg.imagePaths) ? userMsg.imagePaths : []),
    ].filter(Boolean))]
    const g = snapshotConfig()

    sending = true
    try {
      const prevTail = session.messages.slice(userIdx + 1)
      session.messages.splice(userIdx + 1)
      session.messages.push({ id: newMsgId('a'), role: 'assistant', text: '', thinking: '', tools: [], error: '', aborted: false })

      await prewarmActive(session.piSessionId).catch(() => {})
      if (runStates.has(session.id)) {
        session.messages.splice(userIdx + 1, session.messages.length - (userIdx + 1), ...prevTail)
        return
      }

      const started = dispatchRun(session, g, {
        prompt: buildPromptText(g, rawUserText),
        promptPreview: rawUserText.slice(0, 80),
        sendFiles,
        hadHistory: userIdx > 0,
      }, { rollbackOnSyncError: true })
      if (!started) {
        session.messages.splice(userIdx + 1, session.messages.length - (userIdx + 1), ...prevTail)
        showToast('重新生成失败，已保留原回答')
        return
      }
      updateSession(session.id, { config: { ...g }, messages: session.messages })
    } finally {
      sending = false
    }
  }

  function cancel() {
    const sid = currentSession.value && currentSession.value.id
    const state = sid ? runStates.get(sid) : null
    if (!state) { showToast('没有正在进行的回答'); return }
    state.cancelled = true
    if (state.handle && state.handle.cancel) { try { state.handle.cancel() } catch (_) {} }
    if (mode.value === 'quick' && activeQuickGroup.value && activeQuickGroup.value.kind === 'image') {
      if (window.piBridge && window.piBridge.quickCancelImage) {
        try { window.piBridge.quickCancelImage(state.imageRequestId || '') } catch (_) {}
      }
      showToast('已取消生成')
      return
    }
    if (!state.handle || state.handle.mode === 'queued') finalizeRun(sid, true, '')
    showToast('已停止')
  }

  function cancelAllRuns() {
    const imageIds = []
    for (const [sid, state] of runStates) {
      state.cancelled = true
      if (state.imageRequestId) imageIds.push(state.imageRequestId)
      if (state.handle && state.handle.cancel) { try { state.handle.cancel() } catch (_) {} }
      if (!state.handle || state.handle.mode === 'queued') finalizeRun(sid, true, '')
    }
    try {
      if (window.piBridge && window.piBridge.stopAllRuns) window.piBridge.stopAllRuns()
      if (window.piBridge && window.piBridge.quickCancelImage) {
        for (const id of imageIds) { try { window.piBridge.quickCancelImage(id) } catch (_) {} }
      }
    } catch (_) {}
  }

  function applySessionOverride(patch) {
    const s = currentSession.value
    if (!s || s.mode !== 'workbench') return
    const next = { ...(s.overrides || {}) }
    for (const [k, v] of Object.entries(patch || {})) {
      if (v === null || v === '' || v === undefined) delete next[k]
      else next[k] = String(v)
    }
    s.overrides = next
    updateSession(s.id, { overrides: next })
    saveLastChoice(patch)
    if (runStates.has(s.id)) {
      // 会话运行中不立即杀进程：记录待重启，收口后再 stopSessionRpc
      pendingSessionRestart.add(s.id)
      showToast('新参数将在当前回答结束后生效')
      return
    }
    try {
      if (window.piBridge && window.piBridge.stopSessionRpc) window.piBridge.stopSessionRpc(s.piSessionId)
    } catch (_) {}
    // 切参数必须用同一 session-id 立即重建 RPC，避免下一次发送才启动、也避免旧进程残留临时授权
    if (s.piSessionId && window.piBridge && window.piBridge.prewarmRpc) {
      Promise.resolve()
        .then(() => (window.piBridge.stopSessionRpc ? window.piBridge.stopSessionRpc(s.piSessionId) : null))
        .catch(() => {})
        .then(() => prewarmActive(s.piSessionId))
        .catch(() => {})
    }
    if (patch && patch.approvalMode === 'yolo') showToast('已切换为「完全自主（免审批）」；工具执行仍写入本机审计')
    else if (patch && patch.approvalMode === 'auto-edit') showToast('已切换为「自动放行编辑」：edit/write 免审批，Shell/MCP 仍需确认')
    else if (patch && Object.prototype.hasOwnProperty.call(patch, 'approvalMode')) showToast('已恢复「标准审批」')
    else showToast('会话参数已更新，临时授权已重置，请重新审批')
  }

  function approvalGranted(mode) {
    try {
      return !!(window.piBridge && window.piBridge.isApprovalModeGranted && window.piBridge.isApprovalModeGranted(mode))
    } catch (_) { return true }
  }
  function promptApprovalMode(mode) {
    sessionConfirm.value = {
      title: mode === 'yolo' ? '确认开启「完全自主（免审批）」？' : '确认开启「自动放行编辑」？',
      message: mode === 'yolo'
        ? '本会话所有工具将直接执行、不再弹出审批；每次工具调用与文件改动仍完整写入本机审计。可随时切回标准审批。'
        : '本会话 edit / write 将自动放行，Shell、MCP 与其它扩展工具仍需逐次审批；所有执行仍写入本机审计。可随时切回标准审批。',
      detail: ['范围：当前会话', '插件重启后需重新确认一次'],
      confirmText: '确认开启',
      patch: { approvalMode: mode },
    }
  }

  function onSessionOverride(patch) {
    const s = currentSession.value
    if (!s || s.mode !== 'workbench') return
    const mode = patch && patch.approvalMode
    if ((mode === 'auto-edit' || mode === 'yolo') && !approvalGranted(mode)) {
      promptApprovalMode(mode)
      return
    }
    if (patch && patch.mcp === 'all') {
      sessionConfirm.value = {
        title: '确认启用全部 MCP 工具？',
        message: '本会话将加载所有已配置的 MCP 服务器工具，可能执行本地命令或访问网络。',
        detail: [`会话：${s.title || '未命名'}`, '范围：当前会话'],
        patch,
      }
      return
    }
    applySessionOverride(patch)
  }

  function requestInstallPi() {
    sessionConfirm.value = {
      title: '确认安装 pi CLI？',
      message: `将在新终端中执行：${PI_INSTALL_CMD}。该命令会从 npm 下载并全局安装第三方包（可能触发其安装脚本），PiDeck 随后会调用该包的 cli.js。`,
      detail: ['来源：npm registry 上的 @earendil-works/pi-coding-agent', '前置条件：本机已安装 Node.js ≥ 22.19'],
      confirmText: '确认安装',
      installPi: true,
    }
  }

  function confirmSessionOverride() {
    const c = sessionConfirm.value
    // 高风险审批策略只能由真实点击确认：Node 侧会校验用户手势后才发放本次进程的放行票据
    const mode = c && c.patch && c.patch.approvalMode
    if (mode === 'auto-edit' || mode === 'yolo') {
      let granted = false
      try { granted = !!(window.piBridge && window.piBridge.grantApprovalMode && window.piBridge.grantApprovalMode(mode)) } catch (_) {}
      sessionConfirm.value = null
      if (!granted) { showToast('未获得系统确认，审批策略保持原状'); return }
    } else {
      sessionConfirm.value = null
    }
    if (c && c.installPi) { installPi(); return }
    if (c && c.patch) applySessionOverride(c.patch)
  }

  function onConfigSaved() {
    if (runStates.size > 0) {
      pendingConfigRestart = true
      showToast('新配置将在当前回答结束后生效')
      return
    }
    restartEngineForConfig()
  }

  function wasPendingRegenerate() {
    const v = pendingRegenerate
    pendingRegenerate = false
    return v
  }

  return {
    contextInfo, compacting, showForkPicker, forkMessages, forkLoading, forking, cloning,
    sessionRiskConfirmed, pendingRiskConfirm, sessionConfirm, pendingApprovals, approvalCurrent,
    currentQueuePosition, currentWidgets, piCapabilities, currentChangeMsg, currentSubagents,
    riskSummaryText, newRunState, scheduleRunFlush, finalizeRun, notifyBackground,
    flagsForSession, toolForSession, approvalModeForSession, cancelSubagent, refreshContextStats, compactSession,
    openForkPicker, doFork, cloneCurrent, resolveApproval, notifyPendingApprovals,
    resetSessionRisk, cancelRiskSend, wasPendingRegenerate,
    sendWorkbench, regenerateWorkbench, cancel, cancelAllRuns,
    onSessionOverride, requestInstallPi, confirmSessionOverride, onConfigSaved,
  }
}

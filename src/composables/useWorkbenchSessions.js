// 工作台项目/会话聚合：按已授权 cwd 聚合项目，合并本地会话与 pi 原生 .jsonl 会话
import { ref, computed } from 'vue'
import { makeTool } from '../workbench-presets.js'
import { DEFAULT_PROJECT_KEY, normCwd, projectKeyOf, projectNameOf } from '../project-key.js'

function bridge() {
  return (typeof window !== 'undefined' && window.piBridge) ? window.piBridge : null
}
function norm(p) {
  return normCwd(p)
}

// 与 shared/workbench-store.cjs 的上限保持一致：超限时丢弃已归档/最久未读的会话标记
const UI_STATE_LIMIT = 512 * 1024
let uiTrimWarnAt = 0
function uiByteSize(obj) {
  try { return new TextEncoder().encode(JSON.stringify(obj)).length } catch (_) { return 0 }
}
function pruneUiState(state) {
  let bytes = uiByteSize(state)
  if (bytes <= UI_STATE_LIMIT) return 0
  const sessions = state.sessions || {}
  const score = m => (m && m.archived ? -1e15 : 0) + (Number(m && m.lastReadAt) || 0) + (Number(m && m.archivedAt) || 0) / 1e6
  const ids = Object.keys(sessions).sort((a, b) => score(sessions[a]) - score(sessions[b]))
  let removed = 0
  for (const id of ids) {
    if (bytes <= UI_STATE_LIMIT) break
    bytes -= uiByteSize({ [id]: sessions[id] })
    delete sessions[id]
    removed++
  }
  return removed
}

export function useWorkbenchSessions({
  defaultCwd, allSessions, currentSession,
  showToast, refreshSessionsKeep, adoptSession, setActiveProject,
}) {
  const uiState = ref({ version: 1, projects: {}, sessions: {}, updatedAt: 0 })
  const approved = ref([])
  const nativeSessions = ref([])
  const loaded = ref(false)
  // Worktree 路径 -> 主仓库根目录（同仓多 Worktree 合并为一个项目组）
  const repoRoots = ref({})

  function canonicalCwd(cwd) {
    return repoRoots.value[norm(cwd)] || cwd
  }

  function sessionCwd(session) {
    if (!session) return ''
    return session.cwd || (session.config && session.config.cwd) || ''
  }

  function projectCwdOf(session) {
    if (!session) return defaultCwd.value || ''
    return sessionCwd(session) || defaultCwd.value || ''
  }

  async function loadUiState() {
    const b = bridge()
    if (b && b.wbUiStateGet) {
      try {
        const r = b.wbUiStateGet()
        if (r && typeof r === 'object') uiState.value = { version: 1, projects: {}, sessions: {}, ...r }
      } catch (_) {}
    }
  }

  async function loadApproved() {
    const b = bridge()
    if (b && b.listApprovedWorkspaces) {
      try { approved.value = b.listApprovedWorkspaces() || [] } catch (_) { approved.value = [] }
    }
  }

  function knownCwds() {
    const out = new Map()
    const add = p => {
      const raw = String(p || '').trim()
      const k = norm(raw)
      if (!out.has(k)) out.set(k, raw)
    }
    add(defaultCwd.value || '')
    for (const a of approved.value) add(a)
    for (const s of allSessions.value) add(projectCwdOf(s))
    for (const k of Object.keys(uiState.value.projects || {})) add(k)
    return [...out.values()]
  }

  function projectMeta(cwd) {
    const raw = String(cwd || '')
    const map = uiState.value.projects || {}
    return map[projectKeyOf(raw)] || map[raw] || {}
  }

  const projects = computed(() => {
    const byKey = new Map()
    const put = cwd => {
      const key = norm(cwd)
      const raw = String(cwd || '')
      const meta = projectMeta(raw)
      if (!byKey.has(key)) {
        byKey.set(key, {
          key: key || DEFAULT_PROJECT_KEY,
          cwd: raw,
          name: meta.alias || projectNameOf(raw),
          pinned: !!meta.pinned,
          collapsed: !!meta.collapsed,
          showArchived: !!meta.showArchived,
          order: Number(meta.order) || 0,
          sessions: [],
        })
      }
      return byKey.get(key)
    }
    put(canonicalCwd(defaultCwd.value || ''))
    for (const a of approved.value) put(canonicalCwd(a))
    for (const key of Object.keys(uiState.value.projects || {})) put(canonicalCwd(key === DEFAULT_PROJECT_KEY ? '' : key))
    for (const s of allSessions.value) {
      const cwd = projectCwdOf(s)
      const cc = canonicalCwd(cwd)
      const p = put(cc)
      p.sessions.push({ ...s, projectKey: p.key, projectCwd: cwd })
    }
    // 已落到本地会话文件的 pi 会话不得再以原生 .jsonl 形态重复出现；
    // allSessions 会随时刷新，这里实时比对，避免 init 时快照过期导致双份展示。
    const localPi = new Set(allSessions.value.map(s => s.piSessionId).filter(Boolean))
    for (const s of nativeSessions.value) {
      if (s.duplicateOf || (s.piSessionId && localPi.has(s.piSessionId))) continue
      const p = put(canonicalCwd(s.cwd))
      p.sessions.push({ ...s, projectKey: p.key, projectCwd: s.cwd })
    }
    for (const p of byKey.values()) {
      const st = uiState.value.sessions || {}
      for (const s of p.sessions) {
        const meta = st[s.id] || {}
        if (meta.alias && s.native) s.title = String(meta.alias)
        s.archived = !!meta.archived
        s.archivedAt = Number(meta.archivedAt) || 0
      }
      p.sessions.sort((a, b) => {
        const aa = a.archived ? 1 : 0
        const ab = b.archived ? 1 : 0
        if (aa !== ab) return aa - ab
        const pa = st[a.id] && st[a.id].pinned ? 1 : 0
        const pb = st[b.id] && st[b.id].pinned ? 1 : 0
        if (pa !== pb) return pb - pa
        return (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0)
      })
    }
    return [...byKey.values()].sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
      if (a.order !== b.order) return a.order - b.order
      return a.name.localeCompare(b.name)
    })
  })

  async function loadNative() {
    const b = bridge()
    if (!b || !b.wbListNativeSessions) { nativeSessions.value = []; return }
    const cwds = knownCwds()
    try {
      const list = b.wbListNativeSessions(cwds) || []
      const localPi = new Set(allSessions.value.map(s => s.piSessionId).filter(Boolean))
      nativeSessions.value = list.map(s => ({ ...s, duplicateOf: localPi.has(s.piSessionId) }))
    } catch (_) { nativeSessions.value = [] }
  }

  async function init() {
    if (loaded.value) return
    loaded.value = true
    await Promise.all([loadUiState(), loadApproved()])
    await loadNative()
  }

  async function refreshNative() {
    await loadApproved()
    await loadNative()
  }

  function updateUi(patch) {
    const b = bridge()
    const prevCount = Object.keys((uiState.value && uiState.value.sessions) || {}).length
    if (b && b.wbUiStateUpdate) {
      try {
        const ok = b.wbUiStateUpdate(patch)
        // 以落盘结果为准回读，避免前端裁剪算法与 Node 侧不一致导致标记“跳变”
        if (ok !== false && b.wbUiStateGet) {
          const cur = b.wbUiStateGet()
          if (cur && typeof cur === 'object') {
            uiState.value = { version: 1, projects: {}, sessions: {}, ...cur }
            const nextCount = Object.keys(cur.sessions || {}).length
            if (nextCount < prevCount && Date.now() - uiTrimWarnAt > 60000) {
              uiTrimWarnAt = Date.now()
              showToast && showToast('界面状态数据超出上限，已清理最早的会话标记')
            }
            return
          }
        }
      } catch (_) {}
    }
    // 桥不可用（浏览器预览）或写盘失败：仅维护内存副本
    const next = {
      ...uiState.value,
      projects: { ...(uiState.value.projects || {}) },
      sessions: { ...(uiState.value.sessions || {}) },
    }
    for (const [k, v] of Object.entries((patch && patch.projects) || {})) {
      next.projects[k] = { ...(next.projects[k] || {}), ...v }
    }
    for (const [k, v] of Object.entries((patch && patch.sessions) || {})) {
      next.sessions[k] = { ...(next.sessions[k] || {}), ...v }
    }
    const trimmed = pruneUiState(next)
    uiState.value = next
    if (trimmed && Date.now() - uiTrimWarnAt > 60000) {
      uiTrimWarnAt = Date.now()
      showToast && showToast('界面状态数据超出上限，已清理最早的会话标记')
    }
  }

  function toggleProjectPin(p) {
    updateUi({ projects: { [projectKeyOf(p.cwd)]: { pinned: !p.pinned } } })
  }
  function toggleProjectCollapsed(p) {
    updateUi({ projects: { [projectKeyOf(p.cwd)]: { collapsed: !p.collapsed } } })
  }
  function setProjectAlias(p, alias) {
    const v = String(alias || '').trim().slice(0, 60)
    updateUi({ projects: { [projectKeyOf(p.cwd)]: { alias: v } } })
  }
  function sessionArchived(s) {
    return !!((uiState.value.sessions || {})[s.id] || {}).archived
  }
  function toggleSessionArchived(s) {
    if (!s) return
    const archived = !sessionArchived(s)
    updateUi({ sessions: { [s.id]: { archived, archivedAt: archived ? Date.now() : 0 } } })
  }
  function toggleProjectShowArchived(p) {
    if (!p) return
    updateUi({ projects: { [projectKeyOf(p.cwd)]: { showArchived: !p.showArchived } } })
  }
  function moveProject(p, delta) {
    const list = (projects.value || []).slice()
    const i = list.findIndex(x => x.key === p.key)
    const j = i + (Number(delta) || 0)
    if (i < 0 || j < 0 || j >= list.length) return false
    const next = list.slice()
    const [item] = next.splice(i, 1)
    next.splice(j, 0, item)
    const patch = {}
    next.forEach((x, idx) => { patch[projectKeyOf(x.cwd)] = { order: idx } })
    updateUi({ projects: patch })
    return true
  }
  function markSessionRead(id) {
    updateUi({ sessions: { [id]: { lastReadAt: Date.now() } } })
  }
  function sessionUnread(s) {
    const st = (uiState.value.sessions || {})[s.id] || {}
    return Number(st.unreadAt) > Number(st.lastReadAt)
  }

  async function openNativeSession(s) {
    const b = bridge()
    if (!b || !b.wbNativeGet) return null
    try {
      const r = b.wbNativeGet(s.id, knownCwds())
      if (!r || !r.ok) { showToast && showToast((r && r.error) || '无法读取该会话'); return null }
      const session = r.session
      const cwd = sessionCwd(session)
      // 原生 .jsonl 的 config 只含 model/thinking，补上 cwd 与 projectKey 供项目归属和分叉使用
      session.config = { ...(session.config || {}), cwd }
      session.projectKey = projectKeyOf(cwd)
      // 先切当前项目再 adopt，避免 refreshContextStats / prewarm 读到旧工作区
      setActiveProject && setActiveProject({ key: session.projectKey, cwd, name: projectNameOf(cwd) })
      adoptSession && adoptSession(session)
      return session
    } catch (e) {
      showToast && showToast('读取失败：' + String((e && e.message) || e))
      return null
    }
  }

  async function renameSession(session, name, opts) {
    const title = String(name || '').trim().slice(0, 60)
    if (!title) return false
    const b = bridge()
    const piId = session && session.piSessionId
    // 会话运行中不新拉起 RPC 进程（会与运行态进程抢同一 session-id），只更新本地展示
    const remote = !(opts && opts.remote === false)
    if (remote && b && piId && b.workbenchCommand) {
      const cwd = projectCwdOf(session)
      try {
        // 改名只需临时 read 权限进程；命令结束后立即回收，避免与真实预设进程并存同一 session-id
        const flags = { tool: makeTool('read'), sessionId: piId }
        await b.prewarmRpc(cwd, flags)
        await b.workbenchCommand(cwd, flags, 'set_session_name', { name: title })
      } catch (_) { /* 外部 CLI 会话可能无 RPC，仍更新本地展示 */ }
      finally {
        if (b.stopSessionRpc) { try { b.stopSessionRpc(piId) } catch (_) {} }
      }
    }
    if (session) {
      session.title = title
      if (session.native) {
        // 原生 .jsonl 标题来自首条用户消息，改名需存本机 UI 状态别名，避免刷新后回退
        updateUi({ sessions: { [session.id]: { alias: title } } })
        const hit = nativeSessions.value.find(x => x.id === session.id)
        if (hit) hit.title = title
      }
    }
    if (currentSession.value && currentSession.value.id === (session && session.id)) currentSession.value.title = title
    return true
  }

  async function loadWorktrees(cwd) {
    const b = bridge()
    if (!b || !b.gitWorktreeList) return null
    try {
      const r = await b.gitWorktreeList(cwd)
      if (r && r.ok && r.root) {
        const next = { ...repoRoots.value }
        next[norm(cwd)] = r.root
        for (const w of (r.worktrees || [])) if (w && w.path) next[norm(w.path)] = r.root
        repoRoots.value = next
      }
      return r && r.ok ? r : null
    } catch (_) { return null }
  }

  return {
    uiState, approved, nativeSessions, loaded, projects, repoRoots,
    init, refreshNative, loadNative, loadUiState,
    projectCwdOf, sessionCwd, projectMeta, canonicalCwd,
    updateUi, toggleProjectPin, toggleProjectCollapsed, setProjectAlias,
    markSessionRead, sessionUnread,
    sessionArchived, toggleSessionArchived, toggleProjectShowArchived, moveProject,
    openNativeSession, renameSession, loadWorktrees,
  }
}

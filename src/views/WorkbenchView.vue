<script setup>
// 工作台视图：响应式三栏（项目侧边栏 / 对话流 / 工作区面板），单一会话控制条
import { inject, ref, computed, onMounted, onUnmounted, nextTick, watch } from 'vue'
import EnvBanner from '../components/EnvBanner.vue'
import Icon from '../components/Icon.vue'
import TurnList from '../components/TurnList.vue'
import WorkbenchBar from '../components/WorkbenchBar.vue'
import WorkbenchSidebar from '../components/WorkbenchSidebar.vue'
import WorkbenchComposer from '../components/WorkbenchComposer.vue'
import WorkbenchDrawer from '../components/WorkbenchDrawer.vue'
import ChatMinimap from '../components/ChatMinimap.vue'
import QuotePopover from '../components/QuotePopover.vue'
import { useWorkbenchSessions } from '../composables/useWorkbenchSessions.js'
import { useWorkspaceFiles } from '../composables/useWorkspaceFiles.js'
import { createSession, splitTitleSuffix } from '../sessions.js'
import { buildSessionReference, appendSessionReference, splitSessionReferences } from '../session-ref-parser.js'
import { stripAnsi } from '../tool-format.js'
import { resolveNewSessionConfig } from '../workbench-config.js'
import { projectKeyOf, projectNameOf } from '../project-key.js'

const ctx = inject('pideck')
const state = ctx.state
const actions = ctx.actions

const rootEl = ref(null)
const chatEl = ref(null)
const composerRef = ref(null)
const width = ref(1200)
const sidebarCollapsed = ref(readPref('pideck.wb.sidebarCollapsed', false) === true)
const sidebarOverlay = ref(false)
const drawerWidth = ref(clampDrawer(readPref('pideck.wb.drawerWidth', 460)))
const drawerDockPref = ref(readPref('pideck.wb.drawerDocked', true) !== false)
const editingTitle = ref(false)
const titleDraft = ref('')
const lastRunEndAt = ref(0)
const HISTORY_MAX = 50
const storedHistory = readPref('pideck.wb.history', [])
const inputHistory = ref(Array.isArray(storedHistory) ? storedHistory.filter(x => typeof x === 'string').slice(-HISTORY_MAX) : [])
const historyIndex = ref(-1)
const worktrees = ref({})
const activeTurnIndex = ref(-1)
let ro = null
let resizeTimer = null
let refreshTimer = null
let measureTimer = null
let scrollRaf = 0

function readPref(key, fallback) {
  try { const raw = localStorage.getItem(key); return raw == null ? fallback : JSON.parse(raw) } catch (_) { return fallback }
}
function writePref(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)) } catch (_) {}
}
function clampDrawer(n) {
  const v = Number(n) || 460
  return Math.max(300, Math.min(560, v))
}

const defaultCwdRef = computed({ get: () => state.defaultCwd, set: v => { state.defaultCwd = v } })
const allSessionsRef = computed({ get: () => state.allWorkbenchSessions || [], set: v => { state.allWorkbenchSessions = v } })
const currentSessionRef = computed({ get: () => state.currentSession, set: v => { state.currentSession = v } })

function setActiveProject(p) {
  const cwd = (p && p.cwd) || ''
  state.activeProject = { key: (p && p.key) || projectKeyOf(cwd), cwd, name: (p && p.name) || projectNameOf(cwd) }
}

const sessionsModel = useWorkbenchSessions({
  defaultCwd: defaultCwdRef,
  allSessions: allSessionsRef,
  currentSession: currentSessionRef,
  showToast: actions.showToast,
  refreshSessionsKeep: actions.refreshSessionsKeep,
  adoptSession: actions.adoptSession,
  setActiveProject,
})

const filesModel = useWorkspaceFiles({
  getCwd: () => (state.activeProject && state.activeProject.cwd) || state.defaultCwd || '',
  isRunning: () => state.running,
  showToast: actions.showToast,
})

const narrow = computed(() => width.value < 760)
const drawerDocked = computed(() => width.value >= 1024 && !narrow.value && drawerDockPref.value && state.drawerOpen)
const sidebarVisible = computed(() => (!sidebarCollapsed.value && !narrow.value) || sidebarOverlay.value)

const currentProject = computed(() => {
  const list = sessionsModel.projects.value
  const cur = state.currentSession
  if (cur) {
    const hit = list.find(p => (p.sessions || []).some(s => s.id === cur.id))
    if (hit) return hit
  }
  const key = state.activeProject && state.activeProject.key
  return list.find(p => p.key === key) || list[0] || null
})
const cwdLabel = computed(() => (currentProject.value && (currentProject.value.name || currentProject.value.cwd)) || state.activeCwdLabel)
const currentBranch = computed(() => {
  const p = currentProject.value
  if (!p) return ''
  const w = worktrees.value[p.key]
  return (w && (w.current || (w.worktrees && w.worktrees[0] && w.worktrees[0].branch))) || ''
})
const headTitle = computed(() => {
  const cur = state.currentSession
  return splitTitleSuffix(cur ? cur.title : (currentProject.value ? currentProject.value.name : '工作台'))
})
const sessionOptions = computed(() => {
  const out = []
  const curId = state.currentSession && state.currentSession.id
  for (const p of sessionsModel.projects.value) {
    for (const s of (p.sessions || [])) {
      if (s.id === curId) continue
      out.push({ id: s.id, title: s.title || '新对话', projectName: p.name, messageCount: s.messageCount || 0, native: !!s.native })
    }
  }
  return out
})

const turns = computed(() => {
  const msgs = state.messages || []
  const out = []
  for (let i = 0; i < msgs.length; i++) {
    const m = msgs[i]
    if (!m || m.role !== 'user') continue
    const next = msgs[i + 1] || null
    out.push({
      id: m.id || ('i' + i),
      title: String(m.text || '').replace(/\s+/g, ' ').slice(0, 40),
      hasDiff: !!(next && next.gitChanges && next.gitChanges.changedCount),
      error: !!(next && next.error),
    })
  }
  return out
})

const emptyDesc = computed(() => '描述任务，pi 会在当前工作区读文件、执行命令并展示变更；输入 ! 交给 pi 的 bash 工具执行（逐次审批）。')
const emptyChips = ['看看这个项目的结构', '定位并修复这个报错', '为这个模块补充单元测试']
const approvalCount = computed(() => (state.pendingApprovals || []).length)
const subagentCount = computed(() => (state.currentSubagents || []).filter(a => a.status === 'running').length)
const changeCount = computed(() => {
  const m = state.currentChangeMsg
  return (m && m.gitChanges && m.gitChanges.changedCount) || 0
})

watch(() => state.running, (now, prev) => {
  if (now) lastRunEndAt.value = 0
  if (prev && !now) {
    lastRunEndAt.value = Date.now()
    refreshTimer = setTimeout(() => filesModel.refreshTree(), 900)
  }
}, { flush: 'post' })

watch(() => state.currentChangeMsg, () => {
  clearTimeout(resizeTimer)
  resizeTimer = setTimeout(() => filesModel.refreshTree(), 1000)
})

watch(() => currentProject.value && currentProject.value.key, () => {
  const cp = currentProject.value
  if (!cp) return
  // 项目按主仓库归并，但会话自身可能位于 Worktree：以会话 cwd 为准，避免把运行目录改回主仓库
  const cur = state.currentSession
  const curCwd = cur ? sessionsModel.sessionCwd(cur) : ''
  const useSessionCwd = !!curCwd && projectKeyOf(curCwd) !== cp.key
  setActiveProject(useSessionCwd
    ? { key: projectKeyOf(curCwd), cwd: curCwd, name: projectNameOf(curCwd) }
    : cp)
  filesModel.resetForCwd()
  loadWorktrees()
  actions.refreshProjectResources && actions.refreshProjectResources()
}, { immediate: true })

watch(() => state.currentSession && state.currentSession.id, () => {
  activeTurnIndex.value = -1
})

// 后台会话运行结束时标记未读水位（当前正在看的会话不标记）
watch(() => (state.runningSessionIds || []).slice(), (now, prev) => {
  const live = new Set(now || [])
  const curId = state.currentSession && state.currentSession.id
  for (const id of (prev || [])) {
    if (live.has(id) || id === curId) continue
    sessionsModel.updateUi({ sessions: { [id]: { unreadAt: Date.now() } } })
  }
})

let lastFocusRefresh = 0
function onWindowFocus() {
  const now = Date.now()
  if (now - lastFocusRefresh < 20000) return
  lastFocusRefresh = now
  filesModel.refreshTree()
  sessionsModel.refreshNative()
}

function loadWorktrees() {
  const p = currentProject.value
  if (!p || !p.cwd) return
  sessionsModel.loadWorktrees(p.cwd).then(w => {
    const next = { ...worktrees.value }
    if (w) next[p.key] = w
    else delete next[p.key]
    worktrees.value = next
  })
}

function toggleSidebar() {
  if (narrow.value) { sidebarOverlay.value = !sidebarOverlay.value; return }
  sidebarCollapsed.value = !sidebarCollapsed.value
  writePref('pideck.wb.sidebarCollapsed', sidebarCollapsed.value)
  measureTimer = setTimeout(measure, 200)
}

function measure() {
  if (rootEl.value) width.value = rootEl.value.getBoundingClientRect().width
}

function setChat(el) {
  chatEl.value = el
  actions.setChatEl(el)
}
function setComposer(el) {
  composerRef.value = el
  actions.setComposerEl(el)
}

onMounted(async () => {
  measure()
  if (typeof ResizeObserver === 'function' && rootEl.value) {
    ro = new ResizeObserver(entries => { for (const e of entries) width.value = Math.round(e.contentRect.width) })
    ro.observe(rootEl.value)
  }
  await sessionsModel.init()
  const cp = currentProject.value
  if (cp) setActiveProject(cp)
  loadWorktrees()
  filesModel.restoreExpanded()
  filesModel.refreshTree()
  if (state.currentSession && state.currentSession.piSessionId) {
    sessionsModel.markSessionRead(state.currentSession.id)
  }
  window.addEventListener('focus', onWindowFocus)
  nextTick(() => composerRef.value && composerRef.value.focusInput())
})
onUnmounted(() => {
  if (ro) { try { ro.disconnect() } catch (_) {} ro = null }
  if (scrollRaf) { cancelAnimationFrame(scrollRaf); scrollRaf = 0 }
  clearTimeout(resizeTimer)
  clearTimeout(refreshTimer)
  clearTimeout(measureTimer)
  window.removeEventListener('focus', onWindowFocus)
})

function startSession(project) {
  if (!project) return
  actions.syncActiveDrafts && actions.syncActiveDrafts()
  setActiveProject(project)
  actions.refreshSessionsKeep()
  const cur = state.currentSession
  if (cur && cur.projectKey === project.key && (!cur.messages || !cur.messages.length)) {
    actions.restoreActiveDrafts && actions.restoreActiveDrafts()
    nextTick(() => composerRef.value && composerRef.value.focusInput())
    return
  }
  const { config, overrides } = resolveNewSessionConfig(project.cwd)
  const s = createSession(project.key, config, { mode: 'workbench', overrides })
  actions.adoptSession(s)
  actions.restoreActiveDrafts && actions.restoreActiveDrafts()
  nextTick(() => composerRef.value && composerRef.value.focusInput())
}

async function selectSession(s) {
  if (s.native) {
    actions.syncActiveDrafts && actions.syncActiveDrafts()
    const session = await sessionsModel.openNativeSession(s)
    if (session) {
      actions.refreshSessionsKeep()
      actions.restoreActiveDrafts && actions.restoreActiveDrafts()
      sessionsModel.markSessionRead(s.id)
    }
  } else {
    actions.loadSession(s.id)
    sessionsModel.markSessionRead(s.id)
  }
  sidebarOverlay.value = false
  if (narrow.value) sidebarOverlay.value = false
}

function removeSession(s) {
  if (s.native) return actions.showToast('CLI 原生会话请到终端或文件目录中删除')
  // 侧边栏已做内联二次确认，这里直接删除，避免再走一层全局确认
  actions.deleteSessionNow(s.id)
}

async function renameSession(s, name) {
  if (!name) return
  const remote = !(state.runningSessionIds || []).includes(s.id)
  if (!s.native) actions.renameSession(s.id, name)
  await sessionsModel.renameSession(s, name, { remote })
}

function onProjectRenamed(project, name) {
  sessionsModel.setProjectAlias(project, name)
}

function addProject() {
  if (!window.piBridge || !window.piBridge.pickFolder) return actions.showToast('当前环境不支持选择文件夹')
  const dir = window.piBridge.pickFolder()
  if (!dir) return
  sessionsModel.updateUi({ projects: { [projectKeyOf(dir)]: {} } })
  actions.bumpWorkspaceAuth && actions.bumpWorkspaceAuth()
  sessionsModel.refreshNative()
  actions.showToast('已添加项目：' + dir)
}

function switchMode(m) {
  if (m === 'quick') actions.switchMode('quick')
}

function startTitleEdit() {
  if (!state.currentSession) return
  titleDraft.value = state.currentSession.title || ''
  editingTitle.value = true
  nextTick(() => {
    const el = document.querySelector('.wb-title-input')
    if (el) el.select()
  })
}
function commitTitle() {
  editingTitle.value = false
  const cur = state.currentSession
  if (cur && titleDraft.value.trim() && titleDraft.value.trim() !== cur.title) {
    const remote = !(state.runningSessionIds || []).includes(cur.id)
    sessionsModel.renameSession(cur, titleDraft.value.trim(), { remote })
    if (!cur.native) actions.renameSession(cur.id, titleDraft.value.trim())
  }
}

function openDrawer(tab) {
  if (narrow.value) sidebarOverlay.value = false
  actions.openDrawer(tab)
  if (tab === 'files') filesModel.refreshTree()
}
function switchDrawerTab(tab) {
  actions.switchDrawerTab(tab)
  if (tab === 'files') filesModel.refreshTree()
}
function openFile(path) {
  actions.openDrawer('files')
  nextTick(() => filesModel.openFile(path))
}
function insertAt(path) {
  const cur = state.inputText || ''
  state.inputText = (cur ? cur.replace(/\s+$/, '') + ' ' : '') + '@' + path + ' '
  nextTick(() => composerRef.value && composerRef.value.focusInput())
}
function insertQuote(text) {
  const raw = String(text || '').trim()
  if (!raw) return
  const quoted = raw.split('\n').map(l => '> ' + l).join('\n') + '\n\n'
  if (composerRef.value && composerRef.value.insertTextAtCaret) {
    composerRef.value.insertTextAtCaret(quoted)
    return
  }
  state.inputText = quoted + (state.inputText || '')
  nextTick(() => composerRef.value && composerRef.value.focusInput())
}
function analyzeTool(t) {
  if (!t || t.result === undefined || t.result === null) return
  const raw = typeof t.result === 'string' ? stripAnsi(t.result) : JSON.stringify(t.result)
  const out = String(raw || '').slice(0, 8000)
  const cmd = (t.args && t.args.command) || ''
  const text = `请分析以下 Shell 命令的执行结果，指出问题、原因与下一步操作：\n\n命令：\`${cmd}\`\n\n输出：\n\`\`\`\n${out}\n\`\`\``
  state.inputText = text + (state.inputText ? '\n\n' + state.inputText : '')
  nextTick(() => composerRef.value && composerRef.value.focusInput())
}

async function insertSessionRef(s) {
  if (!s) return
  const existing = splitSessionReferences(state.inputText || '').references
  if (existing.length >= 3) return actions.showToast('一次最多引用 3 个历史会话')
  const used = existing.reduce((n, r) => n + String(r.body || '').length, 0)
  const budget = Math.max(0, Math.min(16000, 24000 - used - 200))
  if (budget < 1000) return actions.showToast('引用空间不足，请先移除部分历史会话引用')
  const cwds = sessionsModel.projects.value.map(p => p.cwd).filter(Boolean)
  let excerpt = ''
  let title = s.title || '历史会话'
  let messageCount = s.messageCount || 0
  if (window.piBridge && window.piBridge.wbBuildExcerpt) {
    try {
      const r = window.piBridge.wbBuildExcerpt(s.id, { cwds, maxChars: budget })
      if (r && r.ok) { excerpt = r.excerpt || ''; title = r.title || title; messageCount = r.messageCount || messageCount }
      else return actions.showToast((r && r.error) || '读取会话摘要失败')
    } catch (e) { return actions.showToast('读取会话摘要失败：' + String((e && e.message) || e)) }
  }
  const block = buildSessionReference({ title, id: s.id, messageCount, excerpt })
  state.inputText = appendSessionReference(state.inputText || '', block)
  nextTick(() => composerRef.value && composerRef.value.focusInput())
}

async function forkEdit(msg) {
  // 工作台用户消息：编辑等价于从该消息分叉并把原文填回草稿
  if (!msg) return
  if (msg.text) state.inputText = msg.text
  const s = state.currentSession
  if (!s || !s.piSessionId || !window.piBridge || !window.piBridge.workbenchCommand) {
    return actions.showToast('当前会话尚无可分叉的 Pi 记录')
  }
  const cwd = (currentProject.value && currentProject.value.cwd) || state.defaultCwd
  const flags = actions.flagsForSession(s)
  try {
    const r = await window.piBridge.workbenchCommand(cwd, flags, 'get_fork_messages', {})
    const list = Array.isArray(r && r.messages) ? r.messages : []
    if (!list.length) return actions.showToast('当前会话暂无可分叉的历史消息')
    const text = String(msg.text || '').trim()
    let target = list.find(x => String(x.text || '').trim() === text)
    if (!target) {
      const users = (state.messages || []).filter(m => m.role === 'user')
      const idx = users.indexOf(msg)
      if (idx >= 0 && idx < list.length) target = list[idx]
    }
    if (!target) return actions.showToast('未能定位分叉点')
    await actions.doFork(target)
  } catch (e) {
    actions.showToast('分叉失败：' + String((e && e.message) || e))
  }
  nextTick(() => composerRef.value && composerRef.value.focusInput())
}

async function jumpTurn(i) {
  const t = turns.value[i]
  if (!t) return
  activeTurnIndex.value = i
  let el = document.getElementById('turn-' + t.id)
  // 目标轮次可能被分页隐藏：先逐页加载再定位
  let guard = 0
  while (!el && guard++ < 20 && state.hiddenCount > 0) {
    actions.showEarlier()
    await nextTick()
    el = document.getElementById('turn-' + t.id)
  }
  if (el && el.scrollIntoView) el.scrollIntoView({ behavior: 'smooth', block: 'center' })
}

function onChatScroll() {
  if (scrollRaf) return
  scrollRaf = requestAnimationFrame(() => {
    scrollRaf = 0
    const el = chatEl.value
    if (!el) return
    const top = el.getBoundingClientRect().top + 48
    let idx = -1
    const list = turns.value
    for (let i = 0; i < list.length; i++) {
      const node = document.getElementById('turn-' + list[i].id)
      if (!node) continue
      if (node.getBoundingClientRect().top <= top) idx = i
      else break
    }
    activeTurnIndex.value = idx
  })
}

function toggleDrawerDock() {
  drawerDockPref.value = !drawerDockPref.value
  writePref('pideck.wb.drawerDocked', drawerDockPref.value)
  measure()
}

function showEarlier() {
  actions.showEarlier()
  nextTick(() => {
    if (chatEl.value) chatEl.value.scrollTop = Math.max(0, chatEl.value.scrollTop)
  })
}

function onResizeStart(e) {
  if (!drawerDocked.value) return
  const startX = e.clientX
  const startW = drawerWidth.value
  const el = e.currentTarget
  try { el.setPointerCapture(e.pointerId) } catch (_) {}
  const move = ev => {
    drawerWidth.value = clampDrawer(startW + (startX - ev.clientX))
    writePref('pideck.wb.drawerWidth', drawerWidth.value)
    measure()
  }
  const up = () => {
    el.removeEventListener('pointermove', move)
    el.removeEventListener('pointerup', up)
  }
  el.addEventListener('pointermove', move)
  el.addEventListener('pointerup', up)
}

function sendShell(cmd) {
  rememberInput()
  historyIndex.value = -1
  actions.sendShellCommand(cmd)
}

function rememberInput() {
  const v = String(state.inputText || '').trim()
  if (!v) return
  const list = inputHistory.value
  if (list[list.length - 1] === v) return
  inputHistory.value = [...list, v].slice(-HISTORY_MAX)
  writePref('pideck.wb.history', inputHistory.value)
}
function send() {
  rememberInput()
  historyIndex.value = -1
  actions.send()
}
function onInputUpdate(v) {
  state.inputText = v
  historyIndex.value = -1
}
function recallHistory(index) {
  const i = Number(index)
  historyIndex.value = Number.isFinite(i) ? i : -1
  if (historyIndex.value < 0) { state.inputText = ''; return }
  const list = inputHistory.value
  const v = list[list.length - 1 - historyIndex.value]
  if (v != null) state.inputText = v
}

// 工作台项目由 cwd 派生：改目录等于切换到目标目录对应的项目，不写回同步库。
function pickCwd() {
  const b = window.piBridge
  if (!b || !b.pickFolder) return actions.showToast('当前环境不支持选择文件夹')
  const dir = b.pickFolder()
  if (!dir) return
  const cp = currentProject.value
  if (cp && (cp.cwd || '').replace(/\\/g, '/').toLowerCase() === dir.replace(/\\/g, '/').toLowerCase()) {
    return actions.showToast('已在当前项目：' + dir)
  }
  sessionsModel.updateUi({ projects: { [projectKeyOf(dir)]: {} } })
  actions.bumpWorkspaceAuth && actions.bumpWorkspaceAuth()
  // 项目即会话归属：切换目录后为新项目建会话，避免界面仍显示旧项目的转录
  startSession({ key: projectKeyOf(dir), cwd: dir, name: projectNameOf(dir) })
  actions.showToast('已切换项目：' + dir)
}
</script>

<template>
  <div ref="rootEl" class="wb-shell">
    <div v-if="sidebarVisible" class="sidebar-host" :class="{ overlay: narrow }">
      <WorkbenchSidebar
        :projects="sessionsModel.projects.value"
        :current-session-id="state.currentSession ? state.currentSession.id : ''"
        :running-session-ids="state.runningSessionIds"
        :pending-approvals="state.pendingApprovals"
        :session-unread="sessionsModel.sessionUnread"
        :worktrees="worktrees"
        @new-session="startSession"
        @select-session="selectSession"
        @remove-session="removeSession"
        @toggle-collapse="p => sessionsModel.toggleProjectCollapsed(p)"
        @toggle-pin="p => sessionsModel.toggleProjectPin(p)"
        @rename-project="onProjectRenamed"
        @rename-session="renameSession"
        @open-native="selectSession"
        @mark-read="s => sessionsModel.markSessionRead(s.id)"
        @toggle-archived="s => sessionsModel.toggleSessionArchived(s)"
        @toggle-show-archived="p => sessionsModel.toggleProjectShowArchived(p)"
        @move-project="(p, d) => sessionsModel.moveProject(p, d)"
        @open-settings="actions.openSettingsTab('general')"
        @add-project="addProject"
        @switch-mode="switchMode"
        @collapse="toggleSidebar"
      />
    </div>

    <div class="wb-body">
      <main class="wb-main">
        <EnvBanner
          :pi-status="state.piStatus"
          :env-info="state.envInfo"
          :show-env-help="state.showEnvHelp"
          :needs-config="state.needModelConfig"
          @toggle-help="state.showEnvHelp = !state.showEnvHelp"
          @recheck="actions.recheckEnv"
          @install-pi="actions.requestInstallPi"
          @config="actions.openSettingsTab('diag')"
          @open-link="actions.openExternal"
          @copy-cmd="actions.copyText"
          @open-path="actions.openPath"
        />

        <header class="wb-head">
          <button v-if="!sidebarVisible || narrow" class="icon-btn" title="展开侧边栏" @click="toggleSidebar">
            <Icon name="menu" :size="14" />
          </button>
          <button v-else class="icon-btn" title="收起侧边栏" @click="toggleSidebar">
            <Icon name="panel" :size="14" />
          </button>

          <input
            v-if="editingTitle" v-model="titleDraft" class="wb-title-input"
            @keydown.enter.prevent="commitTitle" @keydown.esc.prevent="editingTitle = false" @blur="commitTitle"
          />
          <span v-else class="head-title" :title="'双击重命名会话'" @dblclick="startTitleEdit"><span class="head-title-body">{{ headTitle.body }}</span><span v-if="headTitle.suffix" class="head-title-suffix">{{ headTitle.suffix }}</span></span>

          <button class="head-cwd" :title="(currentProject && currentProject.cwd) || '默认工作区'" @click="pickCwd">
            <span class="rpc-dot" :class="state.rpcStatus || 'idle'"></span>
            <span class="head-cwd-name">{{ cwdLabel }}</span>
            <span v-if="currentBranch" class="wt-tag">⑂ {{ currentBranch }}</span>
          </button>
          <span class="spacer"></span>
          <button class="icon-btn" title="在系统文件管理器中打开工作区" @click="currentProject && actions.openPath(currentProject.cwd)">
            <Icon name="folder" :size="14" />
          </button>
          <button class="icon-btn" :class="{ active: state.drawerOpen }" title="切换右侧工作区面板" @click="state.drawerOpen ? actions.closeDrawer() : openDrawer('changes')">
            <Icon name="panel" :size="14" />
          </button>
        </header>

        <div class="chat-wrap">
          <div :ref="setChat" class="chat-scroll" @scroll.passive="onChatScroll">
            <TurnList
              variant="console"
              :session-id="state.currentSession ? state.currentSession.id : ''"
              :visible="state.visibleMessages"
              :total="state.messages.length"
              :hidden-count="state.hiddenCount"
              :page-size="state.PAGE_SIZE"
              :running="state.running"
              :run-phase="state.runPhase"
              :error="state.errorMsg"
              :empty-desc="emptyDesc"
              :chips="emptyChips"
              :send-key-chip="state.sendKeyChip"
              :onboarding-state="state.onboardingState"
              :env-info="state.envInfo"
              :can-edit="false"
              @earlier="showEarlier"
              @chip="actions.fillChip"
              @copy="actions.copyText"
              @link="actions.openExternal"
              @preview="state.previewImage = $event"
              @regenerate="actions.regenerate()"
              @install-pi="actions.requestInstallPi"
              @open-config="actions.openSettingsTab('diag')"
              @recheck-env="actions.recheckEnv"
              @edit="forkEdit"
              @fork="forkEdit($event)"
              @open-file="openFile"
              @cancel-subagent="actions.cancelSubagent"
              @analyze="analyzeTool"
            />
          </div>
          <ChatMinimap
            :turns="turns" :earlier-count="state.hiddenCount" :active-index="activeTurnIndex"
            @jump="jumpTurn" @earlier="showEarlier"
          />
        </div>

        <div v-if="state.currentWidgets.length" class="wb-widget">
          <div v-for="(line, i) in state.currentWidgets" :key="i" class="wb-widget-line">{{ line }}</div>
        </div>

        <div v-if="state.legacyReadOnly && state.currentSession" class="readonly-banner">
          <span>该历史会话没有本机 Pi 会话文件，仅可查看。</span>
          <button class="mini-btn" @click="actions.continueLegacy">新上下文继续</button>
        </div>

        <WorkbenchBar
          :context="state.contextInfo"
          :running-count="state.runStates.size"
          :max-count="2"
          :current-running="state.running"
          :queue-position="state.currentQueuePosition"
          :compacting="state.compacting"
          :cloning="state.cloning"
          :can-fork="!!(state.currentSession && state.currentSession.piSessionId)"
          :approval-count="approvalCount"
          :subagent-count="subagentCount"
          :change-count="changeCount"
          :caps="state.piCapabilities"
          :last-run-end-at="lastRunEndAt"
          :active-tab="state.drawerOpen ? state.drawerTab : ''"
          @compact="actions.compactSession"
          @stop="actions.cancel"
          @stop-all="actions.cancelAllRuns"
          @fork="actions.openForkPicker"
          @clone="actions.cloneCurrent"
          @export="actions.exportCurrent"
          @rename="startTitleEdit"
          @open-drawer="openDrawer"
        />

        <WorkbenchComposer
          :ref="setComposer"
          :model-value="state.inputText"
          :images="state.images"
          :attached-files="state.attachedFiles"
          :skills="state.skills"
          :templates="state.templates"
          :files="state.files"
          :files-loading="state.filesLoading"
          :session="state.currentSession"
          :wb-defaults="state.workbenchDefaults"
          :models="state.models"
          :defaults="state.defaults"
          :running="state.running"
          :send-key-mode="state.sendKeyMode"
          :is-mac="state.isMac"
          :pending-approval="state.approvalCurrent"
          :pending-risk-confirm="state.pendingRiskConfirm"
          :active-risk-summary="state.riskSummaryText"
          :cwd-label="cwdLabel"
          :rpc-status="state.rpcStatus"
          :editing-message="state.editingMessage"
          :session-options="sessionOptions"
          :can-steer="state.piCapabilities.ok"
          :history-length="inputHistory.length"
          :history-index="historyIndex"
          @update:model-value="onInputUpdate"
          @send="send"
          @send-shell="sendShell"
          @cancel="actions.cancel"
          @confirm-risk="actions.confirmRiskSend"
          @cancel-risk="actions.cancelRiskSend"
          @resolve-approval="actions.resolveApproval"
          @set-session-option="actions.requestSessionOption"
          @read-image-file="actions.readImageFile"
          @add-file="actions.addAttachedFile"
          @remove-image="state.images.splice($event, 1)"
          @remove-file="state.attachedFiles.splice($event, 1)"
          @preview="state.previewImage = $event"
          @notify="actions.showToast"
          @request-session-ref="insertSessionRef"
          @history-recall="recallHistory"
          @toggle-send-key="actions.toggleSendKey"
          @cancel-edit="actions.cancelEditing"
        />
      </main>

      <div v-if="state.drawerOpen && !drawerDocked" class="drawer-mask" @click="actions.closeDrawer()"></div>
      <WorkbenchDrawer
        :open="state.drawerOpen"
        :tab="state.drawerTab"
        :docked="drawerDocked"
        :dockable="width >= 1024 && !narrow"
        :width="drawerWidth"
        :context="state.contextInfo"
        :session="state.currentSession"
        :change-msg="state.currentChangeMsg"
        :files="filesModel"
        :subagents="state.currentSubagents"
        :approvals="state.pendingApprovals"
        :compacting="state.compacting"
        :session-running="state.running"
        :caps="state.piCapabilities"
        :cwd-label="cwdLabel"
        @close="actions.closeDrawer"
        @switch-tab="switchDrawerTab"
        @compact="actions.compactSession"
        @resolve-approval="actions.resolveApproval"
        @cancel-subagent="actions.cancelSubagent"
        @open-file="openFile"
        @insert-at="insertAt"
        @notify="actions.showToast"
        @resize-start="onResizeStart"
        @toggle-dock="toggleDrawerDock"
      />
    </div>

    <QuotePopover @quote="insertQuote" />
  </div>
</template>

<style scoped>
.wb-shell { flex: 1; min-height: 0; display: flex; position: relative; overflow: hidden; }
.sidebar-host { flex: none; display: flex; min-height: 0; }
.sidebar-host.overlay { position: absolute; left: 0; top: 0; bottom: 0; z-index: 30; box-shadow: 8px 0 28px rgba(0,0,0,.16); }
.wb-body { flex: 1; min-width: 0; display: flex; position: relative; }
.wb-main { flex: 1; min-width: 0; display: flex; flex-direction: column; position: relative; }
.wb-head { flex: none; height: 40px; padding: 0 14px; border-bottom: 1px solid var(--line); display: flex; align-items: center; gap: 8px; }
.icon-btn { width: 26px; height: 26px; border-radius: 6px; color: var(--ink-2); display: inline-flex; align-items: center; justify-content: center; flex: none; }
.icon-btn:hover { background: var(--surface-2); color: var(--ink); }
.icon-btn.active { background: var(--accent-soft); color: var(--accent); }
.head-title { font-size: 13px; font-weight: 600; color: var(--ink); padding: 2px 5px; border-radius: 4px; cursor: text; max-width: 320px; display: inline-flex; min-width: 0; align-items: center; }
.head-title-body { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.head-title-suffix { flex: none; color: var(--ink-3); font-family: var(--mono); font-size: 10.5px; }
.head-title:hover { background: var(--surface); }
.wb-title-input { font-size: 13px; font-weight: 600; padding: 2px 6px; border: 1px solid var(--accent); border-radius: 4px; background: var(--raised); outline: 0; width: 220px; color: var(--ink); }
.head-cwd { display: inline-flex; align-items: center; gap: 5px; padding: 2px 8px; border-radius: 5px; font-size: 11px; color: var(--ink-2); background: var(--surface); border: 1px solid var(--line); max-width: 260px; }
.head-cwd:hover { border-color: var(--line-2); color: var(--ink); }
.head-cwd-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.wt-tag { font-family: var(--mono); font-size: 10.5px; color: var(--accent); }
.rpc-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--ink-3); flex: none; }
.rpc-dot.ready { background: var(--ok); }
.rpc-dot.warming { background: var(--warn-ink); animation: pulse 1.1s infinite; }
.rpc-dot.failed { background: var(--danger); }
@keyframes pulse { 0%, 100% { opacity: .35 } 50% { opacity: 1 } }
.chat-wrap { flex: 1; min-height: 0; position: relative; display: flex; }
.chat-scroll { flex: 1; min-width: 0; overflow-y: auto; scrollbar-gutter: stable; padding: 18px 26px 14px 20px; }
.wb-widget { flex: none; padding: 4px 14px; border-top: 1px solid var(--line); background: var(--surface); }
.wb-widget-line { font-size: 10.5px; line-height: 1.5; color: var(--ink-2); font-family: var(--mono); white-space: pre-wrap; }
.readonly-banner { flex: none; display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 6px 14px; font-size: 11px; color: var(--warn-ink); background: var(--warn-soft); border-top: 1px solid var(--warn-line); }
.drawer-mask { position: absolute; inset: 0; z-index: 14; background: rgba(20,22,26,.18); }
.mini-btn { padding: 2px 8px; border-radius: 5px; border: 1px solid var(--line-2); background: var(--paper); color: var(--ink); font-size: 10.5px; }
</style>

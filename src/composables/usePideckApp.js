// 应用壳层状态与生命周期（App.vue 只保留模板与组件注册）
import { ref, reactive, computed, onMounted, onUnmounted, nextTick, watch, provide } from 'vue'
import { loadWorkbenchDefaults, saveWorkbenchDefaults, resolveNewSessionConfig } from '../workbench-config.js'
import { projectKeyOf, projectNameOf } from '../project-key.js'
import { readCacheMetaAsync, readLocalAsync, writeCache, loadPrefsBundle, savePrefsBundle, savePrefsPatch } from '../storage.js'
import { sendKeyLabel } from '../constants.js'
import { perfNow } from '../utils.js'
import { loadQuickGroups, saveQuickGroups, normalizeQuickGroup } from '../quick/groups.js'
import { listSessions, deleteSession, collectSessionImagePaths, createSession } from '../sessions.js'
import { useToast } from '../composables/useToast.js'
import { usePrefs } from '../composables/usePrefs.js'
import { usePiEnv } from '../composables/usePiEnv.js'
import { useConfirm } from '../composables/useConfirm.js'
import { useDraftsAndAttachments } from '../composables/useDraftsAndAttachments.js'
import { useWorkbenchRunner } from '../composables/useWorkbenchRunner.js'
import { useQuickRunner } from '../composables/useQuickRunner.js'
import { useSessionManager } from '../composables/useSessionManager.js'

export function usePideckApp() {

const workbenchDefaults = ref(loadWorkbenchDefaults())
const activeProject = ref({ key: '@default', cwd: '', name: '默认工作区' })
function setActiveProject(cwd) {
  const raw = String(cwd || '')
  activeProject.value = { key: projectKeyOf(raw), cwd: raw, name: projectNameOf(raw) }
}
const { prefs: initialPrefs, needsMigration: prefsNeedMigration } = loadPrefsBundle()

const initialMode = initialPrefs.mode || (prefsNeedMigration ? 'workbench' : 'quick')
const mode = ref(initialMode)
const quickGroups = ref(loadQuickGroups())
const resolvedQuickId = quickGroups.value.some(g => g.id === initialPrefs.activeQuickId)
  ? initialPrefs.activeQuickId
  : ((quickGroups.value[0] && quickGroups.value[0].id) || 'q-chat')
const activeQuickId = ref(resolvedQuickId)
const activeQuickGroup = computed(() => quickGroups.value.find(g => g.id === activeQuickId.value) || quickGroups.value[0])
const activeKey = computed(() => mode.value === 'quick' ? activeQuickId.value : (activeProject.value.key || '@default'))

const APP_HEIGHT = { quick: 544, workbench: 760 }
watch(mode, m => {
  try {
    if (typeof window !== 'undefined' && window.utools && typeof window.utools.setExpandHeight === 'function') {
      window.utools.setExpandHeight(m === 'workbench' ? APP_HEIGHT.workbench : APP_HEIGHT.quick)
    }
  } catch (_) {}
}, { immediate: true })

const sessions = ref([])
const currentSession = ref(null)
const lastSessionByMode = { quick: '', workbench: '' }
watch(currentSession, s => {
  if (s && s.mode) lastSessionByMode[s.mode] = s.id
})
const messages = computed(() => currentSession.value ? currentSession.value.messages : [])

const PAGE_SIZE = 60
const visibleCount = ref(PAGE_SIZE)
const hiddenCount = computed(() => Math.max(0, messages.value.length - visibleCount.value))
const visibleMessages = computed(() =>
  hiddenCount.value ? messages.value.slice(-visibleCount.value) : messages.value)
function showEarlier() {
  const el = chatEl.value
  const prevHeight = el ? el.scrollHeight : 0
  visibleCount.value += PAGE_SIZE
  nextTick(() => { if (el) el.scrollTop += el.scrollHeight - prevHeight })
}
function resetPaging() { visibleCount.value = PAGE_SIZE }

const inputText = ref('')
const files = ref([])
const filesLoading = ref(false)
const runStates = reactive(new Map())
const running = computed(() => !!(currentSession.value && runStates.has(currentSession.value.id)))
const anyRunning = computed(() => runStates.size > 0)
const runningGroupIds = computed(() => {
  const out = new Set()
  for (const [, state] of runStates) {
    const gid = state.session && state.session.groupId
    if (gid) out.add(gid)
  }
  return [...out]
})
const quickRunCount = computed(() => {
  let n = 0
  for (const [, state] of runStates) {
    if (state.session && state.session.mode === 'quick') n++
  }
  return n
})
const runningSessionIds = computed(() => [...runStates.keys()])
const runPhase = computed(() => {
  const s = currentSession.value ? runStates.get(currentSession.value.id) : null
  return s ? s.phase : ''
})
const errorMsg = ref('')
const showSettings = ref(false)
const showHistory = ref(false)
const previewImage = ref('')
const drawerOpen = ref(false)
const drawerTab = ref('context')
const notifyEnabled = ref(initialPrefs.notify !== false)
const pluginHidden = ref(false)
const legacyReadOnly = ref(false)

const settingsModalEl = ref(null)
const chatEl = ref(null)
const composerEl = ref(null)
const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || '')

let initialMountDone = false
let unmounted = false
let idleTimers = []
let scrollScheduled = false
let filesReqSeq = 0

const { toast, showToast, copyText } = useToast()
const { pendingKey: deleteConfirmId, confirm: confirmDelete, reset: resetDeleteConfirm } = useConfirm()

const {
  images, attachedFiles, editingMessage,
  saveAttachments, restoreAttachments, loadAttachmentsFor, clearAttachments, deleteGroupAttachments,
  addImage, addAttachedFile, readImageFile, waitPendingImageReads,
  editUserMessage, cancelEditing, resetEditing, getEditingIndex,
  syncDraftInMemory, flushDraft, clearActiveDraft, restoreDraft, hydrateDrafts, cleanupDraftTimers,
} = useDraftsAndAttachments({
  activeKey, inputText, currentSession, runStates, composerEl, showToast,
  isInitialMountDone: () => initialMountDone,
})

function openDrawer(tab) {
  drawerTab.value = tab || 'context'
  drawerOpen.value = true
  if (drawerTab.value === 'files') refreshFiles()
}
function closeDrawer() { drawerOpen.value = false; resetFilePanel() }
function switchDrawerTab(tab) {
  drawerTab.value = tab || 'context'
  if (drawerTab.value === 'files') refreshFiles()
}
function resetFilePanel() {
  filesReqSeq++
  files.value = []
  filesLoading.value = false
  if (drawerOpen.value && drawerTab.value === 'files' && mode.value === 'workbench') refreshFiles()
}
function setNotifyEnabled(v) {
  notifyEnabled.value = !!v
  savePrefsPatch({ notify: !!v })
}

const defaultAuthOk = ref(null)
const needModelConfig = computed(() => {
  if (!piStatus.value || !piStatus.value.ok || !envInfo.value || !envInfo.value.ok) return false
  if (!envInfo.value.defaultModel && !(defaults.value && (defaults.value.modelId || defaults.value.modelName))) return true
  return defaultAuthOk.value === false
})
const onboardingState = computed(() => {
  if (!piStatus.value) return ''
  if (!piStatus.value.ok) {
    return (envInfo.value && envInfo.value.errorCode === 'NODE_MISSING') ? 'need-node' : 'need-pi'
  }
  return needModelConfig.value ? 'need-model' : ''
})

async function checkDefaultAuth(force) {
  const provider = (envInfo.value && envInfo.value.defaultProvider) || ''
  if (!provider || !window.piBridge || !window.piBridge.configAuthCheck) return
  const cacheKey = 'auth_' + provider.replace(/[^a-z0-9_-]/gi, '_')
  if (!force) {
    const cached = await readCacheMetaAsync(cacheKey)
    if (cached && cached.fresh && cached.data && cached.data.status) {
      const st = cached.data.status
      if (st === 'ready') { defaultAuthOk.value = true; return }
      if (st === 'not_ready' || st === 'invalid') { defaultAuthOk.value = false; return }
    }
  }
  try {
    const r = await window.piBridge.configAuthCheck(provider)
    const st = r && r.status
    if (st === 'ready') { defaultAuthOk.value = true; writeCache(cacheKey, { status: 'ready' }) }
    else if (st === 'not_ready' || st === 'invalid') { defaultAuthOk.value = false; writeCache(cacheKey, { status: st }) }
    else defaultAuthOk.value = null
  } catch (_) { defaultAuthOk.value = null }
}

function openSettingsTab(tabId, opts) {
  showSettings.value = true
  nextTick(() => {
    if (settingsModalEl.value && settingsModalEl.value.openTab) settingsModalEl.value.openTab(tabId, opts)
  })
}
function openQuickGroupSettings() {
  const g = activeQuickGroup.value
  openSettingsTab('quick', g ? { editQuickGroupId: g.id } : undefined)
}
function effectiveProjectCwd() {
  if (mode.value === 'quick') return ''
  return activeProject.value.cwd || defaultCwd.value || ''
}

const workspaceAuthRev = ref(0)
function bumpWorkspaceAuth() { workspaceAuthRev.value++ }

const {
  defaultCwd, setDefaultCwd, pickDefaultCwd,
  sendKeyMode, setSendKeyMode, displayCwd, clearCwdDisplayCache, layout, setLayout,
} = usePrefs({
  initialPrefs,
  showToast,
  onCwdChange: () => {
    bumpWorkspaceAuth()
    if (errorMsg.value && errorMsg.value.includes('尚未在本机授权')) errorMsg.value = ''
    loadSkillsAsync()
    loadTemplates()
    resetFilePanel()
    maybePrewarmRpc()
  },
})

const {
  models, skills, piStatus, engine, rpcStatus, defaults, envInfo, showEnvHelp,
  hydrateFromCacheAsync, loadDefaults, loadModelsAsync, refreshModels, loadSkillsAsync,
  loadEnvAsync, recheckEnv, installPi, prewarmActive, openPath, openExternal,
} = usePiEnv({
  getCwd: () => effectiveProjectCwd(),
  getLean: () => flagsForSession(currentSession.value),
  showToast,
  copyText,
})

const activeCwdLabel = computed(() => displayCwd(activeProject.value.cwd))
const templates = ref([])
async function loadTemplates() {
  if (mode.value !== 'workbench' || !window.piBridge || !window.piBridge.listTemplatesAsync) {
    templates.value = []
    return
  }
  try {
    templates.value = (await window.piBridge.listTemplatesAsync(effectiveProjectCwd())) || []
  } catch (_) {
    templates.value = []
  }
}

const sendKeyChip = computed(() => sendKeyLabel(sendKeyMode.value, isMac))
function toggleSendKey() { setSendKeyMode(sendKeyMode.value === 'enter' ? 'ctrl' : 'enter') }

function maybePrewarmRpc() {
  if (mode.value !== 'workbench' || !window.piBridge || !window.piBridge.prewarmRpc) return
  prewarmActive(currentSession.value ? currentSession.value.piSessionId : undefined).catch(() => {})
}

// 工作台项目切换（activeKey 变化）时统一搬运草稿/附件，并刷新项目级资源
function syncActiveDrafts() {
  syncDraftInMemory()
  flushDraft()
  saveAttachments()
}
function restoreActiveDrafts() {
  restoreDraft()
  restoreAttachments()
}
function refreshProjectResources() {
  if (mode.value !== 'workbench') return
  loadSkillsAsync()
  loadTemplates()
  refreshFiles()
  refreshContextStats()
}

function ensureWorkbenchEnv() {
  if (envInfo.value && envInfo.value.ok) {
    loadSkillsAsync()
    loadTemplates()
    maybePrewarmRpc()
    refreshContextStats()
    return
  }
  loadEnvAsync().then(() => {
    if (mode.value !== 'workbench') return
    loadModelsAsync()
    loadDefaults()
    checkDefaultAuth()
    loadSkillsAsync()
    loadTemplates()
    maybePrewarmRpc()
    refreshContextStats()
  }).catch(() => {})
}

function scrollChat(force) {
  nextTick(() => {
    const el = chatEl.value
    if (!el) return
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 80
    if (force || nearBottom) el.scrollTop = el.scrollHeight
  })
}
function scrollChatThrottled() {
  if (scrollScheduled) return
  scrollScheduled = true
  requestAnimationFrame(() => { scrollScheduled = false; scrollChat(false) })
}

function restartEngineForConfig() {
  if (window.piBridge && window.piBridge.stopRpc) { try { window.piBridge.stopRpc() } catch (_) {} }
  rpcStatus.value = ''
  refreshModels()
  loadEnvAsync().then(() => {
    setTimeout(() => checkDefaultAuth(true), 250)
    maybePrewarmRpc()
  })
}

const {
  contextInfo, compacting, showForkPicker, forkMessages, forkLoading, forking, cloning,
  sessionRiskConfirmed, pendingRiskConfirm, sessionConfirm, pendingApprovals, approvalCurrent,
  currentQueuePosition, currentWidgets, piCapabilities, currentChangeMsg, currentSubagents,
  riskSummaryText, newRunState, scheduleRunFlush, finalizeRun, notifyBackground,
  flagsForSession, toolForSession, cancelSubagent, refreshContextStats, compactSession,
  openForkPicker, doFork, cloneCurrent, resolveApproval, notifyPendingApprovals,
  resetSessionRisk, cancelRiskSend, wasPendingRegenerate,
  sendWorkbench, regenerateWorkbench, cancel, cancelAllRuns,
  onSessionOverride, requestInstallPi, confirmSessionOverride, onConfigSaved,
} = useWorkbenchRunner({
  mode, activeProject, workbenchDefaults, activeQuickGroup,
  currentSession, sessions, runStates, inputText, images, attachedFiles,
  errorMsg, notifyEnabled, envInfo, skills, composerEl, isPluginHidden: () => pluginHidden.value,
  prewarmActive, showToast, scrollChat, scrollChatThrottled,
  refreshSessionsKeep: () => refreshSessionsKeep(),
  resetPaging, clearActiveDraft, clearAttachments, waitPendingImageReads,
  installPi, restartEngineForConfig,
})

const {
  quickState, quickProvider, quickConfigured, quickProviderName, quickModelName, quickInvalid,
  loadQuickState, onQuickStateUpdated, copyGeneratedImage, saveGeneratedImage,
  sendQuick, regenerateQuick,
} = useQuickRunner({
  activeQuickGroup, currentSession, sessions, runStates,
  inputText, images, errorMsg, composerEl, showToast,
  scrollChat, scrollChatThrottled, resetPaging,
  clearActiveDraft, clearAttachments, waitPendingImageReads,
  openSettingsTab, newRunState, scheduleRunFlush, finalizeRun, notifyBackground,
  getEditingIndex, resetEditing,
  deleteUnreferencedImages: paths => deleteUnreferencedImages(paths),
  refreshSessionsKeep: () => refreshSessionsKeep(),
})

const {
  historySessions, allWorkbenchSessions, refreshSessions, refreshSessionsKeep, openHistory,
  loadSession, switchMode, switchHistoryMode, selectGroup, newChat,
  deleteUnreferencedImages, removeSession, renameSession, exportCurrent,
  clearQuickHistory, clearWorkbenchHistory, clearImagesOnly, clearAllConversations,
  continueLegacy, removePiSessionFiles,
} = useSessionManager({
  mode, quickGroups, activeQuickId, activeKey,
  currentSession, sessions, runStates, errorMsg, showHistory,
  legacyReadOnly, contextInfo, inputText, images, attachedFiles,
  composerEl, lastSessionByMode, showToast, resetPaging, scrollChat,
  syncDraftInMemory, flushDraft, saveAttachments, loadAttachmentsFor,
  restoreDraft, restoreAttachments, resetEditing, resetFilePanel,
  resetSessionRisk, loadQuickState, ensureWorkbenchEnv,
  refreshContextStats, loadTemplates, maybePrewarmRpc,
  setActiveProject,
})

function requestDeleteSession(id) { confirmDelete(id, () => removeSession(id)) }
function deleteSessionNow(id) { resetDeleteConfirm(); removeSession(id) }
function confirmRiskSend() {
  sessionRiskConfirmed.value = true
  pendingRiskConfirm.value = false
  if (wasPendingRegenerate()) regenerate()
  else send()
}
function send() { return mode.value === 'quick' ? sendQuick() : sendWorkbench(legacyReadOnly) }
function regenerate() { return mode.value === 'quick' ? regenerateQuick() : regenerateWorkbench(legacyReadOnly) }

const WORKBENCH_EMPTY_COPY = {
  desc: '项目工作台：pi 在当前项目目录中读写文件、执行命令',
  chips: ['看看这个项目的结构', '帮我定位这个报错', '写个脚本整理下载目录'],
}
const QUICK_EMPTY_COPY = {
  chat: { desc: '不依赖 Node / pi 的快速对话，配置一次 API Key 即可使用', chips: ['解释一下这段代码', '帮我把这段话写得更简洁', '列一个周末旅行清单'] },
  translate: { desc: '选中或粘贴文本即可翻译，默认中英互译，只输出译文', chips: ['把下面这段技术文档翻成英文：\n', 'Translate the following paragraph:\n'] },
  image: { desc: '输入提示词生成本地图片，结果可预览、复制、另存与重生成', chips: ['一只在雨里散步的橘子猫，水彩风格', '极简风格的 PiDeck 插件图标'] },
}
const emptyCopy = computed(() => {
  if (mode.value !== 'quick') return WORKBENCH_EMPTY_COPY
  const g = activeQuickGroup.value || {}
  const base = QUICK_EMPTY_COPY[g.kind] || QUICK_EMPTY_COPY.chat
  if (g.kind === 'translate' && !g.targetLang) return { desc: '自动判断源语言并翻译为对应语言，只输出译文', chips: base.chips }
  if (g.kind === 'translate' && g.targetLang && g.targetLang !== '中英互译') {
    return { desc: `把内容翻译成${g.targetLang}，只输出译文`, chips: [`把下面内容翻译成${g.targetLang}：\n`] }
  }
  return base
})
function setQuickLang(lang) {
  const g = activeQuickGroup.value
  if (!g || g.kind !== 'translate') return
  const next = quickGroups.value.map(x => (x.id === g.id ? normalizeQuickGroup({ ...x, targetLang: lang }) : x))
  quickGroups.value = next
  saveQuickGroups(next)
}
function updateQuickImageOption(key, value) {
  const g = activeQuickGroup.value
  if (!g || g.kind !== 'image') return
  const next = quickGroups.value.map(x => (x.id === g.id ? normalizeQuickGroup({ ...x, [key]: value }) : x))
  quickGroups.value = next
  saveQuickGroups(next)
}
function fillChip(text) {
  inputText.value = text
  composerEl.value && composerEl.value.focusInput(text.length)
}

async function refreshFiles() {
  if (!window.piBridge || !window.piBridge.listFilesAsync) return
  const seq = ++filesReqSeq
  const cwd = effectiveProjectCwd()
  const isCurrent = () => seq === filesReqSeq && cwd === effectiveProjectCwd()
  filesLoading.value = true
  try {
    const list = await window.piBridge.listFilesAsync(cwd)
    if (isCurrent()) files.value = list || []
  } catch (_) {
    if (isCurrent()) files.value = []
  } finally {
    if (isCurrent()) filesLoading.value = false
  }
}

const usageLine = computed(() => {
  const u = currentSession.value && currentSession.value.usage
  return (u && u.totalTokens) ? `${u.totalTokens} tokens` : ''
})

function onEsc() {
  if (previewImage.value) { previewImage.value = ''; return }
  if (sessionConfirm.value) { sessionConfirm.value = null; return }
  if (showForkPicker.value) { showForkPicker.value = false; return }
  if (showSettings.value) {
    if (!(settingsModalEl.value && settingsModalEl.value.handleEsc())) showSettings.value = false
    return
  }
  if (showHistory.value) { showHistory.value = false; return }
  if (drawerOpen.value) { drawerOpen.value = false; resetFilePanel(); return }
  if (pendingRiskConfirm.value) { pendingRiskConfirm.value = false; return }
  if (composerEl.value && composerEl.value.hasOpenMenu()) { composerEl.value.closeMenus(); return }
}
function onGlobalKey(e) { if (e.key === 'Escape' && !e.defaultPrevented) onEsc() }
function onWorkbenchSaveFailed(e) {
  const id = e && e.detail && e.detail.id
  showToast(`工作台会话本地保存失败，已暂存在内存${id ? `（${id}）` : ''}；请检查磁盘空间或目录权限`)
}

function handleEnter(action, opts) {
  if (currentSession.value && runStates.has(currentSession.value.id)) { showToast('当前会话生成中，请先停止'); return }
  resetEditing()
  legacyReadOnly.value = false
  const deferIo = !!(opts && opts.deferIo)
  const code = String(action.code || '')
  const type = String(action.type || '')
  const payload = action.payload

  if (code === 'agent' || code === 'files') {
    if (mode.value !== 'workbench') { mode.value = 'workbench'; savePrefsPatch({ mode: 'workbench' }) }
    if (!activeProject.value.cwd) setActiveProject(defaultCwd.value)
  } else {
    if (mode.value !== 'quick') { mode.value = 'quick'; savePrefsPatch({ mode: 'quick' }) }
    let target = code === 'translate'
      ? quickGroups.value.find(g => g.kind === 'translate')
      : code === 'image'
        ? quickGroups.value.find(g => g.kind === 'image')
        : quickGroups.value.find(g => g.kind === 'chat')
    let fellBack = false
    if (!target) {
      target = quickGroups.value.find(g => g.kind === 'chat') || quickGroups.value[0] || null
      fellBack = !!target && (code === 'translate' || code === 'image')
    }
    if (target) {
      activeQuickId.value = target.id
      savePrefsPatch({ activeQuickId: target.id })
      if (fellBack) showToast(`未找到${code === 'translate' ? '翻译' : '生图'}分组，已打开「${target.name}」`)
    }
  }

  resetSessionRisk()
  resetFilePanel()
  if (!deferIo) refreshSessions()
  resetPaging()
  showHistory.value = false
  if (mode.value === 'workbench' && initialMountDone && envInfo.value && envInfo.value.ok) maybePrewarmRpc()
  if (mode.value === 'workbench' && initialMountDone) ensureWorkbenchEnv()

  inputText.value = ''
  if (!deferIo) clearActiveDraft()
  errorMsg.value = ''
  previewImage.value = ''
  clearAttachments()

  if ((type === 'over' || type === 'regex') && typeof payload === 'string') inputText.value = payload
  if (type === 'img' && payload) {
    const dataUrl = typeof payload === 'string'
      ? (payload.startsWith('data:') ? payload : payload.startsWith('file:') || /^[A-Za-z]:[\\/]/.test(payload) ? '' : 'data:image/png;base64,' + payload)
      : (payload.dataUrl || (payload.base64 ? 'data:image/png;base64,' + payload.base64 : ''))
    if (dataUrl) addImage(dataUrl)
    else if (typeof payload === 'string' && payload) addAttachedFile(payload)
  }
  if (type === 'files' && Array.isArray(payload)) {
    for (const p of payload) addAttachedFile(p && p.path ? p.path : p)
  }
  if (mode.value === 'quick' && !deferIo) loadQuickState()
  composerEl.value && composerEl.value.focusInput()
}
function onEnterEvent(e, opts) {
  pluginHidden.value = false
  const q = window.__pideckEnterQueue
  const i = q ? q.indexOf(e.detail) : -1
  if (i >= 0) q.splice(i, 1)
  handleEnter(e.detail || e, opts)
}

function scheduleIdle(fn, delay = 0) {
  const run = () => {
    if (unmounted) return
    if (typeof requestIdleCallback === 'function') {
      requestIdleCallback(() => { if (!unmounted) fn() }, { timeout: 1000 })
    } else {
      fn()
    }
  }
  const id = setTimeout(run, delay)
  idleTimers.push(id)
  return id
}

let enteredOnMount = false
let enteredGroupId = ''

onMounted(() => {
  window.addEventListener('pideck:enter', onEnterEvent)
  const queued = window.__pideckEnterQueue || []
  if (queued.length) {
    enteredOnMount = true
    while (queued.length) onEnterEvent({ detail: queued[0] }, { deferIo: true })
    enteredGroupId = activeKey.value
  }

  window.utools && window.utools.onPluginOut && window.utools.onPluginOut(isKill => {
    syncDraftInMemory()
    flushDraft()
    if (isKill) {
      if (anyRunning.value) cancelAllRuns()
      if (window.piBridge && window.piBridge.stopRpc) { try { window.piBridge.stopRpc() } catch (_) {} }
      rpcStatus.value = ''
    } else {
      pluginHidden.value = true
      setTimeout(() => { try { notifyPendingApprovals() } catch (_) {} }, 3000)
    }
  })
  window.utools && window.utools.onDbPull && window.utools.onDbPull(() => {
    if (!anyRunning.value) refreshSessionsKeep()
  })

  composerEl.value && composerEl.value.focusInput()
  requestAnimationFrame(() => { composerEl.value && composerEl.value.focusInput() })
  window.addEventListener('keydown', onGlobalKey)
  window.addEventListener('pideck:workbench-save-failed', onWorkbenchSaveFailed)
  document.addEventListener('visibilitychange', onVisibilityChange)
  window.addEventListener('beforeunload', onBeforeUnload)
  initialMountDone = true

  requestAnimationFrame(() => {
    const perf = window.__pideckPerf = window.__pideckPerf || {}
    perf.firstPaint = perfNow()
    if (typeof perf.preloadStart === 'number') perf.toFirstPaintMs = Number((perf.firstPaint - perf.preloadStart).toFixed(2))

    setTimeout(async () => {
      if (unmounted) return
      if (prefsNeedMigration) {
        savePrefsBundle({
          defaultCwd: defaultCwd.value, sendKey: sendKeyMode.value, layout: layout.value,
          mode: mode.value, activeQuickId: activeQuickId.value,
        })
      } else {
        if (mode.value !== initialPrefs.mode || activeQuickId.value !== initialPrefs.activeQuickId) {
          savePrefsPatch({ mode: mode.value, activeQuickId: activeQuickId.value })
        }
      }

      const [cfg, cacheState, drafts] = await Promise.all([
        (window.piBridge && window.piBridge.getConfigAsync)
          ? window.piBridge.getConfigAsync().catch(() => ({}))
          : Promise.resolve((window.piBridge && window.piBridge.getConfig) ? (window.piBridge.getConfig() || {}) : {}),
        hydrateFromCacheAsync(),
        readLocalAsync('pideck.drafts.v1', {}),
      ])
      if (unmounted) return

      engine.value = (cfg && cfg.engine) || 'json'
      refreshSessionsKeep()
      hydrateDrafts(drafts, { enteredOnMount, enteredGroupId })

      perf.hydrated = perfNow()
      if (typeof perf.preloadStart === 'number') perf.toHydratedMs = Number((perf.hydrated - perf.preloadStart).toFixed(2))

      if (mode.value !== 'workbench') {
        loadQuickState()
        perf.envReady = perfNow()
        if (typeof perf.preloadStart === 'number') perf.toEnvReadyMs = Number((perf.envReady - perf.preloadStart).toFixed(2))
        return
      }

      await loadEnvAsync()
      if (unmounted) return
      perf.envReady = perfNow()
      if (typeof perf.preloadStart === 'number') perf.toEnvReadyMs = Number((perf.envReady - perf.preloadStart).toFixed(2))

      if (envInfo.value && envInfo.value.ok) {
        maybePrewarmRpc()
        if (!cacheState.skillsFresh) scheduleIdle(() => loadSkillsAsync(), 60)
        scheduleIdle(() => loadTemplates(), 80)
        if (!cacheState.modelsFresh) scheduleIdle(() => loadModelsAsync(), engine.value === 'rpc' ? 280 : 120)
        if (!cacheState.defaultsFresh && !(defaults.value && (defaults.value.modelId || defaults.value.modelName))) {
          scheduleIdle(() => loadDefaults(), 450)
        }
        scheduleIdle(() => checkDefaultAuth(), 700)
      } else if (!cacheState.skillsFresh) {
        scheduleIdle(() => loadSkillsAsync(), 120)
      }
    }, 0)
  })
})

function onVisibilityChange() {
  pluginHidden.value = !!document.hidden
  if (document.hidden) {
    syncDraftInMemory()
    flushDraft()
    setTimeout(() => { try { notifyPendingApprovals() } catch (_) {} }, 3000)
  }
}
function onBeforeUnload() { syncDraftInMemory(); flushDraft() }

onUnmounted(() => {
  unmounted = true
  for (const id of idleTimers) clearTimeout(id)
  idleTimers = []
  cleanupDraftTimers()
  syncDraftInMemory()
  flushDraft()
  window.removeEventListener('keydown', onGlobalKey)
  window.removeEventListener('pideck:workbench-save-failed', onWorkbenchSaveFailed)
  document.removeEventListener('visibilitychange', onVisibilityChange)
  window.removeEventListener('beforeunload', onBeforeUnload)
  window.removeEventListener('pideck:enter', onEnterEvent)
  resetDeleteConfirm()
})

watch(activeQuickId, id => { if (initialMountDone) savePrefsPatch({ activeQuickId: id }) })

// ---------- 视图桥接：会话采纳 / 草稿会话 / 会话级参数 / ! Shell ----------
function setComposerEl(el) { composerEl.value = el || null }
function setChatEl(el) { chatEl.value = el || null }

function adoptSession(s) {
  if (!s) return
  resetEditing()
  currentSession.value = s
  errorMsg.value = ''
  contextInfo.value = null
  legacyReadOnly.value = false
  resetSessionRisk()
  resetPaging()
  refreshSessionsKeep()
  nextTick(() => scrollChat(true))
  requestAnimationFrame(() => {
    refreshContextStats()
    maybePrewarmRpc()
  })
}

function ensureWorkbenchSession() {
  const cur = currentSession.value
  if (cur && cur.mode === 'workbench') return cur
  if (!activeProject.value.cwd && defaultCwd.value) setActiveProject(defaultCwd.value)
  const cwd = activeProject.value.cwd || defaultCwd.value || ''
  const { config, overrides } = resolveNewSessionConfig(cwd)
  const s = createSession(activeProject.value.key, config, { mode: 'workbench', overrides })
  adoptSession(s)
  return s
}

function requestSessionOption(patch) {
  const p = { ...(patch || {}) }
  ensureWorkbenchSession()
  const s = currentSession.value
  const isYolo = p.approvalMode === 'yolo'
  const isAutoEdit = p.approvalMode === 'auto-edit'
  const risky = isYolo || isAutoEdit || p.toolPreset === 'full' || p.toolPreset === 'edit'
  if (risky) {
    sessionConfirm.value = {
      title: isYolo ? '开启「完全自主（免审批）」？' : isAutoEdit ? '开启「自动放行编辑」？' : '确认放宽当前会话工具权限？',
      message: isYolo
        ? '本会话所有工具将直接执行、不再弹出审批；每次工具调用与文件改动仍完整写入本机审计。可随时切回标准审批。'
        : isAutoEdit
          ? '本会话 edit / write 将自动放行，Shell、MCP 与其它扩展工具仍需逐次审批；所有执行仍写入本机审计。可随时切回标准审批。'
          : '该权限预设允许修改文件或执行命令，发送消息前仍会显示风险确认。',
      detail: [`会话：${s ? (s.title || '未命名') : '新会话'}`, '范围：当前会话'],
      confirmText: '确认开启',
      patch: p,
    }
    return
  }
  onSessionOverride(p)
}

function sendShellCommand(raw) {
  const command = String(raw || '').trim()
  if (!command) return
  const s = ensureWorkbenchSession()
  if (!s) return
  // 合规：不再经 preload 直连执行命令；以普通消息交给 pi 的 bash 工具，走审批门
  const tool = toolForSession(s)
  const list = (tool && Array.isArray(tool.list)) ? tool.list : []
  if (!list.includes('bash') && !list.includes('powershell')) {
    showToast('当前会话未启用 bash/powershell 工具；请在会话权限中开启后再用 ! 执行命令')
    return
  }
  const shellTool = list.includes('bash') ? 'bash' : 'powershell'
  inputText.value = [
    `请使用 ${shellTool} 工具执行下面的命令，并原样返回输出（不要修改命令）：`,
    '',
    shellTool === 'powershell' ? '```powershell' : '```sh',
    command,
    '```',
  ].join('\n')
  nextTick(() => {
    Promise.resolve(send()).catch(e => showToast('发送失败：' + String((e && e.message) || e)))
  })
}

function onQuickGroupsSaved(list) {
  quickGroups.value = (list || []).map(normalizeQuickGroup)
  saveQuickGroups(quickGroups.value)
  if (!quickGroups.value.some(g => g.id === activeQuickId.value)) {
    activeQuickId.value = quickGroups.value[0] ? quickGroups.value[0].id : 'q-chat'
    if (mode.value === 'quick') {
      resetEditing()
      errorMsg.value = ''
      currentSession.value = null
      refreshSessions()
      restoreDraft()
      restoreAttachments()
    }
  }
}
function onDeleteQuickGroup(g) {
  if (!g) return
  if (quickGroups.value.length <= 1) return showToast('至少保留一个快速分组')
  const list = listSessions({ mode: 'quick', groupId: g.id })
  if (list.some(s => runStates.has(s.id))) return showToast('该分组还有任务在运行，请先停止')
  const imgPaths = []
  for (const s of list) {
    const removed = deleteSession(s.id)
    if (removed) imgPaths.push(...collectSessionImagePaths(removed))
  }
  deleteUnreferencedImages(imgPaths)
  quickGroups.value = quickGroups.value.filter(x => x.id !== g.id)
  saveQuickGroups(quickGroups.value)
  deleteGroupAttachments(g.id)
  const activeDeleted = activeQuickId.value === g.id
  if (activeDeleted) {
    activeQuickId.value = quickGroups.value[0] ? quickGroups.value[0].id : 'q-chat'
    savePrefsPatch({ activeQuickId: activeQuickId.value })
  }
  if (mode.value === 'quick') {
    if (activeDeleted) {
      resetEditing()
      currentSession.value = null
      lastSessionByMode.quick = ''
      errorMsg.value = ''
      contextInfo.value = null
      refreshSessions()
      restoreDraft()
      restoreAttachments()
    } else {
      sessions.value = listSessions({ mode: 'quick', groupId: activeQuickId.value })
    }
  }
  showSettings.value = false
  showToast(list.length ? `已删除分组「${g.name}」及 ${list.length} 个对话` : `已删除分组「${g.name}」`)
}

function onWorkbenchDefaultsSaved(next) {
  workbenchDefaults.value = saveWorkbenchDefaults(next || {})
  showToast('工作台默认配置已保存')
}

// ---------- 共享上下文：App 只保留全局状态/设置/生命周期，视图通过 inject 使用 ----------
const viewState = reactive({
  mode, layout, quickGroups, activeQuickId, activeQuickGroup, activeProject, workbenchDefaults,
  activeKey, sessions, allWorkbenchSessions, currentSession, messages,
  visibleMessages, hiddenCount, PAGE_SIZE, usageLine, emptyCopy,
  inputText, images, attachedFiles, files, filesLoading, skills, templates, models, defaults,
  envInfo, piStatus, engine, rpcStatus, showEnvHelp, needModelConfig, onboardingState,
  running, anyRunning, runStates, runningGroupIds, runningSessionIds, quickRunCount, runPhase,
  errorMsg, showSettings, showHistory, previewImage, drawerOpen, drawerTab, notifyEnabled, legacyReadOnly,
  defaultCwd, sendKeyMode, activeCwdLabel, sendKeyChip, isMac,
  contextInfo, compacting, cloning, currentQueuePosition, currentWidgets, piCapabilities,
  currentChangeMsg, currentSubagents, pendingApprovals, approvalCurrent, pendingRiskConfirm,
  riskSummaryText, sessionConfirm, sessionRiskConfirmed, editingMessage,
  quickState, quickProvider, quickConfigured, quickProviderName, quickModelName, quickInvalid,
  deleteConfirmId,
})
const viewActions = {
  send, regenerate, cancel, cancelAllRuns, resolveApproval, confirmRiskSend, cancelRiskSend,
  editUserMessage, cancelEditing, refreshFiles, openDrawer, closeDrawer, switchDrawerTab,
  deleteSessionNow, showToast, copyText, openExternal,
  openSettingsTab, openQuickGroupSettings, setQuickLang,
  updateQuickImageOption, fillChip, newChat, selectGroup, loadSession, requestDeleteSession,
  exportCurrent, openHistory, switchMode, switchHistoryMode, renameSession, setLayout,
  setSendKeyMode, toggleSendKey, readImageFile, addAttachedFile, addImage,
  requestInstallPi, recheckEnv, installPi, compactSession, openForkPicker, doFork, cloneCurrent,
  cancelSubagent, refreshContextStats, continueLegacy, showEarlier, copyGeneratedImage,
  saveGeneratedImage, openPath, setDefaultCwd, pickDefaultCwd, displayCwd, bumpWorkspaceAuth,
  onQuickGroupsSaved, onDeleteQuickGroup, onWorkbenchDefaultsSaved,
  clearQuickHistory, clearWorkbenchHistory, clearImagesOnly, clearAllConversations,
  onSessionOverride, requestSessionOption, confirmSessionOverride, onConfigSaved,
  refreshSessionsKeep, adoptSession, ensureWorkbenchSession, sendShellCommand,
  setComposerEl, setChatEl, flagsForSession,
  syncActiveDrafts, restoreActiveDrafts, refreshProjectResources,
}
provide('pideck', { state: viewState, actions: viewActions })


  return {
    workbenchDefaults,
    activeProject,
    setActiveProject,
    initialPrefs,
    prefsNeedMigration,
    initialMode,
    mode,
    quickGroups,
    resolvedQuickId,
    activeQuickId,
    activeQuickGroup,
    activeKey,
    APP_HEIGHT,
    sessions,
    currentSession,
    lastSessionByMode,
    messages,
    PAGE_SIZE,
    visibleCount,
    hiddenCount,
    visibleMessages,
    showEarlier,
    resetPaging,
    inputText,
    files,
    filesLoading,
    runStates,
    running,
    anyRunning,
    runningGroupIds,
    quickRunCount,
    runningSessionIds,
    runPhase,
    errorMsg,
    showSettings,
    showHistory,
    previewImage,
    drawerOpen,
    drawerTab,
    notifyEnabled,
    pluginHidden,
    legacyReadOnly,
    settingsModalEl,
    chatEl,
    composerEl,
    isMac,
    initialMountDone,
    unmounted,
    idleTimers,
    scrollScheduled,
    filesReqSeq,
    toast,
    showToast,
    copyText,
    deleteConfirmId,
    confirmDelete,
    resetDeleteConfirm,
    images,
    attachedFiles,
    editingMessage,
    saveAttachments,
    restoreAttachments,
    loadAttachmentsFor,
    clearAttachments,
    deleteGroupAttachments,
    addImage,
    addAttachedFile,
    readImageFile,
    waitPendingImageReads,
    editUserMessage,
    cancelEditing,
    resetEditing,
    getEditingIndex,
    syncDraftInMemory,
    flushDraft,
    clearActiveDraft,
    restoreDraft,
    hydrateDrafts,
    cleanupDraftTimers,
    openDrawer,
    closeDrawer,
    switchDrawerTab,
    resetFilePanel,
    setNotifyEnabled,
    defaultAuthOk,
    needModelConfig,
    onboardingState,
    checkDefaultAuth,
    openSettingsTab,
    openQuickGroupSettings,
    effectiveProjectCwd,
    workspaceAuthRev,
    bumpWorkspaceAuth,
    defaultCwd,
    setDefaultCwd,
    pickDefaultCwd,
    sendKeyMode,
    setSendKeyMode,
    displayCwd,
    clearCwdDisplayCache,
    layout,
    setLayout,
    models,
    skills,
    piStatus,
    engine,
    rpcStatus,
    defaults,
    envInfo,
    showEnvHelp,
    hydrateFromCacheAsync,
    loadDefaults,
    loadModelsAsync,
    refreshModels,
    loadSkillsAsync,
    loadEnvAsync,
    recheckEnv,
    installPi,
    prewarmActive,
    openPath,
    openExternal,
    activeCwdLabel,
    templates,
    loadTemplates,
    sendKeyChip,
    toggleSendKey,
    maybePrewarmRpc,
    ensureWorkbenchEnv,
    scrollChat,
    scrollChatThrottled,
    restartEngineForConfig,
    contextInfo,
    compacting,
    showForkPicker,
    forkMessages,
    forkLoading,
    forking,
    cloning,
    sessionRiskConfirmed,
    pendingRiskConfirm,
    sessionConfirm,
    pendingApprovals,
    approvalCurrent,
    currentQueuePosition,
    currentWidgets,
    piCapabilities,
    currentChangeMsg,
    currentSubagents,
    riskSummaryText,
    newRunState,
    scheduleRunFlush,
    finalizeRun,
    notifyBackground,
    flagsForSession,
    toolForSession,
    cancelSubagent,
    refreshContextStats,
    compactSession,
    openForkPicker,
    doFork,
    cloneCurrent,
    resolveApproval,
    notifyPendingApprovals,
    resetSessionRisk,
    cancelRiskSend,
    wasPendingRegenerate,
    sendWorkbench,
    regenerateWorkbench,
    cancel,
    cancelAllRuns,
    onSessionOverride,
    requestInstallPi,
    confirmSessionOverride,
    onConfigSaved,
    quickState,
    quickProvider,
    quickConfigured,
    quickProviderName,
    quickModelName,
    quickInvalid,
    loadQuickState,
    onQuickStateUpdated,
    copyGeneratedImage,
    saveGeneratedImage,
    sendQuick,
    regenerateQuick,
    historySessions,
    allWorkbenchSessions,
    refreshSessions,
    refreshSessionsKeep,
    openHistory,
    loadSession,
    switchMode,
    switchHistoryMode,
    selectGroup,
    newChat,
    deleteUnreferencedImages,
    removeSession,
    renameSession,
    exportCurrent,
    clearQuickHistory,
    clearWorkbenchHistory,
    clearImagesOnly,
    clearAllConversations,
    continueLegacy,
    removePiSessionFiles,
    requestDeleteSession,
    deleteSessionNow,
    confirmRiskSend,
    send,
    regenerate,
    WORKBENCH_EMPTY_COPY,
    QUICK_EMPTY_COPY,
    emptyCopy,
    setQuickLang,
    updateQuickImageOption,
    fillChip,
    refreshFiles,
    usageLine,
    onEsc,
    onGlobalKey,
    onWorkbenchSaveFailed,
    handleEnter,
    onEnterEvent,
    scheduleIdle,
    enteredOnMount,
    enteredGroupId,
    onVisibilityChange,
    onBeforeUnload,
    setComposerEl,
    setChatEl,
    adoptSession,
    ensureWorkbenchSession,
    requestSessionOption,
    sendShellCommand,
    onQuickGroupsSaved,
    onDeleteQuickGroup,
    onWorkbenchDefaultsSaved,
    viewState,
    viewActions,
  }
}

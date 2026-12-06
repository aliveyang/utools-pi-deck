<script setup>
import { ref, reactive, computed, onMounted, onUnmounted, nextTick, watch } from 'vue'
import { loadGroups, saveGroups, saveActiveId } from './groups.js'
import { readCacheMetaAsync, readLocalAsync, writeCache, loadPrefsBundle, savePrefsBundle, savePrefsPatch } from './storage.js'
import { toolSummary, sendKeyLabel } from './constants.js'
import { perfNow } from './utils.js'
import { loadQuickGroups, saveQuickGroups, normalizeQuickGroup } from './quick/groups.js'
import Icon from './components/Icon.vue'
import Sidebar from './components/Sidebar.vue'
import TopRail from './components/TopRail.vue'
import StatusReadout from './components/StatusReadout.vue'
import QuickStatus from './components/QuickStatus.vue'
import TurnList from './components/TurnList.vue'
import Composer from './components/Composer.vue'
import QuickImageComposer from './components/QuickImageComposer.vue'
import WorkbenchBar from './components/WorkbenchBar.vue'
import WorkbenchDrawer from './components/WorkbenchDrawer.vue'
import SessionControls from './components/SessionControls.vue'
import ForkPicker from './components/ForkPicker.vue'
import ConfirmModal from './components/ConfirmModal.vue'
import EnvBanner from './components/EnvBanner.vue'
import HistoryDrawer from './components/HistoryDrawer.vue'
import SettingsModal from './components/SettingsModal.vue'
import { listSessions, deleteSession, collectSessionImagePaths } from './sessions.js'
import { useToast } from './composables/useToast.js'
import { usePrefs } from './composables/usePrefs.js'
import { usePiEnv } from './composables/usePiEnv.js'
import { useConfirm } from './composables/useConfirm.js'
import { useDraftsAndAttachments } from './composables/useDraftsAndAttachments.js'
import { useWorkbenchRunner } from './composables/useWorkbenchRunner.js'
import { useQuickRunner } from './composables/useQuickRunner.js'
import { useSessionManager } from './composables/useSessionManager.js'

const groups = ref(loadGroups())
const { prefs: initialPrefs, needsMigration: prefsNeedMigration } = loadPrefsBundle()

function matchGroupIdForEnterCode(code, list) {
  if (code === 'translate') {
    const t = list.find(g => g.kind === 'translate' || g.id === 'translate' || g.name === '翻译')
    return t ? t.id : ''
  }
  if (code === 'chat' || code === 'agent') {
    const t = list.find(g => g.kind === code || g.id === code)
    return t ? t.id : ''
  }
  return ''
}

const queuedEnterInit = typeof window !== 'undefined' ? window.__pideckEnterQueue : null
const initEnterTarget = (queuedEnterInit && queuedEnterInit.length)
  ? matchGroupIdForEnterCode(String((queuedEnterInit[queuedEnterInit.length - 1] || {}).code || ''), groups.value)
  : ''
const resolvedInitId = initEnterTarget || (groups.value.some(g => g.id === initialPrefs.activeId) ? initialPrefs.activeId : (groups.value[0] && groups.value[0].id) || 'chat')
const activeId = ref(resolvedInitId)
const workbenchGroup = computed(() => groups.value.find(g => g.id === activeId.value) || groups.value[0])

const initialMode = initialPrefs.mode || (prefsNeedMigration ? 'workbench' : 'quick')
const mode = ref(initialMode)
const quickGroups = ref(loadQuickGroups())
const resolvedQuickId = quickGroups.value.some(g => g.id === initialPrefs.activeQuickId)
  ? initialPrefs.activeQuickId
  : ((quickGroups.value[0] && quickGroups.value[0].id) || 'q-chat')
const activeQuickId = ref(resolvedQuickId)
const activeQuickGroup = computed(() => quickGroups.value.find(g => g.id === activeQuickId.value) || quickGroups.value[0])
const activeGroup = computed(() => mode.value === 'quick' ? activeQuickGroup.value : workbenchGroup.value)
const visibleGroups = computed(() => mode.value === 'quick' ? quickGroups.value : groups.value)
const visibleActiveId = computed(() => mode.value === 'quick' ? activeQuickId.value : activeId.value)
const activeKey = computed(() => visibleActiveId.value)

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
let filePreviewSeq = 0
const filePreview = ref(null)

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
  if (drawerTab.value !== 'files') closeFilePreview()
  else refreshFiles()
}
async function previewWorkspaceFile(rel) {
  if (!window.piBridge || !window.piBridge.readWorkspaceFile) return showToast('当前环境不支持文件预览')
  const seq = ++filePreviewSeq
  filePreview.value = { path: rel, loading: true, text: '', error: '' }
  try {
    const r = await window.piBridge.readWorkspaceFile(effectiveGroupCwd(activeGroup.value), rel)
    if (seq !== filePreviewSeq) return
    filePreview.value = r && r.ok
      ? { path: rel, loading: false, text: r.text, size: r.size, error: '' }
      : { path: rel, loading: false, text: '', error: (r && r.error) || '读取失败' }
  } catch (e) {
    if (seq !== filePreviewSeq) return
    filePreview.value = { path: rel, loading: false, text: '', error: String((e && e.message) || e) }
  }
}
function closeFilePreview() { filePreviewSeq++; filePreview.value = null }
function resetFilePanel() {
  filesReqSeq++
  files.value = []
  filesLoading.value = false
  closeFilePreview()
  if (drawerOpen.value && drawerTab.value === 'files' && mode.value === 'workbench') refreshFiles()
}
function revealWorkspacePath(rel) {
  if (!window.piBridge || !window.piBridge.revealWorkspacePath) return showToast('当前环境不支持打开文件夹')
  if (!window.piBridge.revealWorkspacePath(effectiveGroupCwd(activeGroup.value), rel || '')) showToast('无法打开该位置')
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
function effectiveGroupCwd(g) {
  if (mode.value === 'quick') return ''
  return (g && g.cwd) || defaultCwd.value || ''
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
  getCwd: () => effectiveGroupCwd(activeGroup.value),
  getLean: () => flagsForSession(currentSession.value),
  showToast,
  copyText,
})

const activeCwdLabel = computed(() => displayCwd(activeGroup.value && activeGroup.value.cwd))
const templates = ref([])
async function loadTemplates() {
  if (mode.value !== 'workbench' || !window.piBridge || !window.piBridge.listTemplatesAsync) {
    templates.value = []
    return
  }
  try {
    templates.value = (await window.piBridge.listTemplatesAsync(effectiveGroupCwd(activeGroup.value))) || []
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
  flagsForSession, cancelSubagent, refreshContextStats, compactSession,
  openForkPicker, doFork, cloneCurrent, resolveApproval,
  resetSessionRisk, cancelRiskSend, wasPendingRegenerate,
  sendWorkbench, regenerateWorkbench, cancel, cancelAllRuns,
  onSessionOverride, requestInstallPi, confirmSessionOverride, onConfigSaved,
} = useWorkbenchRunner({
  mode, groups, activeId, activeGroup, activeQuickGroup,
  currentSession, sessions, runStates, inputText, images, attachedFiles,
  errorMsg, notifyEnabled, envInfo, skills, composerEl,
  effectiveGroupCwd, prewarmActive, showToast, scrollChat, scrollChatThrottled,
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
  historySessions, refreshSessions, refreshSessionsKeep, openHistory,
  loadSession, switchMode, switchHistoryMode, selectGroup, newChat,
  deleteUnreferencedImages, removeSession, renameSession, exportCurrent,
  clearQuickHistory, clearWorkbenchHistory, clearImagesOnly, clearAllConversations,
  continueLegacy, removePiSessionFiles,
} = useSessionManager({
  mode, groups, activeId, quickGroups, activeQuickId, activeKey,
  currentSession, sessions, runStates, errorMsg, showHistory,
  legacyReadOnly, contextInfo, inputText, images, attachedFiles,
  composerEl, lastSessionByMode, showToast, resetPaging, scrollChat,
  syncDraftInMemory, flushDraft, saveAttachments, loadAttachmentsFor,
  restoreDraft, restoreAttachments, resetEditing, resetFilePanel,
  resetSessionRisk, loadQuickState, ensureWorkbenchEnv,
  refreshContextStats, loadTemplates, maybePrewarmRpc,
})

function requestDeleteSession(id) { confirmDelete(id, () => removeSession(id)) }
function confirmRiskSend() {
  sessionRiskConfirmed.value = true
  pendingRiskConfirm.value = false
  if (wasPendingRegenerate()) regenerate()
  else send()
}
function send() { return mode.value === 'quick' ? sendQuick() : sendWorkbench(legacyReadOnly) }
function regenerate() { return mode.value === 'quick' ? regenerateQuick() : regenerateWorkbench(legacyReadOnly) }

const EMPTY_COPY = {
  chat: { desc: '纯文本对话，不带工具和项目规范', chips: ['解释这段代码', '给这个函数起个名字', '把这段话写得更简洁'] },
  translate: { desc: '自动识别中英文并互译，只输出译文', chips: ['帮我把下面这段技术文档翻成英文：\n', 'Translate the following paragraph:\n'] },
  agent: { desc: '默认只读工具，可在分组设置中按需放开编辑与命令执行', chips: ['看看这个项目的结构', '帮我定位这个报错', '写个脚本整理下载目录'] },
}
const QUICK_EMPTY_COPY = {
  chat: { desc: '不依赖 Node / pi 的快速对话，配置一次 API Key 即可使用', chips: ['解释一下这段代码', '帮我把这段话写得更简洁', '列一个周末旅行清单'] },
  translate: { desc: '选中或粘贴文本即可翻译，默认中英互译，只输出译文', chips: ['把下面这段技术文档翻成英文：\n', 'Translate the following paragraph:\n'] },
  image: { desc: '输入提示词生成本地图片，结果可预览、复制、另存与重生成', chips: ['一只在雨里散步的橘子猫，水彩风格', '极简风格的 PiDeck 插件图标'] },
}
const emptyCopy = computed(() => {
  const g = activeGroup.value || {}
  if (mode.value === 'quick') {
    const base = QUICK_EMPTY_COPY[g.kind] || QUICK_EMPTY_COPY.chat
    if (g.kind === 'translate' && !g.targetLang) return { desc: '自动判断源语言并翻译为对应语言，只输出译文', chips: base.chips }
    if (g.kind === 'translate' && g.targetLang && g.targetLang !== '中英互译') {
      return { desc: `把内容翻译成${g.targetLang}，只输出译文`, chips: [`把下面内容翻译成${g.targetLang}：\n`] }
    }
    return base
  }
  const base = EMPTY_COPY[g.kind] || EMPTY_COPY.chat
  if (g.kind === 'translate' && g.targetLang && g.targetLang !== '中英互译') {
    return { desc: `把内容翻译成${g.targetLang}，只输出译文`, chips: [`把下面内容翻译成${g.targetLang}：\n`, '翻译下面这段话：\n'] }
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
  const cwd = effectiveGroupCwd(activeGroup.value)
  const isCurrent = () => seq === filesReqSeq && cwd === effectiveGroupCwd(activeGroup.value)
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
    const t = groups.value.find(g => g.kind === 'agent' || g.id === 'agent')
    activeId.value = t ? t.id : (groups.value[0] && groups.value[0].id) || activeId.value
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
          activeId: activeId.value, mode: mode.value, activeQuickId: activeQuickId.value,
        })
      } else {
        if (activeId.value !== initialPrefs.activeId) saveActiveId(activeId.value)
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

function onVisibilityChange() { if (document.hidden) { syncDraftInMemory(); flushDraft() } }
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

watch(activeId, id => { if (initialMountDone) saveActiveId(id) })
watch(activeQuickId, id => { if (initialMountDone) savePrefsPatch({ activeQuickId: id }) })

function onSaveGroup(next, silent, opts) {
  const forceRefreshEnv = !!(opts && opts.forceRefreshEnv)
  const idx = groups.value.findIndex(g => g.id === next.id)
  const prev = idx >= 0 ? groups.value[idx] : null
  const permChanged = !prev || toolSummary(prev.tool) !== toolSummary(next.tool)
  const cwdChanged = !prev || (prev.cwd || '') !== (next.cwd || '')

  if (idx >= 0) groups.value.splice(idx, 1, next)
  else groups.value.push(next)
  saveGroups(groups.value)
  if (!silent) showToast('设置已保存')
  const prevExt = !!(prev && prev.tool && prev.tool.ext)
  const nextExt = !!(next && next.tool && next.tool.ext)
  if (prev && prevExt !== nextExt && window.piBridge && window.piBridge.auditExtensionChange) {
    try {
      window.piBridge.auditExtensionChange({
        action: nextExt ? 'enable' : 'disable',
        groupName: next.name || '',
        cwd: effectiveGroupCwd(next),
      })
    } catch (_) {}
  }
  if (cwdChanged || permChanged || forceRefreshEnv) {
    if (cwdChanged || forceRefreshEnv) clearCwdDisplayCache()
    loadSkillsAsync()
    resetFilePanel()
  }
  if (next.id === activeId.value) {
    const curCwd = effectiveGroupCwd(next)
    if (errorMsg.value && errorMsg.value.includes('尚未在本机授权') && (!curCwd || !window.piBridge || !window.piBridge.isWorkspaceApproved || window.piBridge.isWorkspaceApproved(curCwd))) {
      errorMsg.value = ''
    }
    if (permChanged || cwdChanged || forceRefreshEnv) {
      resetSessionRisk()
      maybePrewarmRpc()
    }
  }
}
function onQuickUpdateGroup(patch, opts) {
  if (!activeGroup.value) return
  onSaveGroup({ ...activeGroup.value, ...patch }, true, opts)
  showToast('已更新当前分组配置')
}
function pickGroupCwd() {
  if (!activeGroup.value) return
  if (window.utools && typeof window.utools.showOpenDialog === 'function' && window.piBridge && window.piBridge.pickFolder) {
    const dir = window.piBridge.pickFolder()
    if (dir) {
      bumpWorkspaceAuth()
      onQuickUpdateGroup({ cwd: dir }, { forceRefreshEnv: true })
    }
    return
  }
  openSettingsTab('groups', { editGroupId: activeGroup.value.id })
}
function onDeleteGroup(g) {
  if (groups.value.length <= 1) return
  const list = listSessions(g.id)
  if (list.some(s => runStates.has(s.id))) return showToast('该分组还有任务在运行，请先停止')
  const imgPaths = []
  const piSessionIds = []
  for (const s of list) {
    const removed = deleteSession(s.id)
    if (removed) imgPaths.push(...collectSessionImagePaths(removed))
    if (s.piSessionId) piSessionIds.push(s.piSessionId)
  }
  removePiSessionFiles(piSessionIds)
  deleteUnreferencedImages(imgPaths)
  groups.value = groups.value.filter(x => x.id !== g.id)
  saveGroups(groups.value)
  deleteGroupAttachments(g.id)
  const activeDeleted = activeId.value === g.id
  if (activeDeleted) {
    activeId.value = groups.value[0].id
    saveActiveId(activeId.value)
    lastSessionByMode.workbench = ''
  }
  if (mode.value === 'workbench') {
    if (activeDeleted) {
      errorMsg.value = ''
      contextInfo.value = null
      refreshSessions()
    } else {
      sessions.value = listSessions(activeId.value)
    }
  }
  showSettings.value = false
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
</script>

<template>
  <div class="app" :class="'layout-' + layout">
    <EnvBanner
      v-if="mode === 'workbench'"
      :pi-status="piStatus"
      :env-info="envInfo"
      :show-env-help="showEnvHelp"
      :needs-config="needModelConfig"
      @toggle-help="showEnvHelp = !showEnvHelp"
      @recheck="recheckEnv"
      @install-pi="requestInstallPi"
      @config="openSettingsTab('diag')"
      @open-link="openExternal"
      @copy-cmd="copyText"
      @open-path="openPath"
    />

    <div class="shell">
      <Sidebar
        v-if="layout === 'classic'"
        :groups="visibleGroups"
        :active-id="visibleActiveId"
        :sessions="sessions"
        :current-session-id="currentSession ? currentSession.id : ''"
        :confirm-delete-id="deleteConfirmId"
        :mode="mode"
        :running-group-ids="runningGroupIds"
        :running-session-ids="runningSessionIds"
        @new-chat="newChat"
        @select-group="selectGroup"
        @load-session="loadSession"
        @request-delete-session="requestDeleteSession"
        @export-current="exportCurrent"
        @open-history="openHistory"
        @open-settings="showSettings = true"
        @switch-layout="setLayout('console')"
        @switch-mode="switchMode"
      />

      <div class="shell-main">
        <TopRail
          v-if="layout === 'console'"
          :groups="visibleGroups"
          :active-id="visibleActiveId"
          :mode="mode"
          :running-group-ids="runningGroupIds"
          @select-group="selectGroup"
          @new-chat="newChat"
          @open-history="openHistory"
          @export-current="exportCurrent"
          @switch-layout="setLayout('classic')"
          @open-settings="showSettings = true"
          @switch-mode="switchMode"
        />

        <header v-else class="panel-head">
          <span class="panel-title">{{ activeGroup && activeGroup.name }}</span>
          <QuickStatus
            v-if="mode === 'quick'"
            :provider-name="quickProviderName"
            :model-name="quickModelName"
            :invalid="quickInvalid"
            :configured="quickConfigured"
            @open="openQuickGroupSettings"
          />
          <StatusReadout
            v-else-if="activeGroup"
            variant="header"
            :group="activeGroup"
            :models="models"
            :defaults="defaults"
            :cwd-label="activeCwdLabel"
            :rpc-status="rpcStatus"
            :disabled="running"
            @update-group="onQuickUpdateGroup"
            @pick-cwd="pickGroupCwd"
            @open-group-settings="openSettingsTab('groups', { editGroupId: activeGroup.id })"
          />
        </header>

        <div ref="chatEl" class="chat">
          <TurnList
            :variant="layout"
            :session-id="currentSession ? currentSession.id : ''"
            :visible="visibleMessages"
            :total="messages.length"
            :hidden-count="hiddenCount"
            :page-size="PAGE_SIZE"
            :running="running"
            :run-phase="runPhase"
            :usage="usageLine"
            :error="errorMsg"
            :empty-desc="emptyCopy.desc"
            :chips="emptyCopy.chips"
            :send-key-chip="sendKeyChip"
            :onboarding-state="mode === 'workbench' ? onboardingState : ''"
            :env-info="envInfo"
            :quick-mode="mode === 'quick'"
            :can-edit="mode === 'quick' && !(activeQuickGroup && activeQuickGroup.kind === 'image')"
            @earlier="showEarlier"
            @chip="fillChip"
            @copy="copyText"
            @link="openExternal"
            @preview="previewImage = $event"
            @regenerate="regenerate"
            @install-pi="requestInstallPi"
            @open-config="openSettingsTab('diag')"
            @recheck-env="recheckEnv"
            @copy-image="copyGeneratedImage"
            @save-image="saveGeneratedImage"
            @edit="editUserMessage"
            @cancel-subagent="cancelSubagent"
          />
        </div>

        <SessionControls
          v-if="mode === 'workbench' && currentSession && currentSession.mode === 'workbench'"
          :session="currentSession"
          :group="activeGroup"
          :models="models"
          :defaults="defaults"
          :disabled="running"
          @change="onSessionOverride"
        />

        <div v-if="mode === 'workbench' && currentWidgets.length" class="wb-widget">
          <div v-for="(line, i) in currentWidgets" :key="i" class="wb-widget-line">{{ line }}</div>
        </div>

        <div v-if="mode === 'workbench' && currentSession && legacyReadOnly" class="readonly-banner">
          <span>该历史会话没有本机 Pi 会话文件，仅可查看（旧版工作台记录）。</span>
          <button class="mini-btn" @click="continueLegacy">新上下文继续</button>
        </div>

        <WorkbenchBar
          v-if="mode === 'workbench'"
          :context="contextInfo"
          :running-count="runStates.size"
          :max-count="2"
          :current-running="running"
          :queue-position="currentQueuePosition"
          :compacting="compacting"
          :cloning="cloning"
          :can-fork="!!(currentSession && currentSession.mode === 'workbench' && currentSession.piSessionId)"
          :approval-count="pendingApprovals.length"
          :subagent-count="currentSubagents.filter(a => a.status === 'running').length"
          :change-count="currentChangeMsg && currentChangeMsg.gitChanges ? currentChangeMsg.gitChanges.changedCount : 0"
          :caps="piCapabilities"
          @compact="compactSession"
          @stop-all="cancelAllRuns"
          @fork="openForkPicker"
          @clone="cloneCurrent"
          @open-drawer="openDrawer"
        />

        <div v-if="mode === 'quick' && quickRunCount" class="quick-run-bar">
          <span>{{ quickRunCount }} 个任务运行中</span>
          <button class="mini-btn" @click="cancelAllRuns">全部停止</button>
        </div>

        <Composer
          v-if="mode === 'workbench' || !(activeQuickGroup && activeQuickGroup.kind === 'image')"
          ref="composerEl"
          v-model="inputText"
          :variant="layout"
          :images="images"
          :attached-files="attachedFiles"
          :skills="mode === 'quick' ? [] : skills"
          :templates="mode === 'quick' ? [] : templates"
          :files="mode === 'quick' ? [] : files"
          :files-loading="filesLoading"
          :active-group="activeGroup"
          :models="models"
          :defaults="defaults"
          :cwd-label="activeCwdLabel"
          :rpc-status="rpcStatus"
          :running="running"
          :send-key-mode="sendKeyMode"
          :is-mac="isMac"
          :pending-risk-confirm="pendingRiskConfirm"
          :active-risk-summary="riskSummaryText"
          :quick-mode="mode === 'quick'"
          :quick-kind="activeQuickGroup ? activeQuickGroup.kind : 'chat'"
          :quick-provider-name="quickProviderName"
          :quick-model-name="quickModelName"
          :quick-invalid="quickInvalid"
          :quick-configured="quickConfigured"
          :target-lang="activeQuickGroup ? (activeQuickGroup.targetLang || '') : '中英互译'"
          :pending-approval="mode === 'workbench' ? approvalCurrent : null"
          :can-steer="mode === 'workbench' && piCapabilities.ok"
          :editing-message="editingMessage"
          @send="send"
          @cancel="cancel"
          @confirm-risk="confirmRiskSend"
          @cancel-risk="cancelRiskSend"
          @read-image-file="readImageFile"
          @remove-image="images.splice($event, 1)"
          @add-file="addAttachedFile"
          @remove-file="attachedFiles.splice($event, 1)"
          @request-files="refreshFiles"
          @preview="previewImage = $event"
          @toggle-send-key="toggleSendKey"
          @update-group="onQuickUpdateGroup"
          @pick-cwd="pickGroupCwd"
          @open-group-settings="mode === 'quick' ? openQuickGroupSettings() : (activeGroup && openSettingsTab('groups', { editGroupId: activeGroup.id }))"
          @open-quick-settings="openQuickGroupSettings"
          @set-target-lang="setQuickLang"
          @resolve-approval="resolveApproval"
          @cancel-edit="cancelEditing"
          @notify="showToast"
        />

        <QuickImageComposer
          v-if="mode === 'quick' && activeQuickGroup && activeQuickGroup.kind === 'image'"
          v-model="inputText"
          :variant="layout"
          :size="activeQuickGroup.size || '1024x1024'"
          :n="activeQuickGroup.n || 1"
          :running="running"
          :configured="quickConfigured && !!quickModelName"
          :provider-name="quickProviderName"
          :model-name="quickModelName"
          :send-key-mode="sendKeyMode"
          :is-mac="isMac"
          @update:size="updateQuickImageOption('size', $event)"
          @update:n="updateQuickImageOption('n', $event)"
          @send="send"
          @cancel="cancel"
          @open-settings="openQuickGroupSettings"
        />

        <WorkbenchDrawer
          v-if="mode === 'workbench'"
          :open="drawerOpen"
          :tab="drawerTab"
          :context="contextInfo"
          :session="currentSession"
          :change-msg="currentChangeMsg"
          :files="files"
          :files-loading="filesLoading"
          :file-preview="filePreview"
          :subagents="currentSubagents"
          :approvals="pendingApprovals"
          :compacting="compacting"
          :session-running="running"
          :caps="piCapabilities"
          @close="closeDrawer"
          @switch-tab="switchDrawerTab"
          @compact="compactSession"
          @resolve-approval="resolveApproval"
          @cancel-subagent="cancelSubagent"
          @preview-file="previewWorkspaceFile"
          @close-preview="closeFilePreview"
          @reveal-path="revealWorkspacePath"
          @refresh-files="refreshFiles"
        />
      </div>
    </div>

    <HistoryDrawer
      v-if="showHistory"
      :sessions="historySessions"
      :current-session-id="currentSession ? currentSession.id : ''"
      :confirm-delete-id="deleteConfirmId"
      :mode="mode"
      :running-session-ids="runningSessionIds"
      @close="showHistory = false"
      @select="loadSession"
      @request-remove="requestDeleteSession"
      @switch-mode="switchHistoryMode"
      @rename="renameSession"
    />

    <SettingsModal
      v-if="showSettings"
      ref="settingsModalEl"
      :groups="groups"
      :models="models"
      :skills="skills"
      :defaults="defaults"
      :env-info="envInfo"
      :layout="layout"
      :default-cwd="defaultCwd"
      :send-key-mode="sendKeyMode"
      :is-mac="isMac"
      :display-cwd="displayCwd"
      :workspace-auth-rev="workspaceAuthRev"
      :quick-state="quickState"
      :quick-groups="quickGroups"
      :notify-enabled="notifyEnabled"
      @close="showSettings = false"
      @set-layout="setLayout"
      @set-default-cwd="setDefaultCwd"
      @pick-default-cwd="pickDefaultCwd"
      @set-send-key-mode="setSendKeyMode"
      @save-group="onSaveGroup"
      @delete-group="onDeleteGroup"
      @workspace-authorized="bumpWorkspaceAuth"
      @refresh-models="refreshModels"
      @open-path="openPath"
      @recheck-env="recheckEnv"
      @install-pi="requestInstallPi"
      @clear-all-sessions="clearAllConversations"
      @clear-quick-sessions="clearQuickHistory"
      @clear-workbench-sessions="clearWorkbenchHistory"
      @clear-images="clearImagesOnly"
      @config-saved="onConfigSaved"
      @quick-updated="onQuickStateUpdated"
      @quick-groups="onQuickGroupsSaved"
      @delete-quick-group="onDeleteQuickGroup"
      @set-notify="setNotifyEnabled"
      @notify="showToast"
      @copy-cmd="copyText"
      @open-link="openExternal"
    />

    <div v-if="previewImage" class="lightbox" @click.self="previewImage = ''">
      <button class="lightbox-close" @click="previewImage = ''" title="关闭（Esc）"><Icon name="close" :size="16" /></button>
      <img :src="previewImage" alt="图片预览" @click.stop />
    </div>

    <ForkPicker
      v-if="showForkPicker"
      :messages="forkMessages"
      :loading="forkLoading"
      :forking="forking"
      @close="showForkPicker = false"
      @pick="doFork"
    />

    <ConfirmModal
      :open="!!sessionConfirm"
      :title="sessionConfirm ? sessionConfirm.title : ''"
      :message="sessionConfirm ? sessionConfirm.message : ''"
      :detail="sessionConfirm ? sessionConfirm.detail : []"
      :confirm-text="sessionConfirm && sessionConfirm.confirmText ? sessionConfirm.confirmText : '确认启用'"
      danger
      @confirm="confirmSessionOverride"
      @cancel="sessionConfirm = null"
    />

    <div v-if="toast" class="toast">{{ toast }}</div>
  </div>
</template>

<style src="./main.css"></style>

<script setup>
import { ref, reactive, computed, onMounted, onUnmounted, nextTick, watch } from 'vue'
import { loadGroups, saveGroups, saveActiveId, loadDrafts, saveDrafts, TOOL_PRESETS } from './groups.js'
import { readCacheMetaAsync, readLocalAsync, writeCache, loadPrefsBundle, savePrefsBundle, savePrefsPatch } from './storage.js'
import { isRiskyTool, activeRiskSummary, toolSummary, sendKeyLabel, PI_INSTALL_CMD, parseApprovalTitle } from './constants.js'
import { loadQuickGroups, saveQuickGroups, normalizeQuickGroup, resolveQuickModel } from './quick/groups.js'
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
import {
  listSessions, getSession, createSession, updateSession, deleteSession,
  clearAllSessions, clearSessionsByMode, collectSessionImagePaths, titleFromText, exportMarkdown,
} from './sessions.js'
import { useToast } from './composables/useToast.js'
import { usePrefs } from './composables/usePrefs.js'
import { usePiEnv } from './composables/usePiEnv.js'
import { useConfirm } from './composables/useConfirm.js'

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

// 双模式：快速模式与工作台共享外壳，分组/会话/存储互不污染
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

// 工作台进入时加高，回到快速模式时恢复 uTools 默认高度
const APP_HEIGHT = { quick: 544, workbench: 760 }
watch(mode, m => {
  try {
    if (typeof window !== 'undefined' && window.utools && typeof window.utools.setExpandHeight === 'function') {
      window.utools.setExpandHeight(m === 'workbench' ? APP_HEIGHT.workbench : APP_HEIGHT.quick)
    }
  } catch (_) {}
}, { immediate: true })

// 快速供应商状态（Key 只回传 hasKey）
const quickState = ref({ version: 1, activeId: '', providers: [], presets: [] })
const quickProvider = computed(() => {
  const g = activeQuickGroup.value
  if (!g) return null
  const id = g.providerId || quickState.value.activeId
  return quickState.value.providers.find(p => p.id === id) || null
})
const quickConfigured = computed(() => !!(quickProvider.value && (quickProvider.value.hasKey || quickProvider.value.optionalKey)))
const quickProviderName = computed(() => (quickProvider.value && quickProvider.value.name) || '')
const quickModelName = computed(() => resolveQuickModel(activeQuickGroup.value, quickProvider.value))
const quickInvalid = computed(() => !!(activeQuickGroup.value && activeQuickGroup.value.providerId && !quickProvider.value))
function loadQuickState() {
  try {
    if (window.piBridge && window.piBridge.quickState) quickState.value = window.piBridge.quickState() || quickState.value
  } catch (_) {}
}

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
const images = ref([])
const attachedFiles = ref([])
// 附件按分组缓存，切换分组/模式时不串台，也不丢失未发送内容
const attachmentCache = new Map()
let editSnapshot = null
const files = ref([])
const filesLoading = ref(false)
// 编辑历史用户消息（快速模式）：发送时从该条起截断并重新生成
let editingIndex = -1
const editingMessage = ref(false)
// 工作台运行态：按会话隔离，支持两路并行、后台继续与排队
const runStates = reactive(new Map()) // sessionId -> run state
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
const sessionConfirm = ref(null)
const notifyEnabled = ref(initialPrefs.notify !== false)
const legacyReadOnly = ref(false)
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
const filePreview = ref(null)
let filePreviewSeq = 0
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
function closeFilePreview() {
  filePreviewSeq++
  filePreview.value = null
}
// 文件面板整体失效：切分组 / 切换工作区 / 关闭抽屉时调用，
// 同时递增请求序号，丢弃在途的文件列表与预览请求，避免旧工作区结果回填。
function resetFilePanel() {
  filesReqSeq++
  files.value = []
  filesLoading.value = false
  closeFilePreview()
  // 抽屉正停在「文件」页时，用新工作区重新拉取，避免清空后一直显示空列表
  if (drawerOpen.value && drawerTab.value === 'files' && mode.value === 'workbench') refreshFiles()
}
function revealWorkspacePath(rel) {
  if (!window.piBridge || !window.piBridge.revealWorkspacePath) return showToast('当前环境不支持打开文件夹')
  if (!window.piBridge.revealWorkspacePath(effectiveGroupCwd(activeGroup.value), rel || '')) showToast('无法打开该位置')
}
function continueLegacy() {
  legacyReadOnly.value = false
  showToast('将从新上下文继续；历史记录保持只读')
}
function setNotifyEnabled(v) {
  notifyEnabled.value = !!v
  savePrefsPatch({ notify: !!v })
}

const settingsModalEl = ref(null)
const chatEl = ref(null)
const composerEl = ref(null)

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || '')

const { pendingKey: deleteConfirmId, confirm: confirmDelete, reset: resetDeleteConfirm } = useConfirm()
function requestDeleteSession(id) {
  confirmDelete(id, () => removeSession(id))
}

// 模型凭证状态
const defaultAuthOk = ref(null)
const needModelConfig = computed(() => {
  if (!piStatus.value || !piStatus.value.ok || !envInfo.value || !envInfo.value.ok) return false
  if (!envInfo.value.defaultModel && !(defaults.value && (defaults.value.modelId || defaults.value.modelName))) return true
  return defaultAuthOk.value === false
})

const onboardingState = computed(() => {
  if (!piStatus.value) return ''
  if (!piStatus.value.ok) {
    if (envInfo.value && envInfo.value.errorCode === 'NODE_MISSING') return 'need-node'
    return 'need-pi'
  }
  if (needModelConfig.value) return 'need-model'
  return ''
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

const { toast, showToast, copyText } = useToast()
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
  models, skills, piStatus, engine, defaults, envInfo, showEnvHelp,
  hydrateFromCacheAsync, loadDefaults, loadModelsAsync, refreshModels, loadSkillsAsync,
  loadEnvAsync, recheckEnv, installPi, prewarmActive, openPath, openExternal,
} = usePiEnv({
  getCwd: () => effectiveGroupCwd(activeGroup.value),
  getLean: () => flagsForSession(currentSession.value),
  showToast,
  copyText,
})

const activeCwdLabel = computed(() => displayCwd(activeGroup.value && activeGroup.value.cwd))

// 工作台提示词模板（~/.pi/agent/prompts 与 <cwd>/.pi/prompts）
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
function toggleSendKey() {
  setSendKeyMode(sendKeyMode.value === 'enter' ? 'ctrl' : 'enter')
}
function maybePrewarmRpc() {
  // 工作台的审批、压缩、fork、插话都依赖 RPC 常驻进程，不再由旧的引擎开关控制
  if (mode.value !== 'workbench') return
  if (!window.piBridge || !window.piBridge.prewarmRpc) return
  prewarmActive(currentSession.value ? currentSession.value.piSessionId : undefined).catch(() => {})
}

// 首次从快速模式切到工作台时补做环境/模型水合，避免工作台缺版本与模型信息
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

// 空态引导文案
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
    if (g.kind === 'translate' && !g.targetLang) {
      return { desc: '自动判断源语言并翻译为对应语言，只输出译文', chips: base.chips }
    }
    if (g.kind === 'translate' && g.targetLang && g.targetLang !== '中英互译') {
      return { desc: `把内容翻译成${g.targetLang}，只输出译文`, chips: [`把下面内容翻译成${g.targetLang}：\n`] }
    }
    return base
  }
  const base = EMPTY_COPY[g.kind] || EMPTY_COPY.chat
  if (g.kind === 'translate' && g.targetLang && g.targetLang !== '中英互译') {
    return {
      desc: `把内容翻译成${g.targetLang}，只输出译文`,
      chips: [`把下面内容翻译成${g.targetLang}：\n`, '翻译下面这段话：\n'],
    }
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

function saveAttachments() {
  attachmentCache.set(activeKey.value, { images: images.value.slice(), files: attachedFiles.value.slice() })
}
function restoreAttachments() {
  const cached = attachmentCache.get(activeKey.value)
  images.value = cached ? cached.images.slice() : []
  attachedFiles.value = cached ? cached.files.slice() : []
}
function loadAttachmentsFor(key) {
  const cached = attachmentCache.get(key)
  images.value = cached ? cached.images.slice() : []
  attachedFiles.value = cached ? cached.files.slice() : []
}
function clearAttachments() {
  images.value = []
  attachedFiles.value = []
  attachmentCache.delete(activeKey.value)
}

function editUserMessage(msg) {
  const s = currentSession.value
  if (!s || s.mode !== 'quick' || runStates.has(s.id)) return
  const idx = s.messages.indexOf(msg)
  if (idx < 0) return
  editingIndex = idx
  editingMessage.value = true
  editSnapshot = { text: inputText.value, images: images.value.slice(), files: attachedFiles.value.slice() }
  images.value = []
  attachedFiles.value = []
  // 编辑带图消息时把原图重新挂回输入区，避免重发时静默丢图
  for (const p of (msg.imagePaths || [])) {
    try {
      const d = window.piBridge && window.piBridge.quickReadImage ? window.piBridge.quickReadImage(p) : ''
      if (d) addImage(d)
    } catch (_) {}
  }
  inputText.value = msg.text === '(图片)' ? '' : (msg.text || '')
  nextTick(() => composerEl.value && composerEl.value.focusInput(inputText.value.length))
}
function cancelEditing() {
  editingIndex = -1
  editingMessage.value = false
  if (editSnapshot) {
    inputText.value = editSnapshot.text
    images.value = editSnapshot.images
    attachedFiles.value = editSnapshot.files
  }
  editSnapshot = null
}
function resetEditing() {
  editingIndex = -1
  editingMessage.value = false
  editSnapshot = null
}

let scrollScheduled = false
let historyFallbackNotified = false
let pendingConfigRestart = false

function newRunState(session, assistant) {
  return {
    sessionId: session.id,
    session,
    assistant,
    phase: 'spawning',
    queuePos: 0,
    pendingText: '',
    pendingThinking: '',
    rafId: 0,
    cancelled: false,
    finalized: false,
    handle: null,
    gitSnapshot: null,
    widgets: {},
  }
}

function flushRunDeltas(state) {
  if (!state) return
  if (state.rafId) {
    if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(state.rafId)
    else clearTimeout(state.rafId)
    state.rafId = 0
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
  if (typeof requestAnimationFrame === 'function') {
    state.rafId = requestAnimationFrame(() => {
      state.rafId = 0
      flushRunDeltas(state)
    })
  } else {
    state.rafId = setTimeout(() => {
      state.rafId = 0
      flushRunDeltas(state)
    }, 16)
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
    // 后台完成/失败通知；等待审批时已单独通知
    notifyBackground(session, aborted ? '已停止' : error ? '运行失败' : '任务完成')
  }
  // 本轮文件变更：异步计算 diff，不阻塞收口
  if (session && session.mode === 'workbench' && state.gitSnapshot && state.assistant &&
      window.piBridge && window.piBridge.gitSummary) {
    const assistant = state.assistant
    const gitCwd = state.cwd || effectiveGroupCwd(activeGroup.value)
    // gitSummary 是同步桥接方法，先包一层 Promise，避免直接 .then 抛 TypeError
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

// 工作台上下文占用 / 手动压缩 / 运行中插话
const contextInfo = ref(null)
const compacting = ref(false)
const currentQueuePosition = computed(() => {
  const s = currentSession.value ? runStates.get(currentSession.value.id) : null
  return s && s.phase === 'queued' ? s.queuePos : 0
})
const currentWidgets = computed(() => {
  const s = currentSession.value ? runStates.get(currentSession.value.id) : null
  if (!s || !s.widgets) return []
  return Object.values(s.widgets).flat()
})

// Pi 能力探测：扩展 UI / 插话 / 上下文压缩需要较新的 pi
const piCapabilities = computed(() => {
  const v = String((envInfo.value && envInfo.value.piVersion) || '')
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(v)
  if (!m) return { ok: false, reason: '无法检测 Pi 版本；扩展 UI、插话与上下文压缩可能不可用，请确认 pi CLI 已安装' }
  const major = +m[1], minor = +m[2]
  const ok = major > 1 || (major === 1 && minor >= 6)
  return { ok, reason: ok ? '' : `Pi ${v} 版本过低：扩展 UI、插话与上下文压缩需要 1.6.0 及以上，请升级 pi CLI` }
})

function toolText(value) {
  if (value == null) return ''
  if (typeof value === 'string') return value
  if (Array.isArray(value.content)) {
    return value.content.map(x => (x && typeof x.text === 'string' ? x.text : '')).filter(Boolean).join('\n')
  }
  try { return JSON.stringify(value, null, 2) } catch (_) { return String(value) }
}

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
  const out = []
  for (const m of (s.messages || [])) {
    for (const t of (m.tools || [])) {
      if (!t || t.name !== 'subagent') continue
      const text = toolText(t.result)
      let status = 'running'
      if (t.result != null) {
        status = t.isError ? 'error' : (/已取消/.test(text) ? 'cancelled' : 'done')
      } else if (!runStates.has(s.id)) {
        status = 'stopped'
      }
      out.push({
        id: t.id || ('sub-' + out.length),
        task: (t.args && (t.args.task || t.args.prompt)) || '',
        status,
        result: text,
        durationMs: t.durationMs || 0,
      })
    }
  }
  return out.reverse()
})
function cancelSubagent(agent) {
  const s = currentSession.value
  if (!s || s.mode !== 'workbench') return
  if (!window.piBridge || !window.piBridge.cancelSubagent) return showToast('当前环境不支持取消子代理')
  window.piBridge.cancelSubagent(effectiveGroupCwd(activeGroup.value), flagsForSession(s)).then(() => showToast('已中止本轮运行（含子代理）')).catch(e => showToast('取消失败：' + String((e && e.message) || e)))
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
      effectiveGroupCwd(activeGroup.value),
      flagsForSession(s),
      'get_session_stats', {}
    )
    if (!currentSession.value || currentSession.value.id !== sid) return
    contextInfo.value = data && data.contextUsage ? data.contextUsage : null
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
      effectiveGroupCwd(activeGroup.value),
      flagsForSession(s),
      'compact', {}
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
  try {
    await window.piBridge.workbenchCommand(
      effectiveGroupCwd(activeGroup.value),
      flagsForSession(s),
      'steer', { message: text }
    )
    // 插话属于当前流式回合：插到最后一条 assistant 之前，保持 assistant 仍是最后一条（思考提示/重新生成依赖这一点）
    const msgs = s.messages
    let idx = -1
    for (let i = msgs.length - 1; i >= 0; i--) {
      if (msgs[i] && msgs[i].role === 'assistant') { idx = i; break }
    }
    const steerMsg = { role: 'user', text, steered: true }
    if (idx >= 0) msgs.splice(idx, 0, steerMsg)
    else msgs.push(steerMsg)
    updateSession(s.id, { messages: s.messages })
    inputText.value = ''
    const cache = ensureDraftCache()
    if (cache[activeKey.value]) { cache[activeKey.value] = ''; draftDirty = true; flushDraft() }
    showToast('已插话，将在当前工具回合结束后注入')
    return true
  } catch (e) {
    showToast('插话失败：' + String((e && e.message) || e))
    return false
  }
}

// 分叉 / 复制会话：fork/clone 后 Pi 会切换当前会话，需重新读取 sessionId 并落新记录
const showForkPicker = ref(false)
const forkMessages = ref([])
const forkLoading = ref(false)
const forking = ref(false)
const cloning = ref(false)
// 预热、运行与控制命令共用同一组会话参数，避免会话 overrides 后 RPC key 不一致
function flagsForSession(session) {
  const s = session || currentSession.value
  return {
    tool: toolForSession(s, activeGroup.value),
    sessionId: (s && s.piSessionId) || '',
  }
}
function wbFlags(s) {
  return flagsForSession(s)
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
    const r = await window.piBridge.workbenchCommand(effectiveGroupCwd(activeGroup.value), wbFlags(s), 'get_fork_messages', {})
    forkMessages.value = Array.isArray(r && r.messages) ? r.messages : []
  } catch (e) {
    showForkPicker.value = false
    showToast('读取分叉点失败：' + String((e && e.message) || e))
  } finally {
    forkLoading.value = false
  }
}
async function applyBranchResult(label, sourceMsg) {
  const s = currentSession.value
  if (!s) throw new Error('当前会话不存在')
  const oldPiId = s.piSessionId
  const state = await window.piBridge.workbenchCommand(effectiveGroupCwd(activeGroup.value), wbFlags(s), 'get_state', {})
  const newId = state && state.sessionId ? String(state.sessionId) : ''
  if (!newId) throw new Error('未能获取新会话 ID')
  const next = createSession(s.groupId || activeId.value, { ...(s.config || {}) }, { mode: 'workbench' })
  let messages = (s.messages || []).map(m => ({ ...m }))
  let truncated = false
  if (label === '分叉' && sourceMsg) {
    let idx = -1
    // get_fork_messages 与本地用户消息通常按顺序一一对应，优先用 entryId 定位序号
    const forkList = forkMessages.value || []
    const fi = sourceMsg.entryId ? forkList.findIndex(x => x.entryId === sourceMsg.entryId) : -1
    if (fi >= 0) {
      const userIndexes = []
      messages.forEach((m, i) => { if (m.role === 'user') userIndexes.push(i) })
      if (userIndexes.length) idx = userIndexes[Math.min(fi, userIndexes.length - 1)]
    }
    // 回退：按文本匹配（Pi 的 text 可能带提示词前缀，允许包含关系）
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
  next.title = ((s.title || '工作台会话') + ' · ' + label).slice(0, 40)
  updateSession(next.id, {
    piSessionId: newId, messages, overrides, title: next.title,
    config: { ...(s.config || {}) },
  })
  currentSession.value = next
  sessions.value = mode.value === 'workbench'
    ? listSessions({ mode: 'workbench', groupId: activeId.value })
    : sessions.value
  resetPaging()
  showForkPicker.value = false
  // 只停旧会话的常驻进程，避免打断其他并行会话
  if (oldPiId && window.piBridge && window.piBridge.stopSessionRpc) {
    try { window.piBridge.stopSessionRpc(oldPiId) } catch (_) {}
  }
  showToast('已创建' + label + '会话' + (truncated ? '（已截断到分叉点）' : ''))
  refreshContextStats()
}
async function doFork(msg) {
  const s = currentSession.value
  if (!s || forking.value) return
  forking.value = true
  try {
    await window.piBridge.workbenchCommand(effectiveGroupCwd(activeGroup.value), wbFlags(s), 'fork', { entryId: msg && msg.entryId })
    await applyBranchResult('分叉', msg)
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
  cloning.value = true
  try {
    await window.piBridge.workbenchCommand(effectiveGroupCwd(activeGroup.value), wbFlags(s), 'clone', {})
    await applyBranchResult('副本')
  } catch (e) {
    showToast('复制会话失败：' + String((e && e.message) || e))
  } finally {
    cloning.value = false
  }
}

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

function onEnterEvent(e, opts) {
  const q = window.__pideckEnterQueue
  const i = q ? q.indexOf(e.detail) : -1
  if (i >= 0) q.splice(i, 1)
  handleEnter(e.detail || e, opts)
}

let idleTimers = []
let unmounted = false
let initialMountDone = false
let enteredOnMount = false
let enteredGroupId = ''
let userTouchedInput = false
let restoringDraft = false

function perfNow() {
  return (typeof performance !== 'undefined' && typeof performance.now === 'function') ? performance.now() : Date.now()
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

onMounted(() => {
  // T0：仅做内存态就绪与聚焦（零同步磁盘 I/O、零额外同步 IPC）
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
      if (window.piBridge && window.piBridge.stopRpc) {
        try { window.piBridge.stopRpc() } catch (_) {}
      }
      rpcStatus.value = ''
    }
    // 窗口失焦隐藏（isKill=false）时保留空闲 RPC 进程，交由 5 分钟 IDLE_TTL 自动回收
  })

  window.utools && window.utools.onDbPull && window.utools.onDbPull(() => {
    if (anyRunning.value) return
    sessions.value = mode.value === 'quick'
      ? listSessions({ mode: 'quick', groupId: activeQuickId.value })
      : listSessions({ mode: 'workbench', groupId: activeId.value })
  })

  composerEl.value && composerEl.value.focusInput()
  requestAnimationFrame(() => { composerEl.value && composerEl.value.focusInput() })
  window.addEventListener('keydown', onGlobalKey)
  window.addEventListener('pideck:workbench-save-failed', onWorkbenchSaveFailed)
  document.addEventListener('visibilitychange', onVisibilityChange)
  window.addEventListener('beforeunload', onBeforeUnload)
  initialMountDone = true

  // T1/T2：首帧绘制后异步水合会话、草稿、缓存与环境，不阻塞 did-finish-load
  requestAnimationFrame(() => {
    const perf = window.__pideckPerf = window.__pideckPerf || {}
    perf.firstPaint = perfNow()
    if (typeof perf.preloadStart === 'number') {
      perf.toFirstPaintMs = Number((perf.firstPaint - perf.preloadStart).toFixed(2))
    }

    setTimeout(async () => {
      if (unmounted) return

      if (prefsNeedMigration) {
        savePrefsBundle({
          defaultCwd: defaultCwd.value,
          sendKey: sendKeyMode.value,
          layout: layout.value,
          activeId: activeId.value,
          mode: mode.value,
          activeQuickId: activeQuickId.value,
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
      // 仅刷新索引列表，不重置 currentSession，避免用户首帧已开始对话时被清屏
      sessions.value = mode.value === 'quick'
        ? listSessions({ mode: 'quick', groupId: activeQuickId.value })
        : listSessions({ mode: 'workbench', groupId: activeId.value })

      const baseDrafts = (drafts && typeof drafts === 'object' && !Array.isArray(drafts)) ? drafts : {}
      draftCache = draftLoaded ? { ...baseDrafts, ...draftCache } : { ...baseDrafts }
      draftLoaded = true

      if (enteredOnMount) {
        const targetDraftId = enteredGroupId || activeKey.value
        if (draftCache[targetDraftId]) {
          draftCache[targetDraftId] = ''
          draftDirty = true
          flushDraft()
        }
      } else if (!userTouchedInput && !inputText.value && draftCache[activeKey.value]) {
        restoringDraft = true
        inputText.value = draftCache[activeKey.value]
        restoringDraft = false
      }

      perf.hydrated = perfNow()
      if (typeof perf.preloadStart === 'number') {
        perf.toHydratedMs = Number((perf.hydrated - perf.preloadStart).toFixed(2))
      }

      if (mode.value !== 'workbench') {
        // 快速模式不依赖 Pi：跳过环境探测，只读取本机供应商状态
        loadQuickState()
        perf.envReady = perfNow()
        if (typeof perf.preloadStart === 'number') {
          perf.toEnvReadyMs = Number((perf.envReady - perf.preloadStart).toFixed(2))
        }
        return
      }

      await loadEnvAsync()
      if (unmounted) return

      perf.envReady = perfNow()
      if (typeof perf.preloadStart === 'number') {
        perf.toEnvReadyMs = Number((perf.envReady - perf.preloadStart).toFixed(2))
      }

      if (envInfo.value && envInfo.value.ok) {
        maybePrewarmRpc()
        if (!cacheState.skillsFresh) scheduleIdle(() => loadSkillsAsync(), 60)
        scheduleIdle(() => loadTemplates(), 80)
        if (!cacheState.modelsFresh) scheduleIdle(() => loadModelsAsync(), engine.value === 'rpc' ? 280 : 120)
        if (!cacheState.defaultsFresh && !(defaults.value && (defaults.value.modelId || defaults.value.modelName))) {
          scheduleIdle(() => loadDefaults(), 450)
        }
        scheduleIdle(() => checkDefaultAuth(), 700)
      } else {
        if (!cacheState.skillsFresh) scheduleIdle(() => loadSkillsAsync(), 120)
      }
    }, 0)
  })
})

function onVisibilityChange() {
  if (document.hidden) {
    syncDraftInMemory()
    flushDraft()
  }
}
function onBeforeUnload() {
  syncDraftInMemory()
  flushDraft()
}

onUnmounted(() => {
  unmounted = true
  for (const id of idleTimers) clearTimeout(id)
  idleTimers = []
  clearTimeout(draftTimer)
  draftTimer = null
  syncDraftInMemory()
  flushDraft()
  window.removeEventListener('keydown', onGlobalKey)
  window.removeEventListener('pideck:workbench-save-failed', onWorkbenchSaveFailed)
  document.removeEventListener('visibilitychange', onVisibilityChange)
  window.removeEventListener('beforeunload', onBeforeUnload)
  window.removeEventListener('pideck:enter', onEnterEvent)
  resetDeleteConfirm()
})

function onGlobalKey(e) {
  if (e.key === 'Escape' && !e.defaultPrevented) onEsc()
}

function onWorkbenchSaveFailed(e) {
  const id = e && e.detail && e.detail.id
  showToast(`工作台会话本地保存失败，已暂存在内存${id ? `（${id}）` : ''}；请检查磁盘空间或目录权限`)
}

const historySessions = ref([])
function openHistory() {
  const list = listSessions({ mode: mode.value })
  if (!list.length) { showToast(mode.value === 'quick' ? '还没有快速会话' : '还没有工作台会话'); return }
  historySessions.value = list
  showHistory.value = true
}
function switchHistoryMode(target) {
  const next = target === 'workbench' ? 'workbench' : 'quick'
  if (next === mode.value) return
  syncDraftInMemory()
  flushDraft()
  saveAttachments()
  resetEditing()
  legacyReadOnly.value = false
  sessionRiskConfirmed.value = false
  pendingRiskConfirm.value = false
  pendingRegenerate = false
  historyFallbackNotified = false
  mode.value = next
  savePrefsPatch({ mode: next })
  currentSession.value = null
  errorMsg.value = ''
  contextInfo.value = null
  resetPaging()
  loadAttachmentsFor(activeKey.value)
  restoreDraft()
  refreshSessions()
  const restoredHistorySession = restoreLastSessionForMode(next)
  if (!restoredHistorySession) restoreAttachments()
  historySessions.value = listSessions({ mode: next })
  // 抽屉内切换模式时保留抽屉本身，只切换其历史列表
  if (restoredHistorySession) showHistory.value = true
  if (next === 'quick') loadQuickState()
  else ensureWorkbenchEnv()
}
function renameSession(id, title) {
  const s = getSession(id)
  if (!s) return
  updateSession(id, { title })
  if (currentSession.value && currentSession.value.id === id) currentSession.value.title = title
  sessions.value = mode.value === 'quick'
    ? listSessions({ mode: 'quick', groupId: activeQuickId.value })
    : listSessions({ mode: 'workbench', groupId: activeId.value })
  historySessions.value = listSessions({ mode: mode.value })
}
function copyGeneratedImage(img) {
  const dataUrl = (img && img.dataUrl) || (img && img.path && window.piBridge && window.piBridge.quickReadImage ? window.piBridge.quickReadImage(img.path) : '')
  if (!dataUrl) return showToast('图片不可用')
  try {
    if (window.utools && window.utools.copyImage) {
      const ok = window.utools.copyImage(dataUrl)
      showToast(ok === false ? '复制失败' : '已复制图片')
      return
    }
  } catch (_) {}
  showToast('当前环境不支持复制图片')
}
function saveGeneratedImage(img) {
  const dataUrl = (img && img.dataUrl) || (img && img.path && window.piBridge && window.piBridge.quickReadImage ? window.piBridge.quickReadImage(img.path) : '')
  if (!dataUrl) return showToast('图片不可用')
  const detail = (dataUrl.match(/^data:image\/([a-zA-Z0-9+.-]+);/) || [])[1] || 'png'
  const ext = detail === 'jpeg' ? 'jpg' : detail
  const name = `pideck-${Date.now().toString(36)}.${ext}`
  if (window.piBridge && window.piBridge.quickSaveImageAs) {
    const r = window.piBridge.quickSaveImageAs(dataUrl, name)
    if (r && r.ok) return showToast('已保存：' + r.path)
    if (r && r.canceled) return
    if (r && !r.unsupported) return showToast('保存失败：' + (r.error || '未知错误'))
  }
  try {
    const a = document.createElement('a')
    a.href = dataUrl
    a.download = name
    a.click()
    showToast('已保存图片')
  } catch (_) {
    showToast('当前环境不支持保存图片')
  }
}

let filesReqSeq = 0
async function refreshFiles() {
  if (!window.piBridge || !window.piBridge.listFilesAsync) return
  const seq = ++filesReqSeq
  const cwd = effectiveGroupCwd(activeGroup.value)
  // 请求返回时若工作区已切换（或已被 resetFilePanel 失效），丢弃结果，避免旧工作区列表回填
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
function refreshSessions() {
  sessions.value = mode.value === 'quick'
    ? listSessions({ mode: 'quick', groupId: activeQuickId.value })
    : listSessions({ mode: 'workbench', groupId: activeId.value })
  currentSession.value = null
}

function handleEnter(action, opts) {
  if (currentSession.value && runStates.has(currentSession.value.id)) { showToast('当前会话生成中，请先停止'); return }
  resetEditing()
  legacyReadOnly.value = false
  const deferIo = !!(opts && opts.deferIo)
  const code = String(action.code || '')
  const type = String(action.type || '')
  const payload = action.payload

  // 入口路由：chat / translate / image → 快速；agent / files → 工作台
  if (code === 'agent' || code === 'files') {
    if (mode.value !== 'workbench') { mode.value = 'workbench'; savePrefsPatch({ mode: 'workbench' }) }
    const t = groups.value.find(g => g.kind === 'agent' || g.id === 'agent')
    activeId.value = t ? t.id : (groups.value[0] && groups.value[0].id) || activeId.value
  } else {
    if (mode.value !== 'quick') { mode.value = 'quick'; savePrefsPatch({ mode: 'quick' }) }
    // 分组可由用户增删，入口按类型匹配而不是写死默认 id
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

  sessionRiskConfirmed.value = false
  pendingRiskConfirm.value = false
  pendingRegenerate = false
  historyFallbackNotified = false
  resetFilePanel()
  if (!deferIo) refreshSessions()
  resetPaging()
  showHistory.value = false
  if (mode.value === 'workbench' && initialMountDone && envInfo.value && envInfo.value.ok) maybePrewarmRpc()
  if (mode.value === 'workbench' && initialMountDone) ensureWorkbenchEnv()

  inputText.value = ''
  if (!deferIo) {
    const cache = ensureDraftCache()
    if (cache[activeKey.value]) {
      cache[activeKey.value] = ''
      draftDirty = true
      flushDraft()
    }
  }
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

function selectGroup(id, opts) {
  const fromEnter = !!(opts && opts.fromEnter)
  const current = mode.value === 'quick' ? activeQuickId.value : activeId.value
  if (id === current) return
  if (!fromEnter) {
    syncDraftInMemory()
    flushDraft()
    saveAttachments()
  }
  resetEditing()
  legacyReadOnly.value = false
  if (mode.value === 'quick') {
    activeQuickId.value = id
    savePrefsPatch({ activeQuickId: id })
  } else {
    activeId.value = id
  }
  // 手动切换分组后不再有“上次当前会话”，避免切回模式时跳回旧分组
  lastSessionByMode[mode.value] = ''
  if (fromEnter) return
  sessionRiskConfirmed.value = false
  pendingRiskConfirm.value = false
  pendingRegenerate = false
  historyFallbackNotified = false
  resetFilePanel()
  errorMsg.value = ''
  contextInfo.value = null
  refreshSessions()
  restoreDraft()
  restoreAttachments()
  if (mode.value === 'workbench') maybePrewarmRpc()
}

function switchMode(next) {
  const target = next === 'workbench' ? 'workbench' : 'quick'
  if (target === mode.value) return
  resetEditing()
  legacyReadOnly.value = false
  syncDraftInMemory()
  flushDraft()
  saveAttachments()
  mode.value = target
  savePrefsPatch({ mode: target })
  resetFilePanel()
  sessionRiskConfirmed.value = false
  pendingRiskConfirm.value = false
  pendingRegenerate = false
  historyFallbackNotified = false
  currentSession.value = null
  errorMsg.value = ''
  contextInfo.value = null
  showHistory.value = false
  loadAttachmentsFor(activeKey.value)
  restoreDraft()
  refreshSessions()
  if (!restoreLastSessionForMode(target)) restoreAttachments()
  if (target === 'quick') loadQuickState()
  else {
    ensureWorkbenchEnv()
  }
}
watch(activeId, id => {
  if (!initialMountDone) return
  saveActiveId(id)
})
watch(activeQuickId, id => {
  if (!initialMountDone) return
  savePrefsPatch({ activeQuickId: id })
})

const DRAFT_DEBOUNCE_MS = 5000
let draftTimer = null
let draftCache = {}
let draftLoaded = false
let draftDirty = false

function ensureDraftCache() {
  if (!draftLoaded) {
    draftCache = { ...loadDrafts() }
    draftLoaded = true
  }
  return draftCache
}
function syncDraftInMemory() {
  const cache = ensureDraftCache()
  const nextVal = inputText.value || ''
  if ((cache[activeKey.value] || '') !== nextVal) {
    cache[activeKey.value] = nextVal
    draftDirty = true
  }
}
function flushDraft() {
  clearTimeout(draftTimer)
  draftTimer = null
  if (!draftDirty) return
  draftDirty = false
  saveDrafts({ ...ensureDraftCache() })
}

watch(inputText, () => {
  if (restoringDraft) return
  if (initialMountDone) userTouchedInput = true
  syncDraftInMemory()
  if (!draftDirty) return
  clearTimeout(draftTimer)
  draftTimer = setTimeout(flushDraft, DRAFT_DEBOUNCE_MS)
})
function restoreDraft() {
  const cache = ensureDraftCache()
  restoringDraft = true
  inputText.value = cache[activeKey.value] || ''
  restoringDraft = false
}
function restoreLastSessionForMode(target) {
  const id = lastSessionByMode[target]
  if (!id) return false
  const s = getSession(id)
  if (!s || s.mode !== target) { lastSessionByMode[target] = ''; return false }
  loadSession(id)
  return true
}

function loadSession(id) {
  const s = getSession(id)
  if (!s) return
  const prevKey = activeKey.value
  resetEditing()
  resetFilePanel()
  syncDraftInMemory()
  flushDraft()
  saveAttachments()
  // 历史会话自带模式与分组：加载时同步切换，避免跨模式串上下文
  if (s.mode === 'quick') {
    if (mode.value !== 'quick') { mode.value = 'quick'; savePrefsPatch({ mode: 'quick' }) }
    const gid = s.groupId || 'q-chat'
    if (quickGroups.value.some(g => g.id === gid)) {
      activeQuickId.value = gid
      savePrefsPatch({ activeQuickId: gid })
    }
    sessions.value = listSessions({ mode: 'quick', groupId: activeQuickId.value })
    loadQuickState()
  } else {
    if (mode.value !== 'workbench') { mode.value = 'workbench'; savePrefsPatch({ mode: 'workbench' }) }
    if (s.groupId && groups.value.some(g => g.id === s.groupId)) activeId.value = s.groupId
    sessions.value = listSessions({ mode: 'workbench', groupId: activeId.value })
  }
  // 运行中的会话必须以 runStates 内的同一对象为准，否则会拿到缺最后一条回答的副本
  const live = runStates.get(s.id)
  currentSession.value = (live && live.session) ? live.session : s
  errorMsg.value = ''
  contextInfo.value = null
  // 旧版工作台会话没有 Pi 落盘文件：默认只读，避免把历史误当上下文
  legacyReadOnly.value = false
  if (s.mode === 'workbench' && s.piSessionId && Array.isArray(s.messages) && s.messages.length &&
      window.piBridge && window.piBridge.hasPiSessionFile) {
    try { legacyReadOnly.value = !window.piBridge.hasPiSessionFile(s.piSessionId) } catch (_) {}
  }
  sessionRiskConfirmed.value = false
  pendingRiskConfirm.value = false
  pendingRegenerate = false
  historyFallbackNotified = false
  resetPaging()
  showHistory.value = false
  // 历史会话可能属于别的分组：草稿与附件跟随分组切换，避免输入内容串到另一个分组
  if (activeKey.value !== prevKey) { restoreDraft(); restoreAttachments() }
  nextTick(() => scrollChat(true))
  if (mode.value === 'workbench') {
    refreshContextStats()
    loadTemplates()
    maybePrewarmRpc()
  }
}

function snapshotConfig(g) {
  return {
    prompt: g.prompt || '', model: g.model || '', thinking: g.thinking || '',
    cwd: effectiveGroupCwd(g), targetLang: g.targetLang || '',
    tool: toolForSend(g),
  }
}

function newChat() {
  syncDraftInMemory()
  flushDraft()
  resetEditing()
  legacyReadOnly.value = false
  const kept = !!(inputText.value.trim() || images.value.length || attachedFiles.value.length)
  currentSession.value = null
  lastSessionByMode[mode.value] = ''
  resetPaging()
  errorMsg.value = ''
  contextInfo.value = null
  sessionRiskConfirmed.value = false
  pendingRiskConfirm.value = false
  pendingRegenerate = false
  historyFallbackNotified = false
  showHistory.value = false
  if (kept) showToast('已开始新对话，输入内容已保留')
  composerEl.value && composerEl.value.focusInput()
}

// 分叉/复制会让多个会话共享同一批图片路径：删除会话时只清理由所有会话都不再引用的文件
function deleteUnreferencedImages(paths) {
  const uniq = [...new Set((paths || []).filter(Boolean))]
  if (!uniq.length || !window.piBridge || !window.piBridge.deleteImages) return
  const referenced = new Set()
  for (const e of listSessions({})) {
    const full = getSession(e.id)
    if (!full) continue
    for (const p of collectSessionImagePaths(full)) referenced.add(p)
  }
  const toDelete = uniq.filter(p => !referenced.has(p))
  if (!toDelete.length) return
  try { window.piBridge.deleteImages(toDelete) } catch (_) {}
}

function removeSession(id) {
  if (runStates.has(id)) { showToast('该会话正在运行，请先停止'); return }
  const s = getSession(id)
  if (!s) return
  deleteSession(id)
  deleteUnreferencedImages(collectSessionImagePaths(s))
  if (s.piSessionId && window.piBridge && window.piBridge.deletePiSession) {
    try { window.piBridge.deletePiSession(s.piSessionId) } catch (_) {}
  }
  sessions.value = mode.value === 'quick'
    ? listSessions({ mode: 'quick', groupId: activeQuickId.value })
    : listSessions({ mode: 'workbench', groupId: activeId.value })
  historySessions.value = listSessions({ mode: mode.value })
  if (currentSession.value && currentSession.value.id === id) {
    currentSession.value = sessions.value.length ? getSession(sessions.value[0].id) : null
    contextInfo.value = null
  }
  if (!sessions.value.length) showHistory.value = false
}

function exportCurrent() {
  if (!currentSession.value) return showToast('没有可导出的会话')
  const md = exportMarkdown(currentSession.value)
  const name = `${(currentSession.value.title || 'session').replace(/[\\/:*?"<>|]/g, '_')}.md`
  if (window.piBridge && window.piBridge.saveTextFile) {
    const r = window.piBridge.saveTextFile(name, md)
    if (r && r.ok) return showToast('已保存：' + r.path)
    if (r && r.canceled) return
    if (r && !r.unsupported) return showToast('保存失败：' + (r.error || '未知错误'))
  }
  const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url; a.download = name
  a.click()
  URL.revokeObjectURL(url)
  showToast('已导出 Markdown')
}

function addImage(dataUrl) {
  if (!dataUrl || images.value.some(i => i.dataUrl === dataUrl)) return
  images.value.push({ name: 'pasted-image', dataUrl })
}
function addAttachedFile(filePath) {
  const p = String(filePath || '').trim()
  if (p && !attachedFiles.value.includes(p)) attachedFiles.value.push(p)
}
let pendingImageReads = []
function readImageFile(file) {
  const MAX = 20 * 1024 * 1024
  if (file.size > MAX) { showToast(`图片过大（${(file.size / 1048576).toFixed(1)}MB），上限 20MB`); return }
  const readTask = new Promise(resolve => {
    const reader = new FileReader()
    reader.onload = () => { addImage(reader.result); resolve() }
    reader.onerror = () => { showToast('图片读取失败'); resolve() }
    reader.readAsDataURL(file)
  })
  pendingImageReads.push(readTask)
  readTask.finally(() => { pendingImageReads = pendingImageReads.filter(p => p !== readTask) })
}

function truncateToolResult(val) {
  if (val == null) return val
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

const sessionRiskConfirmed = ref(false)
const pendingRiskConfirm = ref(false)
let pendingRegenerate = false
const riskSummaryText = computed(() => activeRiskSummary(toolForSession(currentSession.value, activeGroup.value)))

// 逐工具审批：Pi 扩展通过 RPC extension_ui_request 发起，渲染层应答后回写
const pendingApprovals = ref([])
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
    options: rec.method === 'confirm' ? ['允许', '拒绝'] : (Array.isArray(rec.options) ? rec.options : ['允许本次', '拒绝']),
    sessionId: sessionId || '',
    cwd: (state && state.cwd) || effectiveGroupCwd(activeGroup.value),
    sessionTitle: (state && state.session && state.session.title) || '',
  }
  pendingApprovals.value.push(item)
  if (state) state.phase = 'awaiting_approval'
  try {
    if (notifyEnabled.value && typeof document !== 'undefined' && document.hidden && window.utools && window.utools.showNotification) {
      window.utools.showNotification('PiDeck 等待审批：' + String(item.title).slice(0, 60))
    }
  } catch (_) {}
}
function resolveApproval(choice, target) {
  const item = target || pendingApprovals.value[0]
  if (!item) return
  // 并发会话可能同时挂起多个审批，按条目 id 移除，避免批准到别的会话
  pendingApprovals.value = pendingApprovals.value.filter(a => a.id !== item.id)
  const payload = item.method === 'confirm'
    ? { confirmed: choice === '允许' || choice === 'allow' }
    : { value: choice }
  let ok = false
  try {
    ok = window.piBridge.respondExtensionUi(item.id, payload, {
      sessionId: item.sessionId,
      cwd: item.cwd || effectiveGroupCwd(activeGroup.value),
      tool: item.tool || '',
      title: item.title,
      decision: choice,
    })
  } catch (_) {}
  if (!ok) showToast('审批应答失败，Pi 可能已结束等待')
  const state = item.sessionId ? runStates.get(item.sessionId) : null
  if (state && state.phase === 'awaiting_approval') state.phase = 'generating'
}

function confirmRiskSend() {
  sessionRiskConfirmed.value = true
  pendingRiskConfirm.value = false
  if (pendingRegenerate) {
    pendingRegenerate = false
    regenerate()
  } else {
    send()
  }
}
function cancelRiskSend() {
  pendingRiskConfirm.value = false
  pendingRegenerate = false
}

function buildPromptText(g, userText) {
  let prefix = (g.prompt && g.prompt.trim()) ? g.prompt.trim() : ''
  const lang = (g.targetLang || '').trim()
  if (lang === '中英互译') prefix += '\n目标语言：若输入主要为中文则译为英文，若为外文则译为中文。'
  else if (lang) prefix += `\n目标语言：${lang}`
  return prefix
    ? `${prefix}\n\n---\n\n${userText || '请处理上方附带的内容。'}`
    : (userText || '请描述这张图片。')
}

function dispatchRun(session, g, { prompt, promptPreview, sendFiles, hadHistory }, opts) {
  if (runStates.has(session.id)) return false
  const assistant = session.messages[session.messages.length - 1]
  const state = newRunState(session, assistant)
  // 记录本轮实际运行目录：后台会话在别的分组继续运行时 diff 不能按当前激活分组计算
  state.cwd = effectiveGroupCwd(g)
  runStates.set(session.id, state)
  scrollChat(true)
  composerEl.value && composerEl.value.focusInput()

  try {
    const model = modelForSession(session, g)
    const thinking = thinkingForSession(session, g)
    const tool = toolForSession(session, g)
    const handle = window.piBridge.run(
      {
        prompt, model, thinking, cwd: g.cwd || '', files: sendFiles,
        sessionId: session.piSessionId,
        tool,
        groupId: session.groupId || activeId.value,
        groupName: ((groups.value.find(g => g.id === session.groupId) || activeGroup.value) || {}).name || '',
        promptPreview,
        hasLocalHistory: hadHistory,
        requireRpc: true,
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
            state.assistant.tools.push({ id: id || ('t' + Date.now() + Math.random()), name, args: payload })
          } else {
            const t = id
              ? state.assistant.tools.find(x => x.id === id && !x.result)
              : [...state.assistant.tools].reverse().find(x => x.name === name && !x.result)
            if (t) {
              t.result = truncateToolResult(payload)
              if (extra && extra.isError) t.isError = true
              if (extra && extra.durationMs) t.durationMs = extra.durationMs
            }
          }
        },
        onUsage: usage => { if (!state.finalized) session.usage = usage },
        onQueue: info => {
          if (info && info.position) { state.phase = 'queued'; state.queuePos = info.position }
        },
        onStart: handle => {
          if (state.phase === 'queued') state.phase = 'spawning'
          if (handle && handle.gitSnapshot) state.gitSnapshot = handle.gitSnapshot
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
    runStates.delete(session.id)
    if (opts && opts.rollbackOnSyncError) {
      errorMsg.value = String(e.message || e)
      return false
    }
    finalizeRun(session.id, false, String(e.message || e))
    return false
  }
}

// ── 快速模式调度：OpenAI 兼容直连，不经过 Pi ──────────────────────────
function providerIdFor(g) {
  return (g && g.providerId) || quickState.value.activeId || ''
}
function ensureQuickReady(g) {
  const provider = quickProvider.value
  let error = ''
  if (!provider) {
    error = g && g.providerId
      ? '当前分组指定的供应商不存在或已删除，请在 设置 → 快速 中重新选择'
      : '快速模式还没有可用的默认供应商，请在 设置 → 快速 中选择'
  } else if (!(provider.hasKey || provider.optionalKey)) {
    error = `供应商「${provider.name}」尚未配置 API Key，请在 设置 → 快速 中填写`
  } else if (!resolveQuickModel(g, provider)) {
    error = g && g.kind === 'image'
      ? '请先在 设置 → 快速 中填写生图模型 ID（仅支持 OpenAI Images 兼容端点）'
      : '请先在 设置 → 快速 中选择或填写模型 ID'
  }
  return { ok: !error, provider, error }
}
function failQuickReady(error) {
  if (!error) return false
  errorMsg.value = error
  showToast(error)
  openSettingsTab('quick')
  return true
}
function ensureQuickSession(g) {
  const pid = providerIdFor(g)
  if (!currentSession.value || currentSession.value.mode !== 'quick' || currentSession.value.groupId !== g.id) {
    currentSession.value = createSession(g.id, {
      providerId: pid, model: resolveQuickModel(g, quickProvider.value), kind: g.kind,
    }, { mode: 'quick', kind: g.kind })
    sessions.value = listSessions({ mode: 'quick', groupId: g.id })
    resetPaging()
  }
  return currentSession.value
}
async function saveQuickImages(dataUrls) {
  const paths = []
  for (const url of dataUrls) {
    try { paths.push(window.piBridge.saveImage(url)) } catch (e) {
      if (paths.length && window.piBridge.deleteImages) { try { window.piBridge.deleteImages(paths) } catch (_) {} }
      throw e
    }
  }
  return paths
}
function buildQuickApiMessages(g, session, currentUser, imageDataUrls) {
  const msgs = []
  if (g.prompt && g.prompt.trim()) msgs.push({ role: 'system', content: g.prompt.trim() })
  if (g.kind === 'translate') {
    const lang = (g.targetLang || '').trim()
    const langHint = !lang
      ? '自动判断源语言并翻译为对应语言。'
      : (lang === '中英互译'
        ? '若输入主要为中文则译为英文，若为外文则译为中文。'
        : `目标语言：${lang}。`)
    msgs.push({ role: 'system', content: `只输出译文，保留原文结构与换行。${langHint}` })
    if (imageDataUrls && imageDataUrls.length) {
      const parts = []
      if (currentUser) parts.push({ type: 'text', text: currentUser })
      for (const url of imageDataUrls) parts.push({ type: 'image_url', image_url: { url } })
      msgs.push({ role: 'user', content: parts })
    } else {
      msgs.push({ role: 'user', content: currentUser || '' })
    }
    return msgs
  }
  // 对话：只回传文本历史，图片仅随当前消息发送，避免反复搬运本地文件
  const all = session.messages || []
  let end = all.length
  if (end && all[end - 1].role === 'assistant' && !all[end - 1].text) end--
  const history = all.slice(0, end)
  const prior = history.slice(0, -1)
  let budget = 60000
  for (const m of prior) {
    if (m.role === 'user') {
      const t = (m.text && m.text !== '(图片)') ? m.text : ''
      if (!t || t.length > budget) continue
      budget -= t.length
      msgs.push({ role: 'user', content: t })
    } else if (m.role === 'assistant' && m.text && !m.error && !m.aborted) {
      if (m.text.length > budget) break
      budget -= m.text.length
      msgs.push({ role: 'assistant', content: m.text })
    }
  }
  if (imageDataUrls && imageDataUrls.length) {
    const parts = []
    if (currentUser) parts.push({ type: 'text', text: currentUser })
    for (const url of imageDataUrls) parts.push({ type: 'image_url', image_url: { url } })
    msgs.push({ role: 'user', content: parts })
  } else {
    msgs.push({ role: 'user', content: currentUser || '' })
  }
  return msgs
}
function dispatchQuickChat(session, g, apiMessages, promptPreview) {
  if (runStates.has(session.id)) return
  const assistant = session.messages[session.messages.length - 1]
  const state = newRunState(session, assistant)
  state.phase = 'connecting'
  runStates.set(session.id, state)
  scrollChat(true)
  composerEl.value && composerEl.value.focusInput()
  try {
    state.handle = window.piBridge.quickChat({
      providerId: providerIdFor(g),
      model: resolveQuickModel(g, quickProvider.value),
      messages: apiMessages,
    }, {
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
      onUsage: usage => { if (!state.finalized) session.usage = usage },
      onDone: payload => finalizeRun(session.id, !!(payload && payload.aborted), ''),
      onError: msg => finalizeRun(session.id, state.cancelled, state.cancelled ? '' : msg),
    })
  } catch (e) {
    finalizeRun(session.id, false, String((e && e.message) || e))
  }
}
async function sendQuick() {
  const g = activeQuickGroup.value
  if (!g) return
  if (sending) return
  sending = true
  try {
    if (g.kind === 'image') return sendQuickImage(g)
    if (!window.piBridge || !window.piBridge.quickChat) {
      errorMsg.value = '快速模式桥未加载，需在 uTools 中运行'
      return
    }
    if (currentSession.value && runStates.has(currentSession.value.id)) return
    if (pendingImageReads.length) {
      await Promise.all(pendingImageReads)
      if (currentSession.value && runStates.has(currentSession.value.id)) return
    }
    if (!inputText.value.trim() && !images.value.length) return
    const ready = ensureQuickReady(g)
    if (!ready.ok) { failQuickReady(ready.error); return }
    const provider = ready.provider
    if (images.value.length && !provider.vision) {
      errorMsg.value = '当前供应商未标记支持视觉，请移除图片或更换供应商'
      return
    }
    const userText = inputText.value.trim()
    const dataUrls = images.value.map(i => i.dataUrl)
    let imagePaths = []
    try { imagePaths = await saveQuickImages(dataUrls) } catch (e) {
      errorMsg.value = String((e && e.message) || e)
      return
    }
    // 编辑历史消息：从该条起截断，发送后重新生成
    let editedRemoved = null
    if (editingIndex >= 0 && currentSession.value && currentSession.value.mode === 'quick') {
      editedRemoved = currentSession.value.messages.splice(editingIndex)
      resetEditing()
    }
    const session = ensureQuickSession(g)
    if (runStates.has(session.id)) return
    session.messages.push({
      role: 'user', text: userText || '(图片)',
      ...(imagePaths.length ? { imageCount: imagePaths.length, imagePaths } : {}),
    })
    if (session.title === '新对话') session.title = titleFromText(userText || '图片')
    session.messages.push({ role: 'assistant', text: '', thinking: '', tools: [], error: '', aborted: false })
    updateSession(session.id, {
      config: { providerId: providerIdFor(g), model: resolveQuickModel(g, provider) },
      messages: session.messages,
      title: session.title,
    })
    // 截断掉的历史消息里的图片：确认没有其他会话引用后再清理
    if (editedRemoved) deleteUnreferencedImages(collectSessionImagePaths({ messages: editedRemoved }))
    inputText.value = ''
    clearAttachments()
    errorMsg.value = ''
    composerEl.value && composerEl.value.closeMenus()
    const cache = ensureDraftCache()
    if (cache[activeKey.value]) { cache[activeKey.value] = ''; draftDirty = true; flushDraft() }
    dispatchQuickChat(session, g, buildQuickApiMessages(g, session, userText, dataUrls), userText.slice(0, 80))
  } finally {
    sending = false
  }
}
async function runQuickImage(g, session, prompt) {
  if (runStates.has(session.id)) return
  const state = newRunState(session, null)
  state.phase = 'image'
  runStates.set(session.id, state)
  errorMsg.value = ''
  // 先落一条占位回答：生成期间时间线要能看到进度，而不是只有输入区的停止按钮
  const assistant = { role: 'assistant', text: '', images: [], error: '', aborted: false, pending: true }
  session.messages.push(assistant)
  updateSession(session.id, { messages: session.messages })
  scrollChat()
  const requestId = 'img-' + session.id + '-' + Date.now().toString(36)
  state.imageRequestId = requestId
  let r
  try {
    r = await window.piBridge.quickImage({
      providerId: providerIdFor(g),
      model: resolveQuickModel(g, quickProvider.value),
      prompt,
      n: g.n || 1,
      size: g.size || '1024x1024',
      requestId,
    })
  } catch (e) {
    r = { ok: false, error: String((e && e.message) || e) }
  }
  runStates.delete(session.id)
  delete assistant.pending
  if (state.cancelled || (r && r.canceled)) {
    assistant.aborted = true
  } else if (!r || !r.ok) {
    assistant.error = (r && r.error) || '生成失败'
  } else {
    assistant.images = r.images.map(i => ({ path: i.path, dataUrl: i.dataUrl }))
    assistant.revisedPrompt = (r.images[0] && r.images[0].revisedPrompt) || ''
  }
  updateSession(session.id, { messages: session.messages, title: session.title })
  refreshSessionsKeep()
  scrollChat()
  const isCurrent = !!(currentSession.value && currentSession.value.id === session.id)
  if (!isCurrent && !state.cancelled) {
    notifyBackground(session, assistant.aborted ? '已停止' : assistant.error ? '生成失败' : '生图完成')
  }
}
async function sendQuickImage(g) {
  const prompt = inputText.value.trim()
  if (!prompt) return
  if (currentSession.value && runStates.has(currentSession.value.id)) return
  const ready = ensureQuickReady(g)
  if (!ready.ok) { failQuickReady(ready.error); return }
  const provider = ready.provider
  const session = ensureQuickSession(g)
  session.messages.push({ role: 'user', text: prompt })
  if (session.title === '新对话') session.title = titleFromText(prompt)
  updateSession(session.id, {
    config: { providerId: providerIdFor(g), imageModel: resolveQuickModel(g, provider) },
    messages: session.messages,
    title: session.title,
  })
  inputText.value = ''
  clearAttachments()
  resetPaging()
  await runQuickImage(g, session, prompt)
}

async function regenerateQuick() {
  const g = activeQuickGroup.value
  const session = currentSession.value
  if (!g || !session || session.mode !== 'quick') return
  const msgs = session.messages || []
  let userIdx = -1
  for (let i = msgs.length - 1; i >= 0; i--) {
    if (msgs[i] && msgs[i].role === 'user') { userIdx = i; break }
  }
  if (userIdx < 0) return
  const userMsg = msgs[userIdx]
  const userText = (userMsg.text === '(图片)' || userMsg.text === '(附件)') ? '' : (userMsg.text || '')
  const ready = ensureQuickReady(g)
  if (!ready.ok) { failQuickReady(ready.error); return }
  if (g.kind === 'image') {
    if (!userText) return
    const removed = session.messages.splice(userIdx + 1)
    updateSession(session.id, { messages: session.messages })
    deleteUnreferencedImages(collectSessionImagePaths({ messages: removed }))
    await runQuickImage(g, session, userText)
    return
  }
  if (!window.piBridge || !window.piBridge.quickChat) return
  const dataUrls = []
  for (const p of (userMsg.imagePaths || [])) {
    const d = window.piBridge.quickReadImage(p)
    if (d) dataUrls.push(d)
  }
  const removed = session.messages.splice(userIdx + 1)
  session.messages.push({ role: 'assistant', text: '', thinking: '', tools: [], error: '', aborted: false })
  updateSession(session.id, { messages: session.messages })
  deleteUnreferencedImages(collectSessionImagePaths({ messages: removed }))
  dispatchQuickChat(session, g, buildQuickApiMessages(g, session, userText, dataUrls), userText.slice(0, 80))
}

let sending = false
async function send() {
  if (mode.value === 'quick') return sendQuick()
  if (mode.value === 'workbench' && legacyReadOnly.value) {
    showToast('该历史会话仅可查看，请点击「新上下文继续」后再发送')
    return
  }
  if (mode.value === 'workbench' && currentSession.value && runStates.has(currentSession.value.id)) {
    if (inputText.value.trim()) return sendSteer()
    return
  }
  if ((currentSession.value && runStates.has(currentSession.value.id)) || sending) return
  if (pendingImageReads.length) {
    sending = true
    try { await Promise.all(pendingImageReads) } finally { sending = false }
    if (currentSession.value && runStates.has(currentSession.value.id)) return
  }
  if (!inputText.value.trim() && !images.value.length && !attachedFiles.value.length) return
  if (!window.piBridge || !window.piBridge.run) {
    errorMsg.value = 'preload 桥未加载，需在 uTools 中运行'
    return
  }
  const targetCwd = effectiveGroupCwd(activeGroup.value)
  if (targetCwd && window.piBridge.isWorkspaceApproved && !window.piBridge.isWorkspaceApproved(targetCwd)) {
    errorMsg.value = `工作目录「${targetCwd}」尚未在本机授权，请点击顶部目录或设置中的「选择」重新授权`
    showToast('工作目录尚未在本机授权，请重新选择')
    return
  }
  if (isRiskyTool(toolForSession(currentSession.value, activeGroup.value)) && !sessionRiskConfirmed.value) {
    pendingRegenerate = false
    pendingRiskConfirm.value = true
    return
  }
  pendingRiskConfirm.value = false
  const userText = inputText.value.trim()
  const outImages = [...images.value]
  const outFiles = [...attachedFiles.value]
  const g = snapshotConfig(activeGroup.value)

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

  if (!currentSession.value || currentSession.value.groupId !== activeId.value || currentSession.value.mode !== 'workbench') {
    currentSession.value = createSession(activeId.value, g, { mode: 'workbench' })
    sessions.value = mode.value === 'quick'
      ? listSessions({ mode: 'quick', groupId: activeQuickId.value })
      : listSessions({ mode: 'workbench', groupId: activeId.value })
    resetPaging()
  }
  const session = currentSession.value
  if (runStates.has(session.id)) return
  const hadHistory = session.messages.length > 0

  const prompt = buildPromptText(g, userText)
  const fileNames = outFiles.map(f => String(f).split(/[\\/]/).pop()).filter(Boolean)
  const imageRefs = outImages.length ? { imageCount: outImages.length, imagePaths } : {}
  const fileRefs = fileNames.length ? { fileNames, filePaths: outFiles } : {}
  const fallbackUserText = outImages.length ? '(图片)' : '(附件)'
  session.messages.push({ role: 'user', text: userText || fallbackUserText, ...imageRefs, ...fileRefs })
  if (session.title === '新对话') session.title = titleFromText(userText || fallbackUserText)
  session.messages.push({ role: 'assistant', text: '', thinking: '', tools: [], error: '', aborted: false })
  updateSession(session.id, { config: { ...g }, messages: session.messages, title: session.title })

  inputText.value = ''
  images.value = []
  attachedFiles.value = []
  errorMsg.value = ''
  composerEl.value && composerEl.value.closeMenus()
  const cache = ensureDraftCache()
  if (cache[activeKey.value]) {
    cache[activeKey.value] = ''
    draftDirty = true
    flushDraft()
  }

  // 工作台首条消息也先确保 RPC 就绪：JSON 模式下审批门会把高风险工具直接阻止
  await prewarmActive(session.piSessionId).catch(() => {})

  dispatchRun(session, g, {
    prompt,
    promptPreview: userText.slice(0, 80),
    sendFiles,
    hadHistory,
  })
}

function regenerate() {
  if (!currentSession.value) return
  if (mode.value === 'quick') return regenerateQuick()
  if (runStates.has(currentSession.value.id)) return
  if (!window.piBridge || !window.piBridge.run) return
  const targetCwd = effectiveGroupCwd(activeGroup.value)
  if (targetCwd && window.piBridge.isWorkspaceApproved && !window.piBridge.isWorkspaceApproved(targetCwd)) {
    errorMsg.value = `工作目录「${targetCwd}」尚未在本机授权，请点击顶部目录或设置中的「选择」重新授权`
    showToast('工作目录尚未在本机授权，请重新选择')
    return
  }
  const msgs = currentSession.value.messages || []
  let userIdx = -1
  for (let i = msgs.length - 1; i >= 0; i--) {
    if (msgs[i] && msgs[i].role === 'user') { userIdx = i; break }
  }
  if (userIdx < 0) return
  if (isRiskyTool(toolForSession(currentSession.value, activeGroup.value)) && !sessionRiskConfirmed.value) {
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
  const g = snapshotConfig(activeGroup.value)

  // 先尝试启动运行，同步校验失败时恢复原回答，避免误删历史结果
  const prevTail = currentSession.value.messages.slice(userIdx + 1)
  currentSession.value.messages.splice(userIdx + 1)
  currentSession.value.messages.push({ role: 'assistant', text: '', thinking: '', tools: [], error: '', aborted: false })

  const started = dispatchRun(currentSession.value, g, {
    prompt: buildPromptText(g, rawUserText),
    promptPreview: rawUserText.slice(0, 80),
    sendFiles,
    hadHistory: userIdx > 0,
  }, { rollbackOnSyncError: true })
  if (!started) {
    currentSession.value.messages.splice(userIdx + 1, currentSession.value.messages.length - (userIdx + 1), ...prevTail)
    showToast('重新生成失败，已保留原回答')
    return
  }
  updateSession(currentSession.value.id, { config: { ...g }, messages: currentSession.value.messages })
}

function refreshSessionsKeep() {
  sessions.value = mode.value === 'quick'
    ? listSessions({ mode: 'quick', groupId: activeQuickId.value })
    : listSessions({ mode: 'workbench', groupId: activeId.value })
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
  // 排队中的任务取消后不会再触发 onDone，需主动收口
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
const usageLine = computed(() => {
  const u = currentSession.value && currentSession.value.usage
  if (!u || !u.totalTokens) return ''
  return `${u.totalTokens} tokens`
})

function toolForSend(g) {
  const src = (g && g.tool) || TOOL_PRESETS.read
  const t = {
    ...src,
    list: (src.list || []).slice(),
    mcpServers: src.mcpServers || '',
    skillNames: (src.skillNames || []).slice(),
  }
  t.skillPaths = t.skills === 'some'
    ? (t.skillNames || []).map(n => (skills.value.find(x => x.name === n) || {}).dir).filter(Boolean)
    : []
  return t
}

// 会话级覆盖：模型/思考/技能/MCP 优先于分组配置，未设置时回落到分组
function toolForSession(session, g) {
  const t = toolForSend(g)
  const ov = (session && session.overrides) || {}
  if (ov.skills === 'off') t.skills = 'off'
  else if (ov.skills === 'all') t.skills = 'all'
  if (ov.mcp === 'off') t.mcp = 'off'
  else if (ov.mcp === 'all') t.mcp = 'all'
  t.skillPaths = t.skills === 'some'
    ? (t.skillNames || []).map(n => (skills.value.find(x => x.name === n) || {}).dir).filter(Boolean)
    : []
  return t
}
function modelForSession(session, g) {
  const ov = (session && session.overrides) || {}
  return ov.model || (g && g.model) || ''
}
function thinkingForSession(session, g) {
  const ov = (session && session.overrides) || {}
  return ov.thinking || (g && g.thinking) || ''
}
async function onSessionOverride(patch) {
  const s = currentSession.value
  if (!s || s.mode !== 'workbench') return
  // 启用全部 MCP 工具等于引入新工具集：先显式确认
  if (patch && patch.mcp === 'all') {
    sessionConfirm.value = {
      title: '确认启用全部 MCP 工具？',
      message: '本会话将加载所有已配置的 MCP 服务器工具（不受分组白名单限制），可能执行本地命令或访问网络。',
      detail: [`会话：${s.title || '未命名'}`, '范围：当前会话'],
      patch,
    }
    return
  }
  applySessionOverride(patch)
}
// 终端一键安装会执行 npm 全局安装（下载并运行第三方包）：先展示完整命令，确认后再执行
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
  sessionConfirm.value = null
  if (c && c.installPi) { installPi(); return }
  if (c && c.patch) applySessionOverride(c.patch)
}
async function applySessionOverride(patch) {
  const s = currentSession.value
  if (!s || s.mode !== 'workbench') return
  const next = { ...(s.overrides || {}) }
  for (const [k, v] of Object.entries(patch || {})) {
    if (v === null || v === '' || v === undefined) delete next[k]
    else next[k] = String(v)
  }
  s.overrides = next
  updateSession(s.id, { overrides: next })
  // 工具/资源参数变化需要重建该会话的常驻 RPC 进程；下一轮按新参数拉起
  try {
    if (window.piBridge && window.piBridge.stopSessionRpc) window.piBridge.stopSessionRpc(s.piSessionId)
  } catch (_) {}
  if (runStates.has(s.id)) showToast('新参数将在当前回答结束后生效')
  else showToast('会话参数已更新')
}

function onSaveGroup(next, silent, opts) {
  const forceRefreshEnv = !!(opts && opts.forceRefreshEnv)
  const idx = groups.value.findIndex(g => g.id === next.id)
  const prev = idx >= 0 ? groups.value[idx] : null
  const prevPerm = prev ? toolSummary(prev.tool) : ''
  const nextPerm = toolSummary(next.tool)
  const permChanged = !prev || prevPerm !== nextPerm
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
      sessionRiskConfirmed.value = false
      pendingRiskConfirm.value = false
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
  if (piSessionIds.length && window.piBridge) {
    if (window.piBridge.deletePiSessions) {
      try { window.piBridge.deletePiSessions(piSessionIds) } catch (_) {}
    } else if (window.piBridge.deletePiSession) {
      for (const id of piSessionIds) {
        try { window.piBridge.deletePiSession(id) } catch (_) {}
      }
    }
  }
  deleteUnreferencedImages(imgPaths)
  groups.value = groups.value.filter(x => x.id !== g.id)
  saveGroups(groups.value)
  attachmentCache.delete(g.id)
  const activeDeleted = activeId.value === g.id
  if (activeDeleted) {
    activeId.value = groups.value[0].id
    saveActiveId(activeId.value)
    lastSessionByMode.workbench = ''
  }
  // 在工作台模式下删分组时才更新工作台会话列表，避免覆盖快速模式侧栏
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

function clearQuickHistory() {
  if (anyRunning.value) return showToast('请先停止正在运行的任务')
  const list = listSessions({ mode: 'quick' })
  const paths = []
  for (const e of list) {
    const s = getSession(e.id)
    if (s) paths.push(...collectSessionImagePaths(s))
  }
  clearSessionsByMode('quick')
  if (paths.length && window.piBridge && window.piBridge.deleteImages) {
    try { window.piBridge.deleteImages(paths) } catch (_) {}
  }
  // 只清理当前处于快速模式时的界面状态；工作台侧栏不能被快速历史清除影响
  if (mode.value === 'quick') {
    currentSession.value = null
    lastSessionByMode.quick = ''
    errorMsg.value = ''
    sessions.value = []
    historySessions.value = []
  }
  showToast('已清空快速历史')
}
function clearWorkbenchHistory() {
  if (anyRunning.value) return showToast('请先停止正在运行的任务')
  const list = listSessions({ mode: 'workbench' })
  const piIds = list.map(s => s.piSessionId).filter(Boolean)
  // 工作台会话里的粘贴图片同样需要随会话清理
  const imgPaths = []
  for (const s of list) {
    const full = getSession(s.id)
    if (full) imgPaths.push(...collectSessionImagePaths(full))
  }
  clearSessionsByMode('workbench')
  if (imgPaths.length && window.piBridge && window.piBridge.deleteImages) {
    try { window.piBridge.deleteImages([...new Set(imgPaths)]) } catch (_) {}
  }
  if (piIds.length && window.piBridge) {
    if (window.piBridge.deletePiSessions) {
      try { window.piBridge.deletePiSessions(piIds) } catch (_) {}
    } else if (window.piBridge.deletePiSession) {
      for (const id of piIds) { try { window.piBridge.deletePiSession(id) } catch (_) {} }
    }
  }
  // 只清理当前处于工作台模式时的界面状态；快速侧栏不能被工作台转录清除影响
  if (mode.value === 'workbench') {
    currentSession.value = null
    lastSessionByMode.workbench = ''
    contextInfo.value = null
    legacyReadOnly.value = false
    sessions.value = []
    historySessions.value = []
  }
  showToast('已清空工作台转录')
}
function clearImagesOnly() {
  try { if (window.piBridge && window.piBridge.clearImages) window.piBridge.clearImages() } catch (_) {}
  showToast('已清空图片缓存')
}

function clearAllConversations() {
  if (anyRunning.value) { showToast('请先停止正在运行的任务'); return }
  const list = clearAllSessions()
  if (window.piBridge && window.piBridge.clearImages) {
    try { window.piBridge.clearImages() } catch (_) {}
  }
  const piSessionIds = list.map(s => s && s.piSessionId).filter(Boolean)
  if (piSessionIds.length && window.piBridge) {
    if (window.piBridge.deletePiSessions) {
      try { window.piBridge.deletePiSessions(piSessionIds) } catch (_) {}
    } else if (window.piBridge.deletePiSession) {
      for (const id of piSessionIds) {
        try { window.piBridge.deletePiSession(id) } catch (_) {}
      }
    }
  }
  currentSession.value = null
  lastSessionByMode.quick = ''
  lastSessionByMode.workbench = ''
  contextInfo.value = null
  sessions.value = []
  historySessions.value = []
  showHistory.value = false
  showToast(`已清空 ${list.length} 个对话`)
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
function onQuickStateUpdated(state) {
  if (state && state.providers) quickState.value = state
  else loadQuickState()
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
  if (imgPaths.length && window.piBridge && window.piBridge.deleteImages) {
    try { window.piBridge.deleteImages(imgPaths) } catch (_) {}
  }
  quickGroups.value = quickGroups.value.filter(x => x.id !== g.id)
  saveQuickGroups(quickGroups.value)
  attachmentCache.delete(g.id)
  const activeDeleted = activeQuickId.value === g.id
  if (activeDeleted) {
    activeQuickId.value = quickGroups.value[0] ? quickGroups.value[0].id : 'q-chat'
    savePrefsPatch({ activeQuickId: activeQuickId.value })
  }
  // 在工作台模式下删快速分组时，不能把侧栏会话与当前工作台会话切走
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
function onConfigSaved() {
  if (anyRunning.value) {
    pendingConfigRestart = true
    showToast('新配置将在当前回答结束后生效')
    return
  }
  restartEngineForConfig()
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

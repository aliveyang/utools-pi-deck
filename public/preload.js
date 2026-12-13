// PiDeck preload：渲染进程 ↔ Node/uTools 薄桥接层
// 核心逻辑在 shared/*.cjs（dev 用 ../shared，构建后 dist 用 ./shared）
let coreErr = ''
function loadShared(name, recordErr) {
  for (const rel of [`./shared/${name}`, `../shared/${name}`]) {
    try { return require(rel) }
    catch (e) { if (recordErr) coreErr = (coreErr ? coreErr + ' / ' : '') + e.message }
  }
  return null
}

const core = loadShared('pi-core.cjs', true)
const localStoreMod = loadShared('local-store.cjs', true)

const lazyShared = name => {
  let loaded = false
  let mod = null
  const fn = () => (loaded ? mod : (loaded = true, mod = loadShared(name)))
  fn.peek = () => mod
  return fn
}
const getRpcEngine = lazyShared('rpc-engine.cjs')
const getAuditMod = lazyShared('audit.cjs')
const getConfigCore = lazyShared('config.cjs')
const getRunnerMod = lazyShared('runner.cjs')
const getQuickConfigMod = lazyShared('quick-config.cjs')
const getQuickApiMod = lazyShared('quick-api.cjs')
const getWbStoreMod = lazyShared('workbench-store.cjs')
const getMcpStoreMod = lazyShared('mcp-store.cjs')
const getGitToolsMod = lazyShared('git-tools.cjs')
const getWorkspaceFsMod = lazyShared('workspace-fs.cjs')

const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { Buffer } = require('node:buffer')
const { execFile } = require('node:child_process')
let electronWebUtils = null
try { electronWebUtils = require('electron').webUtils || null } catch (_) { electronWebUtils = null }

if (!core || !localStoreMod) {
  const errMsg = coreErr || 'shared 模块加载失败'
  // 降级桥：字段需与正常分支保持一致，避免前端取到 undefined
  window.piBridge = {
    resolvePiAsync: () => Promise.resolve({ ok: false, error: 'pi-core 加载失败：' + errMsg }),
    resetPiCache: () => {},
    installPiInTerminal: () => false,
    getConfig: () => ({}), getConfigAsync: () => Promise.resolve({}), setConfig: () => ({}),
    readCache: () => null, readCacheMeta: () => null, readCacheMetaAsync: () => Promise.resolve(null), writeCache: () => false,
    readLocal: (_k, fb) => fb, readLocalAsync: (_k, fb) => Promise.resolve(fb), writeLocal: () => false,
    prewarmRpc: () => Promise.resolve(false), stopRpc: () => {}, getRpcDefaults: () => null,
    listSkillsAsync: () => Promise.resolve([]),
    listTemplatesAsync: () => Promise.resolve([]),
    skillStateAsync: () => Promise.resolve({ ok: false, error: 'pi-core 加载失败', approved: [], roots: [], skills: [] }),
    pickSkillDir: () => ({ ok: false, error: 'pi-core 加载失败' }),
    removeSkillDir: () => ({ ok: false, error: 'pi-core 加载失败' }),
    listModelsAsync: () => Promise.resolve([]),
    listFilesAsync: () => Promise.resolve([]),
    readWorkspaceFile: () => Promise.resolve({ ok: false, error: 'pi-core 加载失败' }),
    readWorkspaceImage: () => Promise.resolve({ ok: false, error: 'pi-core 加载失败' }),
    writeWorkspaceFile: () => Promise.resolve({ ok: false, error: 'pi-core 加载失败' }),
    createWorkspaceEntry: () => Promise.resolve({ ok: false, error: 'pi-core 加载失败' }),
    moveWorkspaceEntry: () => Promise.resolve({ ok: false, error: 'pi-core 加载失败' }),
    deleteWorkspaceEntry: () => Promise.resolve({ ok: false, error: 'pi-core 加载失败' }),
    importWorkspaceFiles: () => Promise.resolve({ ok: false, error: 'pi-core 加载失败' }),
    takeDroppedFiles: () => [],
    listWorkspaceTree: () => Promise.resolve({ ok: false, error: 'pi-core 加载失败', entries: [] }),
    revealWorkspacePath: () => false,
    detectContextFiles: () => [], getDefaults: () => Promise.resolve({}),
    getEnvAsync: () => Promise.resolve({ ok: false, errorCode: '', error: 'pi-core 加载失败', agentDir: '', configs: [] }),
    deletePiSession: () => ({ ok: false, removed: 0 }),
    deletePiSessions: () => ({ ok: false, removed: 0 }),
    saveTextFile: () => ({ ok: false, unsupported: true }),
    openExternal: () => false, openPath: () => false,
    run: () => { throw new Error('pi-core 加载失败：' + errMsg) },
    cancel: () => {}, saveImage: () => { throw new Error('pi-core 加载失败') },
    cancelRun: () => false, stopAllRuns: () => false,
    stopSessionRpc: () => false,
    cancelSubagent: () => Promise.reject(new Error('pi-core 加载失败')),
    hasPiSessionFile: () => false,
    auditExtensionChange: () => false,
    storageUsageAsync: () => Promise.resolve({ ok: false, total: 0, items: [] }),
    getQueueState: () => ({ active: 0, max: 2, queue: [] }),
    respondExtensionUi: () => false,
    workbenchCommand: () => Promise.reject(new Error('pi-core 加载失败')),
    mcpListAsync: () => Promise.resolve({ ok: false, error: 'pi-core 加载失败', servers: [] }),
    mcpSaveAsync: () => Promise.resolve({ ok: false, error: 'pi-core 加载失败' }),
    mcpRemoveAsync: () => Promise.resolve({ ok: false, error: 'pi-core 加载失败' }),
    mcpTestAsync: () => Promise.resolve({ ok: false, error: 'pi-core 加载失败' }),
    deleteImages: () => 0, clearImages: () => 0,
    pickFolder: () => null, pickFiles: () => null,
    pickExecutable: () => ({ ok: false, error: 'pi-core 加载失败' }),
    clearExecutable: () => ({ ok: false, error: 'pi-core 加载失败' }),
    isWorkspaceApproved: () => false,
    listApprovedWorkspaces: () => [],
    grantApprovalMode: () => false,
    isApprovalModeGranted: () => true,
    auditTailAsync: () => Promise.resolve([]),
    auditExportAsync: () => Promise.resolve(''),
    auditDir: () => '', auditClear: () => ({ removed: 0, failed: 0 }),
    configState: () => ({ ok: false, error: 'pi-core 加载失败' }),
    configSave: () => ({ ok: false, error: 'pi-core 加载失败' }),
    configRemoveKey: () => ({ ok: false, error: 'pi-core 加载失败' }),
    configAuthCheck: () => Promise.resolve({ status: 'unavailable' }),
    configLoginCommand: () => '',
    openTerminalForProvider: () => false,
    quickState: () => ({ version: 1, activeId: '', providers: [], presets: [] }),
    quickSaveProvider: () => ({ ok: false, error: 'quick 模块加载失败' }),
    quickRemoveProvider: () => ({ ok: false, error: 'quick 模块加载失败' }),
    quickRemoveKey: () => ({ ok: false, error: 'quick 模块加载失败' }),
    quickSetActive: () => ({ ok: false, error: 'quick 模块加载失败' }),
    quickListModels: () => Promise.resolve({ ok: false, error: 'quick 模块加载失败' }),
    quickTest: () => Promise.resolve({ ok: false, error: 'quick 模块加载失败' }),
    quickChat: () => ({ cancel: () => {}, unsupported: true }),
    quickImage: () => Promise.resolve({ ok: false, error: 'quick 模块加载失败' }),
    quickCancelImage: () => false,
    quickReadImage: () => '',
    quickReadImageAsync: () => Promise.resolve(''),
    quickSaveImageAs: () => ({ ok: false, error: 'quick 模块加载失败' }),
    wbList: () => [],
    wbGet: () => null,
    wbSave: () => false,
    wbRemove: () => null,
    wbClear: () => [],
    wbUiStateGet: () => ({ version: 1, projects: {}, sessions: {}, updatedAt: 0 }),
    wbUiStateUpdate: () => false,
    wbListNativeSessions: () => [],
    wbNativeGet: () => ({ ok: false, error: 'pi-core 加载失败' }),
    wbBuildExcerpt: () => ({ ok: false, error: 'pi-core 加载失败' }),
    gitSummary: () => Promise.resolve({ ok: false, notGit: true }),
    gitWorktreeList: () => Promise.resolve({ ok: false, error: 'pi-core 加载失败', worktrees: [] }),
    gitWorktreeAdd: () => Promise.resolve({ ok: false, error: 'pi-core 加载失败' }),
    gitWorktreeRemove: () => Promise.resolve({ ok: false, error: 'pi-core 加载失败' }),
  }
} else {
  boot()
}

function perfNow() {
  return (typeof performance !== 'undefined' && typeof performance.now === 'function') ? performance.now() : Date.now()
}

function boot() {
  const perf = window.__pideckPerf = window.__pideckPerf || {}
  perf.preloadStart = perfNow()

  // uTools 可能在 Vue 挂载前派发进入事件：preload 最早接住并缓存，渲染层挂载后再取
  // 同时登记经系统入口传入的本地文件到本机授权白名单
  if (window.utools && window.utools.onPluginEnter) {
    window.__pideckEnterQueue = window.__pideckEnterQueue || []
    window.utools.onPluginEnter(action => {
      try { recordEnterApprovedFiles(action) } catch (_) {}
      window.__pideckEnterQueue.push(action)
      window.dispatchEvent(new CustomEvent('pideck:enter', { detail: action }))
    })
  }

  // 延迟获取 uTools 插件专属临时目录与本地数据目录（零启动期同步 IPC / 磁盘 I/O）
  let _rootsResolved = false
  let _pluginTempRoot = ''
  let _pluginLocalRoot = ''
  function getPluginRoots() {
    if (_rootsResolved) return { tempRoot: _pluginTempRoot, localRoot: _pluginLocalRoot }
    _rootsResolved = true
    try {
      if (window.utools && typeof window.utools.getPluginTempPath === 'function') {
        _pluginTempRoot = window.utools.getPluginTempPath() || ''
      }
    } catch (_) {}
    try {
      if (window.utools && typeof window.utools.getPluginLocalDataPath === 'function') {
        _pluginLocalRoot = window.utools.getPluginLocalDataPath() || ''
      }
    } catch (_) {}
    return { tempRoot: _pluginTempRoot, localRoot: _pluginLocalRoot }
  }

  let _storeInstance = null
  function getStore() {
    if (_storeInstance) return _storeInstance
    const { tempRoot, localRoot } = getPluginRoots()
    _storeInstance = localStoreMod.createLocalStore({
      ...(tempRoot ? { cacheDir: path.join(tempRoot, 'cache') } : {}),
      ...(localRoot ? { configFile: path.join(localRoot, 'config.json'), localStateFile: path.join(localRoot, 'state.json'), imageDir: path.join(localRoot, 'images') } : {}),
      legacyConfigFile: path.join(os.homedir(), '.pideck', 'config.json'),
      asyncCleanup: true,
    })
    return _storeInstance
  }

  // 快速模式：供应商配置与本机 API 客户端（Key 只在本进程内使用）
  let _quickConfigInstance = null
  function getQuickConfig() {
    if (_quickConfigInstance) return _quickConfigInstance
    const mod = getQuickConfigMod()
    if (!mod) return null
    const { localRoot } = getPluginRoots()
    const file = localRoot ? path.join(localRoot, 'quick.json') : path.join(os.homedir(), '.pideck', 'quick.json')
    _quickConfigInstance = mod.createQuickConfig({ file })
    return _quickConfigInstance
  }
  let _quickApiInstance = null
  function getQuickApi() {
    if (_quickApiInstance) return _quickApiInstance
    const mod = getQuickApiMod()
    if (!mod) return null
    _quickApiInstance = mod.createQuickApi()
    return _quickApiInstance
  }
  const _quickImageControls = new Map()

  // 工作台本地会话存储（全文与索引只在本机插件数据目录，不同步）
  let _wbStoreInstance = null
  function getWbStore() {
    if (_wbStoreInstance) return _wbStoreInstance
    const mod = getWbStoreMod()
    if (!mod) return null
    const { localRoot } = getPluginRoots()
    const root = localRoot ? path.join(localRoot, 'workbench') : path.join(os.homedir(), '.pideck', 'workbench')
    _wbStoreInstance = mod.createWorkbenchStore({ root })
    return _wbStoreInstance
  }

  function getMcpStore(cwd) {
    const mod = getMcpStoreMod()
    if (!mod) return null
    try {
      return mod.createMcpStore({ agentDir: core.agentDir(), cwd })
    } catch (_) {
      return null
    }
  }

  // 工作台内置扩展：审批门随包分发（-ne 只关自动发现，显式 --extension 仍生效）
  let _pluginRootPath = null
  function getPluginRootPath() {
    if (_pluginRootPath !== null) return _pluginRootPath
    _pluginRootPath = ''
    try {
      if (typeof require.resolve === 'function') {
        const resolved = require.resolve('./shared/pi-core.cjs')
        if (resolved) { _pluginRootPath = path.dirname(path.dirname(resolved)); return _pluginRootPath }
      }
    } catch (_) {}
    try {
      if (typeof __dirname === 'string' && __dirname) _pluginRootPath = __dirname
    } catch (_) {}
    return _pluginRootPath
  }
  const _asarExtBufCache = new Map()
  function getExtensionExtractDir() {
    const { tempRoot } = getPluginRoots()
    return tempRoot ? path.join(tempRoot, 'extensions') : path.join(os.tmpdir(), 'pideck-extensions')
  }
  function extensionFile(name) {
    const root = getPluginRootPath()
    if (!root) return ''
    for (const dir of [path.join(root, 'extensions'), path.join(root, 'public', 'extensions')]) {
      try {
        const p = path.join(dir, name)
        if (!fs.existsSync(p)) continue
        if (!localStoreMod.isAsarPath(p)) return p
        // uTools 生产包位于 .asar 归档内，外部 Node 子进程 pi 无法直接读取，需物化到本机临时目录
        let buf = _asarExtBufCache.get(p)
        if (!buf) {
          buf = fs.readFileSync(p)
          _asarExtBufCache.set(p, buf)
        }
        return localStoreMod.materializeAsarFile(p, getExtensionExtractDir(), { content: buf })
      } catch (_) {}
    }
    return ''
  }
  function getApprovalExtensionPath() {
    return extensionFile('pideck-approval.js')
  }
  function getBuiltinExtensionPaths() {
    return ['pideck-plan.js', 'pideck-todo.js', 'pideck-subagent.js']
      .map(extensionFile)
      .filter(Boolean)
  }
  function workbenchExtensions(tool) {
    const approval = getApprovalExtensionPath()
    const list = approval ? [approval] : []
    // 分组显式开启「扩展」时才加载 Plan/Todo/Subagent，避免默认扩大能力面
    if (tool && tool.ext === true) list.push(...getBuiltinExtensionPaths())
    return list
  }

  const CHECKPOINT_TOOLS = new Set(['edit', 'write', 'bash', 'powershell'])
  const APPROVAL_MODES = new Set(['standard', 'auto-edit', 'yolo'])
  function normalizeApprovalMode(v) {
    const s = String(v || '')
    return APPROVAL_MODES.has(s) ? s : 'standard'
  }
  // 高风险审批策略必须由真实用户手势确认后，在本次插件进程内有效；
  // 渲染层即便被注入也无法凭空把审批降到 auto-edit / yolo。
  const approvalGrants = new Set()
  // userActivation 在个别运行时不可用：退化为「最近 3 秒内出现过真实输入事件」（isTrusted 为真）
  let lastGestureAt = 0
  try {
    const markGesture = ev => { if (ev && ev.isTrusted) lastGestureAt = Date.now() }
    window.addEventListener('pointerdown', markGesture, true)
    window.addEventListener('keydown', markGesture, true)
  } catch (_) {}
  function hasUserActivation() {
    try {
      if (typeof navigator !== 'undefined' && navigator.userActivation && navigator.userActivation.isActive) return true
    } catch (_) {}
    return Date.now() - lastGestureAt < 3000
  }
  function grantApprovalMode(mode) {
    const m = String(mode || '')
    if (m !== 'auto-edit' && m !== 'yolo') return false
    if (!hasUserActivation()) return false
    approvalGrants.add(m)
    return true
  }
  function approvalModeGranted(mode) {
    const m = String(mode || '')
    return (m !== 'auto-edit' && m !== 'yolo') ? true : approvalGrants.has(m)
  }
  const APPROVAL_MODE_UNCONFIRMED = '「自动放行编辑 / 完全自主」需要在界面中确认后才能使用，请重新选择一次审批策略'
  function needsCheckpoint(tool) {
    const t = tool || {}
    if ((t.list || []).some(n => CHECKPOINT_TOOLS.has(n))) return true
    if (t.mcp === 'all') return true
    if (t.mcp === 'servers' && String(t.mcpServers || '').trim()) return true
    return !!t.ext
  }
  // 审批门缺失时必须拒绝（fail-closed）：需要审批的权限 = 内置写 / 命令工具、MCP、扩展或项目级信任开关
  const APPROVAL_GATE_MISSING = '审批门扩展缺失，已阻止含写文件 / 执行命令 / MCP / 扩展权限的运行，请重新安装 PiDeck 后重试'
  function needsApprovalGate(tool) {
    const t = tool || {}
    if ((t.list || []).some(n => CHECKPOINT_TOOLS.has(n))) return true
    if (t.mcp === 'all') return true
    if (t.mcp === 'servers' && String(t.mcpServers || '').trim()) return true
    if (t.ext || t.trust) return true
    return false
  }
  let _gitToolsInstance = null
  function getGitTools() {
    if (_gitToolsInstance) return _gitToolsInstance
    const mod = getGitToolsMod()
    if (!mod) return null
    _gitToolsInstance = mod.createGitTools ? mod.createGitTools({ auditRecord }) : mod
    return _gitToolsInstance
  }
  function isPathInApprovedWorkspaces(p) {
    const raw = typeof p === 'string' ? p.trim() : ''
    if (!raw) return false
    let real = ''
    try { real = fs.realpathSync(raw) } catch (_) { return false }
    const roots = [core.resolveCwd(''), ...getApprovedWorkspaces()]
    for (const r of roots) {
      if (!r) continue
      let realRoot = ''
      try { realRoot = fs.realpathSync(r) } catch (_) { continue }
      if (localStoreMod.isPathWithinRoot(real, realRoot)) return true
    }
    return false
  }
  // 受控工作区读写层：审计由 Node 侧注入，删除优先走系统回收站
  let _workspaceFsInstance = null
  function getWorkspaceFs() {
    if (_workspaceFsInstance) return _workspaceFsInstance
    const mod = getWorkspaceFsMod()
    if (!mod) return null
    _workspaceFsInstance = mod.createWorkspaceFs({
      auditRecord,
      trashItem: async p => {
        if (window.utools && typeof window.utools.shellTrashItem === 'function') {
          return window.utools.shellTrashItem(p)
        }
        throw new Error('当前环境不支持系统回收站')
      },
    })
    return _workspaceFsInstance
  }
  // 导入来源：必须是本机已授权文件、临时图片或当前工作区内文件
  function resolveWorkspaceImportSources(srcPaths, safeCwd) {
    if (!Array.isArray(srcPaths)) return []
    const st = getStore()
    let realImgDir = ''
    try { if (st.imageDir && fs.existsSync(st.imageDir)) realImgDir = fs.realpathSync(st.imageDir) } catch (_) {}
    const roots = [core.resolveCwd(''), ...getApprovedWorkspaces(), safeCwd].filter(Boolean)
    const realRoots = []
    for (const r of roots) {
      try { realRoots.push(fs.realpathSync(r)) } catch (_) {}
    }
    const approved = getApprovedFilesSet()
    const dropped = droppedApprovedSet()
    const out = []
    for (const raw of srcPaths) {
      if (typeof raw !== 'string' || !raw.trim()) continue
      let real = ''
      try {
        real = fs.realpathSync(raw.trim())
        if (!fs.statSync(real).isFile()) continue
      } catch (_) { continue }
      const ok = approved.has(real) || dropped.has(real) ||
        realRoots.some(r => localStoreMod.isPathWithinRoot(real, r)) ||
        (realImgDir && localStoreMod.isPathWithinRoot(real, realImgDir))
      if (ok) out.push(real)
      if (out.length >= 200) break
    }
    return out
  }
  // 快照中的 ref 只允许 7-64 位十六进制（兼容 SHA-1 / SHA-256 仓库），防止渲染层传入 git 选项
  function sanitizeSnapshot(snap) {
    const s = (snap && typeof snap === 'object') ? snap : {}
    const hex = v => (typeof v === 'string' && /^[0-9a-f]{7,64}$/i.test(v)) ? v : ''
    // 未跟踪文件哈希：用于区分快照前已存在与本轮新增，最多保留 1000 条；
    // 大文件可能以 size+mtime 指纹（s:<size>:<mtime>）代替内容哈希
    const untracked = {}
    if (s.untracked && typeof s.untracked === 'object' && !Array.isArray(s.untracked)) {
      let n = 0
      for (const [rel, hash] of Object.entries(s.untracked)) {
        if (n >= 1000) break
        if (typeof rel !== 'string' || !rel || rel.length > 1024 || /[\r\n\0]/.test(rel)) continue
        if (typeof hash !== 'string' || !/^([0-9a-f]{40,64}|s:\d{1,15}:\d{1,20})$/i.test(hash)) continue
        untracked[rel] = hash
        n++
      }
    }
    return { ok: true, head: hex(s.head), stash: hex(s.stash), untracked, at: Number(s.at) || 0 }
  }

  function quickProviderOrError(providerId) {
    const cfg = getQuickConfig()
    if (!cfg) return { error: '快速模式配置模块加载失败' }
    const provider = cfg.getSecret(providerId)
    if (!provider) return { error: '供应商不存在，请先在设置中配置' }
    return { provider }
  }

  // 渲染层可访问的缓存与本机状态 key 白名单（禁止读写内部路径/任意膨胀数据）
  const RENDERER_CACHE_KEY_RE = /^(models|skills|defaults|env|auth_[a-z0-9_-]{1,35})$/i
  // 本机状态仅放行草稿与「工作台会话已迁移」标记（二者都是本机状态，不进入同步库）
  const RENDERER_LOCAL_KEY_RE = /^(pideck\.drafts\.v1|pideck\.wb\.migrated\.v1)$/
  const MAX_LOCAL_VALUE_BYTES = 512 * 1024
  function isRendererCacheKey(key) {
    return RENDERER_CACHE_KEY_RE.test(String(key || ''))
  }
  function isRendererLocalKey(key) {
    return RENDERER_LOCAL_KEY_RE.test(String(key || ''))
  }

  function sanitizePublicConfig(cfg) {
    const c = (cfg && typeof cfg === 'object') ? cfg : {}
    return {
      engine: c.engine === 'rpc' ? 'rpc' : 'json',
      nodePath: typeof c.nodePath === 'string' ? c.nodePath : '',
      piCliPath: typeof c.piCliPath === 'string' ? c.piCliPath : '',
    }
  }

  // 懒注入本机手动指定的 Node / pi CLI 路径覆盖（必须先通过严格校验）；未覆盖时校验并使用上次解析快路径缓存
  let _piConfigured = false
  let _piConfiguredAsyncPromise = null
  function checkCachedNodeMeta(nodePath, nodeVersion) {
    const raw = typeof nodePath === 'string' ? nodePath.trim() : ''
    if (!raw || !core.isNodeExecutableName(raw)) return ''
    const m = /^v(\d+)\.(\d+)/.exec(String(nodeVersion || '').trim())
    if (!m) return ''
    const major = +m[1], minor = +m[2]
    return (major > 22 || (major === 22 && minor >= 19)) ? raw : ''
  }
  function isValidCachedNodePath(nodePath, nodeVersion) {
    const raw = checkCachedNodeMeta(nodePath, nodeVersion)
    if (!raw) return ''
    try {
      const real = fs.realpathSync(raw)
      return (core.isNodeExecutableName(real) && fs.statSync(real).isFile()) ? real : ''
    } catch (_) { return '' }
  }
  async function isValidCachedNodePathAsync(nodePath, nodeVersion) {
    const raw = checkCachedNodeMeta(nodePath, nodeVersion)
    if (!raw) return ''
    try {
      const real = await fs.promises.realpath(raw)
      return (core.isNodeExecutableName(real) && (await fs.promises.stat(real)).isFile()) ? real : ''
    } catch (_) { return '' }
  }
  function applyPiConfig(cfg, resolvedCache) {
    let validNode = ''
    let validPi = ''
    if (cfg && cfg.nodePath) {
      const r = core.validateNodeExecutable(cfg.nodePath)
      if (r.ok) validNode = r.path
    }
    if (cfg && cfg.piCliPath) {
      const r = core.validatePiCliPath(cfg.piCliPath)
      if (r.ok) validPi = r.path
    }
    core.setPathOverrides({ nodePath: validNode, piCliPath: validPi })
    if (!(cfg && (cfg.nodePath || cfg.piCliPath)) && core.seedResolvedPaths && resolvedCache && resolvedCache.data) {
      const cachedNode = isValidCachedNodePath(resolvedCache.data.nodePath, resolvedCache.data.nodeVersion)
      const cachedPi = resolvedCache.data.piPath ? core.validatePiCliPath(resolvedCache.data.piPath) : { ok: false }
      if (cachedNode && cachedPi.ok) {
        core.seedResolvedPaths({
          nodePath: cachedNode,
          nodeVersion: String(resolvedCache.data.nodeVersion || '').trim(),
          piPath: cachedPi.path,
        })
      }
    }
    _piConfigured = true
  }
  async function applyPiConfigAsync(cfg, resolvedCache) {
    const [nodeRes, piRes] = await Promise.all([
      (cfg && cfg.nodePath && core.validateNodeExecutableAsync)
        ? core.validateNodeExecutableAsync(cfg.nodePath)
        : Promise.resolve(cfg && cfg.nodePath ? core.validateNodeExecutable(cfg.nodePath) : { ok: false }),
      (cfg && cfg.piCliPath && core.validatePiCliPathAsync)
        ? core.validatePiCliPathAsync(cfg.piCliPath)
        : Promise.resolve(cfg && cfg.piCliPath ? core.validatePiCliPath(cfg.piCliPath) : { ok: false }),
    ])
    const validNode = nodeRes && nodeRes.ok ? nodeRes.path : ''
    const validPi = piRes && piRes.ok ? piRes.path : ''
    if (_piConfigured) return
    core.setPathOverrides({ nodePath: validNode, piCliPath: validPi })
    if (!(cfg && (cfg.nodePath || cfg.piCliPath)) && core.seedResolvedPaths && resolvedCache && resolvedCache.data) {
      const [cachedNode, cachedPi] = await Promise.all([
        isValidCachedNodePathAsync(resolvedCache.data.nodePath, resolvedCache.data.nodeVersion),
        resolvedCache.data.piPath
          ? (core.validatePiCliPathAsync ? core.validatePiCliPathAsync(resolvedCache.data.piPath) : Promise.resolve(core.validatePiCliPath(resolvedCache.data.piPath)))
          : Promise.resolve({ ok: false }),
      ])
      if (_piConfigured) return
      if (cachedNode && cachedPi && cachedPi.ok) {
        core.seedResolvedPaths({
          nodePath: cachedNode,
          nodeVersion: String(resolvedCache.data.nodeVersion || '').trim(),
          piPath: cachedPi.path,
        })
      }
    }
    _piConfigured = true
  }
  function ensurePiConfigured() {
    if (_piConfigured) return
    const st = getStore()
    const cfg = st.loadConfig()
    const resolvedCache = (cfg && (cfg.nodePath || cfg.piCliPath))
      ? null
      : (st.readCacheMeta ? st.readCacheMeta('pi-resolved') : null)
    applyPiConfig(cfg, resolvedCache)
  }
  function ensurePiConfiguredAsync() {
    if (_piConfigured) return Promise.resolve()
    if (_piConfiguredAsyncPromise) return _piConfiguredAsyncPromise
    _piConfiguredAsyncPromise = (async () => {
      const st = getStore()
      const cfg = await st.loadConfigAsync()
      if (_piConfigured) return
      const resolvedCache = (cfg && (cfg.nodePath || cfg.piCliPath))
        ? null
        : (st.readCacheMetaAsync ? await st.readCacheMetaAsync('pi-resolved') : null)
      if (!_piConfigured) await applyPiConfigAsync(cfg, resolvedCache)
    })().finally(() => { _piConfiguredAsyncPromise = null })
    return _piConfiguredAsyncPromise
  }

  let _auditInstance = null
  function getAudit() {
    if (_auditInstance) return _auditInstance
    const mod = getAuditMod()
    if (!mod) return null
    const { localRoot } = getPluginRoots()
    _auditInstance = localRoot ? mod.createAudit({ root: path.join(localRoot, 'audit') }) : mod
    return _auditInstance
  }

  function auditRecord(entry) {
    const a = getAudit()
    if (!a) return false
    try { return a.record(entry) } catch (_) { return false }
  }

  // 删除 pi 会话文件属于数据操作：在 Node 侧按真实删除结果记审计
  function auditPiSessionRemoval(result, ids) {
    const r = (result && typeof result === 'object') ? result : {}
    if (r.removed) {
      const list = (Array.isArray(ids) ? ids : [ids])
        .map(x => String(x || '').trim()).filter(Boolean).slice(0, 100)
      auditRecord({ type: 'data', action: 'delete-pi-session', count: Number(r.removed) || 0, sessionIds: list })
    }
    return result
  }

  // 审批审计：工具名与标题优先取 rpc-engine 保存的原始 extension_ui_request（含 [tool:...] 标记），
  // 决定从实际下发给 pi 的 payload 推导，避免审计日志与实际放行/拒绝不一致。
  function approvalAuditFields(meta, request) {
    const m = (meta && typeof meta === 'object') ? meta : {}
    const req = (request && typeof request === 'object') ? request : {}
    const reqTitle = String(req.title || req.message || '')
    const reqTag = /\[tool:([A-Za-z0-9_.:-]{1,80})\]/.exec(reqTitle)
    const rawTitle = reqTitle || String(m.title || '')
    const tag = reqTag || /\[tool:([A-Za-z0-9_.:-]{1,80})\]/.exec(rawTitle)
    return {
      tool: (String(req.toolName || '').trim() || (reqTag ? reqTag[1] : '') || String(m.tool || '').trim() || (tag ? tag[1] : '')).slice(0, 40),
      title: rawTitle.replace(/\[tool:[A-Za-z0-9_.:-]{1,80}\]\s*/g, '').trim().slice(0, 300),
    }
  }
  function deriveApprovalDecision(payload) {
    const p = (payload && typeof payload === 'object') ? payload : null
    if (!p) return '未知'
    if (p.cancelled === true) return '拒绝'
    if (typeof p.confirmed === 'boolean') return p.confirmed ? '允许' : '拒绝'
    if (typeof p.value === 'string' && p.value.trim()) return p.value.trim().slice(0, 20)
    return '未知'
  }

  let _runnerInstance = null
  function getRunner() {
    ensurePiConfigured()
    if (_runnerInstance) return _runnerInstance
    const mod = getRunnerMod()
    if (!mod) throw new Error('runner 模块加载失败')
    const { tempRoot } = getPluginRoots()
    const st = getStore()
    _runnerInstance = mod.createRunner({
      core,
      rpcEngine: getRpcEngine(),
      auditRecord,
      loadConfig: () => st.loadConfig(),
      tempDir: tempRoot || os.tmpdir(),
      prepareRun: opts => {
        const git = getGitTools()
        if (!git || !needsCheckpoint(opts && opts.tool)) return {}
        try {
          const snap = git.snapshot(opts.cwd)
          return snap && snap.ok ? { gitSnapshot: snap } : {}
        } catch (_) { return {} }
      },
    })
    return _runnerInstance
  }

  // 仅记录用户通过原生对话框 pickFolder() / pickFiles() 或 onPluginEnter 系统动作授权的目录与文件；严禁从渲染层或 dbStorage 写入白名单
  const workspaceRoots = new Set()
  const approvedFileSet = new Set()
  const MAX_APPROVED_WORKSPACES = 50
  const MAX_APPROVED_FILES = 200

  function persistApprovedWorkspace(realDir) {
    try {
      const st = getStore()
      const cfg = st.loadConfig() || {}
      const prev = Array.isArray(cfg.approvedWorkspaces) ? cfg.approvedWorkspaces.filter(x => typeof x === 'string' && x) : []
      const merged = [realDir, ...prev.filter(x => x !== realDir)].slice(0, MAX_APPROVED_WORKSPACES)
      st.saveConfig({ approvedWorkspaces: merged })
    } catch (_) {}
  }
  function getApprovedWorkspaces() {
    const out = new Set(workspaceRoots)
    try {
      const cfg = getStore().loadConfig() || {}
      if (Array.isArray(cfg.approvedWorkspaces)) {
        for (const d of cfg.approvedWorkspaces) {
          if (typeof d === 'string' && d.trim()) out.add(d.trim())
        }
      }
    } catch (_) {}
    return [...out]
  }
  function persistApprovedFiles(realPaths) {
    if (!realPaths.length) return
    try {
      const st = getStore()
      const cfg = st.loadConfig() || {}
      const prev = Array.isArray(cfg.approvedFiles) ? cfg.approvedFiles.filter(x => typeof x === 'string' && x) : []
      const merged = [...new Set([...realPaths, ...prev])].slice(0, MAX_APPROVED_FILES)
      st.saveConfig({ approvedFiles: merged })
    } catch (_) {}
  }
  function registerApprovedFiles(rawList) {
    const added = []
    for (const raw of (rawList || [])) {
      if (typeof raw !== 'string' || !raw.trim()) continue
      try {
        const real = fs.realpathSync(raw.trim())
        if (fs.statSync(real).isFile()) {
          approvedFileSet.add(real)
          added.push(real)
        }
      } catch (_) {}
    }
    if (added.length) persistApprovedFiles(added)
    return added
  }
  // 拖拽导入：只接受真实 OS 拖入事件（webUtils 取真实路径），授权仅保留 5 分钟且不写入持久白名单
  const droppedFiles = []
  const droppedApproved = new Map()
  const DROPPED_TTL_MS = 5 * 60 * 1000
  function droppedApprovedSet() {
    const now = Date.now()
    for (const [p, exp] of droppedApproved) if (exp <= now) droppedApproved.delete(p)
    return new Set(droppedApproved.keys())
  }
  function bindWorkspaceDrop() {
    if (window.__pideckWorkspaceDropBound) return
    window.__pideckWorkspaceDropBound = true
    window.addEventListener('drop', ev => {
      const t = ev.target
      if (!t || typeof t.closest !== 'function' || !t.closest('[data-pideck-workspace-drop]')) return
      const dt = ev.dataTransfer
      if (!dt || !dt.files || !dt.files.length) return
      // 无论能否取到路径都阻止默认导航；目录/无路径文件由页面给出提示
      ev.preventDefault()
      const raw = []
      for (const f of dt.files) {
        let p = ''
        try {
          p = (electronWebUtils && typeof electronWebUtils.getPathForFile === 'function')
            ? electronWebUtils.getPathForFile(f)
            : ((f && f.path) || '')
        } catch (_) {}
        if (p) raw.push(p)
      }
      if (!raw.length) return
      const added = []
      const exp = Date.now() + DROPPED_TTL_MS
      for (const p of raw) {
        try {
          const real = fs.realpathSync(p.trim())
          if (!fs.statSync(real).isFile()) continue
          droppedApproved.set(real, exp)
          added.push(real)
        } catch (_) {}
      }
      if (!added.length) return
      droppedFiles.push(...added)
      try { document.dispatchEvent(new Event('pideck:workspace-drop')) } catch (_) {}
    }, true)
  }
  bindWorkspaceDrop()
  function recordEnterApprovedFiles(action) {
    if (!action || typeof action !== 'object') return
    if (action.type === 'files' && Array.isArray(action.payload)) {
      const paths = action.payload.map(p => (p && typeof p === 'object' ? p.path : p)).filter(Boolean)
      registerApprovedFiles(paths)
    } else if (action.type === 'img' && typeof action.payload === 'string') {
      const p = action.payload.trim()
      if (p && !p.startsWith('data:') && !p.startsWith('file:')) registerApprovedFiles([p])
    }
  }
  function getApprovedFilesSet() {
    const out = new Set(approvedFileSet)
    try {
      const cfg = getStore().loadConfig() || {}
      if (Array.isArray(cfg.approvedFiles)) {
        for (const f of cfg.approvedFiles) {
          if (typeof f === 'string' && f.trim()) out.add(f.trim())
        }
      }
    } catch (_) {}
    return out
  }

  // 自定义技能目录：只能通过原生目录选择器登记，持久化到本机 config.json
  const MAX_APPROVED_SKILL_DIRS = 20
  let _approvedSkillDirs = null
  function getApprovedSkillDirs() {
    if (_approvedSkillDirs) return _approvedSkillDirs
    _approvedSkillDirs = []
    try {
      const cfg = getStore().loadConfig() || {}
      if (Array.isArray(cfg.approvedSkillDirs)) {
        for (const d of cfg.approvedSkillDirs) {
          if (typeof d === 'string' && d.trim()) _approvedSkillDirs.push(d.trim())
        }
      }
    } catch (_) {}
    return _approvedSkillDirs
  }
  function persistApprovedSkillDirs(list) {
    const next = [...new Set((list || []).filter(x => typeof x === 'string' && x.trim()))].slice(0, MAX_APPROVED_SKILL_DIRS)
    getStore().saveConfig({ approvedSkillDirs: next })
    _approvedSkillDirs = next
    return next
  }
  function containsSkillMd(dir) {
    try { if (fs.existsSync(path.join(dir, 'SKILL.md'))) return true } catch (_) {}
    try {
      for (const name of fs.readdirSync(dir)) {
        const child = path.join(dir, name)
        try {
          if (fs.statSync(child).isDirectory() && fs.existsSync(path.join(child, 'SKILL.md'))) return true
        } catch (_) {}
      }
    } catch (_) {}
    return false
  }
  function pickSkillDir() {
    if (!window.utools || !window.utools.showOpenDialog) return { ok: false, error: '当前环境不支持选择文件夹' }
    const r = window.utools.showOpenDialog({
      title: '选择技能目录（含 SKILL.md 或技能子目录）',
      defaultPath: os.homedir(),
      properties: ['openDirectory'],
    })
    const picked = r && r[0] ? r[0] : ''
    if (!picked) return { ok: false, canceled: true }
    let real = ''
    try { real = fs.realpathSync(picked) } catch (_) { return { ok: false, error: '目录不可访问' } }
    try { if (!fs.statSync(real).isDirectory()) return { ok: false, error: '请选择文件夹' } } catch (_) {
      return { ok: false, error: '目录不可访问' }
    }
    if (!containsSkillMd(real)) return { ok: false, error: '该目录中未发现 SKILL.md（技能目录或包含技能子目录的集合目录）' }
    const list = [real, ...getApprovedSkillDirs().filter(d => d !== real)]
    const next = persistApprovedSkillDirs(list)
    return { ok: true, path: real, approved: next }
  }
  function removeSkillDir(dir) {
    const target = typeof dir === 'string' ? dir.trim() : ''
    if (!target) return { ok: false, error: '目录无效' }
    const next = persistApprovedSkillDirs(getApprovedSkillDirs().filter(d => d !== target))
    return { ok: true, approved: next }
  }
  function resolveAllowedWorkspaceCwd(cwd, opts) {
    const raw = typeof cwd === 'string' ? cwd.trim() : ''
    if (!raw) return (opts && opts.allowEmpty) ? '' : core.resolveCwd('')
    const allowed = [
      core.resolveCwd(''),
      ...getApprovedWorkspaces(),
    ]
    const matched = localStoreMod.matchAllowedDir(raw, allowed)
    return matched || null
  }
  function isWorkspaceApproved(cwd) {
    const raw = typeof cwd === 'string' ? cwd.trim() : ''
    if (!raw) return true
    return !!resolveAllowedWorkspaceCwd(raw)
  }

  function resolveAllowedRunFiles(files, safeCwd) {
    if (!Array.isArray(files) || !files.length) return []
    const st = getStore()
    const imgDir = st.imageDir
    let realImgDir = ''
    try { if (imgDir && fs.existsSync(imgDir)) realImgDir = fs.realpathSync(imgDir) } catch (_) {}
    const allowedRoots = [core.resolveCwd(''), ...getApprovedWorkspaces()]
    if (safeCwd) allowedRoots.unshift(safeCwd)
    const realRoots = []
    for (const r of allowedRoots) {
      try { realRoots.push(fs.realpathSync(r)) } catch (_) {}
    }
    const approvedFiles = getApprovedFilesSet()
    const out = []
    for (const item of files) {
      if (typeof item !== 'string' || !item.trim()) continue
      const raw = item.trim()
      if (/^data:image\//i.test(raw)) {
        const savedPath = st.saveImage(raw)
        try {
          out.push(fs.realpathSync(savedPath))
        } catch (_) {
          out.push(savedPath)
        }
        continue
      }
      let realFile = ''
      try {
        const lst = fs.lstatSync(raw)
        if (lst.isSymbolicLink() && realImgDir && localStoreMod.isPathWithinRoot(raw, realImgDir)) {
          throw new Error('不支持链接形式的临时图片')
        }
        realFile = fs.realpathSync(raw)
        if (!fs.statSync(realFile).isFile()) throw new Error('附件路径必须是常规文件')
      } catch (e) {
        throw new Error(`附件文件不可访问：${path.basename(raw) || raw}`)
      }
      const inImgDir = !!(realImgDir && localStoreMod.isPathWithinRoot(realFile, realImgDir))
      const inWorkspace = realRoots.some(r => localStoreMod.isPathWithinRoot(realFile, r))
      const inApprovedFiles = approvedFiles.has(realFile)
      if (!inImgDir && !inWorkspace && !inApprovedFiles) {
        throw new Error(`附件文件「${path.basename(raw) || raw}」未在本机授权，请通过回形针按钮重新选择`)
      }
      out.push(realFile)
    }
    return out
  }

  function filterAllowedSkillPaths(skillPaths, safeCwd) {
    return core.filterAllowedSkillPaths(skillPaths, safeCwd, getApprovedSkillDirs())
  }

  function getAllowedOpenRoots() {
    const a = getAudit()
    const { localRoot } = getPluginRoots()
    return [
      core.agentDir(),
      a ? a.dir() : (localRoot ? path.join(localRoot, 'audit') : path.join(os.homedir(), '.pideck', 'audit')),
      core.resolveCwd(''),
      ...getApprovedWorkspaces(),
    ]
  }

  function pickFolder() {
    if (!window.utools || !window.utools.showOpenDialog) return null
    const r = window.utools.showOpenDialog({
      title: '选择工作文件夹',
      defaultPath: os.homedir(),
      properties: ['openDirectory'],
    })
    const picked = r && r[0] ? r[0] : null
    if (picked && core.validateCwd(picked)) {
      let realPicked = picked
      try { realPicked = fs.realpathSync(picked) } catch (_) {}
      workspaceRoots.add(realPicked)
      persistApprovedWorkspace(realPicked)
      return realPicked
    }
    // 校验失败与用户取消一样返回 null，避免渲染层把未授权目录当作已选
    return null
  }

  function pickFiles() {
    if (!window.utools || !window.utools.showOpenDialog) return null
    const r = window.utools.showOpenDialog({
      title: '选择图片或文件',
      defaultPath: os.homedir(),
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: '支持的文件', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'svg', 'txt', 'md', 'pdf', 'json', 'csv', 'js', 'ts', 'py', 'html', 'css'] },
        { name: '所有文件', extensions: ['*'] },
      ],
    })
    const picked = Array.isArray(r) ? r.filter(Boolean) : []
    return picked.length ? registerApprovedFiles(picked) : []
  }

  function pickExecutable(kind) {
    if (kind !== 'node' && kind !== 'pi') return { ok: false, error: '无效的路径类型' }
    if (!window.utools || !window.utools.showOpenDialog) return { ok: false, error: '当前环境不支持文件选择对话框' }
    const r = window.utools.showOpenDialog({
      title: kind === 'node' ? '选择 Node 可执行文件' : '选择 pi cli.js',
      defaultPath: os.homedir(),
      properties: ['openFile'],
    })
    const picked = r && r[0] ? r[0] : ''
    if (!picked) return { ok: false, canceled: true }
    const res = kind === 'node' ? core.validateNodeExecutable(picked) : core.validatePiCliPath(picked)
    if (!res.ok) return { ok: false, error: res.error || '路径校验失败' }
    const st = getStore()
    const next = st.saveConfig(kind === 'node' ? { nodePath: res.path } : { piCliPath: res.path })
    const validNode = kind === 'node'
      ? res.path
      : (next.nodePath && core.validateNodeExecutable(next.nodePath).ok ? next.nodePath : '')
    const validPi = kind === 'pi'
      ? res.path
      : (next.piCliPath && core.validatePiCliPath(next.piCliPath).ok ? next.piCliPath : '')
    core.setPathOverrides({ nodePath: validNode, piCliPath: validPi })
    if (st.removeCache) st.removeCache('pi-resolved')
    _piConfigured = true
    if (getRpcEngine.peek()) { try { getRpcEngine.peek().stop() } catch (_) {} }
    return { ok: true, path: res.path, version: res.version || '' }
  }

  function clearExecutable(kind) {
    if (kind !== 'node' && kind !== 'pi') return { ok: false, error: '无效的路径类型' }
    const st = getStore()
    const next = st.saveConfig(kind === 'node' ? { nodePath: '' } : { piCliPath: '' })
    const validNode = next.nodePath && core.validateNodeExecutable(next.nodePath).ok ? next.nodePath : ''
    const validPi = next.piCliPath && core.validatePiCliPath(next.piCliPath).ok ? next.piCliPath : ''
    core.setPathOverrides({ nodePath: validNode, piCliPath: validPi })
    if (st.removeCache) st.removeCache('pi-resolved')
    _piConfigured = true
    if (getRpcEngine.peek()) { try { getRpcEngine.peek().stop() } catch (_) {} }
    return { ok: true }
  }

  // 保存文本文件：优先 uTools 下载目录与保存对话框
  function saveTextFile(name, content) {
    const safeName = String(name || 'export.md').replace(/[\\/:*?"<>|]/g, '_')
    let defaultDir = os.homedir()
    try {
      if (window.utools && typeof window.utools.getPath === 'function') {
        defaultDir = window.utools.getPath('downloads') || defaultDir
      }
    } catch (_) {}
    try {
      if (window.utools && window.utools.showSaveDialog) {
        const target = window.utools.showSaveDialog({
          title: '导出会话',
          defaultPath: path.join(defaultDir, safeName),
          filters: [{ name: 'Markdown', extensions: ['md'] }],
        })
        if (!target) return { ok: false, canceled: true }
        fs.writeFileSync(target, content, 'utf8')
        return { ok: true, path: target }
      }
    } catch (e) {
      return { ok: false, error: String(e.message || e) }
    }
    return { ok: false, unsupported: true }
  }

  // 用系统浏览器打开外链：严格仅允许 http/https，绝不回退 shellOpenPath
  function openExternal(url) {
    const safeUrl = localStoreMod.isAllowedExternalUrl(url)
    if (!safeUrl) return false
    try {
      if (window.utools && window.utools.shellOpenExternal) {
        Promise.resolve(window.utools.shellOpenExternal(safeUrl)).catch(() => {})
        return true
      }
    } catch (_) {}
    return false
  }

  // 打开目录或定位文件：严格限定在白名单根目录内，且文件只做文件夹定位而不直接执行
  function openPath(p) {
    const res = localStoreMod.resolveSafeOpenTarget(p, getAllowedOpenRoots())
    if (!res.ok) return false
    try {
      if (res.isDir && window.utools && window.utools.shellOpenPath) {
        Promise.resolve(window.utools.shellOpenPath(res.path)).catch(() => {})
        return true
      }
      if (res.isFile && window.utools && window.utools.shellShowItemInFolder) {
        window.utools.shellShowItemInFolder(res.path)
        return true
      }
    } catch (_) {}
    return false
  }

  window.piBridge = {
    run: (opts, handlers) => {
      const o = (opts && typeof opts === 'object') ? opts : {}
      const safeCwd = resolveAllowedWorkspaceCwd(o.cwd)
      if (!safeCwd) {
        throw new Error(`工作目录「${o.cwd || ''}」尚未在本机授权，请在设置中点击「选择」重新授权`)
      }
      const nextTool = (o.tool && typeof o.tool === 'object')
        ? { ...o.tool, skillPaths: filterAllowedSkillPaths(o.tool.skillPaths, safeCwd) }
        : o.tool
      const extensions = workbenchExtensions(nextTool)
      // 审批门扩展缺失时拒绝带写 / 命令 / MCP 权限的运行，避免无门禁执行（先于附件落盘等副作用）
      if (needsApprovalGate(nextTool) && !getApprovalExtensionPath()) throw new Error(APPROVAL_GATE_MISSING)
      const safeFiles = resolveAllowedRunFiles(o.files, safeCwd)
      const approvalMode = normalizeApprovalMode(o.approvalMode)
      if (!approvalModeGranted(approvalMode)) throw new Error(APPROVAL_MODE_UNCONFIRMED)
      return getRunner().run({ ...o, cwd: safeCwd, files: safeFiles, tool: nextTool, extensions, approvalMode }, handlers)
    },
    cancel: () => (_runnerInstance ? _runnerInstance.cancel() : false),
    cancelRun: id => (_runnerInstance ? _runnerInstance.cancel(id) : false),
    stopAllRuns: () => (_runnerInstance ? _runnerInstance.stopAll() : false),
    getQueueState: () => (_runnerInstance ? _runnerInstance.queueInfo() : { active: 0, max: 2, queue: [] }),
    respondExtensionUi: (id, payload, meta) => {
      const eng = getRpcEngine()
      if (!eng || !eng.respondUi) return false
      // 原始请求在应答前读取：工具名/标题以 pi 发来的 extension_ui_request 为准
      const request = eng.peekUiRequest ? eng.peekUiRequest(id) : null
      const ok = eng.respondUi(id, payload)
      if (ok && (request || (meta && typeof meta === 'object'))) {
        const m = (meta && typeof meta === 'object') ? meta : {}
        const fields = approvalAuditFields(m, request)
        auditRecord({
          type: 'approval',
          sessionId: String(m.sessionId || '').slice(0, 80),
          cwd: String(m.cwd || '').slice(0, 300),
          tool: fields.tool,
          title: fields.title,
          decision: deriveApprovalDecision(payload),
        })
      }
      return ok
    },
    // MCP 管理：直接读写 mcp.json（不执行服务器命令）；列表只读配置，连接状态由 mcpTestAsync 在用户主动测试时获取
    mcpListAsync: cwd => {
      const safeCwd = resolveAllowedWorkspaceCwd(cwd, { allowEmpty: true })
      if (safeCwd === null) return Promise.resolve({ ok: false, error: '工作目录尚未授权', servers: [] })
      const store = getMcpStore(safeCwd || core.resolveCwd(''))
      if (!store) return Promise.resolve({ ok: false, error: 'MCP 配置模块加载失败', servers: [] })
      try {
        const r = store.listWithErrors ? store.listWithErrors() : { servers: store.list(), errors: [] }
        const errors = Array.isArray(r.errors) ? r.errors : []
        return Promise.resolve({
          ok: errors.length === 0,
          servers: Array.isArray(r.servers) ? r.servers : [],
          ...(errors.length ? {
            error: errors.map(x => `${x.scope === 'project' ? '项目级' : '全局'}：${x.error}`).join('；'),
          } : {}),
        })
      } catch (e) {
        return Promise.resolve({ ok: false, error: String((e && e.message) || e), servers: [] })
      }
    },
    mcpSaveAsync: (input, cwd) => {
      const safeCwd = resolveAllowedWorkspaceCwd(cwd, { allowEmpty: true })
      if (safeCwd === null) return Promise.resolve({ ok: false, error: '工作目录尚未授权' })
      const store = getMcpStore(safeCwd || core.resolveCwd(''))
      if (!store) return Promise.resolve({ ok: false, error: 'MCP 配置模块加载失败' })
      try {
        const server = store.save(input || {})
        return Promise.resolve({ ok: true, server })
      } catch (e) {
        return Promise.resolve({ ok: false, error: String((e && e.message) || e) })
      }
    },
    mcpRemoveAsync: (name, local, cwd) => {
      const safeCwd = resolveAllowedWorkspaceCwd(cwd, { allowEmpty: true })
      if (safeCwd === null) return Promise.resolve({ ok: false, error: '工作目录尚未授权' })
      const store = getMcpStore(safeCwd || core.resolveCwd(''))
      if (!store) return Promise.resolve({ ok: false, error: 'MCP 配置模块加载失败' })
      try {
        const removed = store.remove(name, local === true)
        return Promise.resolve({ ok: true, removed })
      } catch (e) {
        return Promise.resolve({ ok: false, error: String((e && e.message) || e) })
      }
    },
    // 测试 MCP 服务器连接（仅用户主动点击时触发）：用固定的 pi mcp list --json 读取连接状态与工具，
    // 该命令会实际拉起已启用的服务器进程
    mcpTestAsync: (name, cwd) => {
      const id = String(name || '').trim()
      if (!/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(id)) return Promise.resolve({ ok: false, error: '服务名不合法' })
      const safeCwd = resolveAllowedWorkspaceCwd(cwd, { allowEmpty: true })
      if (safeCwd === null) return Promise.resolve({ ok: false, error: '工作目录尚未授权' })
      return ensurePiConfiguredAsync()
        .then(() => core.resolvePi())
        .then(({ node, cli }) => new Promise(resolve => {
          execFile(node, [cli, 'mcp', 'list', '--json'], {
            cwd: safeCwd || core.resolveCwd(''), windowsHide: true, timeout: 30000, maxBuffer: 4 * 1024 * 1024,
          }, (err, stdout, stderr) => {
            const mod = getMcpStoreMod()
            const servers = mod ? mod.parseListOutput(stdout) : []
            const s = servers.find(x => x && (x.name || x.id || x.server) === id)
            if (!s) {
              const msg = err ? String(stderr || (err && err.message) || '测试失败').slice(0, 800) : '服务器未在 pi 配置中（保存后需重新测试）'
              return resolve({ ok: false, error: msg })
            }
            const state = s.state || s.status || (s.error ? 'error' : 'unknown')
            const tools = Array.isArray(s.tools) ? s.tools : []
            const ok = state === 'connected' || state === 'ready' || (tools.length > 0 && !s.error)
            resolve({ ok, state, tools, error: s.error || (ok ? '' : '连接状态：' + state) })
          })
        }))
        .catch(e => ({ ok: false, error: String((e && e.message) || e) }))
    },
    // 工作台 RPC 控制命令白名单：steer / 压缩 / fork / clone / 统计 / 重命名
    workbenchCommand: (cwd, flags, command, args) => {
      const safeCwd = resolveAllowedWorkspaceCwd(cwd)
      if (!safeCwd) return Promise.reject(new Error('工作目录尚未在本机授权'))
      const f = (flags && typeof flags === 'object') ? flags : {}
      const sid = typeof f.sessionId === 'string' && core.PI_SESSION_ID_RE.test(f.sessionId) ? f.sessionId : ''
      if (!sid) return Promise.reject(new Error('会话 ID 无效'))
      const ALLOWED = new Set([
        'get_session_stats', 'compact', 'get_fork_messages', 'fork', 'clone', 'steer',
        'follow_up', 'abort', 'set_session_name', 'get_state',
        // 只读树分支命令。Shell 不在此直连：! 命令改为普通消息交给 pi 的 bash 工具，
        // 由审批门逐次确认，避免 preload 暴露任意命令执行通道（uTools 审核 2.2）。
        'get_tree', 'navigate_tree',
      ])
      const type = String(command || '')
      if (!ALLOWED.has(type)) return Promise.reject(new Error('不支持的 RPC 命令'))
      // 插话/追加会驱动会话继续执行工具，需与 run() 使用同一份审批确认
      if ((type === 'steer' || type === 'follow_up') && !approvalModeGranted(normalizeApprovalMode(f.approvalMode))) {
        return Promise.reject(new Error(APPROVAL_MODE_UNCONFIRMED))
      }
      const a = (args && typeof args === 'object') ? args : {}
      const cmd = { type }
      if (type === 'fork') {
        const entryId = typeof a.entryId === 'string' ? a.entryId.trim() : ''
        if (!entryId || entryId.length > 128 || /[\r\n\0]/.test(entryId)) return Promise.reject(new Error('entryId 无效'))
        cmd.entryId = entryId
      }
      if (type === 'navigate_tree') {
        const target = typeof a.entryId === 'string' ? a.entryId.trim()
          : (typeof a.targetId === 'string' ? a.targetId.trim() : '')
        if (!target || target.length > 128 || /[\r\n\0]/.test(target)) return Promise.reject(new Error('分支目标无效'))
        cmd.entryId = target
      }
      if (type === 'compact' && typeof a.customInstructions === 'string' && a.customInstructions.trim()) {
        cmd.customInstructions = a.customInstructions.trim().slice(0, 2000)
      }
      if ((type === 'steer' || type === 'follow_up') && typeof a.message === 'string' && a.message.trim()) {
        cmd.message = a.message.trim().slice(0, 20000)
      }
      if (type === 'set_session_name' && typeof a.name === 'string') {
        cmd.name = a.name.trim().slice(0, 60)
      }
      const tool = (f.tool && typeof f.tool === 'object')
        ? { ...f.tool, skillPaths: filterAllowedSkillPaths(f.tool.skillPaths, safeCwd) }
        : undefined
      const safeFlags = core.applyLeanSystemPrompt({ tool, sessionId: sid, systemPrompt: '', extensions: workbenchExtensions(tool), approvalMode: normalizeApprovalMode(f.approvalMode) })
      // 与 run() / prewarmRpc() 一致：需要审批的权限已开启而审批门扩展缺失时，不以该权限拉起 RPC 进程
      if (needsApprovalGate(tool) && !getApprovalExtensionPath()) return Promise.reject(new Error(APPROVAL_GATE_MISSING))
      const eng = getRpcEngine()
      if (!eng || !eng.command) return Promise.reject(new Error('RPC 引擎未加载'))
      return eng.command(safeCwd, safeFlags, cmd)
    },
    saveImage: dataUrl => getStore().saveImage(dataUrl),
    deleteImages: paths => getStore().deleteImages(paths),
    clearImages: () => {
      const removed = getStore().clearImages()
      // 未删除任何文件时不记审计
      if (removed) auditRecord({ type: 'data', action: 'clear-images', count: removed })
      return removed
    },
    pickFolder,
    pickFiles,
    pickExecutable,
    clearExecutable,
    isWorkspaceApproved,
    listApprovedWorkspaces: () => getApprovedWorkspaces(),
    grantApprovalMode,
    isApprovalModeGranted: approvalModeGranted,
    listSkillsAsync: cwd => {
      const safe = resolveAllowedWorkspaceCwd(cwd, { allowEmpty: true })
      if (safe === null) return Promise.resolve([])
      return core.listSkillsAsync(safe, getApprovedSkillDirs())
    },
    skillStateAsync: cwd => {
      const safe = resolveAllowedWorkspaceCwd(cwd, { allowEmpty: true })
      if (safe === null) return Promise.resolve({ ok: false, error: '工作目录尚未授权', approved: [], roots: [], skills: [] })
      const approved = getApprovedSkillDirs().slice()
      return core.listSkillsAsync(safe, approved)
        .then(skills => ({ ok: true, approved, roots: core.skillRoots(safe), skills }))
        .catch(e => ({ ok: false, error: String((e && e.message) || e), approved, roots: [], skills: [] }))
    },
    pickSkillDir,
    removeSkillDir,
    listTemplatesAsync: cwd => {
      const safe = resolveAllowedWorkspaceCwd(cwd, { allowEmpty: true })
      if (safe === null) return Promise.resolve([])
      return Promise.resolve(core.listTemplates(safe))
    },
    listModelsAsync: opts => ensurePiConfiguredAsync().then(() => getRunner().listModelsAsync(opts)),
    listFilesAsync: (cwd, query) => {
      const safe = resolveAllowedWorkspaceCwd(cwd)
      if (!safe) return Promise.resolve([])
      return core.listFilesAsync(safe, query)
    },
    // 工作区文件：只读预览 + 受控编辑/增删移/导入（所有写操作审计，路径限制在已授权工作区）
    readWorkspaceFile: (cwd, rel) => {
      const safeCwd = resolveAllowedWorkspaceCwd(cwd)
      if (!safeCwd) return Promise.resolve({ ok: false, error: '工作目录尚未授权' })
      const wfs = getWorkspaceFs()
      if (!wfs) return Promise.resolve({ ok: false, error: '工作区模块加载失败' })
      try { return Promise.resolve(wfs.readWorkspaceFile(safeCwd, rel)) }
      catch (e) { return Promise.resolve({ ok: false, error: String((e && e.message) || e) }) }
    },
    readWorkspaceImage: (cwd, rel) => {
      const safeCwd = resolveAllowedWorkspaceCwd(cwd)
      if (!safeCwd) return Promise.resolve({ ok: false, error: '工作目录尚未授权' })
      const wfs = getWorkspaceFs()
      if (!wfs) return Promise.resolve({ ok: false, error: '工作区模块加载失败' })
      try { return Promise.resolve(wfs.readWorkspaceImage(safeCwd, rel)) }
      catch (e) { return Promise.resolve({ ok: false, error: String((e && e.message) || e) }) }
    },
    writeWorkspaceFile: (cwd, rel, input) => {
      const safeCwd = resolveAllowedWorkspaceCwd(cwd)
      if (!safeCwd) return Promise.resolve({ ok: false, error: '工作目录尚未授权' })
      const wfs = getWorkspaceFs()
      if (!wfs) return Promise.resolve({ ok: false, error: '工作区模块加载失败' })
      try { return Promise.resolve(wfs.writeWorkspaceFile(safeCwd, rel, input || {})) }
      catch (e) { return Promise.resolve({ ok: false, error: String((e && e.message) || e) }) }
    },
    createWorkspaceEntry: (cwd, rel, input) => {
      const safeCwd = resolveAllowedWorkspaceCwd(cwd)
      if (!safeCwd) return Promise.resolve({ ok: false, error: '工作目录尚未授权' })
      const wfs = getWorkspaceFs()
      if (!wfs) return Promise.resolve({ ok: false, error: '工作区模块加载失败' })
      try { return Promise.resolve(wfs.createWorkspaceEntry(safeCwd, rel, input || {})) }
      catch (e) { return Promise.resolve({ ok: false, error: String((e && e.message) || e) }) }
    },
    moveWorkspaceEntry: (cwd, fromRel, toRel) => {
      const safeCwd = resolveAllowedWorkspaceCwd(cwd)
      if (!safeCwd) return Promise.resolve({ ok: false, error: '工作目录尚未授权' })
      const wfs = getWorkspaceFs()
      if (!wfs) return Promise.resolve({ ok: false, error: '工作区模块加载失败' })
      try { return Promise.resolve(wfs.moveWorkspaceEntry(safeCwd, fromRel, toRel)) }
      catch (e) { return Promise.resolve({ ok: false, error: String((e && e.message) || e) }) }
    },
    deleteWorkspaceEntry: (cwd, rel, input) => {
      const safeCwd = resolveAllowedWorkspaceCwd(cwd)
      if (!safeCwd) return Promise.resolve({ ok: false, error: '工作目录尚未授权' })
      const wfs = getWorkspaceFs()
      if (!wfs) return Promise.resolve({ ok: false, error: '工作区模块加载失败' })
      try { return Promise.resolve(wfs.deleteWorkspaceEntry(safeCwd, rel, input || {})) }
      catch (e) { return Promise.resolve({ ok: false, error: String((e && e.message) || e) }) }
    },
    importWorkspaceFiles: (cwd, dirRel, srcPaths, opts) => {
      const safeCwd = resolveAllowedWorkspaceCwd(cwd)
      if (!safeCwd) return Promise.resolve({ ok: false, error: '工作目录尚未授权' })
      const wfs = getWorkspaceFs()
      if (!wfs) return Promise.resolve({ ok: false, error: '工作区模块加载失败' })
      try {
        const safeSources = resolveWorkspaceImportSources(srcPaths, safeCwd)
        if (!safeSources.length) return Promise.resolve({ ok: false, error: '没有已授权的导入源文件' })
        return Promise.resolve(wfs.importWorkspaceFiles(safeCwd, dirRel, safeSources, opts || {}))
          .catch(e => ({ ok: false, error: String((e && e.message) || e) }))
      } catch (e) { return Promise.resolve({ ok: false, error: String((e && e.message) || e) }) }
    },
    listWorkspaceTree: (cwd, opts) => {
      const safeCwd = resolveAllowedWorkspaceCwd(cwd)
      if (!safeCwd) return Promise.resolve({ ok: false, error: '工作目录尚未授权', entries: [] })
      const wfs = getWorkspaceFs()
      if (!wfs) return Promise.resolve({ ok: false, error: '工作区模块加载失败', entries: [] })
      try { return Promise.resolve(wfs.listWorkspaceTree(safeCwd, opts || {})) }
      catch (e) { return Promise.resolve({ ok: false, error: String((e && e.message) || e), entries: [] }) }
    },
    takeDroppedFiles: () => {
      const out = droppedFiles.slice()
      droppedFiles.length = 0
      return out
    },
    // 在工作区根目录或文件所在文件夹中定位：目录打开，文件只做文件夹定位
    revealWorkspacePath: (cwd, rel) => {
      const safeCwd = resolveAllowedWorkspaceCwd(cwd)
      if (!safeCwd) return false
      const target = localStoreMod.resolveWithinRoot(safeCwd, rel)
      if (!target) return false
      try {
        const st = fs.statSync(target)
        if (st.isDirectory() && window.utools && window.utools.shellOpenPath) {
          Promise.resolve(window.utools.shellOpenPath(target)).catch(() => {})
          return true
        }
        if (st.isFile() && window.utools && window.utools.shellShowItemInFolder) {
          window.utools.shellShowItemInFolder(target)
          return true
        }
      } catch (_) {}
      return false
    },
    detectContextFiles: cwd => {
      const safe = resolveAllowedWorkspaceCwd(cwd, { allowEmpty: true })
      if (safe === null) return []
      return core.detectContextFiles(safe)
    },
    getDefaults: cwd => {
      const safe = resolveAllowedWorkspaceCwd(cwd)
      if (!safe) return Promise.resolve({})
      ensurePiConfigured()
      return core.getDefaults(safe)
    },
    deletePiSession: id => auditPiSessionRemoval(core.deletePiSession(id), [id]),
    deletePiSessions: ids => auditPiSessionRemoval(core.deletePiSessions ? core.deletePiSessions(ids) : { ok: false, removed: 0 }, ids),
    getEnvAsync: () => ensurePiConfiguredAsync()
      .then(() => core.getEnvAsync())
      .then(env => {
        if (env && env.ok) {
          getStore().writeCache('pi-resolved', { nodePath: env.nodePath, nodeVersion: env.nodeVersion, piPath: env.piPath })
        }
        return env
      }),
    saveTextFile,
    openExternal,
    openPath,
    // 快速模式：配置只回传 hasKey，聊天/生图在 Node 侧直连供应商
    stopSessionRpc: id => {
      const sid = String(id || '')
      if (!core.PI_SESSION_ID_RE.test(sid)) return false
      const eng = getRpcEngine()
      return !!(eng && eng.stopSession && eng.stopSession(sid))
    },
    cancelSubagent: (cwd, flags) => window.piBridge.workbenchCommand(cwd, flags, 'abort'),
    hasPiSessionFile: id => {
      const sid = String(id || '')
      if (!core.PI_SESSION_ID_RE.test(sid)) return false
      try { return !!core.hasPiSession(sid) } catch (_) { return false }
    },
    auditExtensionChange: entry => {
      const e = (entry && typeof entry === 'object') ? entry : {}
      return auditRecord({
        type: 'extension',
        action: e.action === 'enable' ? 'enable' : 'disable',
        groupName: String(e.groupName || '').slice(0, 60),
        cwd: String(e.cwd || '').slice(0, 300),
      })
    },
    storageUsageAsync: () => {
      const { localRoot } = getPluginRoots()
      const root = localRoot || path.join(os.homedir(), '.pideck')
      const entries = [
        ['workbench', path.join(root, 'workbench')],
        ['images', path.join(root, 'images')],
        ['audit', path.join(root, 'audit')],
        ['quick.json', path.join(root, 'quick.json')],
        ['config.json', path.join(root, 'config.json')],
        ['state.json', path.join(root, 'state.json')],
      ]
      return localStoreMod.measureUsage(entries)
        .then(r => ({ ...r, root }))
        .catch(e => ({ ok: false, error: String((e && e.message) || e), total: 0, items: [] }))
    },
    quickState: () => {
      const c = getQuickConfig()
      return c ? c.getState() : { version: 1, activeId: '', providers: [], presets: [] }
    },
    quickSaveProvider: input => {
      const c = getQuickConfig()
      return c ? c.saveProvider(input) : { ok: false, error: '快速模式配置模块加载失败' }
    },
    quickRemoveProvider: id => {
      const c = getQuickConfig()
      return c ? c.removeProvider(id) : { ok: false, error: '快速模式配置模块加载失败' }
    },
    quickRemoveKey: id => {
      const c = getQuickConfig()
      return c ? c.removeKey(id) : { ok: false, error: '快速模式配置模块加载失败' }
    },
    quickSetActive: id => {
      const c = getQuickConfig()
      return c ? c.setActive(id) : { ok: false, error: '快速模式配置模块加载失败' }
    },
    quickListModels: id => {
      const r = quickProviderOrError(id)
      if (r.error) return Promise.resolve({ ok: false, error: r.error })
      const api = getQuickApi()
      return api ? api.listModels(r.provider) : Promise.resolve({ ok: false, error: '快速模式 API 模块加载失败' })
    },
    quickTest: id => {
      const r = quickProviderOrError(id)
      if (r.error) return Promise.resolve({ ok: false, error: r.error })
      const api = getQuickApi()
      return api ? api.test(r.provider) : Promise.resolve({ ok: false, error: '快速模式 API 模块加载失败' })
    },
    quickChat: (opts, handlers) => {
      const o = (opts && typeof opts === 'object') ? opts : {}
      const h = (handlers && typeof handlers === 'object') ? handlers : {}
      const fail = msg => setTimeout(() => { try { h.onError && h.onError(msg) } catch (_) {} }, 0)
      const r = quickProviderOrError(o.providerId)
      if (r.error) { fail(r.error); return { cancel: () => {} } }
      const api = getQuickApi()
      if (!api) { fail('快速模式 API 模块加载失败'); return { cancel: () => {} } }
      const messages = api.sanitizeMessages(o.messages)
      if (!messages || !messages.length) { fail('消息为空或超出限制'); return { cancel: () => {} } }
      return api.chat(r.provider, {
        model: o.model,
        messages,
        temperature: typeof o.temperature === 'number' ? o.temperature : undefined,
        maxTokens: typeof o.maxTokens === 'number' ? o.maxTokens : undefined,
      }, {
        onText: d => { try { h.onText && h.onText(d) } catch (_) {} },
        onThinking: d => { try { h.onThinking && h.onThinking(d) } catch (_) {} },
        onUsage: u => { try { h.onUsage && h.onUsage(u) } catch (_) {} },
        onDone: p => { try { h.onDone && h.onDone(p) } catch (_) {} },
        onError: m => { try { h.onError && h.onError(m) } catch (_) {} },
      })
    },
    quickImage: async opts => {
      const o = (opts && typeof opts === 'object') ? opts : {}
      const r = quickProviderOrError(o.providerId)
      if (r.error) return { ok: false, error: r.error }
      const api = getQuickApi()
      if (!api) return { ok: false, error: '快速模式 API 模块加载失败' }
      const requestId = typeof o.requestId === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(o.requestId) ? o.requestId : ''
      const control = {}
      if (requestId) _quickImageControls.set(requestId, control)
      try {
        const result = await api.generateImage(r.provider, {
          model: o.model || r.provider.imageModel,
          prompt: o.prompt,
          n: o.n,
          size: o.size,
        }, control)
        if (!result.ok) return result
        const st = getStore()
        const images = []
        for (const img of result.images) {
          try {
            const savedPath = st.saveImage(img.dataUrl)
            images.push({ path: savedPath, dataUrl: img.dataUrl, revisedPrompt: img.revisedPrompt || '' })
          } catch (e) {
            return { ok: false, error: String((e && e.message) || e) }
          }
        }
        return { ok: true, images, requestId }
      } finally {
        if (requestId && _quickImageControls.get(requestId) === control) _quickImageControls.delete(requestId)
      }
    },
    quickCancelImage: requestId => {
      const id = String(requestId || '')
      const c = id ? _quickImageControls.get(id) : null
      if (c && c.cancel) {
        try { c.cancel(); return true } catch (_) { return false }
      }
      return false
    },
    quickReadImage: p => {
      try {
        const st = getStore()
        const real = fs.realpathSync(String(p || ''))
        const root = fs.realpathSync(st.imageDir)
        if (!localStoreMod.isPathWithinRoot(real, root)) return ''
        const stat = fs.statSync(real)
        if (!stat.isFile() || stat.size > 20 * 1024 * 1024) return ''
        const ext = path.extname(real).slice(1).toLowerCase()
        if (!/^(png|jpe?g|webp|gif|bmp|svg|avif)$/.test(ext)) return ''
        const mime = ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : ext === 'svg' ? 'image/svg+xml' : 'image/' + ext
        return `data:${mime};base64,${fs.readFileSync(real).toString('base64')}`
      } catch (_) { return '' }
    },
    quickReadImageAsync: async p => {
      try {
        const st = getStore()
        const [real, root] = await Promise.all([
          fs.promises.realpath(String(p || '')),
          fs.promises.realpath(st.imageDir),
        ])
        if (!localStoreMod.isPathWithinRoot(real, root)) return ''
        const stat = await fs.promises.stat(real)
        if (!stat.isFile() || stat.size > 20 * 1024 * 1024) return ''
        const ext = path.extname(real).slice(1).toLowerCase()
        if (!/^(png|jpe?g|webp|gif|bmp|svg|avif)$/.test(ext)) return ''
        const mime = ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : ext === 'svg' ? 'image/svg+xml' : 'image/' + ext
        const buf = await fs.promises.readFile(real)
        return `data:${mime};base64,${buf.toString('base64')}`
      } catch (_) { return '' }
    },
    quickSaveImageAs: (dataUrl, name) => {
      const m = /^data:image\/([a-zA-Z0-9+.-]+);base64,(.*)$/s.exec(String(dataUrl || ''))
      if (!m) return { ok: false, error: '图片格式无效' }
      let ext = m[1].toLowerCase()
      if (ext === 'jpeg') ext = 'jpg'
      if (!/^(png|jpg|webp|gif|bmp|avif)$/.test(ext)) return { ok: false, error: '不支持的图片格式' }
      const estBytes = localStoreMod.estimateBase64Bytes(m[2])
      if (!estBytes || estBytes > 20 * 1024 * 1024) return { ok: false, error: '图片为空或超过 20MB' }
      let buf
      try { buf = Buffer.from(m[2], 'base64') } catch (_) { return { ok: false, error: '图片解码失败' } }
      if (!buf.length || buf.length > 20 * 1024 * 1024) return { ok: false, error: '图片为空或超过 20MB' }
      let defaultDir = os.homedir()
      try {
        if (window.utools && typeof window.utools.getPath === 'function') defaultDir = window.utools.getPath('downloads') || defaultDir
      } catch (_) {}
      const safeName = String(name || `pideck-image.${ext}`).replace(/[\\/:*?"<>|]/g, '_')
      try {
        if (window.utools && window.utools.showSaveDialog) {
          const target = window.utools.showSaveDialog({
            title: '保存图片',
            defaultPath: path.join(defaultDir, safeName),
            filters: [{ name: '图片', extensions: [ext] }],
          })
          if (!target) return { ok: false, canceled: true }
          fs.writeFileSync(target, buf)
          return { ok: true, path: target }
        }
      } catch (e) {
        return { ok: false, error: String((e && e.message) || e) }
      }
      return { ok: false, unsupported: true }
    },
    // 本机缓存与本机状态（写入临时目录/本地数据目录，不进入同步数据库）
    readCache: key => (isRendererCacheKey(key) ? getStore().readCache(key) : null),
    readCacheMeta: key => (isRendererCacheKey(key) ? getStore().readCacheMeta(key) : null),
    readCacheMetaAsync: key => (isRendererCacheKey(key) ? getStore().readCacheMetaAsync(key) : Promise.resolve(null)),
    writeCache: (key, data) => (isRendererCacheKey(key) ? getStore().writeCache(key, data) : false),
    readLocal: (key, fallback) => (isRendererLocalKey(key) ? getStore().readLocal(key, fallback) : fallback),
    readLocalAsync: (key, fallback) => (isRendererLocalKey(key) ? getStore().readLocalAsync(key, fallback) : Promise.resolve(fallback)),
    writeLocal: (key, value) => {
      if (!isRendererLocalKey(key)) return false
      if (value !== undefined) {
        try {
          const encoded = JSON.stringify(value)
          if (!encoded || Buffer.byteLength(encoded, 'utf8') > MAX_LOCAL_VALUE_BYTES) return false
        } catch (_) {
          return false
        }
      }
      return getStore().writeLocal(key, value)
    },
    // 工作台本地会话（同步文件读写，不经 dbStorage/云同步）；删除类操作在 Node 侧记审计
    wbList: () => { const s = getWbStore(); return s ? s.list() : [] },
    wbGet: id => { const s = getWbStore(); return s ? s.get(id) : null },
    wbSave: session => { const s = getWbStore(); return s ? s.save(session) : false },
    wbRemove: id => {
      const s = getWbStore()
      const r = s ? s.remove(id) : null
      // 审计按会话记录（count=1），同时保留实际删除的文件数，便于定位被删的是哪个会话
      if (r && r.removed) {
        auditRecord({ type: 'data', action: 'delete-session', count: 1, sessionId: String(id || '').slice(0, 80), files: Number(r.removed) || 0 })
      }
      return r ? r.session : null
    },
    wbClear: () => {
      const s = getWbStore()
      const r = s ? s.clear() : null
      if (r && r.removed) {
        const count = Array.isArray(r.sessions) ? r.sessions.length : 1
        auditRecord({ type: 'data', action: 'clear-sessions', count, files: Number(r.removed) || 0 })
      }
      return r ? r.sessions : []
    },
    // 工作台 UI 状态 / pi 原生 .jsonl 互通（全部限已授权工作区，不写同步库）
    wbUiStateGet: () => { const s = getWbStore(); return s && s.uiGet ? s.uiGet() : { version: 1, projects: {}, sessions: {}, updatedAt: 0 } },
    wbUiStateUpdate: patch => { const s = getWbStore(); return s && s.uiUpdate ? s.uiUpdate(patch) : false },
    wbListNativeSessions: cwds => {
      const s = getWbStore()
      if (!s || !s.nativeList) return []
      const safe = []
      for (const cwd of (Array.isArray(cwds) ? cwds : [])) {
        const ok = resolveAllowedWorkspaceCwd(cwd)
        if (ok) safe.push(ok)
      }
      if (!safe.length) return []
      try { return s.nativeList(safe) } catch (_) { return [] }
    },
    wbNativeGet: (piSessionId, cwds) => {
      const s = getWbStore()
      if (!s || !s.nativeRead) return { ok: false, error: '工作台存储模块加载失败' }
      const safe = []
      for (const cwd of (Array.isArray(cwds) ? cwds : [])) {
        const ok = resolveAllowedWorkspaceCwd(cwd)
        if (ok) safe.push(ok)
      }
      if (!safe.length) return { ok: false, error: '工作目录尚未授权' }
      try { return s.nativeRead(piSessionId, safe) } catch (e) { return { ok: false, error: String((e && e.message) || e) } }
    },
    wbBuildExcerpt: (id, opts) => {
      const s = getWbStore()
      if (!s || !s.excerptFor) return { ok: false, error: '工作台存储模块加载失败' }
      const o = (opts && typeof opts === 'object') ? { ...opts } : {}
      const safe = []
      for (const cwd of (Array.isArray(o.cwds) ? o.cwds : [])) {
        const ok = resolveAllowedWorkspaceCwd(cwd)
        if (ok) safe.push(ok)
      }
      o.cwds = safe
      if (typeof o.maxChars === 'number') o.maxChars = Math.max(1000, Math.min(16000, o.maxChars))
      try { return s.excerptFor(id, o) } catch (e) { return { ok: false, error: String((e && e.message) || e) } }
    },
    // Git 快照 / 本轮 diff（只读，不提供回滚；仅 Git 仓库）
    gitSummary: (cwd, snap) => {
      const safe = resolveAllowedWorkspaceCwd(cwd)
      if (!safe) return Promise.resolve({ ok: false, error: '工作目录尚未授权' })
      const g = getGitTools()
      if (!g || !g.summaryAsync) return Promise.resolve({ ok: false, error: 'git 模块加载失败' })
      return Promise.resolve()
        .then(() => g.summaryAsync(safe, sanitizeSnapshot(snap)))
        .catch(e => ({ ok: false, error: String((e && e.message) || e) }))
    },
    // Git Worktree：Add 的目标父目录必须已通过原生 pickFolder 授权；Remove 的目标须在已授权根内
    gitWorktreeList: cwd => {
      const safe = resolveAllowedWorkspaceCwd(cwd)
      if (!safe) return Promise.resolve({ ok: false, error: '工作目录尚未授权', worktrees: [] })
      const g = getGitTools()
      if (!g || !g.worktreeListAsync) return Promise.resolve({ ok: false, error: 'git 模块加载失败', worktrees: [] })
      return g.worktreeListAsync(safe).catch(e => ({ ok: false, error: String((e && e.message) || e), worktrees: [] }))
    },
    gitWorktreeAdd: (cwd, parentDir, branch, opts) => {
      const safe = resolveAllowedWorkspaceCwd(cwd)
      if (!safe) return Promise.resolve({ ok: false, error: '工作目录尚未授权' })
      const parent = resolveAllowedWorkspaceCwd(parentDir)
      if (!parent) return Promise.resolve({ ok: false, error: '目标父目录尚未通过原生选择器授权' })
      const g = getGitTools()
      if (!g || !g.worktreeAddAsync) return Promise.resolve({ ok: false, error: 'git 模块加载失败' })
      const o = (opts && typeof opts === 'object') ? { createBranch: opts.createBranch === true } : {}
      return g.worktreeAddAsync(safe, parent, branch, o)
        .catch(e => ({ ok: false, error: String((e && e.message) || e) }))
    },
    gitWorktreeRemove: (cwd, targetPath, opts) => {
      const safe = resolveAllowedWorkspaceCwd(cwd)
      if (!safe) return Promise.resolve({ ok: false, error: '工作目录尚未授权' })
      if (!isPathInApprovedWorkspaces(targetPath)) return Promise.resolve({ ok: false, error: 'Worktree 路径不在已授权工作区' })
      const g = getGitTools()
      if (!g || !g.worktreeRemoveAsync) return Promise.resolve({ ok: false, error: 'git 模块加载失败' })
      const o = (opts && typeof opts === 'object') ? { force: opts.force === true } : {}
      return g.worktreeRemoveAsync(safe, targetPath, o)
        .catch(e => ({ ok: false, error: String((e && e.message) || e) }))
    },
    // RPC 引擎与配置（setConfig 仅接受引擎偏好，路径只能经 pickExecutable/clearExecutable 变更）
    getConfig: () => sanitizePublicConfig(getStore().loadConfig()),
    getConfigAsync: () => getStore().loadConfigAsync().then(sanitizePublicConfig),
    setConfig: patch => {
      const st = getStore()
      if (!patch || typeof patch !== 'object') return sanitizePublicConfig(st.loadConfig())
      const allowed = {}
      if (patch.engine === 'json' || patch.engine === 'rpc') allowed.engine = patch.engine
      if (!Object.keys(allowed).length) return sanitizePublicConfig(st.loadConfig())
      return sanitizePublicConfig(st.saveConfig(allowed))
    },
    prewarmRpc: (cwd, flags) => {
      const safeCwd = resolveAllowedWorkspaceCwd(cwd)
      if (!safeCwd) return Promise.resolve(false)
      const eng = getRpcEngine()
      if (!eng) return Promise.resolve(false)
      const safeFlags = (flags && typeof flags === 'object' && flags.tool && typeof flags.tool === 'object')
        ? { ...flags, approvalMode: approvalModeGranted(normalizeApprovalMode(flags.approvalMode)) ? normalizeApprovalMode(flags.approvalMode) : 'standard', tool: { ...flags.tool, skillPaths: filterAllowedSkillPaths(flags.tool.skillPaths, safeCwd) } }
        : { ...(flags || {}), approvalMode: approvalModeGranted(normalizeApprovalMode(flags && flags.approvalMode)) ? normalizeApprovalMode(flags && flags.approvalMode) : 'standard' }
      safeFlags.extensions = workbenchExtensions(safeFlags.tool)
      // 审批门扩展缺失时不预热需要审批的权限（随后的 run() 会给出明确错误）
      if (needsApprovalGate(safeFlags.tool) && !getApprovalExtensionPath()) return Promise.resolve(false)
      return ensurePiConfiguredAsync()
        .then(() => core.resolvePiAsync())
        .then(() => eng.prewarm(safeCwd, core.applyLeanSystemPrompt(safeFlags)))
        .catch(() => false)
    },
    stopRpc: () => (getRpcEngine.peek() ? getRpcEngine.peek().stop() : null),
    getRpcDefaults: (cwd, flags) => {
      const safeCwd = resolveAllowedWorkspaceCwd(cwd)
      if (!safeCwd) return null
      const eng = getRpcEngine.peek() || getRpcEngine()
      const safeFlags = (flags && typeof flags === 'object' && flags.tool && typeof flags.tool === 'object')
        ? { ...flags, approvalMode: normalizeApprovalMode(flags.approvalMode), tool: { ...flags.tool, skillPaths: filterAllowedSkillPaths(flags.tool.skillPaths, safeCwd) } }
        : { ...(flags || {}), approvalMode: normalizeApprovalMode(flags && flags.approvalMode) }
      safeFlags.extensions = workbenchExtensions(safeFlags.tool)
      return (eng && eng.getCachedDefaults) ? eng.getCachedDefaults(safeCwd, core.applyLeanSystemPrompt(safeFlags)) : null
    },
    // 操作审计：本地 JSONL，脱敏、按天分片（审计写入只在 Node 侧触发：runner / 审批 / 数据操作；渲染层仅可记录扩展开关）
    auditTailAsync: n => { const a = getAudit(); return (a && a.tailAsync) ? a.tailAsync(n) : Promise.resolve([]) },
    auditExportAsync: days => { const a = getAudit(); return (a && a.exportMdAsync) ? a.exportMdAsync(days) : Promise.resolve('') },
    auditDir: () => { const a = getAudit(); return a ? a.dir() : '' },
    auditClear: () => { const a = getAudit(); return a ? a.clear() : { removed: 0, failed: 0 } },
    // pi 配置：读写 settings.json / models.json（不回传密钥）
    configState: () => { const c = getConfigCore(); return c ? { ok: true, ...c.getState() } : { ok: false, error: '配置模块加载失败' } },
    configSave: input => { const c = getConfigCore(); return c ? c.save(input) : { ok: false, error: '配置模块加载失败' } },
    configRemoveKey: provider => { const c = getConfigCore(); return c ? c.removeKey(provider) : { ok: false, error: '配置模块加载失败' } },
    configAuthCheck: provider => ensurePiConfiguredAsync()
      .then(() => { const c = getConfigCore(); return c ? c.authCheck(provider) : { status: 'unavailable' } })
      .catch(() => ({ status: 'unavailable' })),
    configLoginCommand: provider => { ensurePiConfigured(); const c = getConfigCore(); return c ? c.loginCommand(provider) : '' },
    openTerminalForProvider: provider => {
      try { ensurePiConfigured(); return getRunner().openLoginTerminal(provider) }
      catch (_) { return false }
    },
    installPiInTerminal: () => {
      try { return getRunner().openInstallTerminal() }
      catch (_) { return false }
    },
    resetPiCache: () => {
      core.resetPiCache()
      if (_runnerInstance && _runnerInstance.resetModelsCache) _runnerInstance.resetModelsCache()
      const st = getStore()
      if (st.removeCache) st.removeCache('pi-resolved')
      _piConfigured = false
    },
    resolvePiAsync: () => ensurePiConfiguredAsync()
      .then(() => core.resolvePiAsync())
      .then(r => ({ ok: true, ...r }))
      .catch(e => ({ ok: false, error: String(e.message || e) })),
  }

  perf.preloadEnd = perfNow()
  perf.preloadMs = Number((perf.preloadEnd - perf.preloadStart).toFixed(2))
}

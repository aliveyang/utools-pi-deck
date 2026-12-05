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

let _rpcEngineLoaded = false
let _rpcEngine = null
function getRpcEngine() {
  if (!_rpcEngineLoaded) {
    _rpcEngineLoaded = true
    _rpcEngine = loadShared('rpc-engine.cjs')
  }
  return _rpcEngine
}

let _auditLoaded = false
let _auditMod = null
function getAuditMod() {
  if (!_auditLoaded) {
    _auditLoaded = true
    _auditMod = loadShared('audit.cjs')
  }
  return _auditMod
}

let _configLoaded = false
let _configCore = null
function getConfigCore() {
  if (!_configLoaded) {
    _configLoaded = true
    _configCore = loadShared('config.cjs')
  }
  return _configCore
}

let _runnerLoaded = false
let _runnerMod = null
function getRunnerMod() {
  if (!_runnerLoaded) {
    _runnerLoaded = true
    _runnerMod = loadShared('runner.cjs')
  }
  return _runnerMod
}

let _quickConfigLoaded = false
let _quickConfigMod = null
function getQuickConfigMod() {
  if (!_quickConfigLoaded) {
    _quickConfigLoaded = true
    _quickConfigMod = loadShared('quick-config.cjs')
  }
  return _quickConfigMod
}

let _quickApiLoaded = false
let _quickApiMod = null
function getQuickApiMod() {
  if (!_quickApiLoaded) {
    _quickApiLoaded = true
    _quickApiMod = loadShared('quick-api.cjs')
  }
  return _quickApiMod
}

let _wbStoreLoaded = false
let _wbStoreMod = null
function getWbStoreMod() {
  if (!_wbStoreLoaded) {
    _wbStoreLoaded = true
    _wbStoreMod = loadShared('workbench-store.cjs')
  }
  return _wbStoreMod
}

let _mcpStoreLoaded = false
let _mcpStoreMod = null
function getMcpStoreMod() {
  if (!_mcpStoreLoaded) {
    _mcpStoreLoaded = true
    _mcpStoreMod = loadShared('mcp-store.cjs')
  }
  return _mcpStoreMod
}

let _gitToolsLoaded = false
let _gitToolsMod = null
function getGitToolsMod() {
  if (!_gitToolsLoaded) {
    _gitToolsLoaded = true
    _gitToolsMod = loadShared('git-tools.cjs')
  }
  return _gitToolsMod
}

const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { Buffer } = require('node:buffer')
const { execFile } = require('node:child_process')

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
    auditRollback: () => false,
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
    homedir: () => os.homedir(),
    auditTail: () => [], auditTailAsync: () => Promise.resolve([]),
    auditExport: () => '', auditExportAsync: () => Promise.resolve(''),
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
    quickSaveImageAs: () => ({ ok: false, error: 'quick 模块加载失败' }),
    wbList: () => [],
    wbGet: () => null,
    wbSave: () => false,
    wbRemove: () => null,
    wbClear: () => [],
    gitRepo: () => false,
    gitSummary: () => ({ ok: false, notGit: true }),
    gitRollbackFile: () => ({ ok: false, notGit: true }),
    gitRollbackRound: () => ({ ok: false, notGit: true }),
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
  function extensionFile(name) {
    const root = getPluginRootPath()
    if (!root) return ''
    for (const dir of [path.join(root, 'extensions'), path.join(root, 'public', 'extensions')]) {
      try {
        const p = path.join(dir, name)
        if (fs.existsSync(p)) return p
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
  function needsCheckpoint(tool) {
    const t = tool || {}
    if ((t.list || []).some(n => CHECKPOINT_TOOLS.has(n))) return true
    if (t.mcp === 'all') return true
    if (t.mcp === 'servers' && String(t.mcpServers || '').trim()) return true
    return !!t.ext
  }
  function getGitTools() {
    const mod = getGitToolsMod()
    return mod || null
  }
  function gitTrashDir() {
    const { localRoot } = getPluginRoots()
    return localRoot ? path.join(localRoot, 'trash') : path.join(os.homedir(), '.pideck', 'trash')
  }
  // 快照中的 ref 只允许 7-40 位十六进制，防止渲染层传入 git 选项
  function sanitizeSnapshot(snap) {
    const s = (snap && typeof snap === 'object') ? snap : {}
    const hex = v => (typeof v === 'string' && /^[0-9a-f]{7,40}$/i.test(v)) ? v : ''
    return { ok: true, head: hex(s.head), stash: hex(s.stash), at: Number(s.at) || 0 }
  }

  function sanitizeQuickMessages(messages) {
    if (!Array.isArray(messages)) return null
    const out = []
    for (const m of messages.slice(0, 100)) {
      if (!m || typeof m !== 'object') continue
      const role = m.role === 'system' || m.role === 'assistant' ? m.role : 'user'
      if (typeof m.content === 'string') {
        if (m.content.length > 200000) return null
        out.push({ role, content: m.content })
      } else if (Array.isArray(m.content)) {
        const parts = []
        for (const p of m.content.slice(0, 10)) {
          if (!p || typeof p !== 'object') continue
          if (p.type === 'text' && typeof p.text === 'string') {
            parts.push({ type: 'text', text: p.text.slice(0, 100000) })
          } else if (p.type === 'image_url' && p.image_url && typeof p.image_url.url === 'string' && /^data:image\//i.test(p.image_url.url)) {
            if (p.image_url.url.length <= 30 * 1024 * 1024) parts.push({ type: 'image_url', image_url: { url: p.image_url.url } })
          }
        }
        if (parts.length) out.push({ role, content: parts })
      }
    }
    return out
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
  const RENDERER_LOCAL_KEY_RE = /^pideck\.drafts\.v1$/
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
  function isValidCachedNodePath(nodePath, nodeVersion) {
    const raw = typeof nodePath === 'string' ? nodePath.trim() : ''
    if (!raw || !core.isNodeExecutableName(raw)) return ''
    const m = /^v(\d+)\.(\d+)/.exec(String(nodeVersion || '').trim())
    if (!m) return ''
    const major = +m[1], minor = +m[2]
    if (!(major > 22 || (major === 22 && minor >= 19))) return ''
    try {
      const real = fs.realpathSync(raw)
      if (!core.isNodeExecutableName(real) || !fs.statSync(real).isFile()) return ''
      return real
    } catch (_) {
      return ''
    }
  }
  async function isValidCachedNodePathAsync(nodePath, nodeVersion) {
    const raw = typeof nodePath === 'string' ? nodePath.trim() : ''
    if (!raw || !core.isNodeExecutableName(raw)) return ''
    const m = /^v(\d+)\.(\d+)/.exec(String(nodeVersion || '').trim())
    if (!m) return ''
    const major = +m[1], minor = +m[2]
    if (!(major > 22 || (major === 22 && minor >= 19))) return ''
    try {
      const real = await fs.promises.realpath(raw)
      if (!core.isNodeExecutableName(real) || !(await fs.promises.stat(real)).isFile()) return ''
      return real
    } catch (_) {
      return ''
    }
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
    if (!Array.isArray(skillPaths) || !skillPaths.length) return []
    const roots = [...(core.skillRoots ? core.skillRoots(safeCwd) : []), ...getApprovedSkillDirs()]
    const realRoots = []
    for (const r of roots) {
      try { realRoots.push(fs.realpathSync(r)) } catch (_) {}
    }
    let discoveredDirs = null
    const getDiscoveredDirs = () => {
      if (discoveredDirs) return discoveredDirs
      discoveredDirs = new Set()
      if (core.listSkills) {
        try {
          for (const sk of (core.listSkills(safeCwd, getApprovedSkillDirs()) || [])) {
            if (!sk || !sk.dir) continue
            try {
              const realSk = fs.realpathSync(sk.dir)
              discoveredDirs.add(process.platform === 'win32' ? realSk.toLowerCase() : realSk)
            } catch (_) {}
          }
        } catch (_) {}
      }
      return discoveredDirs
    }
    const out = []
    for (const raw of skillPaths) {
      if (typeof raw !== 'string') continue
      const s = raw.trim()
      if (!s || s.startsWith('-') || /[\r\n\0]/.test(s)) continue
      try {
        const real = fs.realpathSync(s)
        if (!fs.statSync(real).isDirectory()) continue
        const inRoot = realRoots.some(r => localStoreMod.isPathWithinRoot(real, r))
        const normReal = process.platform === 'win32' ? real.toLowerCase() : real
        if (inRoot || getDiscoveredDirs().has(normReal)) {
          out.push(real)
        }
      } catch (_) {}
    }
    return out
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
    if (_rpcEngine) { try { _rpcEngine.stop() } catch (_) {} }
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
    if (_rpcEngine) { try { _rpcEngine.stop() } catch (_) {} }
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
      const safeFiles = resolveAllowedRunFiles(o.files, safeCwd)
      const nextTool = (o.tool && typeof o.tool === 'object')
        ? { ...o.tool, skillPaths: filterAllowedSkillPaths(o.tool.skillPaths, safeCwd) }
        : o.tool
      return getRunner().run({ ...o, cwd: safeCwd, files: safeFiles, tool: nextTool, extensions: workbenchExtensions(nextTool) }, handlers)
    },
    cancel: () => (_runnerInstance ? _runnerInstance.cancel() : false),
    cancelRun: id => (_runnerInstance ? _runnerInstance.cancel(id) : false),
    stopAllRuns: () => (_runnerInstance ? _runnerInstance.stopAll() : false),
    getQueueState: () => (_runnerInstance ? _runnerInstance.queueInfo() : { active: 0, max: 2, queue: [] }),
    respondExtensionUi: (id, payload, meta) => {
      const eng = getRpcEngine()
      if (!eng || !eng.respondUi) return false
      const ok = eng.respondUi(id, payload)
      if (ok && meta && typeof meta === 'object') {
        auditRecord({
          type: 'approval',
          sessionId: String(meta.sessionId || '').slice(0, 80),
          cwd: String(meta.cwd || '').slice(0, 300),
          tool: String(meta.tool || '').slice(0, 40),
          title: String(meta.title || '').slice(0, 300),
          decision: String(meta.decision || '').slice(0, 20),
        })
      }
      return ok
    },
    // MCP 管理：直接读写 mcp.json（不执行服务器命令）；列表额外用 pi 读取连接状态
    mcpListAsync: cwd => {
      const safeCwd = resolveAllowedWorkspaceCwd(cwd, { allowEmpty: true })
      if (safeCwd === null) return Promise.resolve({ ok: false, error: '工作目录尚未授权', servers: [] })
      const store = getMcpStore(safeCwd || core.resolveCwd(''))
      let configured = []
      let storeError = ''
      if (store) {
        try { configured = store.list() } catch (e) { storeError = String((e && e.message) || e) }
      }
      // 固定只读命令，不接受渲染层参数，仅用于补充连接状态与工具列表
      return ensurePiConfiguredAsync()
        .then(() => core.resolvePi())
        .then(({ node, cli }) => new Promise(resolve => {
          execFile(node, [cli, 'mcp', 'list', '--json'], {
            cwd: safeCwd || core.resolveCwd(''), windowsHide: true, timeout: 30000, maxBuffer: 4 * 1024 * 1024,
          }, (err, stdout, stderr) => {
            let live = []
            const text = String(stdout || '').trim()
            if (text) {
              const tryParse = s => {
                try {
                  const d = JSON.parse(s)
                  return Array.isArray(d) ? d : (Array.isArray(d.servers) ? d.servers : null)
                } catch (_) { return null }
              }
              live = tryParse(text) || []
              if (!live.length) {
                const start = Math.min(...[text.indexOf('{'), text.indexOf('[')].filter(i => i >= 0))
                if (Number.isFinite(start)) live = tryParse(text.slice(start)) || []
              }
            }
            const byName = new Map(configured.map(s => [s.name, s]))
            for (const s of live) {
              const name = s && (s.name || s.id || s.server)
              if (!name) continue
              byName.set(name, { ...(byName.get(name) || {}), ...s, name, scope: s.scope || (byName.get(name) || {}).scope || 'global' })
            }
            resolve({
              ok: true,
              servers: [...byName.values()],
              error: storeError || (err ? String(stderr || (err && err.message) || '').slice(0, 500) : ''),
            })
          })
        }))
        .catch(e => ({ ok: configured.length > 0, servers: configured, error: storeError || String((e && e.message) || e) }))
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
    // 测试单个 MCP 服务器：用固定只读的 pi mcp list --json 读取该服务器的连接状态与工具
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
            const text = String(stdout || '').trim()
            let servers = []
            if (text) {
              try { const d = JSON.parse(text); servers = Array.isArray(d) ? d : (Array.isArray(d.servers) ? d.servers : []) } catch (_) {
                const start = Math.min(...[text.indexOf('{'), text.indexOf('[')].filter(i => i >= 0))
                if (Number.isFinite(start)) {
                  try { const d = JSON.parse(text.slice(start)); servers = Array.isArray(d) ? d : (Array.isArray(d.servers) ? d.servers : []) } catch (_) {}
                }
              }
            }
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
      const ALLOWED = new Set(['get_session_stats', 'compact', 'get_fork_messages', 'fork', 'clone', 'steer', 'follow_up', 'abort', 'set_session_name', 'get_state'])
      const type = String(command || '')
      if (!ALLOWED.has(type)) return Promise.reject(new Error('不支持的 RPC 命令'))
      const a = (args && typeof args === 'object') ? args : {}
      const cmd = { type }
      if (type === 'fork') {
        const entryId = typeof a.entryId === 'string' ? a.entryId.trim() : ''
        if (!entryId || entryId.length > 128 || /[\r\n\0]/.test(entryId)) return Promise.reject(new Error('entryId 无效'))
        cmd.entryId = entryId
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
      const safeFlags = core.applyLeanSystemPrompt({ tool, sessionId: sid, systemPrompt: '', extensions: workbenchExtensions(tool) })
      const eng = getRpcEngine()
      if (!eng || !eng.command) return Promise.reject(new Error('RPC 引擎未加载'))
      return eng.command(safeCwd, safeFlags, cmd)
    },
    saveImage: dataUrl => getStore().saveImage(dataUrl),
    deleteImages: paths => getStore().deleteImages(paths),
    clearImages: () => getStore().clearImages(),
    pickFolder,
    pickFiles,
    pickExecutable,
    clearExecutable,
    isWorkspaceApproved,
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
    deletePiSession: id => core.deletePiSession(id),
    deletePiSessions: ids => (core.deletePiSessions ? core.deletePiSessions(ids) : { ok: false, removed: 0 }),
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
    cancelSubagent: (cwd, flags) => {
      const safeCwd = resolveAllowedWorkspaceCwd(cwd)
      if (!safeCwd) return Promise.reject(new Error('工作目录尚未在本机授权'))
      const f = (flags && typeof flags === 'object') ? flags : {}
      const sid = typeof f.sessionId === 'string' && core.PI_SESSION_ID_RE.test(f.sessionId) ? f.sessionId : ''
      if (!sid) return Promise.reject(new Error('会话 ID 无效'))
      const tool = (f.tool && typeof f.tool === 'object')
        ? { ...f.tool, skillPaths: filterAllowedSkillPaths(f.tool.skillPaths, safeCwd) }
        : undefined
      const eng = getRpcEngine()
      if (!eng || !eng.command) return Promise.reject(new Error('RPC 引擎未加载'))
      // 子代理运行期间 RPC 不接受并发 prompt；用 abort 中止本轮（会同时结束子代理与本轮输出）
      return eng.command(safeCwd, core.applyLeanSystemPrompt({ tool, sessionId: sid, systemPrompt: '', extensions: workbenchExtensions(tool) }),
        { type: 'abort' })
    },
    hasPiSessionFile: id => {
      const sid = String(id || '')
      if (!core.PI_SESSION_ID_RE.test(sid)) return false
      try { return !!core.hasPiSession(sid) } catch (_) { return false }
    },
    auditRollback: entry => {
      const e = (entry && typeof entry === 'object') ? entry : {}
      return auditRecord({
        type: 'rollback',
        sessionId: String(e.sessionId || '').slice(0, 80),
        cwd: String(e.cwd || '').slice(0, 300),
        scope: String(e.scope || '').slice(0, 20),
        files: Array.isArray(e.files) ? e.files.slice(0, 50).map(x => String(x).slice(0, 200)) : [],
        ok: !!e.ok,
        action: String(e.action || '').slice(0, 40),
      })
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
      const MAX_FILES = 30000
      let scanned = 0
      async function sizeOf(target) {
        let bytes = 0
        let files = 0
        async function walk(p) {
          if (scanned >= MAX_FILES) return
          let entries = []
          try { entries = await fs.promises.readdir(p, { withFileTypes: true }) } catch (_) { return }
          for (const ent of entries) {
            if (scanned >= MAX_FILES) return
            const full = path.join(p, ent.name)
            if (ent.isSymbolicLink()) continue
            if (ent.isDirectory()) { await walk(full); continue }
            if (!ent.isFile()) continue
            try {
              const st = await fs.promises.stat(full)
              bytes += st.size
              files++
              scanned++
            } catch (_) {}
          }
        }
        try {
          const st = await fs.promises.stat(target)
          if (st.isFile()) return { bytes: st.size, files: 1 }
        } catch (_) {
          return { bytes: 0, files: 0 }
        }
        await walk(target)
        return { bytes, files }
      }
      const dirs = [
        ['workbench', path.join(root, 'workbench')],
        ['images', path.join(root, 'images')],
        ['audit', path.join(root, 'audit')],
        ['trash', path.join(root, 'trash')],
      ]
      const files = [
        ['quick.json', path.join(root, 'quick.json')],
        ['config.json', path.join(root, 'config.json')],
        ['state.json', path.join(root, 'state.json')],
      ]
      return Promise.all([
        ...dirs.map(async ([key, p]) => ({ key, ...(await sizeOf(p)) })),
        ...files.map(async ([key, p]) => ({ key, ...(await sizeOf(p)) })),
      ]).then(items => {
        const total = items.reduce((s, x) => s + (x.bytes || 0), 0)
        return { ok: true, root, total, items, truncated: scanned >= MAX_FILES }
      }).catch(e => ({ ok: false, error: String((e && e.message) || e), total: 0, items: [] }))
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
      const messages = sanitizeQuickMessages(o.messages)
      if (!messages || !messages.length) { fail('消息为空或超出限制'); return { cancel: () => {} } }
      const api = getQuickApi()
      if (!api) { fail('快速模式 API 模块加载失败'); return { cancel: () => {} } }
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
    quickSaveImageAs: (dataUrl, name) => {
      const m = /^data:image\/([a-zA-Z0-9+.-]+);base64,(.*)$/s.exec(String(dataUrl || ''))
      if (!m) return { ok: false, error: '图片格式无效' }
      let ext = m[1].toLowerCase()
      if (ext === 'jpeg') ext = 'jpg'
      if (!/^(png|jpg|webp|gif|bmp|svg)$/.test(ext)) return { ok: false, error: '不支持的图片格式' }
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
    // 工作台本地会话（同步文件读写，不经 dbStorage/云同步）
    wbList: () => { const s = getWbStore(); return s ? s.list() : [] },
    wbGet: id => { const s = getWbStore(); return s ? s.get(id) : null },
    wbSave: session => { const s = getWbStore(); return s ? s.save(session) : false },
    wbRemove: id => { const s = getWbStore(); return s ? s.remove(id) : null },
    wbClear: () => { const s = getWbStore(); return s ? s.clear() : [] },
    // Git 快照 / 本轮 diff / 单文件与单轮回滚（仅 Git 仓库）
    gitRepo: cwd => {
      const safe = resolveAllowedWorkspaceCwd(cwd)
      if (!safe) return false
      const g = getGitTools()
      return !!(g && g.isRepo(safe))
    },
    gitSummary: (cwd, snap) => {
      const safe = resolveAllowedWorkspaceCwd(cwd)
      if (!safe) return { ok: false, error: '工作目录尚未授权' }
      const g = getGitTools()
      if (!g) return { ok: false, error: 'git 模块加载失败' }
      try { return g.summary(safe, sanitizeSnapshot(snap)) } catch (e) { return { ok: false, error: String((e && e.message) || e) } }
    },
    gitRollbackFile: (cwd, snap, rel) => {
      const safe = resolveAllowedWorkspaceCwd(cwd)
      if (!safe) return { ok: false, error: '工作目录尚未授权' }
      const g = getGitTools()
      if (!g) return { ok: false, error: 'git 模块加载失败' }
      try { return g.rollbackFile(safe, sanitizeSnapshot(snap), rel, gitTrashDir()) } catch (e) { return { ok: false, error: String((e && e.message) || e) } }
    },
    gitRollbackRound: (cwd, snap, paths) => {
      const safe = resolveAllowedWorkspaceCwd(cwd)
      if (!safe) return { ok: false, error: '工作目录尚未授权' }
      const g = getGitTools()
      if (!g) return { ok: false, error: 'git 模块加载失败' }
      try { return g.rollbackRound(safe, sanitizeSnapshot(snap), paths, gitTrashDir()) } catch (e) { return { ok: false, error: String((e && e.message) || e) } }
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
        ? { ...flags, tool: { ...flags.tool, skillPaths: filterAllowedSkillPaths(flags.tool.skillPaths, safeCwd) } }
        : { ...(flags || {}) }
      safeFlags.extensions = workbenchExtensions(safeFlags.tool)
      return ensurePiConfiguredAsync()
        .then(() => core.resolvePiAsync())
        .then(() => eng.prewarm(safeCwd, core.applyLeanSystemPrompt(safeFlags)))
        .catch(() => false)
    },
    stopRpc: () => (_rpcEngine ? _rpcEngine.stop() : null),
    getRpcDefaults: (cwd, flags) => {
      const safeCwd = resolveAllowedWorkspaceCwd(cwd)
      if (!safeCwd) return null
      const eng = _rpcEngine || getRpcEngine()
      const safeFlags = (flags && typeof flags === 'object' && flags.tool && typeof flags.tool === 'object')
        ? { ...flags, tool: { ...flags.tool, skillPaths: filterAllowedSkillPaths(flags.tool.skillPaths, safeCwd) } }
        : { ...(flags || {}) }
      safeFlags.extensions = workbenchExtensions(safeFlags.tool)
      return (eng && eng.getCachedDefaults) ? eng.getCachedDefaults(safeCwd, core.applyLeanSystemPrompt(safeFlags)) : null
    },
    // 操作审计：本地 JSONL，脱敏、按天分片（写入仅限 runner 内部，不向渲染层开放）
    auditTail: n => { const a = getAudit(); return a ? a.tail(n) : [] },
    auditTailAsync: n => { const a = getAudit(); return (a && a.tailAsync) ? a.tailAsync(n) : Promise.resolve(a ? a.tail(n) : []) },
    auditExport: days => { const a = getAudit(); return a ? a.exportMd(days) : '' },
    auditExportAsync: days => { const a = getAudit(); return (a && a.exportMdAsync) ? a.exportMdAsync(days) : Promise.resolve(a ? a.exportMd(days) : '') },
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
    homedir: () => os.homedir(),
  }

  perf.preloadEnd = perfNow()
  perf.preloadMs = Number((perf.preloadEnd - perf.preloadStart).toFixed(2))
}

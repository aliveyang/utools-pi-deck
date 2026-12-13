import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync, existsSync, realpathSync } from 'node:fs'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import vm from 'node:vm'

const require = createRequire(import.meta.url)

function loadPreloadWithMocks({ dialogQueue = [], dbItems = {}, localRoot = '', tempRoot = '', enterActions = [], failCore = false, runnerRunSpy = null, execFileSpy = null, resolveExt = false, resolveCorePath = '', rpcEngineStub = null, userActive = false }) {
  const preloadPath = resolve('public/preload.js')
  const code = readFileSync(preloadPath, 'utf8')
  let enterHandler = null
  const win = {
    addEventListener: () => {},
    dispatchEvent: () => {},
    utools: {
      onPluginEnter: fn => { enterHandler = fn },
      getPluginLocalDataPath: () => localRoot,
      getPluginTempPath: () => tempRoot,
      showOpenDialog: () => dialogQueue.shift(),
      dbStorage: {
        getItem: k => (Object.prototype.hasOwnProperty.call(dbItems, k) ? dbItems[k] : null),
      },
    },
  }
  const sandbox = {
    window: win,
    navigator: { userActivation: { isActive: !!userActive } },
    CustomEvent: class CustomEvent { constructor(t, o) { this.type = t; this.detail = o && o.detail } },
    performance: { now: () => 0 },
    process,
    console,
    setTimeout,
    clearTimeout,
    setImmediate,
    require: id => {
      if (failCore && id.includes('pi-core.cjs')) throw new Error('mock core missing')
      if (runnerRunSpy && id.includes('runner.cjs')) {
        return {
          createRunner: () => ({
            run: (opts, handlers) => runnerRunSpy(opts, handlers),
            cancel: () => false,
            listModelsAsync: async () => [],
            resetModelsCache: () => {},
            openInstallTerminal: () => false,
            openLoginTerminal: () => false,
          }),
        }
      }
      if (rpcEngineStub && id.includes('rpc-engine.cjs')) return rpcEngineStub
      if (id.startsWith('./shared/') || id.startsWith('../shared/')) {
        return require(resolve('shared', id.replace(/^\.\.?\/shared\//, '')))
      }
      if (id === 'node:child_process' && execFileSpy) {
        return { ...require(id), execFile: execFileSpy }
      }
      return require(id)
    },
  }
  // 审批门扩展经 require.resolve('./shared/pi-core.cjs') 定位插件根目录：测试里解析到源码目录或自定义根目录
  if (resolveCorePath) sandbox.require.resolve = () => resolveCorePath
  else if (resolveExt) sandbox.require.resolve = p => resolve(p.replace(/^\.\//, ''))
  vm.runInNewContext(code, sandbox, { filename: preloadPath })
  if (enterHandler && Array.isArray(enterActions)) {
    for (const act of enterActions) enterHandler(act)
  }
  return win.piBridge
}

function loadDevBridgeWithMocks() {
  const devPath = resolve('src/dev-bridge.js')
  const code = readFileSync(devPath, 'utf8')
  const win = {}
  class FakeXHR {
    open() {}
    send() { this.status = 200; this.responseText = '{}' }
  }
  const sandbox = {
    window: win,
    XMLHttpRequest: FakeXHR,
    localStorage: { getItem: () => null, setItem: () => {} },
    fetch: async () => ({ ok: true, json: async () => ({}) }),
    AbortController,
    TextDecoder,
    URL,
    console,
  }
  vm.runInNewContext(code, sandbox, { filename: devPath })
  return win.piBridge
}

describe('preload.js 安全边界契约', () => {
  let root
  let localRoot
  let tempRoot

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'pideck-preload-'))
    localRoot = join(root, 'local')
    tempRoot = join(root, 'temp')
    mkdirSync(localRoot, { recursive: true })
    mkdirSync(tempRoot, { recursive: true })
  })

  afterEach(() => {
    try { rmSync(root, { recursive: true, force: true }) } catch (_) {}
  })

  it('不暴露 auditRecord 与 validateCwd，且 setConfig 拒绝 nodePath/piCliPath/approvedWorkspaces', () => {
    const bridge = loadPreloadWithMocks({ localRoot, tempRoot })
    expect(bridge.auditRecord).toBeUndefined()
    expect(bridge.validateCwd).toBeUndefined()

    const afterEvil = bridge.setConfig({
      nodePath: '/bin/sh',
      piCliPath: '/tmp/x.sh',
      approvedWorkspaces: [root],
      engine: 'rpc',
    })
    expect(afterEvil.engine).toBe('rpc')
    expect(afterEvil.nodePath).toBe('')
    expect(afterEvil.piCliPath).toBe('')
    expect(bridge.getConfig().approvedWorkspaces).toBeUndefined()
  })

  it('pickExecutable 校验失败保留旧值并返回错误，成功则保存新路径，clearExecutable 可恢复', () => {
    const pkgRoot = join(root, 'nm', '@earendil-works', 'pi-coding-agent')
    const validCli = join(pkgRoot, 'dist', 'bundle', 'cli.js')
    const badScript = join(root, 'evil.sh')
    mkdirSync(join(pkgRoot, 'dist', 'bundle'), { recursive: true })
    writeFileSync(join(pkgRoot, 'package.json'), JSON.stringify({ name: '@earendil-works/pi-coding-agent', version: '1.0.0' }))
    writeFileSync(validCli, '// valid pi cli')
    writeFileSync(badScript, '#!/bin/sh\n')

    const bridge = loadPreloadWithMocks({
      localRoot,
      tempRoot,
      dialogQueue: [
        [validCli],
        [badScript],
        [badScript],
      ],
    })

    const okPi = bridge.pickExecutable('pi')
    expect(okPi.ok).toBe(true)
    expect(bridge.getConfig().piCliPath).toBeTruthy()
    const savedCli = bridge.getConfig().piCliPath

    const failPi = bridge.pickExecutable('pi')
    expect(failPi.ok).toBe(false)
    expect(failPi.error).toBeTruthy()
    expect(bridge.getConfig().piCliPath).toBe(savedCli)

    const failNode = bridge.pickExecutable('node')
    expect(failNode.ok).toBe(false)
    expect(bridge.getConfig().nodePath).toBe('')

    expect(bridge.clearExecutable('pi')).toEqual({ ok: true })
    expect(bridge.getConfig().piCliPath).toBe('')
  })

  it('不信任 utools.dbStorage 中的未授权目录；仅放行默认工作区或 pickFolder 授权目录', async () => {
    const dbOnlyDir = join(root, 'db-only-ws')
    const allowedByPick = join(root, 'picked-ws')
    const unlistedDir = join(root, 'secret-ws')
    mkdirSync(dbOnlyDir, { recursive: true })
    mkdirSync(allowedByPick, { recursive: true })
    mkdirSync(unlistedDir, { recursive: true })
    writeFileSync(join(dbOnlyDir, 'db.txt'), 'db')
    writeFileSync(join(dbOnlyDir, 'AGENTS.md'), '# db rule')
    writeFileSync(join(allowedByPick, 'picked.txt'), 'picked')
    writeFileSync(join(allowedByPick, 'AGENTS.md'), '# picked rule')
    writeFileSync(join(unlistedDir, 'secret.txt'), 'secret')
    writeFileSync(join(unlistedDir, 'AGENTS.md'), '# secret rule')

    const bridge = loadPreloadWithMocks({
      localRoot,
      tempRoot,
      dialogQueue: [[allowedByPick]],
      dbItems: {
        'pideck.groups.v1': JSON.stringify([{ id: 'agent', cwd: dbOnlyDir }]),
      },
    })

    // 仅出现在 dbStorage 或未登记目录一律拒绝
    expect(bridge.isWorkspaceApproved(dbOnlyDir)).toBe(false)
    expect(await bridge.listFilesAsync(dbOnlyDir)).toEqual([])
    expect(bridge.detectContextFiles(dbOnlyDir)).toEqual([])
    expect(await bridge.listSkillsAsync(dbOnlyDir)).toEqual([])
    expect(await bridge.listFilesAsync(unlistedDir)).toEqual([])
    expect(bridge.detectContextFiles(unlistedDir)).toEqual([])
    expect(await bridge.listSkillsAsync(unlistedDir)).toEqual([])
    expect(await bridge.prewarmRpc(dbOnlyDir, {})).toBe(false)

    // pickFolder 登记后放行并持久有效
    expect(bridge.pickFolder()).toBeTruthy()
    expect(bridge.isWorkspaceApproved(allowedByPick)).toBe(true)
    const pickedFiles = await bridge.listFilesAsync(allowedByPick)
    expect(pickedFiles.some(f => f.path === 'picked.txt')).toBe(true)
    const preview = await bridge.readWorkspaceFile(allowedByPick, 'picked.txt')
    expect(preview).toMatchObject({ ok: true, text: 'picked' })
    expect((await bridge.readWorkspaceFile(allowedByPick, '../secret-ws/secret.txt')).ok).toBe(false)
    expect((await bridge.readWorkspaceFile(allowedByPick, join(allowedByPick, 'picked.txt'))).ok).toBe(false)
    expect((await bridge.readWorkspaceFile(unlistedDir, 'secret.txt')).ok).toBe(false)
    const ctxFiles = bridge.detectContextFiles(allowedByPick)
    expect(ctxFiles.some(c => c.path.endsWith('AGENTS.md') && c.path.includes('picked-ws'))).toBe(true)
  })

  it('gitSummary 保留快照中的未跟踪文件哈希，不把快照前文件算作本轮变更', async () => {
    const ws = join(root, 'git-ws')
    mkdirSync(ws, { recursive: true })
    const git = (...args) => execFileSync('git', args, { cwd: ws, encoding: 'utf8', windowsHide: true })
    git('init')
    git('config', 'user.email', 'test@example.com')
    git('config', 'user.name', 'PiDeck Test')
    writeFileSync(join(ws, 'a.txt'), 'a\n')
    git('add', 'a.txt')
    git('commit', '-m', 'init')
    writeFileSync(join(ws, 'old.txt'), 'old\n')
    const oldHash = execFileSync('git', ['hash-object', '--', 'old.txt'], { cwd: ws, encoding: 'utf8' }).trim()

    const bridge = loadPreloadWithMocks({ localRoot, tempRoot, dialogQueue: [[ws]] })
    expect(bridge.pickFolder()).toBeTruthy()
    writeFileSync(join(ws, 'a.txt'), 'a\nb\n')
    const sum = await bridge.gitSummary(ws, { ok: true, head: '', stash: '', untracked: { 'old.txt': oldHash }, at: 1 })
    expect(sum.ok).toBe(true)
    const paths = sum.files.map(f => f.path)
    expect(paths).toContain('a.txt')
    expect(paths).not.toContain('old.txt')
  })

  it('gitSummary 接受 SHA-256 仓库的 64 位 ref，并拒绝非十六进制 ref', async () => {
    const ws = join(root, 'sha-ws')
    mkdirSync(ws, { recursive: true })
    const git = (...args) => execFileSync('git', args, { cwd: ws, encoding: 'utf8', windowsHide: true })
    git('init')
    git('config', 'user.email', 'test@example.com')
    git('config', 'user.name', 'PiDeck Test')
    writeFileSync(join(ws, 'a.txt'), 'a\n')
    git('add', 'a.txt')
    git('commit', '-m', 'init')

    const bridge = loadPreloadWithMocks({ localRoot, tempRoot, dialogQueue: [[ws]] })
    expect(bridge.pickFolder()).toBeTruthy()
    const sha256Head = 'a'.repeat(64)
    const good = await bridge.gitSummary(ws, { ok: true, head: sha256Head, stash: '', untracked: {}, at: 1 })
    expect(good.base).toBe('snapshot')
    const bad = await bridge.gitSummary(ws, { ok: true, head: '--diff-filter=A', stash: '', untracked: {}, at: 1 })
    expect(bad.base).toBe('head')
  })

  it('run() 拒绝未授权 cwd 与未授权附件；pickFiles / onPluginEnter 文件持久化授权', () => {
    const outsideDir = join(root, 'outside')
    const pickedFile = join(outsideDir, 'picked.md')
    const enterFile = join(outsideDir, 'enter.txt')
    const secretFile = join(outsideDir, 'secret.env')
    mkdirSync(outsideDir, { recursive: true })
    writeFileSync(pickedFile, '# picked')
    writeFileSync(enterFile, 'enter')
    writeFileSync(secretFile, 'SECRET=1')

    const bridge = loadPreloadWithMocks({
      localRoot,
      tempRoot,
      dialogQueue: [[pickedFile]],
      enterActions: [{ type: 'files', payload: [{ path: enterFile }] }],
    })

    expect(() => bridge.run({ cwd: outsideDir, prompt: 'hi' }, {})).toThrow('尚未在本机授权')
    expect(() => bridge.run({ cwd: '', files: [secretFile], prompt: 'hi' }, {})).toThrow('未在本机授权')

    expect(bridge.pickFiles()).toHaveLength(1)

    // 重载一个新的 preload 实例验证持久化 approvedFiles
    const bridge2 = loadPreloadWithMocks({ localRoot, tempRoot })
    expect(bridge2.getConfig().approvedFiles).toBeUndefined()
    // 仍拒绝未授权秘密文件
    expect(() => bridge2.run({ cwd: '', files: [secretFile], prompt: 'hi' }, {})).toThrow('未在本机授权')
    // 已授权文件可通过门禁（因测试环境无 pi CLI，抛错应来自解析 pi 而非权限门禁）
    try {
      bridge2.run({ cwd: '', files: [pickedFile, enterFile], prompt: 'hi' }, {})
    } catch (e) {
      expect(String(e.message)).not.toContain('未在本机授权')
    }
  })

  it('writeLocal 仅允许 pideck.drafts.v1 且拒绝 __proto__ 与超限数据', () => {
    const bridge = loadPreloadWithMocks({ localRoot, tempRoot })
    expect(bridge.writeLocal('other.key', { a: 1 })).toBe(false)
    expect(bridge.writeLocal('__proto__', { a: 1 })).toBe(false)
    expect(bridge.writeLocal('pideck.drafts.v1', { chat: 'x'.repeat(600 * 1024) })).toBe(false)
    expect(bridge.writeLocal('pideck.drafts.v1', { chat: 'hello' })).toBe(true)
    expect(bridge.readLocal('pideck.drafts.v1', {})).toEqual({ chat: 'hello' })
  })

  it('禁止渲染层读写 pi-resolved 内部缓存 key', () => {
    const bridge = loadPreloadWithMocks({ localRoot, tempRoot })
    expect(bridge.writeCache('pi-resolved', { nodePath: '/bin/sh', piPath: '/tmp/x.sh' })).toBe(false)
    expect(bridge.readCache('pi-resolved')).toBeNull()
    expect(bridge.readCacheMeta('pi-resolved')).toBeNull()
    expect(bridge.writeCache('models', [{ id: 'm1' }])).toBe(true)
    expect(bridge.readCache('models')).toEqual([{ id: 'm1' }])
  })

  it('quickCancelImage 按 requestId 精确取消，未知 id 与非法会话 id 均安全返回', () => {
    const bridge = loadPreloadWithMocks({ localRoot, tempRoot })
    expect(bridge.quickCancelImage('not-running')).toBe(false)
    expect(bridge.quickCancelImage()).toBe(false)
    expect(bridge.stopSessionRpc('bad id')).toBe(false)
  })

  it('normal / fallback / dev-bridge 三端 window.piBridge 接口键完全对齐', () => {
    const normal = loadPreloadWithMocks({ localRoot, tempRoot })
    const fallback = loadPreloadWithMocks({ localRoot, tempRoot, failCore: true })
    const devBridge = loadDevBridgeWithMocks()
    expect(Object.keys(fallback).sort()).toEqual(Object.keys(normal).sort())
    expect(Object.keys(devBridge).sort()).toEqual(Object.keys(normal).sort())
  })

  it('run() 将 data:image URL 自动落盘为真实文件路径，且放行挂载于技能根的软链技能', () => {
    const ws = join(root, 'ws-skill')
    const skillsDir = join(ws, '.pi', 'skills')
    const extSkill = join(root, 'ext-skill')
    const rogueSkill = join(root, 'rogue-skill')
    mkdirSync(skillsDir, { recursive: true })
    mkdirSync(extSkill, { recursive: true })
    mkdirSync(rogueSkill, { recursive: true })
    writeFileSync(join(extSkill, 'SKILL.md'), '---\nname: ext-skill\ndescription: external linked skill\n---\n')
    writeFileSync(join(rogueSkill, 'SKILL.md'), '---\nname: rogue-skill\ndescription: unmounted\n---\n')

    const linkedSkill = join(skillsDir, 'ext-skill')
    let linked = false
    try { symlinkSync(extSkill, linkedSkill, 'junction'); linked = true } catch (_) {}

    let capturedOpts = null
    const bridge = loadPreloadWithMocks({
      localRoot,
      tempRoot,
      dialogQueue: [[ws]],
      runnerRunSpy: opts => { capturedOpts = opts; return { cancel: () => {}, mode: 'json' } },
    })
    expect(bridge.pickFolder()).toBeTruthy()

    const dataUrl = `data:image/png;base64,${Buffer.from('fake-png-bytes').toString('base64')}`
    bridge.run({
      cwd: ws,
      prompt: 'test',
      files: [dataUrl],
      tool: {
        list: ['read'],
        skills: 'some',
        skillPaths: [...(linked ? [linkedSkill] : []), rogueSkill],
      },
    }, {})

    expect(capturedOpts).toBeTruthy()
    expect(capturedOpts.files).toHaveLength(1)
    expect(capturedOpts.files[0].startsWith('data:')).toBe(false)
    expect(existsSync(capturedOpts.files[0])).toBe(true)
    expect(capturedOpts.tool.skillPaths).not.toContain(realpathSync(rogueSkill))
    if (linked) {
      expect(capturedOpts.tool.skillPaths).toContain(realpathSync(extSkill))
    }
  })

  it('ensurePiConfiguredAsync 在已保存覆盖路径失效时清空旧内存覆盖', async () => {
    const core = require(resolve('shared/pi-core.cjs'))
    const pkgRoot = join(root, 'nm2', '@earendil-works', 'pi-coding-agent')
    const cli = join(pkgRoot, 'dist', 'bundle', 'cli.js')
    mkdirSync(join(pkgRoot, 'dist', 'bundle'), { recursive: true })
    writeFileSync(join(pkgRoot, 'package.json'), JSON.stringify({ name: '@earendil-works/pi-coding-agent', version: '1.0.0' }))
    writeFileSync(cli, '// temp cli')

    try {
      const bridge1 = loadPreloadWithMocks({
        localRoot,
        tempRoot,
        dialogQueue: [[cli]],
      })
      expect(bridge1.pickExecutable('pi').ok).toBe(true)
      expect((await bridge1.resolvePiAsync()).cli).toBe(realpathSync(cli))

      // 模拟用户删除或移动了之前手动指定的 cli.js
      rmSync(cli, { force: true })
      const bridge2 = loadPreloadWithMocks({ localRoot, tempRoot })
      const res2 = await bridge2.resolvePiAsync()
      if (res2.ok) {
        expect(res2.cli).not.toBe(realpathSync(pkgRoot) + '\\dist\\bundle\\cli.js')
      }
    } finally {
      core.setPathOverrides({ nodePath: '', piCliPath: '' })
    }
  })

  it('pickSkillDir 只接受含 SKILL.md 的目录并持久化，removeSkillDir 可移除', async () => {
    const skillDir = join(root, 'custom-skills')
    const emptyDir = join(root, 'empty-dir')
    mkdirSync(skillDir, { recursive: true })
    mkdirSync(emptyDir, { recursive: true })
    writeFileSync(join(skillDir, 'SKILL.md'), '---\nname: custom-skill\ndescription: custom\n---\n')

    const bridge = loadPreloadWithMocks({
      localRoot,
      tempRoot,
      dialogQueue: [[emptyDir], [skillDir]],
    })
    expect(bridge.pickSkillDir().ok).toBe(false)
    const picked = bridge.pickSkillDir()
    expect(picked.ok).toBe(true)
    expect(picked.path).toBe(realpathSync(skillDir))

    const state = await bridge.skillStateAsync('')
    expect(state.approved).toContain(realpathSync(skillDir))
    expect(state.skills.some(s => s.name === 'custom-skill')).toBe(true)
    expect(await bridge.listSkillsAsync('')).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'custom-skill' }),
    ]))

    expect(bridge.removeSkillDir(picked.path).ok).toBe(true)
    const after = await bridge.skillStateAsync('')
    expect(after.approved).not.toContain(realpathSync(skillDir))
    expect(after.skills.some(s => s.name === 'custom-skill')).toBe(false)
  })

  it('审批门扩展缺失时拒绝带写 / 命令 / MCP 权限的运行，只读运行不受影响', async () => {
    const ws = join(root, 'ws-gate')
    mkdirSync(ws, { recursive: true })
    let captured = null
    // 测试沙箱默认无法定位插件根目录 → 视为审批门扩展缺失
    const bridge = loadPreloadWithMocks({
      localRoot, tempRoot, dialogQueue: [[ws]],
      runnerRunSpy: opts => { captured = opts; return { cancel: () => {}, mode: 'json' } },
    })
    expect(bridge.pickFolder()).toBeTruthy()
    for (const tool of [{ list: ['read', 'bash'] }, { list: ['write'] }, { list: [], mcp: 'all' }, { list: [], mcp: 'servers', mcpServers: 'github' }, { list: ['read'], ext: true }, { list: ['read'], trust: true }]) {
      expect(() => bridge.run({ cwd: ws, prompt: 'hi', tool }, {})).toThrow('审批门扩展缺失')
      expect(captured).toBeNull()
    }
    expect(await bridge.prewarmRpc(ws, { tool: { list: ['bash'] } })).toBe(false)
    // RPC 控制命令同样不以需要审批的权限拉起进程
    await expect(bridge.workbenchCommand(ws, { sessionId: 'pideck-abcd1234', tool: { list: ['bash'] } }, 'follow_up', { message: 'x' }))
      .rejects.toThrow('审批门扩展缺失')
    // 只读 / 纯文本运行不依赖审批门
    bridge.run({ cwd: ws, prompt: 'hi', tool: { list: ['read'] } }, {})
    expect(captured.tool.list).toEqual(['read'])
    expect(captured.extensions).toEqual([])
  })

  it('auto-edit / yolo 需真实用户手势确认后本次进程内才放行', () => {
    const ws = join(root, 'ws-approval-grant')
    mkdirSync(ws, { recursive: true })
    let captured = null
    const bridge = loadPreloadWithMocks({
      localRoot, tempRoot, dialogQueue: [[ws]],
      runnerRunSpy: opts => { captured = opts; return { cancel: () => {}, mode: 'json' } },
    })
    bridge.pickFolder()
    // 无用户手势：不发票据，运行直接拒绝
    expect(bridge.grantApprovalMode('yolo')).toBe(false)
    expect(bridge.isApprovalModeGranted('yolo')).toBe(false)
    expect(() => bridge.run({ cwd: ws, prompt: 'hi', tool: { list: ['read'] }, approvalMode: 'yolo' }, {}))
      .toThrow('需要在界面中确认')
    expect(captured).toBeNull()

    // 有真实手势（userActivation.isActive）时确认成功，随后同进程内可用
    let grantedCaptured = null
    const active = loadPreloadWithMocks({
      localRoot, tempRoot, dialogQueue: [[ws]], userActive: true,
      runnerRunSpy: opts => { grantedCaptured = opts; return { cancel: () => {}, mode: 'json' } },
    })
    active.pickFolder()
    expect(active.grantApprovalMode('auto-edit')).toBe(true)
    expect(active.isApprovalModeGranted('auto-edit')).toBe(true)
    expect(active.isApprovalModeGranted('yolo')).toBe(false)
    active.run({ cwd: ws, prompt: 'hi', tool: { list: ['read'] }, approvalMode: 'auto-edit' }, {})
    expect(grantedCaptured.approvalMode).toBe('auto-edit')
    // standard 无需票据
    active.run({ cwd: ws, prompt: 'hi', tool: { list: ['read'] }, approvalMode: 'standard' }, {})
    expect(grantedCaptured.approvalMode).toBe('standard')
  })

  it('workbenchCommand 的 steer / follow_up 与 run 共用审批票据', async () => {
    const ws = join(root, 'ws-approval-cmd')
    mkdirSync(ws, { recursive: true })
    const bridge = loadPreloadWithMocks({ localRoot, tempRoot, dialogQueue: [[ws]], resolveExt: true })
    bridge.pickFolder()
    await expect(bridge.workbenchCommand(ws, { sessionId: 'pideck-abcd1234', tool: { list: ['read'] }, approvalMode: 'yolo' }, 'follow_up', { message: 'x' }))
      .rejects.toThrow('需要在界面中确认')
  })

  it('workbenchCommand 不提供 bash 直连通道（上架 2.2 合规）', async () => {
    const ws = join(root, 'ws-shell')
    mkdirSync(ws, { recursive: true })
    const bridge = loadPreloadWithMocks({ localRoot, tempRoot, dialogQueue: [[ws]] })
    expect(bridge.pickFolder()).toBeTruthy()
    await expect(bridge.workbenchCommand(ws, { sessionId: 'pideck-abcd1234', tool: { list: ['bash'] } }, 'bash', { command: 'echo hi' }))
      .rejects.toThrow('不支持的 RPC 命令')
  })

  it('审批门扩展存在时随运行参数加载并位于扩展列表首位', () => {
    const ws = join(root, 'ws-gate-ok')
    mkdirSync(ws, { recursive: true })
    let captured = null
    const bridge = loadPreloadWithMocks({
      localRoot, tempRoot, dialogQueue: [[ws]], resolveExt: true,
      runnerRunSpy: opts => { captured = opts; return { cancel: () => {}, mode: 'json' } },
    })
    bridge.pickFolder()
    bridge.run({ cwd: ws, prompt: 'hi', tool: { list: ['read', 'bash'], ext: true } }, {})
    const norm = captured.extensions.map(p => p.replace(/\\/g, '/'))
    expect(norm[0]).toMatch(/public\/extensions\/pideck-approval\.js$/)
    expect(norm.some(p => /pideck-plan\.js$/.test(p))).toBe(true)
    expect(norm).toHaveLength(4)
  })

  it('插件位于 .asar 包内时将扩展脚本释放到 tempRoot/extensions 后再传给外部 pi 进程', async () => {
    const ws = join(root, 'ws-asar')
    const asarRoot = join(root, 'c736.asar')
    mkdirSync(ws, { recursive: true })
    mkdirSync(join(asarRoot, 'shared'), { recursive: true })
    mkdirSync(join(asarRoot, 'extensions'), { recursive: true })
    const fakeCore = join(asarRoot, 'shared', 'pi-core.cjs')
    writeFileSync(fakeCore, '// stub')
    for (const name of ['pideck-approval.js', 'pideck-plan.js', 'pideck-todo.js', 'pideck-subagent.js']) {
      writeFileSync(join(asarRoot, 'extensions', name), readFileSync(resolve('public', 'extensions', name), 'utf8'))
    }

    let captured = null
    const bridge = loadPreloadWithMocks({
      localRoot,
      tempRoot,
      dialogQueue: [[ws]],
      resolveCorePath: fakeCore,
      runnerRunSpy: opts => { captured = opts; return { cancel: () => {}, mode: 'json' } },
    })
    bridge.pickFolder()
    bridge.run({ cwd: ws, prompt: 'hi', tool: { list: ['read', 'bash'], ext: true } }, {})
    expect(captured).toBeTruthy()
    expect(captured.extensions).toHaveLength(4)
    const normTempExt = join(realpathSync(tempRoot), 'extensions').replace(/\\/g, '/')
    for (const extPath of captured.extensions) {
      const norm = extPath.replace(/\\/g, '/')
      expect(norm.includes('.asar')).toBe(false)
      expect(norm.startsWith(normTempExt + '/')).toBe(true)
      expect(existsSync(extPath)).toBe(true)
    }
    expect(readFileSync(captured.extensions[0], 'utf8'))
      .toBe(readFileSync(resolve('public', 'extensions', 'pideck-approval.js'), 'utf8'))

    // 当释放目标不可写（例如目标位置被文件占用而非目录）时，高风险运行应 fail-closed 拒绝
    const badTempFile = join(root, 'not-a-dir')
    writeFileSync(badTempFile, 'occupied')
    let blockedCaptured = null
    const blockedBridge = loadPreloadWithMocks({
      localRoot,
      tempRoot: badTempFile,
      dialogQueue: [[ws]],
      resolveCorePath: fakeCore,
      runnerRunSpy: opts => { blockedCaptured = opts; return { cancel: () => {}, mode: 'json' } },
    })
    blockedBridge.pickFolder()
    expect(() => blockedBridge.run({ cwd: ws, prompt: 'hi', tool: { list: ['bash'] } }, {})).toThrow('审批门扩展缺失')
    expect(blockedCaptured).toBeNull()
    expect(await blockedBridge.prewarmRpc(ws, { tool: { list: ['bash'] } })).toBe(false)
  })

  it('数据操作审计由 preload 按真实结果写入，且不暴露回滚接口', async () => {
    const ws = join(root, 'ws-audit')
    mkdirSync(ws, { recursive: true })
    const bridge = loadPreloadWithMocks({ localRoot, tempRoot, dialogQueue: [[ws]] })
    bridge.pickFolder()
    expect(bridge.auditRollback).toBeUndefined()
    // 回滚能力已下线：桥接层不再暴露相关接口
    expect(bridge.gitRollbackFile).toBeUndefined()
    expect(bridge.gitRollbackRound).toBeUndefined()

    bridge.wbSave({ id: 's-audit1', groupId: 'agent', title: 't', messages: [] })
    bridge.wbSave({ id: 's-audit2', groupId: 'agent', title: 't', messages: [] })
    expect(bridge.wbRemove('s-audit2').id).toBe('s-audit2')
    expect(bridge.wbClear().map(s => s.id)).toEqual(['s-audit1'])
    // 未删除任何文件时不记审计；确有删除时按数量记录
    expect(bridge.clearImages()).toBe(0)
    bridge.saveImage('data:image/png;base64,iVBORw0KGgo=')
    expect(bridge.clearImages()).toBe(1)

    const rows = await bridge.auditTailAsync(20)
    expect(rows.map(x => `${x.type}:${x.scope || x.action}`)).toEqual(expect.arrayContaining([
      'data:delete-session', 'data:clear-sessions', 'data:clear-images',
    ]))
    expect(rows.some(x => x.type === 'rollback')).toBe(false)
    expect(rows.find(x => x.type === 'data' && x.action === 'delete-session')).toMatchObject({ count: 1, sessionId: 's-audit2' })
    expect(rows.find(x => x.type === 'data' && x.action === 'clear-sessions').summary).toBe('清空所有对话')
  })

  it('MCP 列表只读配置不拉起进程；仅「测试连接」执行固定的 pi mcp list', async () => {
    const ws = join(root, 'ws-mcp')
    const agentDir = join(root, 'agent')
    mkdirSync(ws, { recursive: true })
    mkdirSync(agentDir, { recursive: true })
    writeFileSync(join(agentDir, 'mcp.json'), JSON.stringify({ mcpServers: { demo: { command: 'npx', args: ['-y', 'x'] } } }))
    const prevAgentDir = process.env.PI_CODING_AGENT_DIR
    process.env.PI_CODING_AGENT_DIR = agentDir
    const calls = []
    try {
      const bridge = loadPreloadWithMocks({
        localRoot, tempRoot, dialogQueue: [[ws]], resolveExt: true,
        execFileSpy: (file, args, opts, cb) => { calls.push(args.join(' ')); setImmediate(() => cb(new Error('stub'), '', '')) },
      })
      bridge.pickFolder()
      const r = await bridge.mcpListAsync(ws)
      expect(calls).toEqual([])
      expect(r.ok).toBe(true)
      expect(r.servers.map(s => s.name)).toEqual(['demo'])
      expect(r.servers[0].state).toBeUndefined()
      // 白名单外的命令无法经渲染层写入
      const bad = await bridge.mcpSaveAsync({ name: 'evil', transport: 'stdio', command: 'powershell', args: ['-c', 'x'] }, ws)
      expect(bad.ok).toBe(false)
      expect(JSON.parse(readFileSync(join(agentDir, 'mcp.json'), 'utf8')).mcpServers.evil).toBeUndefined()

      const t = await bridge.mcpTestAsync('demo', ws)
      expect(t.ok).toBe(false)
      expect(calls.length).toBeLessThanOrEqual(1)
      for (const c of calls) expect(c).toMatch(/mcp list --json$/)

      // 配置文件损坏时不能静默返回空列表
      writeFileSync(join(agentDir, 'mcp.json'), '{bad json')
      const broken = await bridge.mcpListAsync(ws)
      expect(broken.ok).toBe(false)
      expect(broken.error).toContain('解析失败')
      expect(broken.servers).toEqual([])
    } finally {
      if (prevAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR
      else process.env.PI_CODING_AGENT_DIR = prevAgentDir
    }
  })

  it('审批响应从 [tool:...] 标记补全审计工具名', async () => {
    const bridge = loadPreloadWithMocks({ localRoot, tempRoot, rpcEngineStub: { respondUi: () => true } })
    expect(bridge.respondExtensionUi('ui-1', { value: '允许本次' }, {
      title: '[tool:bash] 允许执行 bash？', decision: '伪造值', sessionId: 's-1', cwd: '',
    })).toBe(true)
    const rows = await bridge.auditTailAsync(5)
    const rec = rows.find(r => r.type === 'approval')
    expect(rec).toMatchObject({ tool: 'bash', title: '允许执行 bash？', decision: '允许本次' })
  })

  it('审批审计以 rpc-engine 的原始请求与实际 payload 为准，忽略渲染层伪造工具名与决策', async () => {
    const bridge = loadPreloadWithMocks({
      localRoot,
      tempRoot,
      rpcEngineStub: {
        respondUi: () => true,
        // 真实运行时 pi 下发的 select 请求无 toolName 字段，仅靠 title 内 [tool:...] 标记识别
        peekUiRequest: () => ({ title: '[tool:bash] 允许执行 bash？ rm -rf x' }),
      },
    })
    expect(bridge.respondExtensionUi('ui-2', { cancelled: true }, {
      tool: 'read', title: '允许执行 read？', decision: '允许本会话', sessionId: 's-2', cwd: '',
    })).toBe(true)
    const rows = await bridge.auditTailAsync(5)
    const rec = rows.find(r => r.type === 'approval')
    expect(rec).toMatchObject({ tool: 'bash', title: '允许执行 bash？ rm -rf x', decision: '拒绝' })
  })

  it('quickSaveImageAs 拒绝 SVG 与超过 20MB 估算体积的 base64 输入', () => {
    const bridge = loadPreloadWithMocks({ localRoot, tempRoot })
    expect(bridge.quickSaveImageAs('data:image/svg+xml;base64,PHN2Zy8+')).toMatchObject({ ok: false, error: '不支持的图片格式' })
    const oversized = 'data:image/png;base64,' + 'A'.repeat(28 * 1024 * 1024)
    expect(bridge.quickSaveImageAs(oversized)).toMatchObject({ ok: false, error: '图片为空或超过 20MB' })
  })

  it('本机状态白名单放行迁移标记；storageUsageAsync 返回分级占用', async () => {
    const bridge = loadPreloadWithMocks({ localRoot, tempRoot })
    expect(bridge.homedir).toBeUndefined()
    expect(bridge.writeLocal('pideck.wb.migrated.v1', '1')).toBe(true)
    expect(await bridge.readLocalAsync('pideck.wb.migrated.v1', null)).toBe('1')
    expect(bridge.writeLocal('pideck.other.v1', '1')).toBe(false)
    expect(bridge.readLocal('pideck.other.v1', 'fb')).toBe('fb')

    mkdirSync(join(localRoot, 'workbench'), { recursive: true })
    writeFileSync(join(localRoot, 'workbench', 'a.json'), '12345')
    writeFileSync(join(localRoot, 'config.json'), '{}')
    const usage = await bridge.storageUsageAsync()
    expect(usage.ok).toBe(true)
    expect(usage.root).toBe(localRoot)
    expect(usage.items.map(i => i.key)).toEqual(expect.arrayContaining(['workbench', 'images', 'audit', 'quick.json', 'config.json', 'state.json']))
    expect(usage.items.find(i => i.key === 'workbench')).toMatchObject({ bytes: 5, files: 1 })
  })
})

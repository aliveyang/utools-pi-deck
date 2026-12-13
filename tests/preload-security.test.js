import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { createRequire } from 'node:module'
import vm from 'node:vm'

const require = createRequire(import.meta.url)

function loadPreload({ localRoot, tempRoot, dialogQueue }) {
  const preloadPath = resolve('public/preload.js')
  const code = readFileSync(preloadPath, 'utf8')
  const win = {
    addEventListener: () => {},
    dispatchEvent: () => {},
    utools: {
      onPluginEnter: () => {},
      getPluginLocalDataPath: () => localRoot,
      getPluginTempPath: () => tempRoot,
      showOpenDialog: () => dialogQueue.shift(),
      dbStorage: { getItem: () => null },
    },
  }
  const sandbox = {
    window: win,
    navigator: { userActivation: { isActive: false } },
    CustomEvent: class CustomEvent { constructor(t, o) { this.type = t; this.detail = o && o.detail } },
    performance: { now: () => 0 },
    process,
    console,
    setTimeout,
    clearTimeout,
    setImmediate,
    require: id => {
      if (id.startsWith('./shared/') || id.startsWith('../shared/')) {
        return require(resolve('shared', id.replace(/^\.\.?\/shared\//, '')))
      }
      return require(id)
    },
  }
  vm.runInNewContext(code, sandbox, { filename: preloadPath })
  return win.piBridge
}

describe('preload 工作区写操作安全边界', () => {
  let root
  let localRoot
  let tempRoot
  let allowed
  let denied

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'pideck-sec-'))
    localRoot = join(root, 'local')
    tempRoot = join(root, 'temp')
    allowed = join(root, 'allowed')
    denied = join(root, 'denied')
    for (const d of [localRoot, tempRoot, allowed, denied]) mkdirSync(d, { recursive: true })
    writeFileSync(join(allowed, 'a.txt'), 'a\n')
    writeFileSync(join(denied, 'secret.txt'), 'secret\n')
  })

  afterEach(() => {
    try { rmSync(root, { recursive: true, force: true }) } catch (_) {}
  })

  async function approvedBridge() {
    const bridge = loadPreload({ localRoot, tempRoot, dialogQueue: [[allowed]] })
    expect(bridge.pickFolder()).toBeTruthy()
    expect(bridge.isWorkspaceApproved(allowed)).toBe(true)
    return bridge
  }

  it('未授权 cwd 的写入/新建/移动/删除/导入全部拒绝', async () => {
    const bridge = await approvedBridge()
    expect((await bridge.writeWorkspaceFile(denied, 'x.txt', { text: 'x', baseSha256: '' })).ok).toBe(false)
    expect((await bridge.createWorkspaceEntry(denied, 'd', { kind: 'dir' })).ok).toBe(false)
    expect((await bridge.moveWorkspaceEntry(denied, 'secret.txt', 'b.txt')).ok).toBe(false)
    expect((await bridge.deleteWorkspaceEntry(denied, 'secret.txt', {})).ok).toBe(false)
    expect((await bridge.importWorkspaceFiles(denied, '', [join(allowed, 'a.txt')], {})).ok).toBe(false)
  })

  it('已授权工作区内仍拦截穿越、绝对路径与 .git', async () => {
    const bridge = await approvedBridge()
    expect((await bridge.readWorkspaceFile(allowed, '../denied/secret.txt')).ok).toBe(false)
    expect((await bridge.writeWorkspaceFile(allowed, '../denied/x.txt', { text: 'x' })).ok).toBe(false)
    expect((await bridge.writeWorkspaceFile(allowed, join(allowed, 'a.txt'), { text: 'x' })).ok).toBe(false)
    expect((await bridge.createWorkspaceEntry(allowed, '.git/config', { kind: 'file' })).ok).toBe(false)
    expect((await bridge.deleteWorkspaceEntry(allowed, '', {})).ok).toBe(false)
  })

  it('Worktree 授权校验：未授权父目录与未授权移除目标全部拒绝', async () => {
    const bridge = await approvedBridge()
    expect((await bridge.gitWorktreeAdd(allowed, denied, 'feat', {})).ok).toBe(false)
    expect((await bridge.gitWorktreeRemove(allowed, denied, {})).ok).toBe(false)
  })
})

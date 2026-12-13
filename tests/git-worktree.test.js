import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { createGitTools, parsePorcelainWorktrees, validBranch } from '../shared/git-tools.cjs'

let base
let repo
let parent
let audits
let git
const hasGit = (() => {
  try { execFileSync('git', ['--version'], { stdio: 'ignore' }); return true } catch (_) { return false }
})()

function run(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
}

beforeEach(() => {
  if (!hasGit) return
  base = fs.mkdtempSync(path.join(os.tmpdir(), 'pideck-wt-'))
  repo = path.join(base, 'repo')
  parent = path.join(base, 'worktrees')
  fs.mkdirSync(repo, { recursive: true })
  fs.mkdirSync(parent, { recursive: true })
  run(repo, ['init', '-b', 'main'])
  run(repo, ['config', 'user.email', 'test@example.com'])
  run(repo, ['config', 'user.name', 'Test'])
  fs.writeFileSync(path.join(repo, 'a.txt'), 'a\n')
  run(repo, ['add', '.'])
  run(repo, ['commit', '-m', 'init'])
  audits = []
  git = createGitTools({ auditRecord: e => audits.push(e) })
})
afterEach(() => {
  if (!base) return
  try { fs.rmSync(base, { recursive: true, force: true }) } catch (_) {}
})

describe('porcelain 与分支名校验', () => {
  it('解析 worktree list --porcelain', () => {
    const list = parsePorcelainWorktrees([
      'worktree C:/repo',
      'HEAD abc123',
      'branch refs/heads/main',
      '',
      'worktree C:/repo-feat',
      'HEAD def456',
      'branch refs/heads/feat/x',
      '',
    ].join('\n'))
    expect(list).toHaveLength(2)
    expect(list[0]).toMatchObject({ path: 'C:/repo', branch: 'main', head: 'abc123' })
    expect(list[1].branch).toBe('feat/x')
  })

  it('拒绝可疑分支名', () => {
    expect(validBranch('feat/x-1')).toBe('feat/x-1')
    for (const b of ['-x', 'a..b', 'a@{b', 'a//b', 'a/', 'a.lock', '']) expect(validBranch(b)).toBe('')
  })
})

describe.runIf(hasGit)('Worktree 管理', () => {
  it('列出现有 Worktree，并按分支新建', async () => {
    const before = await git.worktreeListAsync(repo)
    expect(before.ok).toBe(true)
    expect(before.worktrees).toHaveLength(1)
    expect(before.worktrees[0].branch).toBe('main')

    const add = await git.worktreeAddAsync(repo, parent, 'feat/x', { createBranch: true })
    expect(add.ok).toBe(true)
    expect(fs.existsSync(add.path)).toBe(true)
    expect(add.branch).toBe('feat/x')
    expect(audits.some(a => a.type === 'worktree' && a.action === 'add')).toBe(true)

    const after = await git.worktreeListAsync(repo)
    expect(after.worktrees).toHaveLength(2)
    expect(after.worktrees.some(w => w.branch === 'feat/x')).toBe(true)
  })

  it('分支已被占用时返回 branch_in_use', async () => {
    const add = await git.worktreeAddAsync(repo, parent, 'feat/y', { createBranch: true })
    expect(add.ok).toBe(true)
    const parent2 = path.join(base, 'wt2')
    fs.mkdirSync(parent2)
    const again = await git.worktreeAddAsync(repo, parent2, 'feat/y', { createBranch: false })
    expect(again.ok).toBe(false)
    expect(again.code).toBe('branch_in_use')
  })

  it('脏 Worktree 未强制时拒绝，force 后移除', async () => {
    const add = await git.worktreeAddAsync(repo, parent, 'feat/dirty', { createBranch: true })
    expect(add.ok).toBe(true)
    fs.writeFileSync(path.join(add.path, 'dirty.txt'), 'x\n')
    const no = await git.worktreeRemoveAsync(repo, add.path, {})
    expect(no.ok).toBe(false)
    expect(no.dirty).toBe(true)
    expect(fs.existsSync(add.path)).toBe(true)
    const yes = await git.worktreeRemoveAsync(repo, add.path, { force: true })
    expect(yes.ok).toBe(true)
    expect(fs.existsSync(add.path)).toBe(false)
    expect(audits.some(a => a.type === 'worktree' && a.action === 'remove' && a.force)).toBe(true)
  })

  it('拒绝移除主工作区与非 Git 目录', async () => {
    const no = await git.worktreeRemoveAsync(repo, repo, {})
    expect(no.ok).toBe(false)
    const plain = path.join(base, 'plain')
    fs.mkdirSync(plain)
    const ng = await git.worktreeListAsync(plain)
    expect(ng).toMatchObject({ ok: false, notGit: true })
  })
})

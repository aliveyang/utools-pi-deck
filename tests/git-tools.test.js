import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { createGitTools } from '../shared/git-tools.cjs'

let dir
let git
let tools

function run(args) {
  execFileSync('git', args, { cwd: dir, encoding: 'utf8', windowsHide: true })
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pideck-git-'))
  tools = createGitTools()
  run(['init'])
  run(['config', 'user.email', 'test@example.com'])
  run(['config', 'user.name', 'PiDeck Test'])
  fs.writeFileSync(path.join(dir, 'a.txt'), 'line1\nline2\n')
  run(['add', 'a.txt'])
  run(['commit', '-m', 'init'])
})
afterEach(() => {
  try { fs.rmSync(dir, { recursive: true, force: true }) } catch (_) {}
})

describe('git-tools', () => {
  it('非 Git 目录返回 notGit 且不提供回滚', () => {
    const plain = fs.mkdtempSync(path.join(os.tmpdir(), 'pideck-plain-'))
    try {
      expect(tools.isRepo(plain)).toBe(false)
      expect(tools.snapshot(plain).notGit).toBe(true)
      expect(tools.summary(plain, null).notGit).toBe(true)
    } finally {
      try { fs.rmSync(plain, { recursive: true, force: true }) } catch (_) {}
    }
  })

  it('快照后修改文件：summary 给出增删行与 patch，回滚恢复原文', () => {
    const snap = tools.snapshot(dir)
    expect(snap.ok).toBe(true)
    expect(snap.head).toMatch(/^[0-9a-f]{7,40}$/)
    fs.writeFileSync(path.join(dir, 'a.txt'), 'line1 changed\nline2\nline3\n')
    const sum = tools.summary(dir, snap)
    expect(sum.ok).toBe(true)
    const f = sum.files.find(x => x.path === 'a.txt')
    expect(f).toBeTruthy()
    expect(f.additions).toBe(2)
    expect(f.deletions).toBe(1)
    expect(f.patch).toContain('-line1')
    expect(f.patch).toContain('+line1 changed')

    const trash = path.join(dir, '.trash')
    const r = tools.rollbackFile(dir, snap, 'a.txt', trash)
    expect(r.ok).toBe(true)
    // Windows 下 git checkout 可能按 autocrlf 转成 CRLF，比较前统一换行
    expect(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8').replace(/\r\n/g, '\n')).toBe('line1\nline2\n')
  })

  it('本轮新建文件回滚时移入回收目录而不是硬删', () => {
    const snap = tools.snapshot(dir)
    fs.writeFileSync(path.join(dir, 'new.txt'), 'new content')
    const sum = tools.summary(dir, snap)
    expect(sum.files.some(f => f.path === 'new.txt' && f.untracked)).toBe(true)
    const trash = path.join(dir, '.trash')
    const r = tools.rollbackFile(dir, snap, 'new.txt', trash)
    expect(r.ok).toBe(true)
    expect(r.action).toBe('trashed')
    expect(fs.existsSync(path.join(dir, 'new.txt'))).toBe(false)
    expect(fs.readFileSync(r.trashPath, 'utf8')).toBe('new content')
  })

  it('拒绝工作区之外的路径', () => {
    const snap = tools.snapshot(dir)
    expect(tools.rollbackFile(dir, snap, '../outside.txt', path.join(dir, '.trash')).ok).toBe(false)
    expect(tools.rollbackFile(dir, snap, '/etc/passwd', path.join(dir, '.trash')).ok).toBe(false)
  })
})

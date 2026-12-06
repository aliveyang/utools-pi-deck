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
  it('非 Git 目录返回 notGit 且不提供回滚', async () => {
    const plain = fs.mkdtempSync(path.join(os.tmpdir(), 'pideck-plain-'))
    try {
      expect(tools.isRepo(plain)).toBe(false)
      expect(tools.snapshot(plain).notGit).toBe(true)
      expect((await tools.summaryAsync(plain, null)).notGit).toBe(true)
    } finally {
      try { fs.rmSync(plain, { recursive: true, force: true }) } catch (_) {}
    }
  })

  it('快照后修改文件：summaryAsync 给出增删行与 patch', async () => {
    const snap = tools.snapshot(dir)
    expect(snap.ok).toBe(true)
    expect(snap.head).toMatch(/^[0-9a-f]{7,64}$/)
    fs.writeFileSync(path.join(dir, 'a.txt'), 'line1 changed\nline2\nline3\n')
    const sum = await tools.summaryAsync(dir, snap)
    expect(sum.ok).toBe(true)
    const f = sum.files.find(x => x.path === 'a.txt')
    expect(f).toBeTruthy()
    expect(f.additions).toBe(2)
    expect(f.deletions).toBe(1)
    expect(f.patch).toContain('-line1')
    expect(f.patch).toContain('+line1 changed')
  })

  it('只统计快照之后的变化，快照前已有的脏文件与未跟踪文件不重复计入', async () => {
    fs.writeFileSync(path.join(dir, 'pre.txt'), 'pre1\n')
    run(['add', 'pre.txt'])
    run(['commit', '-m', 'pre'])
    // 快照前就存在的脏文件与未跟踪文件
    fs.writeFileSync(path.join(dir, 'pre.txt'), 'pre1\npre-dirty\n')
    fs.writeFileSync(path.join(dir, 'old-u.txt'), 'old\n')
    const snap = tools.snapshot(dir)
    // 本轮：修改已跟踪文件、新建文件、继续修改快照前的未跟踪文件
    fs.writeFileSync(path.join(dir, 'a.txt'), 'line1 changed\nline2\n')
    fs.writeFileSync(path.join(dir, 'new.txt'), 'new line\n')
    fs.writeFileSync(path.join(dir, 'old-u.txt'), 'old\nchanged\n')

    const sum = await tools.summaryAsync(dir, snap)
    const paths = sum.files.map(f => f.path)
    expect(paths).not.toContain('pre.txt')
    expect(paths).toContain('a.txt')
    expect(paths).toContain('new.txt')
    expect(paths).toContain('old-u.txt')
    const byPath = Object.fromEntries(sum.files.map(f => [f.path, f]))
    expect(byPath['a.txt'].patch).toContain('+line1 changed')
    expect(byPath['new.txt'].patch).toContain('+new line')
    expect(byPath['old-u.txt'].patch).toContain('+changed')
    expect(sum.files.every(f => f.patch || f.binary)).toBe(true)
  })

  it('无首个提交的仓库：快照后新建并暂存的文件也计入本轮并带 patch', async () => {
    const fresh = fs.mkdtempSync(path.join(os.tmpdir(), 'pideck-git-fresh-'))
    const gitFresh = args => execFileSync('git', args, { cwd: fresh, encoding: 'utf8', windowsHide: true })
    try {
      gitFresh(['init'])
      gitFresh(['config', 'user.email', 'test@example.com'])
      gitFresh(['config', 'user.name', 'PiDeck Test'])
      fs.writeFileSync(path.join(fresh, 'old.txt'), 'old\n')
      const snap = tools.snapshot(fresh)
      expect(snap.ok).toBe(true)
      expect(snap.head).toBe('')
      expect(snap.stash).toBe('')

      fs.writeFileSync(path.join(fresh, 'new.txt'), 'new line\n')
      gitFresh(['add', 'new.txt'])
      const sum = await tools.summaryAsync(fresh, snap)
      const f = sum.files.find(x => x.path === 'new.txt')
      expect(f).toBeTruthy()
      expect(f.patch).toContain('+new line')
      expect(sum.files.some(x => x.path === 'old.txt')).toBe(false)
    } finally {
      try { fs.rmSync(fresh, { recursive: true, force: true }) } catch (_) {}
    }
  })

  it('超过 256KB 的新增文件仍列入本轮变更并标记 tooLarge', async () => {
    const snap = tools.snapshot(dir)
    fs.writeFileSync(path.join(dir, 'big.log'), 'x'.repeat(300 * 1024))
    const sum = await tools.summaryAsync(dir, snap)
    expect(sum.ok).toBe(true)
    const big = sum.files.find(f => f.path === 'big.log')
    expect(big).toMatchObject({ untracked: true, tooLarge: true })
    expect(big.patch).toBe('')
  })

  it('大未跟踪文件在快照中用 size+mtime 指纹代替内容哈希', () => {
    fs.writeFileSync(path.join(dir, 'large.bin'), 'x'.repeat(1024 * 1024 + 1))
    const snap = tools.snapshot(dir)
    expect(snap.ok).toBe(true)
    expect(snap.untracked['large.bin']).toMatch(/^s:\d+:\d+$/)
  })

  it('中文 / 含空格文件名在快照与 summaryAsync 之间能被正确识别', async () => {
    const name = '中文 名称.txt'
    fs.writeFileSync(path.join(dir, name), 'x\n')
    const snap = tools.snapshot(dir)
    // 快照后未改动：不应算入本轮新增
    expect((await tools.summaryAsync(dir, snap)).files.map(f => f.path)).not.toContain(name)
    fs.writeFileSync(path.join(dir, name), 'x\ny\n')
    // 改动后应出现，且路径保持原始中文名
    expect((await tools.summaryAsync(dir, snap)).files.map(f => f.path)).toContain(name)
  })
})

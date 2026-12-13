import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createWorkspaceFs, normalizeRel, isForbiddenSegment } from '../shared/workspace-fs.cjs'

let root
let outside
let audits
let wfs

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'pideck-wfs-'))
  outside = fs.mkdtempSync(path.join(os.tmpdir(), 'pideck-out-'))
  audits = []
  wfs = createWorkspaceFs({ auditRecord: e => audits.push(e) })
})
afterEach(() => {
  try { fs.rmSync(root, { recursive: true, force: true }) } catch (_) {}
  try { fs.rmSync(outside, { recursive: true, force: true }) } catch (_) {}
})

function put(rel, content) {
  const p = path.join(root, rel)
  fs.mkdirSync(path.dirname(p), { recursive: true })
  fs.writeFileSync(p, content)
  return p
}

describe('路径归一与保留名拦截', () => {
  it('拒绝绝对路径、盘符、UNC 与 ..', () => {
    expect(normalizeRel('C:\\Windows\\a.txt').error).toBeTruthy()
    expect(normalizeRel('/etc/passwd').error).toBeTruthy()
    expect(normalizeRel('//server/share').error).toBeTruthy()
    expect(normalizeRel('a/../../b').error).toBeTruthy()
    expect(normalizeRel('a/b.txt').rel).toBe('a/b.txt')
  })

  it('拦截 .git 各种形态与 NTFS 数据流', () => {
    for (const s of ['.git', '.GIT', 'GIT~1', '.git.', '.git ', 'file.txt:stream']) {
      expect(isForbiddenSegment(s)).toBe(true)
    }
    expect(normalizeRel('a/.git/config').error).toBeTruthy()
    expect(isForbiddenSegment('gitignore')).toBe(false)
    expect(isForbiddenSegment('.gitignore')).toBe(false)
  })
})

describe('读取与编辑', () => {
  it('返回 sha256、BOM/CRLF 信息与可编辑标记', () => {
    const buf = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('a\r\nb\r\n')])
    put('a.txt', buf)
    const r = wfs.readWorkspaceFile(root, 'a.txt')
    expect(r.ok).toBe(true)
    expect(r.text).toBe('a\nb\n')
    expect(r.bom).toBe(true)
    expect(r.eol).toBe('\r\n')
    expect(r.sha256).toMatch(/^[0-9a-f]{64}$/)
    expect(r.editable).toBe(true)
  })

  it('拒绝二进制与工作区外访问', () => {
    put('bin.dat', Buffer.from([0, 1, 2]))
    expect(wfs.readWorkspaceFile(root, 'bin.dat').binary).toBe(true)
    expect(wfs.readWorkspaceFile(root, '../x.txt').ok).toBe(false)
    expect(wfs.readWorkspaceFile(root, path.join(outside, 'x.txt')).ok).toBe(false)
  })

  it('图片预览拒绝 svg 与超限', () => {
    put('a.png', Buffer.from([0x89, 0x50, 0x4e, 0x47]))
    expect(wfs.readWorkspaceImage(root, 'a.png').ok).toBe(true)
    put('a.svg', '<svg/>')
    expect(wfs.readWorkspaceImage(root, 'a.svg').ok).toBe(false)
  })

  it('文本读取上限：>512KB 截断只读，>2MB 直接拒绝', () => {
    fs.writeFileSync(path.join(root, 'big.txt'), 'a'.repeat(1024 * 1024))
    const big = wfs.readWorkspaceFile(root, 'big.txt')
    expect(big.ok).toBe(true)
    expect(big.truncated).toBe(true)
    expect(big.editable).toBe(false)
    expect(big.text.length).toBe(512 * 1024)
    expect(big.sha256).toBe('')
    fs.writeFileSync(path.join(root, 'huge.txt'), 'b'.repeat(3 * 1024 * 1024))
    const huge = wfs.readWorkspaceFile(root, 'huge.txt')
    expect(huge.ok).toBe(false)
    expect(huge.error).toContain('2MB')
  })
})

describe('写入：sha256 乐观锁、BOM/CRLF 保留、原子替换', () => {
  it('baseSha256 缺失或过期时拒绝覆盖', () => {
    put('a.txt', 'old')
    expect(wfs.writeWorkspaceFile(root, 'a.txt', { text: 'new', baseSha256: 'deadbeef' }).conflict).toBe(true)
    expect(wfs.writeWorkspaceFile(root, 'a.txt', { text: 'new' }).conflict).toBe(true)
    expect(fs.readFileSync(path.join(root, 'a.txt'), 'utf8')).toBe('old')
  })

  it('保留原文件 BOM 与 CRLF，写入后无临时文件残留', () => {
    const buf = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('a\r\nb\r\n')])
    put('a.txt', buf)
    const before = wfs.readWorkspaceFile(root, 'a.txt')
    const r = wfs.writeWorkspaceFile(root, 'a.txt', { text: 'x\ny\n', baseSha256: before.sha256 })
    expect(r.ok).toBe(true)
    const after = fs.readFileSync(path.join(root, 'a.txt'))
    expect(after[0]).toBe(0xef)
    expect(after.slice(3).toString('utf8')).toBe('x\r\ny\r\n')
    const leftovers = fs.readdirSync(root).filter(n => n.includes('.tmp'))
    expect(leftovers).toEqual([])
    expect(audits.some(a => a.action === 'write' && a.path === 'a.txt')).toBe(true)
  })

  it('新建文件与重名不覆盖', () => {
    expect(wfs.writeWorkspaceFile(root, 'new.txt', { text: 'hello' }).ok).toBe(true)
    expect(fs.readFileSync(path.join(root, 'new.txt'), 'utf8')).toBe('hello')
    expect(wfs.createWorkspaceEntry(root, 'new.txt', { type: 'file' }).exists).toBe(true)
    expect(wfs.createWorkspaceEntry(root, 'dir', { type: 'dir' }).ok).toBe(true)
    expect(fs.statSync(path.join(root, 'dir')).isDirectory()).toBe(true)
    // 写入不自动补父目录
    expect(wfs.writeWorkspaceFile(root, 'missing/a.txt', { text: 'x' }).ok).toBe(false)
  })

  it('拒绝覆盖根目录', () => {
    expect(wfs.writeWorkspaceFile(root, '', { text: 'x' }).ok).toBe(false)
  })
})

describe('移动/删除边界', () => {
  it('移动文件并拒绝覆盖已存在目标', () => {
    put('a.txt', 'a')
    put('b.txt', 'b')
    expect(wfs.moveWorkspaceEntry(root, 'a.txt', 'c.txt').ok).toBe(true)
    expect(fs.existsSync(path.join(root, 'c.txt'))).toBe(true)
    expect(wfs.moveWorkspaceEntry(root, 'c.txt', 'b.txt').exists).toBe(true)
    expect(wfs.moveWorkspaceEntry(root, 'c.txt', '').ok).toBe(false)
  })

  it('删除根目录被拒绝；无回收站时必须显式永久删除', async () => {
    put('a.txt', 'a')
    expect((await wfs.deleteWorkspaceEntry(root, '')).ok).toBe(false)
    const r1 = await wfs.deleteWorkspaceEntry(root, 'a.txt')
    expect(r1.ok).toBe(false)
    expect(r1.needsPermanentConfirm).toBe(true)
    expect(fs.existsSync(path.join(root, 'a.txt'))).toBe(true)
    const r2 = await wfs.deleteWorkspaceEntry(root, 'a.txt', { permanent: true })
    expect(r2.ok).toBe(true)
    expect(fs.existsSync(path.join(root, 'a.txt'))).toBe(false)
  })

  it('有回收站能力时优先移入回收站', async () => {
    const local = createWorkspaceFs({ auditRecord: e => audits.push(e), trashItem: async p => {
      fs.renameSync(p, path.join(outside, path.basename(p)))
    } })
    put('a.txt', 'a')
    const r = await local.deleteWorkspaceEntry(root, 'a.txt')
    expect(r).toMatchObject({ ok: true, trashed: true })
    expect(fs.existsSync(path.join(root, 'a.txt'))).toBe(false)
    expect(fs.existsSync(path.join(outside, 'a.txt'))).toBe(true)
  })
})

describe('符号链接逃逸', () => {
  it('拒绝经由目录软链访问工作区外内容', () => {
    fs.writeFileSync(path.join(outside, 'secret.txt'), 'secret')
    let linked = false
    try {
      fs.symlinkSync(outside, path.join(root, 'link'), 'junction')
      linked = true
    } catch (_) {}
    if (!linked) return
    expect(wfs.readWorkspaceFile(root, 'link/secret.txt').ok).toBe(false)
    expect(wfs.writeWorkspaceFile(root, 'link/secret.txt', { text: 'x' }).ok).toBe(false)
    // 删除只操作链接本体
    const r = wfs.deleteWorkspaceEntry(root, 'link', { permanent: true })
    return Promise.resolve(r).then(res => {
      expect(res.ok).toBe(true)
      expect(fs.existsSync(path.join(outside, 'secret.txt'))).toBe(true)
    })
  })

  it('.git 大写入被拦截', () => {
    fs.mkdirSync(path.join(root, '.git'))
    expect(wfs.writeWorkspaceFile(root, '.git/config', { text: 'x' }).ok).toBe(false)
    expect(wfs.readWorkspaceFile(root, '.GIT/config').ok).toBe(false)
  })
})

describe('导入与目录树', () => {
  it('导入冲突 ask/skip/replace', async () => {
    fs.writeFileSync(path.join(outside, 'a.txt'), 'new')
    fs.mkdirSync(path.join(root, 'imports'))
    fs.writeFileSync(path.join(root, 'imports', 'a.txt'), 'old')
    const ask = await wfs.importWorkspaceFiles(root, 'imports', [path.join(outside, 'a.txt')])
    expect(ask.needDecision).toBe(true)
    expect(ask.conflicts).toEqual(['imports/a.txt'])
    // 目标目录内不存在同名时直接导入
    fs.writeFileSync(path.join(outside, 'b.txt'), 'b')
    const ok = await wfs.importWorkspaceFiles(root, 'imports', [path.join(outside, 'b.txt')])
    expect(ok.imported).toEqual(['imports/b.txt'])
    // 冲突：skip 与 replace
    const skip = await wfs.importWorkspaceFiles(root, 'imports', [path.join(outside, 'b.txt')], { strategy: 'skip' })
    expect(skip.skipped).toEqual(['imports/b.txt'])
    const rep = await wfs.importWorkspaceFiles(root, 'imports', [path.join(outside, 'b.txt')], { strategy: 'replace' })
    expect(rep.imported).toEqual(['imports/b.txt'])
    expect(fs.readFileSync(path.join(root, 'imports', 'b.txt'), 'utf8')).toBe('b')
    expect(audits.some(a => a.action === 'import')).toBe(true)
  })

  it('目录树忽略 .git/node_modules 与软链', () => {
    put('src/a.js', 'a')
    put('README.md', 'r')
    fs.mkdirSync(path.join(root, '.git'))
    fs.mkdirSync(path.join(root, 'node_modules'))
    let linked = false
    try { fs.symlinkSync(root, path.join(root, 'self'), 'junction'); linked = true } catch (_) {}
    const t = wfs.listWorkspaceTree(root)
    const paths = t.entries.map(e => e.path)
    expect(paths).toContain('src')
    expect(paths).toContain('src/a.js')
    expect(paths).toContain('README.md')
    expect(paths.some(p => p.startsWith('.git') || p.startsWith('node_modules'))).toBe(false)
    if (linked) expect(paths).not.toContain('self')
  })
})

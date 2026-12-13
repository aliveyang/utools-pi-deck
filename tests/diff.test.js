import { describe, it, expect } from 'vitest'
import { parseUnifiedPatch, toUnifiedRows, toSplitRows, diffSummary } from '../src/diff.js'

const MULTI_HUNK = [
  'diff --git a/src/a.js b/src/a.js',
  'index 1111111..2222222 100644',
  '--- a/src/a.js',
  '+++ b/src/a.js',
  '@@ -1,4 +1,5 @@',
  ' const a = 1',
  '-const b = 2',
  '+const b = 3',
  '+const c = 4',
  ' const d = 5',
  ' const e = 6',
  '@@ -20,3 +21,2 @@',
  ' const f = 7',
  '-const g = 8',
  ' const h = 9',
].join('\n')

describe('parseUnifiedPatch', () => {
  it('解析多 hunk 行号、统计与 hunk 间 gap', () => {
    const p = parseUnifiedPatch(MULTI_HUNK)
    expect(p.hunks).toHaveLength(2)
    expect(p.hunks[0].oldStart).toBe(1)
    expect(p.hunks[0].newStart).toBe(1)
    expect(p.hunks[1].oldStart).toBe(20)
    // 第一个 hunk 覆盖 old 1..4，第二个从 20 开始 → 跳过 15 行
    expect(p.hunks[1].gapBefore).toBe(15)
    expect(p.additions).toBe(2)
    expect(p.deletions).toBe(2)
    expect(p.totalLines).toBe(9)
    expect(p.binary).toBe(false)
  })

  it('兼容未跟踪文件的纯 + diff', () => {
    const p = parseUnifiedPatch('+line one\n+line two\n+line three')
    expect(p.hunks).toHaveLength(1)
    expect(p.hunks[0].newStart).toBe(1)
    expect(p.hunks[0].rows.map(r => r.type)).toEqual(['add', 'add', 'add'])
    expect(p.hunks[0].rows.map(r => r.newLine)).toEqual([1, 2, 3])
    expect(p.additions).toBe(3)
    expect(p.deletions).toBe(0)
  })

  it('识别二进制与两种截断提示', () => {
    expect(parseUnifiedPatch('Binary files a/x.png and b/x.png differ').binary).toBe(true)
    const p = parseUnifiedPatch('@@ -1,1 +1,1 @@\n-a\n+b\n…（diff 已截断）')
    expect(p.truncated).toBe(true)
    expect(p.note).toContain('截断')
    expect(p.additions).toBe(1)
    const long = parseUnifiedPatch('@@ -1,1 +1,1 @@\n-a\n+b\n…（文件较长，diff 已截断）')
    expect(long.truncated).toBe(true)
    expect(long.note).toContain('文件较长')
  })

  it('未跟踪内容行以 ++/-- 开头不会被误当文件头', () => {
    const p = parseUnifiedPatch('+++ 这是正文\n+第一行\n+-- 这也是正文')
    expect(p.hunks).toHaveLength(1)
    expect(p.hunks[0].rows.map(r => r.text)).toEqual(['++ 这是正文', '第一行', '-- 这也是正文'])
  })

  it('忽略 \\ No newline 标记与文件头', () => {
    const p = parseUnifiedPatch('--- a/x\n+++ b/x\n@@ -1 +1 @@\n-old\n\\ No newline at end of file\n+new\n\\ No newline at end of file')
    expect(p.hunks).toHaveLength(1)
    expect(p.hunks[0].rows.map(r => r.type)).toEqual(['del', 'add'])
  })
})

describe('toUnifiedRows', () => {
  it('连续 del/add 两两交错，只保留单列行号', () => {
    const p = parseUnifiedPatch(MULTI_HUNK)
    const rows = toUnifiedRows(p.hunks)
    expect(rows[0]).toMatchObject({ type: 'ctx', lineNo: 1 })
    expect(rows[1]).toMatchObject({ type: 'del', lineNo: 2, text: 'const b = 2' })
    expect(rows[2]).toMatchObject({ type: 'add', lineNo: 2, text: 'const b = 3' })
    expect(rows[3]).toMatchObject({ type: 'add', lineNo: 3, text: 'const c = 4' })
    const gap = rows.find(r => r.type === 'gap')
    expect(gap).toMatchObject({ skipped: 15 })
  })

  it('删除多于新增时按最长一侧继续输出', () => {
    const p = parseUnifiedPatch('@@ -1,3 +1,1 @@\n-a\n-b\n-c\n+x')
    const rows = toUnifiedRows(p.hunks)
    expect(rows.map(r => r.type)).toEqual(['del', 'add', 'del', 'del'])
    expect(rows.map(r => r.lineNo)).toEqual([1, 1, 2, 3])
  })
})

describe('toSplitRows', () => {
  it('上下文两侧同号，del/add 双列对齐，空位补 null', () => {
    const p = parseUnifiedPatch(MULTI_HUNK)
    const rows = toSplitRows(p.hunks)
    expect(rows[0]).toMatchObject({
      type: 'split',
      left: { type: 'ctx', line: 1 },
      right: { type: 'ctx', line: 1 },
    })
    expect(rows[1].left).toMatchObject({ type: 'del', line: 2, text: 'const b = 2' })
    expect(rows[1].right).toMatchObject({ type: 'add', line: 2, text: 'const b = 3' })
    expect(rows[2].left).toBeNull()
    expect(rows[2].right).toMatchObject({ type: 'add', line: 3 })
    expect(rows.find(r => r.type === 'gap')).toMatchObject({ skipped: 15 })
  })

  it('仅删除时右侧为空', () => {
    const p = parseUnifiedPatch('@@ -1,1 +1,0 @@\n-gone')
    const rows = toSplitRows(p.hunks)
    expect(rows).toHaveLength(1)
    expect(rows[0].left).toMatchObject({ type: 'del', line: 1 })
    expect(rows[0].right).toBeNull()
  })
})

describe('diffSummary', () => {
  it('汇总新增/删除/行数/hunk 数', () => {
    expect(diffSummary(MULTI_HUNK)).toMatchObject({
      additions: 2,
      deletions: 2,
      hunks: 2,
      binary: false,
    })
  })
})

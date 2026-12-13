// Unified diff 解析与自适应行模型（纯函数，零依赖）
// 兼容 git-tools.cjs 的 tracked diff（含 diff --git / @@ hunk）与未跟踪文件的纯 '+' 内容

const HUNK_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/
const TRUNC_MARK_RE = /…（(?:文件较长，)?diff 已截断）|\.\.\.\s*\((?:truncated|diff truncated)\)/i
const FILE_HEADER_RE = /^(?:diff --git |index |new file mode |deleted file mode |similarity index |rename from |rename to |--- |\+\+\+ )/

function toInt(v, fallback) {
  const n = Number(v)
  return Number.isFinite(n) ? n : fallback
}

function pushRow(hunk, type, text, oldLine, newLine) {
  hunk.rows.push({ type, text, oldLine, newLine })
  if (type === 'add') hunk.additions++
  else if (type === 'del') hunk.deletions++
}

// 解析单个文件 patch，返回 hunks 与统计；二进制/空内容返回空 hunks
export function parseUnifiedPatch(patch) {
  const text = String(patch == null ? '' : patch)
  const out = {
    hunks: [],
    additions: 0,
    deletions: 0,
    totalLines: 0,
    truncated: false,
    binary: false,
    note: '',
  }
  if (!text) return out
  if (/^Binary files .* differ$/m.test(text) || /^GIT binary patch/m.test(text)) {
    out.binary = true
    return out
  }

  const lines = text.replace(/\r\n/g, '\n').split('\n')
  let hunk = null
  let untracked = null
  let oldNo = 0
  let newNo = 0
  let sawHunk = false
  let sawFileHeader = false

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (TRUNC_MARK_RE.test(line)) {
      out.truncated = true
      out.note = line.trim()
      continue
    }
    // 当前 hunk 的旧/新行都已读完时，后续行才可能是下一个文件头
    if (hunk && hunk.oldSeen >= hunk.oldLines && hunk.newSeen >= hunk.newLines) hunk = null
    const hm = HUNK_RE.exec(line)
    if (hm) {
      sawHunk = true
      const oldStart = toInt(hm[1], 0)
      const oldLines = hm[2] == null ? 1 : toInt(hm[2], 0)
      const newStart = toInt(hm[3], 0)
      const newLines = hm[4] == null ? 1 : toInt(hm[4], 0)
      hunk = {
        header: line,
        suffix: (hm[5] || '').trim(),
        oldStart,
        oldLines,
        newStart,
        newLines,
        oldSeen: 0,
        newSeen: 0,
        rows: [],
        additions: 0,
        deletions: 0,
        gapBefore: 0,
      }
      oldNo = oldStart
      newNo = newStart
      out.hunks.push(hunk)
      continue
    }
    // 文件头（diff --git / index / --- a/x / +++ b/x 等）不属于任何 hunk
    // '+++ b/x' 只有在前置 '--- ' 文件头之后才按文件头处理，避免吞掉正文
    const plusHeader = /^\+\+\+ /.test(line)
    if (!hunk && FILE_HEADER_RE.test(line) &&
        (!plusHeader || (sawFileHeader && (!untracked || !untracked.rows.length)))) {
      sawFileHeader = true
      continue
    }

    // 未跟踪文件的纯 '+' diff：没有 @@ 头，按新文件从第 1 行开始
    if (!hunk && !sawHunk && line.startsWith('+')) {
      if (!untracked) {
        untracked = {
          header: '',
          suffix: '新增文件',
          oldStart: 0,
          oldLines: 0,
          newStart: 1,
          newLines: 0,
          oldSeen: 0,
          newSeen: 0,
          rows: [],
          additions: 0,
          deletions: 0,
          gapBefore: 0,
        }
        out.hunks.push(untracked)
      }
      pushRow(untracked, 'add', line.slice(1), 0, untracked.rows.length + 1)
      continue
    }
    if (!hunk) continue
    if (line === '\\ No newline at end of file') continue

    const sig = line.slice(0, 1)
    const body = line.slice(1)
    if (sig === '+') {
      pushRow(hunk, 'add', body, 0, newNo++)
      hunk.newSeen++
    } else if (sig === '-') {
      pushRow(hunk, 'del', body, oldNo++, 0)
      hunk.oldSeen++
    } else if (sig === ' ') {
      pushRow(hunk, 'ctx', body, oldNo++, newNo++)
      hunk.oldSeen++
      hunk.newSeen++
    } else if (line === '') {
      // 尾部空行（patch 以换行结束）不是上下文行
      continue
    }
  }

  // hunk 间跳过行数：下一 hunk 起点 - 上一 hunk 覆盖到的 old 行尾
  for (let i = 1; i < out.hunks.length; i++) {
    const prev = out.hunks[i - 1]
    const cur = out.hunks[i]
    const prevEnd = prev.oldStart + Math.max(0, prev.oldLines)
    const skipped = cur.oldStart - prevEnd
    cur.gapBefore = skipped > 0 ? skipped : 0
  }

  for (const h of out.hunks) {
    out.additions += h.additions
    out.deletions += h.deletions
    out.totalLines += h.rows.length
  }
  return out
}

function ctxLineNo(row) {
  return row.newLine || row.oldLine || 0
}

function splitDelAddRuns(rows) {
  // 把连续 del 与紧随其后的连续 add 归为一组，返回 [delRun, addRun, nextIndex]
  const delRun = []
  const addRun = []
  let i = 0
  while (i < rows.length && rows[i].type === 'del') delRun.push(rows[i++])
  while (i < rows.length && rows[i].type === 'add') addRun.push(rows[i++])
  return { delRun, addRun, next: i }
}

// 单列交错行：del/add 两两交错，仅保留一个行号槽（窄窗）
export function toUnifiedRows(hunks) {
  const out = []
  for (const h of (hunks || [])) {
    if (h.gapBefore > 0) out.push({ type: 'gap', skipped: h.gapBefore, lineNo: 0, text: '' })
    const rows = h.rows || []
    let i = 0
    while (i < rows.length) {
      const row = rows[i]
      if (row.type === 'del') {
        const { delRun, addRun, next } = splitDelAddRuns(rows.slice(i))
        const n = Math.max(delRun.length, addRun.length)
        for (let k = 0; k < n; k++) {
          if (delRun[k]) out.push({ type: 'del', lineNo: delRun[k].oldLine, text: delRun[k].text })
          if (addRun[k]) out.push({ type: 'add', lineNo: addRun[k].newLine, text: addRun[k].text })
        }
        i += next
      } else if (row.type === 'add') {
        out.push({ type: 'add', lineNo: row.newLine, text: row.text })
        i++
      } else {
        out.push({ type: 'ctx', lineNo: ctxLineNo(row), text: row.text })
        i++
      }
    }
  }
  return out
}

function cell(row, side) {
  if (!row) return null
  return {
    type: row.type,
    line: side === 'left' ? row.oldLine : row.newLine,
    text: row.text,
  }
}

// 双列对齐行：左侧旧文件、右侧新文件；del/add 成对对齐，其余留空占位
export function toSplitRows(hunks) {
  const out = []
  for (const h of (hunks || [])) {
    if (h.gapBefore > 0) out.push({ type: 'gap', skipped: h.gapBefore, left: null, right: null })
    const rows = h.rows || []
    let i = 0
    while (i < rows.length) {
      const row = rows[i]
      if (row.type === 'ctx') {
        out.push({
          type: 'split',
          left: { type: 'ctx', line: row.oldLine, text: row.text },
          right: { type: 'ctx', line: row.newLine, text: row.text },
        })
        i++
      } else {
        const { delRun, addRun, next } = splitDelAddRuns(rows.slice(i))
        const n = Math.max(delRun.length, addRun.length)
        for (let k = 0; k < n; k++) {
          out.push({
            type: 'split',
            left: cell(delRun[k], 'left'),
            right: cell(addRun[k], 'right'),
          })
        }
        i += next
      }
    }
  }
  return out
}

// 供 UI 快速统计使用
export function diffSummary(patch) {
  const p = parseUnifiedPatch(patch)
  return {
    additions: p.additions,
    deletions: p.deletions,
    totalLines: p.totalLines,
    hunks: p.hunks.length,
    binary: p.binary,
    truncated: p.truncated,
  }
}

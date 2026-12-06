// Git 快照与回滚：仅 Git 仓库提供回滚；非 Git 目录只返回只读 diff
// 安全：execFile 数组参数（无 shell）、路径必须落在工作区内、回滚失败时移入插件回收目录而非硬删
const fs = require('node:fs')
const path = require('node:path')
const childProcess = require('node:child_process')

const MAX_PATCH_BYTES = 60 * 1024
const MAX_TOTAL_BYTES = 240 * 1024
const MAX_UNTRACKED_BYTES = 256 * 1024
const MAX_SNAPSHOT_UNTRACKED = 1000
// 未跟踪文件哈希的读盘上限：超过阈值的文件改用 size+mtime 指纹，避免同步读盘卡住界面
const MAX_HASH_BYTES = 1024 * 1024
const MAX_HASH_TOTAL_BYTES = 64 * 1024 * 1024

function unquotePath(p) {
  const s = String(p || '')
  if (s.startsWith('"') && s.endsWith('"')) {
    try { return JSON.parse(s) } catch (_) { return s.slice(1, -1) }
  }
  return s
}

function resolveWithin(cwd, rel, options) {
  const opts = options || {}
  const raw = typeof rel === 'string' ? rel.trim() : ''
  if (!raw || /[\r\n\0]/.test(raw)) return null
  if (path.isAbsolute(raw)) return null
  const abs = path.resolve(cwd, raw)
  // 以 : 开头的显式 pathspec magic 一律拒绝；通配字符仅当工作区确有该字面文件时放行
  // （回滚场景传 allowMissing：git 侧统一用 :(literal) 执行，不存在时由 git 自身拒绝）
  if (raw.startsWith(':') || (!opts.allowMissing && /[*?\[]/.test(raw) && !fs.existsSync(abs))) return null
  let realCwd
  try { realCwd = fs.realpathSync(cwd) } catch (_) { return null }
  // 校验真实路径：目标存在时解析自身，不存在时解析父目录，防止中间目录符号链接把文件带出工作区
  let realTarget
  try {
    realTarget = fs.realpathSync(abs)
  } catch (_) {
    try { realTarget = path.join(fs.realpathSync(path.dirname(abs)), path.basename(abs)) } catch (_) { return null }
  }
  const norm = p => (process.platform === 'win32' ? p.toLowerCase() : p)
  const targetNorm = norm(realTarget), rootNorm = norm(realCwd)
  if (targetNorm !== rootNorm && !targetNorm.startsWith(rootNorm.endsWith(path.sep) ? rootNorm : rootNorm + path.sep)) return null
  return abs
}

function createGitTools(deps) {
  const exec = (deps && deps.execFileSync) || childProcess.execFileSync

  function run(cwd, args, extra) {
    try {
      const out = exec('git', args, {
        cwd,
        encoding: 'utf8',
        timeout: 15000,
        windowsHide: true,
        maxBuffer: 8 * 1024 * 1024,
        ...(extra || {}),
      })
      return { ok: true, out: String(out || '') }
    } catch (e) {
      return { ok: false, out: '', error: String((e && (e.stderr || e.message)) || e) }
    }
  }

  function isRepo(cwd) {
    const r = run(cwd, ['rev-parse', '--is-inside-work-tree'])
    return r.ok && r.out.trim() === 'true'
  }

  // 未跟踪文件不在 stash 快照中：记录快照时的内容哈希，用于区分「快照前就存在」与「本轮新建/修改」
  function listUntracked(cwd) {
    const r = run(cwd, ['ls-files', '--others', '--exclude-standard', '-z'])
    if (!r.ok) return []
    return r.out.split('\0').filter(p => p && !/[\r\n]/.test(p)).slice(0, MAX_SNAPSHOT_UNTRACKED)
  }

  function hashPaths(cwd, paths) {
    if (!paths.length) return []
    const r = run(cwd, ['hash-object', '--stdin-paths'], { input: paths.join('\n') + '\n' })
    if (!r.ok) return []
    const lines = r.out.split('\n').filter(Boolean)
    return lines.length === paths.length ? lines : []
  }

  // 未跟踪文件的内容指纹：小文件用 git 内容哈希；大文件或累计超限时用 size+mtime，
  // 快照与 summary 共用同一套指纹，保证「快照前已存在」与「本轮新增/修改」的判定一致。
  function untrackedHashes(cwd, paths) {
    const out = new Map()
    if (!paths.length) return out
    const small = []
    let total = 0
    // 固定顺序，确保 snapshot 与 summary 在同一批文件上选择相同的哈希方式
    for (const rel of [...paths].sort()) {
      const abs = resolveWithin(cwd, rel)
      let st = null
      try { st = abs ? fs.statSync(abs) : null } catch (_) {}
      if (!st || !st.isFile()) continue
      if (st.size > MAX_HASH_BYTES || total + st.size > MAX_HASH_TOTAL_BYTES) {
        out.set(rel, `s:${st.size}:${Math.floor(st.mtimeMs)}`)
        continue
      }
      total += st.size
      small.push(rel)
    }
    const hashes = hashPaths(cwd, small)
    if (hashes.length === small.length) small.forEach((p, i) => out.set(p, hashes[i]))
    return out
  }

  function snapshot(cwd) {
    if (!isRepo(cwd)) return { ok: false, notGit: true }
    const head = run(cwd, ['rev-parse', 'HEAD'])
    const stash = run(cwd, ['stash', 'create'])
    const untrackedPaths = listUntracked(cwd)
    const hashOf = untrackedHashes(cwd, untrackedPaths)
    const untracked = {}
    for (const [rel, hash] of hashOf) untracked[rel] = hash
    return {
      ok: true,
      head: head.ok ? head.out.trim() : '',
      // stash create 生成一个代表当前工作树的临时 commit（不修改工作区与 stash 列表）
      stash: stash.ok ? stash.out.trim() : '',
      untracked,
      at: Date.now(),
    }
  }

  function baseOf(snap) {
    if (!snap) return ''
    return snap.stash || snap.head || ''
  }

  // 仓库尚无首个提交时没有 HEAD/stash：用空树作为 diff 基线，才能看到已暂存的新增/修改
  function emptyTree(cwd) {
    const r = run(cwd, ['hash-object', '-t', 'tree', '--stdin'], { input: '' })
    return r.ok ? r.out.trim() : ''
  }

  function filePatch(cwd, base, rel, remaining) {
    if (!base) return ''
    const r = run(cwd, ['diff', '--no-color', '--unified=3', base, '--', `:(literal)${rel}`])
    if (!r.ok || !r.out) return ''
    if (remaining <= 0) return ''
    return r.out.length > Math.min(MAX_PATCH_BYTES, remaining)
      ? r.out.slice(0, Math.min(MAX_PATCH_BYTES, remaining)) + '\n…（diff 已截断）'
      : r.out
  }

  function untrackedPatch(cwd, rel, remaining) {
    const empty = { patch: '', additions: 0, binary: false, tooLarge: false }
    const abs = resolveWithin(cwd, rel)
    if (!abs || remaining <= 0) return empty
    try {
      const st = fs.statSync(abs)
      if (!st.isFile()) return empty
      if (st.size > MAX_UNTRACKED_BYTES) return { ...empty, tooLarge: true }
      const text = fs.readFileSync(abs, 'utf8')
      if (!text) return empty
      if (text.includes('\0')) return { ...empty, binary: true }
      const lines = text.split('\n')
      const additions = text.endsWith('\n') ? lines.length - 1 : lines.length
      const shown = lines.slice(0, 400).map(l => '+' + l).join('\n') +
        (lines.length > 400 ? '\n…（文件较长，diff 已截断）' : '')
      return {
        patch: shown.slice(0, Math.min(MAX_PATCH_BYTES, remaining)),
        additions,
        binary: false,
        tooLarge: false,
      }
    } catch (_) {
      return empty
    }
  }

  function summary(cwd, snap) {
    if (!isRepo(cwd)) return { ok: false, notGit: true }
    const base = baseOf(snap)
    const diffBase = base || emptyTree(cwd)
    // core.quotePath=false：中文 / 非 ASCII 路径保持原样，才能与快照里 ls-files -z 的原始路径对上
    const num = run(cwd, diffBase
      ? ['-c', 'core.quotePath=false', 'diff', '--numstat', diffBase, '--']
      : ['-c', 'core.quotePath=false', 'diff', '--numstat', '--'])
    const status = run(cwd, ['-c', 'core.quotePath=false', 'status', '--porcelain=v1', '--untracked-files=all'])
    const counts = new Map()
    if (num.ok) {
      for (const line of num.out.split('\n')) {
        const m = /^(\d+|-)\t(\d+|-)\t(.+)$/.exec(line)
        if (!m) continue
        const rel = unquotePath(m[3])
        counts.set(rel, { additions: m[1] === '-' ? 0 : Number(m[1]), deletions: m[2] === '-' ? 0 : Number(m[2]), binary: m[1] === '-', untracked: false, patch: '' })
      }
    }
    // 只把「相对快照发生变化」的未跟踪文件算入本轮；快照前就存在的脏文件不能重复计入
    const untracked = new Set()
    if (status.ok) {
      for (const line of status.out.split('\n')) {
        if (!line.trim()) continue
        if (line.slice(0, 2) !== '??') continue
        const rel = unquotePath(line.slice(3))
        if (rel) untracked.add(rel)
      }
    }
    const untrackedList = [...untracked]
    const hashOf = untrackedHashes(cwd, untrackedList)
    const snapUntracked = (snap && snap.untracked && typeof snap.untracked === 'object') ? snap.untracked : null
    let remaining = MAX_TOTAL_BYTES
    for (const rel of untrackedList) {
      const h = hashOf.get(rel)
      if (snapUntracked && h && snapUntracked[rel] === h) continue
      const up = untrackedPatch(cwd, rel, remaining)
      // 超过单文件上限的新文件仍要出现在「本轮变更」里，否则用户完全看不到它属于本轮
      if (up.tooLarge) {
        counts.set(rel, { additions: 0, deletions: 0, binary: false, untracked: true, tooLarge: true, patch: '' })
        continue
      }
      counts.set(rel, { additions: up.additions, deletions: 0, binary: up.binary, untracked: true, patch: up.patch })
      remaining -= up.patch.length
    }
    const files = []
    for (const [rel, c] of counts) {
      let patch = c.patch
      if (!patch && !c.binary && !c.untracked && remaining > 0) {
        patch = filePatch(cwd, diffBase, rel, remaining)
        remaining -= patch.length
      }
      files.push({
        path: rel,
        additions: c.additions,
        deletions: c.deletions,
        binary: !!c.binary,
        untracked: !!c.untracked,
        tooLarge: !!c.tooLarge,
        patch,
      })
      if (files.length >= 200) break
    }
    files.sort((a, b) => (b.additions + b.deletions) - (a.additions + a.deletions))
    return {
      ok: true,
      base: base ? 'snapshot' : 'head',
      files,
      changedCount: files.length,
      additions: files.reduce((s, f) => s + f.additions, 0),
      deletions: files.reduce((s, f) => s + f.deletions, 0),
    }
  }

  return { isRepo, snapshot, summary, resolveWithin }
}

const defaultTools = createGitTools()

module.exports = {
  ...defaultTools,
  createGitTools,
  resolveWithin,
}

// Git 快照与回滚：仅 Git 仓库提供回滚；非 Git 目录只返回只读 diff
// 安全：execFile 数组参数（无 shell）、路径必须落在工作区内、回滚失败时移入插件回收目录而非硬删
const fs = require('node:fs')
const path = require('node:path')
const childProcess = require('node:child_process')

const MAX_PATCH_BYTES = 60 * 1024
const MAX_TOTAL_BYTES = 240 * 1024
const MAX_UNTRACKED_BYTES = 256 * 1024

function unquotePath(p) {
  const s = String(p || '')
  if (s.startsWith('"') && s.endsWith('"')) {
    try { return JSON.parse(s) } catch (_) { return s.slice(1, -1) }
  }
  return s
}

function resolveWithin(cwd, rel) {
  const raw = typeof rel === 'string' ? rel.trim() : ''
  if (!raw || /[\r\n\0]/.test(raw)) return null
  if (path.isAbsolute(raw)) return null
  const abs = path.resolve(cwd, raw)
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

  function snapshot(cwd) {
    if (!isRepo(cwd)) return { ok: false, notGit: true }
    const head = run(cwd, ['rev-parse', 'HEAD'])
    const stash = run(cwd, ['stash', 'create'])
    return {
      ok: true,
      head: head.ok ? head.out.trim() : '',
      // stash create 生成一个代表当前工作树的临时 commit（不修改工作区与 stash 列表）
      stash: stash.ok ? stash.out.trim() : '',
      at: Date.now(),
    }
  }

  function baseOf(snap) {
    if (!snap) return ''
    return snap.stash || snap.head || ''
  }

  function filePatch(cwd, base, rel, remaining) {
    if (!base) return ''
    const r = run(cwd, ['diff', '--no-color', '--unified=3', base, '--', rel])
    if (!r.ok || !r.out) return ''
    if (remaining <= 0) return ''
    return r.out.length > Math.min(MAX_PATCH_BYTES, remaining)
      ? r.out.slice(0, Math.min(MAX_PATCH_BYTES, remaining)) + '\n…（diff 已截断）'
      : r.out
  }

  function untrackedPatch(cwd, rel, remaining) {
    const abs = resolveWithin(cwd, rel)
    if (!abs || remaining <= 0) return ''
    try {
      const st = fs.statSync(abs)
      if (!st.isFile() || st.size > MAX_UNTRACKED_BYTES) return ''
      const text = fs.readFileSync(abs, 'utf8')
      if (text.includes('\0')) return ''
      return text.split('\n').slice(0, 400).map(l => '+' + l).join('\n') +
        (text.split('\n').length > 400 ? '\n…（文件较长，diff 已截断）' : '')
    } catch (_) {
      return ''
    }
  }

  function summary(cwd, snap) {
    if (!isRepo(cwd)) return { ok: false, notGit: true }
    const base = baseOf(snap)
    const num = run(cwd, base ? ['diff', '--numstat', base, '--'] : ['diff', '--numstat', '--'])
    const status = run(cwd, ['status', '--porcelain=v1', '--untracked-files=all'])
    const counts = new Map()
    if (num.ok) {
      for (const line of num.out.split('\n')) {
        const m = /^(\d+|-)\t(\d+|-)\t(.+)$/.exec(line)
        if (!m) continue
        const rel = unquotePath(m[3])
        counts.set(rel, { additions: m[1] === '-' ? 0 : Number(m[1]), deletions: m[2] === '-' ? 0 : Number(m[2]), binary: m[1] === '-' })
      }
    }
    const untracked = new Set()
    if (status.ok) {
      for (const line of status.out.split('\n')) {
        if (!line.trim()) continue
        const code = line.slice(0, 2)
        const rel = unquotePath(line.slice(3))
        if (!rel) continue
        if (code === '??') untracked.add(rel)
        if (!counts.has(rel)) counts.set(rel, { additions: 0, deletions: 0, binary: false })
      }
    }
    let remaining = MAX_TOTAL_BYTES
    const files = []
    for (const [rel, c] of counts) {
      const isUntracked = untracked.has(rel)
      let patch = ''
      if (!c.binary && remaining > 0) {
        patch = isUntracked ? untrackedPatch(cwd, rel, remaining) : filePatch(cwd, base, rel, remaining)
        remaining -= patch.length
      }
      files.push({
        path: rel,
        additions: c.additions,
        deletions: c.deletions,
        binary: !!c.binary,
        untracked: isUntracked,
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

  function rollbackFile(cwd, snap, rel, trashDir) {
    if (!isRepo(cwd)) return { ok: false, notGit: true }
    const abs = resolveWithin(cwd, rel)
    if (!abs) return { ok: false, error: '路径不在工作区内' }
    const base = baseOf(snap)
    if (base) {
      // 先尝试从快照恢复（文件在快照中存在时）
      const r = run(cwd, ['checkout', base, '--', rel])
      if (r.ok) return { ok: true, action: 'restored', path: rel }
    }
    if (!fs.existsSync(abs)) return { ok: true, action: 'missing', path: rel }
    // 快照中不存在（本轮新建）或恢复失败：移入插件回收目录，可人工找回
    try {
      fs.mkdirSync(trashDir, { recursive: true })
      const dest = path.join(trashDir, `rollback-${Date.now().toString(36)}-${path.basename(abs)}`)
      fs.renameSync(abs, dest)
      return { ok: true, action: 'trashed', path: rel, trashPath: dest }
    } catch (e) {
      return { ok: false, error: '回滚失败：' + String((e && e.message) || e) }
    }
  }

  function rollbackRound(cwd, snap, paths, trashDir) {
    if (!isRepo(cwd)) return { ok: false, notGit: true }
    const list = Array.isArray(paths) ? paths : []
    const results = []
    for (const rel of list) results.push(rollbackFile(cwd, snap, rel, trashDir))
    return { ok: results.every(r => r.ok), results }
  }

  return { isRepo, snapshot, summary, rollbackFile, rollbackRound, resolveWithin }
}

const defaultTools = createGitTools()

module.exports = {
  ...defaultTools,
  createGitTools,
  resolveWithin,
}

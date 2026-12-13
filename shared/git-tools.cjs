// Git 快照与本轮 diff：只读，不提供回滚；非 Git 目录返回 notGit
// 安全：execFile/execFileSync 数组参数（无 shell）、路径经 local-store realpath 校验落在工作区内
const fs = require('node:fs')
const fsp = fs.promises
const path = require('node:path')
const childProcess = require('node:child_process')
const { resolveWithinRoot } = require('./local-store.cjs')

const MAX_PATCH_BYTES = 60 * 1024
const MAX_TOTAL_BYTES = 240 * 1024
const MAX_UNTRACKED_BYTES = 256 * 1024
const MAX_SNAPSHOT_UNTRACKED = 1000
// 未跟踪文件哈希的读盘上限：超过阈值的文件改用 size+mtime 指纹，避免读盘卡住界面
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
  if (!raw || /[\r\n\0]/.test(raw) || path.isAbsolute(raw)) return null
  const abs = path.resolve(cwd, raw)
  // 以 : 开头的显式 pathspec magic 一律拒绝；通配字符仅当工作区确有该字面文件时放行
  if (raw.startsWith(':') || (!opts.allowMissing && /[*?\[]/.test(raw) && !fs.existsSync(abs))) return null
  return resolveWithinRoot(cwd, raw, { allowMissing: !!opts.allowMissing }) ? abs : null
}

function parseDiffGitHeader(line) {
  const rest = line.slice('diff --git '.length)
  if (rest.startsWith('"a/')) {
    const m = /^"(a\/(?:[^"\\]|\\.)*)" "(b\/(?:[^"\\]|\\.)*)"$/.exec(rest)
    if (m) return unquotePath(`"${m[1].slice(2)}"`)
  }
  if (rest.startsWith('a/') && rest.length >= 5 && (rest.length - 5) % 2 === 0) {
    const L = (rest.length - 5) / 2
    if (rest.slice(2 + L, 5 + L) === ' b/' && rest.slice(2, 2 + L) === rest.slice(5 + L)) {
      return rest.slice(2, 2 + L)
    }
  }
  return ''
}

function splitUnifiedDiff(diffText) {
  const map = new Map()
  const text = String(diffText || '')
  if (!text) return map
  const parts = text.split(/(?=^diff --git )/m)
  for (const part of parts) {
    if (!part.startsWith('diff --git ')) continue
    const nl = part.indexOf('\n')
    const header = (nl >= 0 ? part.slice(0, nl) : part).replace(/\r$/, '')
    const rel = parseDiffGitHeader(header)
    if (rel && !map.has(rel)) map.set(rel, part)
  }
  return map
}

function clipPatch(raw, remaining) {
  if (!raw || remaining <= 0) return ''
  const limit = Math.min(MAX_PATCH_BYTES, remaining)
  return raw.length > limit ? raw.slice(0, limit) + '\n…（diff 已截断）' : raw
}

function parseNumstat(numOut) {
  const counts = new Map()
  for (const line of String(numOut || '').split('\n')) {
    const m = /^(\d+|-)\t(\d+|-)\t(.+)$/.exec(line)
    if (!m) continue
    const rel = unquotePath(m[3])
    counts.set(rel, {
      additions: m[1] === '-' ? 0 : Number(m[1]),
      deletions: m[2] === '-' ? 0 : Number(m[2]),
      binary: m[1] === '-',
      untracked: false,
      patch: '',
    })
  }
  return counts
}

function parsePorcelainUntracked(statusOut) {
  const untracked = new Set()
  for (const line of String(statusOut || '').split('\n')) {
    if (!line.trim() || line.slice(0, 2) !== '??') continue
    const rel = unquotePath(line.slice(3))
    if (rel) untracked.add(rel)
  }
  return [...untracked]
}

function formatUntrackedContent(text, remaining) {
  const empty = { patch: '', additions: 0, binary: false, tooLarge: false }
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
}

const BRANCH_RE = /^(?!-)(?!.*\.\.)(?!.*@\{)(?!.*\/\/)[A-Za-z0-9._\/-]{1,100}$/
const WORKTREE_TARGET_RE = /[\r\n\0]/

function validBranch(name) {
  const b = String(name || '').trim()
  if (!BRANCH_RE.test(b)) return ''
  if (b.endsWith('/') || b.endsWith('.') || b.endsWith('.lock')) return ''
  return b
}

function parsePorcelainWorktrees(out) {
  const list = []
  let cur = null
  for (const line of String(out || '').split('\n')) {
    if (!line.trim()) { if (cur) { list.push(cur); cur = null } continue }
    if (line.startsWith('worktree ')) {
      if (cur) list.push(cur)
      cur = { path: line.slice('worktree '.length), head: '', branch: '', bare: false, detached: false }
    } else if (cur && line.startsWith('HEAD ')) {
      cur.head = line.slice(5).trim()
    } else if (cur && line.startsWith('branch ')) {
      cur.branch = line.slice(7).trim().replace(/^refs\/heads\//, '')
    } else if (cur && line === 'bare') {
      cur.bare = true
    } else if (cur && line === 'detached') {
      cur.detached = true
    }
  }
  if (cur) list.push(cur)
  return list
}

function createGitTools(deps) {
  const execSyncFn = (deps && deps.execFileSync) || childProcess.execFileSync
  const execAsyncFn = (deps && deps.execFile) || childProcess.execFile
  const audit = (deps && typeof deps.auditRecord === 'function') ? deps.auditRecord : () => {}

  function run(cwd, args, extra) {
    try {
      const out = execSyncFn('git', args, {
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

  function runAsync(cwd, args, extra) {
    return new Promise(resolve => {
      const opts = {
        cwd,
        encoding: 'utf8',
        timeout: 15000,
        windowsHide: true,
        maxBuffer: 8 * 1024 * 1024,
        ...(extra || {}),
      }
      const child = execAsyncFn('git', args, opts, (err, stdout, stderr) => {
        if (err) return resolve({ ok: false, out: '', error: String(stderr || err.message || err) })
        resolve({ ok: true, out: String(stdout || '') })
      })
      if (opts.input !== undefined && child && child.stdin) {
        try {
          child.stdin.on('error', () => {})
          child.stdin.end(opts.input)
        } catch (_) {}
      }
    })
  }

  function isRepo(cwd) {
    const r = run(cwd, ['rev-parse', '--is-inside-work-tree'])
    return r.ok && r.out.trim() === 'true'
  }

  async function isRepoAsync(cwd) {
    const r = await runAsync(cwd, ['rev-parse', '--is-inside-work-tree'])
    return r.ok && r.out.trim() === 'true'
  }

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

  async function hashPathsAsync(cwd, paths) {
    if (!paths.length) return []
    const r = await runAsync(cwd, ['hash-object', '--stdin-paths'], { input: paths.join('\n') + '\n' })
    if (!r.ok) return []
    const lines = r.out.split('\n').filter(Boolean)
    return lines.length === paths.length ? lines : []
  }

  function untrackedHashes(cwd, paths) {
    const out = new Map()
    if (!paths.length) return out
    const small = []
    let total = 0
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

  async function untrackedHashesAsync(cwd, paths) {
    const out = new Map()
    if (!paths.length) return out
    const small = []
    let total = 0
    for (const rel of [...paths].sort()) {
      const abs = resolveWithin(cwd, rel)
      let st = null
      try { st = abs ? await fsp.stat(abs) : null } catch (_) {}
      if (!st || !st.isFile()) continue
      if (st.size > MAX_HASH_BYTES || total + st.size > MAX_HASH_TOTAL_BYTES) {
        out.set(rel, `s:${st.size}:${Math.floor(st.mtimeMs)}`)
        continue
      }
      total += st.size
      small.push(rel)
    }
    const hashes = await hashPathsAsync(cwd, small)
    if (hashes.length === small.length) small.forEach((p, i) => out.set(p, hashes[i]))
    return out
  }

  function snapshot(cwd) {
    if (!isRepo(cwd)) return { ok: false, notGit: true }
    const head = run(cwd, ['rev-parse', 'HEAD'])
    const stash = run(cwd, ['stash', 'create'])
    const hashOf = untrackedHashes(cwd, listUntracked(cwd))
    const untracked = {}
    for (const [rel, hash] of hashOf) untracked[rel] = hash
    return {
      ok: true,
      head: head.ok ? head.out.trim() : '',
      stash: stash.ok ? stash.out.trim() : '',
      untracked,
      at: Date.now(),
    }
  }

  function baseOf(snap) {
    return (snap && (snap.stash || snap.head)) || ''
  }

  async function emptyTreeAsync(cwd) {
    const r = await runAsync(cwd, ['hash-object', '-t', 'tree', '--stdin'], { input: '' })
    return r.ok ? r.out.trim() : ''
  }

  async function filePatchAsync(cwd, base, rel, remaining) {
    if (!base || remaining <= 0) return ''
    const r = await runAsync(cwd, ['-c', 'core.quotePath=false', 'diff', '--no-color', '--unified=3', base, '--', `:(literal)${rel}`])
    return r.ok ? clipPatch(r.out, remaining) : ''
  }

  async function untrackedPatchAsync(cwd, rel, remaining) {
    const empty = { patch: '', additions: 0, binary: false, tooLarge: false }
    const abs = resolveWithin(cwd, rel)
    if (!abs || remaining <= 0) return empty
    try {
      const st = await fsp.stat(abs)
      if (!st.isFile()) return empty
      if (st.size > MAX_UNTRACKED_BYTES) return { ...empty, tooLarge: true }
      return formatUntrackedContent(await fsp.readFile(abs, 'utf8'), remaining)
    } catch (_) {
      return empty
    }
  }

  function assembleSummary(base, counts, diffMap) {
    const files = []
    let remaining = MAX_TOTAL_BYTES
    for (const [rel, c] of counts) {
      if (c.untracked) remaining = Math.max(0, remaining - (c.patch ? c.patch.length : 0))
    }
    for (const [rel, c] of counts) {
      let patch = c.patch
      if (!patch && !c.binary && !c.untracked && remaining > 0 && diffMap && diffMap.has(rel)) {
        patch = clipPatch(diffMap.get(rel), remaining)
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

  async function summaryAsync(cwd, snap) {
    if (!(await isRepoAsync(cwd))) return { ok: false, notGit: true }
    const base = baseOf(snap)
    const diffBase = base || await emptyTreeAsync(cwd)
    const numArgs = diffBase
      ? ['-c', 'core.quotePath=false', 'diff', '--numstat', diffBase, '--']
      : ['-c', 'core.quotePath=false', 'diff', '--numstat', '--']
    const [num, status, allDiff] = await Promise.all([
      runAsync(cwd, numArgs),
      runAsync(cwd, ['-c', 'core.quotePath=false', 'status', '--porcelain=v1', '--untracked-files=all']),
      diffBase
        ? runAsync(cwd, ['-c', 'core.quotePath=false', 'diff', '--no-color', '--no-renames', '--unified=3', diffBase, '--'], { maxBuffer: 16 * 1024 * 1024 })
        : Promise.resolve({ ok: false, out: '' }),
    ])
    const counts = num.ok ? parseNumstat(num.out) : new Map()
    const untrackedList = status.ok ? parsePorcelainUntracked(status.out).slice(0, MAX_SNAPSHOT_UNTRACKED) : []
    const hashOf = await untrackedHashesAsync(cwd, untrackedList)
    const snapUntracked = (snap && snap.untracked && typeof snap.untracked === 'object') ? snap.untracked : null
    let remaining = MAX_TOTAL_BYTES
    for (const rel of untrackedList) {
      const h = hashOf.get(rel)
      if (snapUntracked && h && snapUntracked[rel] === h) continue
      const up = await untrackedPatchAsync(cwd, rel, remaining)
      if (up.tooLarge) {
        counts.set(rel, { additions: 0, deletions: 0, binary: false, untracked: true, tooLarge: true, patch: '' })
        continue
      }
      counts.set(rel, { additions: up.additions, deletions: 0, binary: up.binary, untracked: true, patch: up.patch })
      remaining -= up.patch.length
    }
    const diffMap = allDiff.ok ? splitUnifiedDiff(allDiff.out) : null
    const res = assembleSummary(base, counts, diffMap)
    if (!diffMap && diffBase) {
      let rem = Math.max(0, MAX_TOTAL_BYTES - res.files.reduce((s, f) => s + (f.patch ? f.patch.length : 0), 0))
      for (const f of res.files) {
        if (!f.patch && !f.binary && !f.untracked && rem > 0) {
          f.patch = await filePatchAsync(cwd, diffBase, f.path, rem)
          rem -= f.patch.length
        }
      }
    }
    return res
  }

  // ---------- Git Worktree：同仓 Worktree 归入同一项目组 ----------
  async function repoRootAsync(cwd) {
    const r = await runAsync(cwd, ['rev-parse', '--show-toplevel'])
    return r.ok ? r.out.trim() : ''
  }
  async function currentBranchAsync(cwd) {
    const r = await runAsync(cwd, ['rev-parse', '--abbrev-ref', 'HEAD'])
    return r.ok ? r.out.trim() : ''
  }
  async function worktreeListAsync(cwd) {
    if (!(await isRepoAsync(cwd))) return { ok: false, notGit: true, worktrees: [] }
    const root = await repoRootAsync(cwd)
    const r = await runAsync(cwd, ['worktree', 'list', '--porcelain'])
    if (!r.ok) return { ok: false, error: r.error, worktrees: [] }
    const list = parsePorcelainWorktrees(r.out)
    const main = list.find(w => !w.bare && w.path && path.resolve(w.path) === path.resolve(root)) || list[0] || null
    return {
      ok: true,
      root,
      current: await currentBranchAsync(cwd),
      main: main ? { path: main.path, branch: main.branch } : null,
      worktrees: list.map(w => ({
        path: w.path,
        branch: w.branch,
        head: w.head,
        bare: w.bare,
        detached: w.detached,
        main: !!(main && w.path === main.path),
      })),
    }
  }
  async function worktreeAddAsync(cwd, parentDir, branch, opts) {
    const o = opts || {}
    if (!(await isRepoAsync(cwd))) return { ok: false, notGit: true }
    const root = await repoRootAsync(cwd)
    const rawParent = typeof parentDir === 'string' ? parentDir.trim() : ''
    if (!rawParent || WORKTREE_TARGET_RE.test(rawParent) || !path.isAbsolute(rawParent)) return { ok: false, error: '目标父目录无效' }
    let realParent
    try {
      realParent = fs.realpathSync(rawParent)
      if (!fs.statSync(realParent).isDirectory()) throw new Error('not dir')
    } catch (_) { return { ok: false, error: '目标父目录不可访问' } }
    const name = validBranch(branch)
    if (!name) return { ok: false, error: '分支名不合法' }
    const repoName = path.basename(root) || 'repo'
    const slug = name.replace(/[\\/]/g, '-')
    const target = path.join(realParent, `${repoName}-${slug}`)
    if (fs.existsSync(target)) return { ok: false, code: 'target_exists', error: `目标目录已存在：${target}` }
    const args = o.createBranch
      ? ['worktree', 'add', '-b', name, target]
      : ['worktree', 'add', target, name]
    const r = await runAsync(cwd, args)
    if (!r.ok) {
      const msg = String(r.error || '')
      if (/already used by worktree|already checked out|is already checked out/i.test(msg)) {
        return { ok: false, code: 'branch_in_use', error: '该分支已被其他 Worktree 占用' }
      }
      if (/a branch named .* already exists/i.test(msg)) {
        return { ok: false, code: 'branch_exists', error: '同名分支已存在，请直接检出或换一个分支名' }
      }
      return { ok: false, error: msg || 'git worktree add 失败' }
    }
    try {
      audit({ type: 'worktree', action: 'add', cwd: String(cwd).slice(0, 300), path: target.slice(0, 500), branch: name })
    } catch (_) {}
    return { ok: true, path: target, branch: name, root }
  }
  async function worktreeRemoveAsync(cwd, targetPath, opts) {
    const o = opts || {}
    if (!(await isRepoAsync(cwd))) return { ok: false, notGit: true }
    const raw = typeof targetPath === 'string' ? targetPath.trim() : ''
    if (!raw || WORKTREE_TARGET_RE.test(raw) || !path.isAbsolute(raw)) return { ok: false, error: 'Worktree 路径无效' }
    let real
    try {
      real = fs.realpathSync(raw)
      if (!fs.statSync(real).isDirectory()) throw new Error('not dir')
    } catch (_) { return { ok: false, error: 'Worktree 路径不可访问' } }
    const root = await repoRootAsync(cwd)
    if (path.resolve(real) === path.resolve(root)) return { ok: false, error: '不能移除主工作区' }
    let r = await runAsync(cwd, ['worktree', 'remove', real])
    if (!r.ok && o.force !== true) {
      const msg = String(r.error || '')
      if (/modified or untracked|contains modified|is dirty/i.test(msg)) {
        return { ok: false, dirty: true, error: 'Worktree 含未提交修改或未跟踪文件' }
      }
      return { ok: false, error: msg || '移除 Worktree 失败' }
    }
    if (!r.ok && o.force === true) {
      r = await runAsync(cwd, ['worktree', 'remove', '--force', real])
      if (!r.ok) return { ok: false, error: String(r.error || '强制移除 Worktree 失败') }
    }
    try {
      audit({ type: 'worktree', action: 'remove', cwd: String(cwd).slice(0, 300), path: real.slice(0, 500), force: o.force === true })
    } catch (_) {}
    return { ok: true, path: real, removed: true }
  }

  return {
    isRepo, snapshot, summaryAsync, resolveWithin,
    worktreeListAsync, worktreeAddAsync, worktreeRemoveAsync,
    repoRootAsync, currentBranchAsync,
  }
}

const defaultTools = createGitTools()

module.exports = {
  ...defaultTools,
  createGitTools,
  resolveWithin,
  splitUnifiedDiff,
  parsePorcelainWorktrees,
  validBranch,
}

// 工作区受控文件读写层（明文 CommonJS，零外部依赖）
// 安全：cwd 根 realpath 锁定、拒绝绝对路径/..、拦截 .git 与 NTFS 数据流、
// 中间路径软链拒绝穿透、写操作 sha256 乐观锁与同目录原子替换、所有写/删/移/导入记审计。
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')

const MAX_PREVIEW_BYTES = 512 * 1024
const MAX_EDIT_BYTES = 2 * 1024 * 1024
const MAX_IMAGE_BYTES = 4 * 1024 * 1024
const MAX_IMPORT_BYTES = 100 * 1024 * 1024
const MAX_IMPORT_FILES = 200
const MAX_TREE_ENTRIES = 2000
const DEFAULT_TREE_DEPTH = 8
const IGNORE_NAMES = new Set(['.git', 'node_modules', '.ds_store', 'thumbs.db'])

const IMAGE_MIME = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  bmp: 'image/bmp',
  avif: 'image/avif',
}

function fail(error, extra) {
  return { ok: false, error, ...(extra || {}) }
}

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex')
}

function isForbiddenSegment(seg) {
  const s = String(seg || '')
  if (!s) return true
  // Windows NTFS 交替数据流（file.txt:stream）与设备名分隔一律拒绝
  if (s.includes(':')) return true
  // 允许路径中的空白，但拒绝结尾点/空格（Windows 会归一化成另一个名字）
  if (/[. ]$/.test(s)) return true
  const base = s.replace(/[. ]+$/g, '').toLowerCase()
  return base === '.git' || base === 'git~1' || base.startsWith('.git~') || base.startsWith('.git.')
}

function normalizeRel(rel) {
  const raw = String(rel == null ? '' : rel).replace(/\\/g, '/').trim()
  if (/[\r\n\0]/.test(raw)) return { error: '路径包含非法字符' }
  if (!raw) return { rel: '', segments: [] }
  // 绝对路径、盘符、UNC、以 / 开头的一律拒绝
  if (/^[A-Za-z]:/.test(raw) || raw.startsWith('/') || raw.startsWith('//')) {
    return { error: '仅支持工作区内相对路径' }
  }
  const segments = raw.split('/').filter(s => s !== '' && s !== '.')
  if (!segments.length) return { rel: '', segments: [] }
  for (const s of segments) {
    if (s === '..') return { error: '路径不能包含 ..' }
    if (isForbiddenSegment(s)) return { error: '禁止操作 .git 或系统保留路径' }
  }
  return { rel: segments.join('/'), segments }
}

function innerError(message, code) {
  const e = new Error(message)
  e.code = code || 'workspace_error'
  return e
}

// 路径是否落到根之外：只认 `..` 整段，`..foo` 这类合法文件名不误判
function isOutside(relPath) {
  return relPath === '..' || relPath.startsWith('..' + path.sep) || path.isAbsolute(relPath)
}

function decodeText(buf) {
  const bom = buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf
  let text = buf.toString('utf8')
  if (bom) text = text.slice(1)
  const crlf = (text.match(/\r\n/g) || []).length
  const lf = (text.match(/(?<!\r)\n/g) || []).length
  return { text: text.replace(/\r\n/g, '\n'), bom, eol: crlf > lf ? '\r\n' : '\n' }
}

function encodeText(text, style) {
  const s = style || {}
  let t = String(text == null ? '' : text).replace(/\r\n/g, '\n')
  if (s.eol === '\r\n') t = t.replace(/\n/g, '\r\n')
  const body = Buffer.from(t, 'utf8')
  return s.bom ? Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), body]) : body
}

function createWorkspaceFs(deps) {
  const d = deps || {}
  const audit = typeof d.auditRecord === 'function' ? d.auditRecord : () => {}
  const trashItem = typeof d.trashItem === 'function' ? d.trashItem : null

  // 解析并校验目标：返回 {root, rootReal, abs, rel, exists, stat, lstat}
  // mode: read|write|create|move|delete；finalMayBeLink 仅删除/移动允许操作链接本体
  function resolveManagedEntry(cwd, rel, options) {
    const opts = options || {}
    const rawCwd = typeof cwd === 'string' ? cwd.trim() : ''
    if (!rawCwd || /[\r\n\0]/.test(rawCwd)) throw innerError('工作目录无效')
    let rootReal
    try {
      rootReal = fs.realpathSync(rawCwd)
      if (!fs.statSync(rootReal).isDirectory()) throw new Error('not dir')
    } catch (_) {
      throw innerError('工作目录不可访问')
    }
    const norm = normalizeRel(rel)
    if (norm.error) throw innerError(norm.error)
    const abs = norm.rel ? path.resolve(rootReal, ...norm.segments) : rootReal

    // 词法边界（兼容大小写不敏感的 Windows）
    const relCheck = path.relative(rootReal, abs)
    if (isOutside(relCheck)) throw innerError('目标不在当前工作区内')

    // 逐段检查：中间路径不得为软链（防止穿透到工作区外）
    let cur = rootReal
    for (let i = 0; i < norm.segments.length; i++) {
      cur = path.join(cur, norm.segments[i])
      let lst = null
      try { lst = fs.lstatSync(cur) } catch (_) { break }
      const isFinal = i === norm.segments.length - 1
      if (lst.isSymbolicLink() && !(isFinal && opts.finalMayBeLink)) {
        throw innerError('不支持通过符号链接访问工作区文件', 'symlink')
      }
    }

    let lstat = null
    let stat = null
    try { lstat = fs.lstatSync(abs) } catch (_) {}
    if (lstat) {
      if (lstat.isSymbolicLink() && !opts.finalMayBeLink) throw innerError('不支持通过符号链接访问工作区文件', 'symlink')
      try { stat = lstat.isSymbolicLink() ? null : fs.statSync(abs) } catch (_) {}
    }
    if (!lstat && !opts.allowMissing) throw innerError('文件不存在', 'missing')
    if (lstat && opts.mustExist === false && !opts.allowMissing) { /* no-op */ }

    // 缺失目标：校验最近存在的父目录 realpath 仍在工作区内
    if (!lstat) {
      let parent = path.dirname(abs)
      let realParent = ''
      while (parent && parent !== path.dirname(parent)) {
        try { realParent = fs.realpathSync(parent); break } catch (_) { parent = path.dirname(parent) }
      }
      if (!realParent) throw innerError('目标父目录不可访问')
      const rp = path.relative(rootReal, realParent)
      if (isOutside(rp)) throw innerError('目标父目录不在当前工作区内')
    }

    return { root: rawCwd, rootReal, abs, rel: norm.rel, segments: norm.segments, exists: !!lstat, lstat, stat }
  }

  function record(action, cwd, rel, extra) {
    try {
      audit({
        type: 'workspace',
        action,
        cwd: String(cwd || '').slice(0, 300),
        path: String(rel || '').slice(0, 500),
        ...(extra || {}),
      })
    } catch (_) {}
  }

  function readWorkspaceFile(cwd, rel) {
    let e
    try { e = resolveManagedEntry(cwd, rel) } catch (err) { return fail(err.message) }
    if (!e.stat || !e.stat.isFile()) return fail('仅支持读取常规文件')
    const fileSize = e.stat.size
    // 读取上限：<=512KB 全量读取（可编辑）；512KB~2MB 只读前 512KB；>2MB 直接拒绝
    if (fileSize > MAX_EDIT_BYTES) return fail('文件超过 2MB，请在文件夹中打开')
    const truncated = fileSize > MAX_PREVIEW_BYTES
    let buf
    try {
      if (truncated) {
        const fd = fs.openSync(e.abs, 'r')
        try {
          buf = Buffer.alloc(MAX_PREVIEW_BYTES)
          const n = fs.readSync(fd, buf, 0, buf.length, 0)
          buf = buf.slice(0, n)
        } finally {
          fs.closeSync(fd)
        }
      } else {
        buf = fs.readFileSync(e.abs)
      }
    } catch (err) { return fail(String(err.message || err)) }
    if (buf.includes(0)) return fail('二进制文件不支持预览', { binary: true })
    const decoded = decodeText(buf)
    return {
      ok: true,
      path: e.rel,
      size: fileSize,
      text: decoded.text,
      // 截断预览不提供可保存的哈希，避免把部分内容误当成完整版本
      sha256: truncated ? '' : sha256(buf),
      bom: decoded.bom,
      eol: decoded.eol,
      editable: !truncated,
      reason: truncated ? '文件超过 512KB，仅预览前 512KB' : '',
      truncated,
    }
  }

  function readWorkspaceImage(cwd, rel) {
    let e
    try { e = resolveManagedEntry(cwd, rel) } catch (err) { return fail(err.message) }
    if (!e.stat || !e.stat.isFile()) return fail('仅支持读取图片文件')
    const ext = path.extname(e.abs).slice(1).toLowerCase()
    const mime = IMAGE_MIME[ext]
    if (!mime) return fail('仅支持 png/jpg/webp/gif/bmp/avif 图片（不接受 svg）')
    if (e.stat.size > MAX_IMAGE_BYTES) return fail('图片超过 4MB，无法预览')
    let buf
    try { buf = fs.readFileSync(e.abs) } catch (err) { return fail(String(err.message || err)) }
    return {
      ok: true,
      path: e.rel,
      size: e.stat.size,
      mime,
      sha256: sha256(buf),
      dataUrl: `data:${mime};base64,${buf.toString('base64')}`,
    }
  }

  function writeWorkspaceFile(cwd, rel, input) {
    const opts = input || {}
    const text = typeof opts.text === 'string' ? opts.text : ''
    let e
    try { e = resolveManagedEntry(cwd, rel, { allowMissing: true }) } catch (err) { return fail(err.message) }
    if (!e.rel) return fail('禁止覆盖工作区根目录')
    if (e.exists && e.lstat && e.lstat.isDirectory()) return fail('目标是文件夹')
    if (e.stat && e.stat.size > MAX_EDIT_BYTES) return fail('现有文件超过 2MB，无法编辑')
    const bodyBytes = Buffer.byteLength(text, 'utf8')
    if (bodyBytes > MAX_EDIT_BYTES) return fail('内容超过 2MB 上限')

    let prev = null
    let style = { bom: false, eol: opts.eol === '\r\n' ? '\r\n' : '\n' }
    if (e.exists) {
      try { prev = fs.readFileSync(e.abs) } catch (err) { return fail(String(err.message || err)) }
      const prevHash = sha256(prev)
      if (!opts.baseSha256) return fail('缺少版本校验，请重新打开文件后再保存', { conflict: true })
      if (String(opts.baseSha256).toLowerCase() !== prevHash) {
        return fail('文件已被外部修改，请重新加载后再保存', { conflict: true, sha256: prevHash })
      }
      style = decodeText(prev)
    }
    const buf = encodeText(text, style)
    if (buf.length > MAX_EDIT_BYTES) return fail('内容超过 2MB 上限')

    const dir = path.dirname(e.abs)
    const tmp = path.join(dir, `.${path.basename(e.abs)}.pideck-${process.pid}-${Date.now().toString(36)}.tmp`)
    try {
      if (!fs.existsSync(dir)) return fail('父文件夹不存在，请先创建上级目录')
      const mode = e.stat && e.stat.mode ? e.stat.mode : 0o644
      fs.writeFileSync(tmp, buf, { mode })
      fs.renameSync(tmp, e.abs)
    } catch (err) {
      try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp) } catch (_) {}
      return fail(String(err.message || err))
    }
    const nextHash = sha256(buf)
    record('write', cwd, e.rel, { bytes: buf.length })
    return { ok: true, path: e.rel, size: buf.length, sha256: nextHash }
  }

  function createWorkspaceEntry(cwd, rel, input) {
    const opts = input || {}
    const kind = opts.type === 'dir' ? 'dir' : 'file'
    let e
    try { e = resolveManagedEntry(cwd, rel, { allowMissing: true }) } catch (err) { return fail(err.message) }
    if (!e.rel) return fail('条目路径不能为空')
    if (e.exists) return fail('同名文件或文件夹已存在', { exists: true })
    const dir = path.dirname(e.abs)
    try {
      if (!fs.existsSync(dir)) return fail('父文件夹不存在，请先创建上级目录')
      if (kind === 'dir') {
        fs.mkdirSync(e.abs, { recursive: false })
      } else {
        const fd = fs.openSync(e.abs, 'wx')
        const text = typeof opts.text === 'string' ? opts.text : ''
        if (text) fs.writeSync(fd, encodeText(text, { bom: false, eol: opts.eol === '\r\n' ? '\r\n' : '\n' }))
        fs.closeSync(fd)
      }
    } catch (err) {
      return fail(String(err.message || err))
    }
    record('create', cwd, e.rel, { kind })
    return { ok: true, path: e.rel, type: kind }
  }

  function moveWorkspaceEntry(cwd, fromRel, toRel) {
    let src
    let dst
    try {
      src = resolveManagedEntry(cwd, fromRel, { finalMayBeLink: true })
      dst = resolveManagedEntry(cwd, toRel, { allowMissing: true })
    } catch (err) { return fail(err.message) }
    if (!src.exists) return fail('源文件不存在')
    if (!src.rel || !dst.rel) return fail('禁止移动工作区根目录')
    if (dst.exists) {
      // 大小写不敏感盘上的纯大小写改名：realpath 相同则允许
      let same = false
      try { same = fs.realpathSync(src.abs).toLowerCase() === fs.realpathSync(dst.abs).toLowerCase() } catch (_) {}
      if (!same) return fail('目标已存在', { exists: true })
    }
    try {
      if (!fs.existsSync(path.dirname(dst.abs))) return fail('目标父文件夹不存在')
      let from = src.abs
      let to = dst.abs
      if (from !== to && src.abs.toLowerCase() === dst.abs.toLowerCase()) {
        // 纯大小写改名：先迁到临时名，避免 Windows 认为同一路径
        const mid = path.join(path.dirname(src.abs), `.pideck-case-${Date.now().toString(36)}`)
        fs.renameSync(from, mid)
        from = mid
      }
      fs.renameSync(from, to)
    } catch (err) {
      return fail(String(err.message || err))
    }
    record('move', cwd, `${src.rel} -> ${dst.rel}`)
    return { ok: true, from: src.rel, to: dst.rel }
  }

  async function deleteWorkspaceEntry(cwd, rel, input) {
    const opts = input || {}
    let e
    try { e = resolveManagedEntry(cwd, rel, { finalMayBeLink: true }) } catch (err) { return fail(err.message) }
    if (!e.rel) return fail('禁止删除工作区根目录')
    if (!e.exists) return fail('目标不存在')
    const isLink = !!(e.lstat && e.lstat.isSymbolicLink())
    if (trashItem && !isLink) {
      try {
        await trashItem(e.abs)
        record('delete', cwd, e.rel, { trashed: true })
        return { ok: true, path: e.rel, trashed: true }
      } catch (_) {
        // 回收站不可用时绝不静默永久删除，交由调用方显式确认
        return fail('移入回收站失败；如确需删除请确认永久删除', { needsPermanentConfirm: true })
      }
    }
    if (!isLink && opts.permanent !== true) {
      return fail('回收站不可用；如确需删除请确认永久删除', { needsPermanentConfirm: true })
    }
    try {
      if (isLink) fs.unlinkSync(e.abs)
      else if (e.stat && e.stat.isDirectory()) fs.rmSync(e.abs, { recursive: true, force: false })
      else fs.unlinkSync(e.abs)
    } catch (err) {
      return fail(String(err.message || err))
    }
    record('delete', cwd, e.rel, { trashed: false, permanent: true })
    return { ok: true, path: e.rel, trashed: false }
  }

  async function importWorkspaceFiles(cwd, dirRel, srcPaths, input) {
    const opts = input || {}
    const strategy = ['ask', 'replace', 'skip'].includes(opts.strategy) ? opts.strategy : 'ask'
    let base
    try { base = resolveManagedEntry(cwd, dirRel || '', { allowMissing: true }) } catch (err) { return fail(err.message) }
    if (!base.exists || !base.stat || !base.stat.isDirectory()) return fail('导入目标必须是已存在的文件夹')
    const sources = Array.isArray(srcPaths) ? srcPaths.slice(0, MAX_IMPORT_FILES) : []
    if (!sources.length) return fail('未选择要导入的文件')
    let total = 0
    const plan = []
    const conflicts = []
    for (const raw of sources) {
      if (typeof raw !== 'string' || !raw.trim()) continue
      let real
      try {
        real = fs.realpathSync(raw.trim())
        const st = fs.statSync(real)
        if (!st.isFile()) continue
        total += st.size
        if (total > MAX_IMPORT_BYTES) return fail('导入文件总大小超过 100MB 上限')
        const name = path.basename(real)
        if (isForbiddenSegment(name)) continue
        const targetRel = base.rel ? `${base.rel}/${name}` : name
        const targetAbs = path.join(base.abs, name)
        plan.push({ real, name, targetRel, targetAbs, size: st.size })
        if (fs.existsSync(targetAbs)) conflicts.push(targetRel)
      } catch (_) { /* 跳过不可读来源 */ }
    }
    if (!plan.length) return fail('没有可导入的文件')
    if (conflicts.length && strategy === 'ask') {
      return { ok: false, needDecision: true, conflicts }
    }
    const imported = []
    const skipped = []
    for (const item of plan) {
      const exists = fs.existsSync(item.targetAbs)
      if (exists && strategy === 'skip') { skipped.push(item.targetRel); continue }
      const stamp = Date.now().toString(36)
      const tmp = path.join(base.abs, `.${item.name}.pideck-import-${stamp}.tmp`)
      let backup = ''
      try {
        fs.copyFileSync(item.real, tmp)
        if (exists) {
          // 先把旧文件移到同目录备份，替换成功后再清理；失败可原样恢复
          backup = path.join(base.abs, `.${item.name}.pideck-old-${stamp}.tmp`)
          fs.renameSync(item.targetAbs, backup)
        }
        fs.renameSync(tmp, item.targetAbs)
      } catch (_) {
        try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp) } catch (_) {}
        if (backup) { try { if (!fs.existsSync(item.targetAbs) && fs.existsSync(backup)) fs.renameSync(backup, item.targetAbs) } catch (_) {} }
        skipped.push(item.targetRel)
        continue
      }
      imported.push(item.targetRel)
      record('import', cwd, item.targetRel, { bytes: item.size, replaced: exists })
      if (backup) {
        try {
          if (trashItem) await trashItem(backup)
          else fs.rmSync(backup, { force: true })
        } catch (_) {
          try { fs.rmSync(backup, { force: true }) } catch (_) {}
        }
      }
    }
    return { ok: true, imported, skipped, conflicts }
  }

  // 目录树：仅返回展示所需元数据，忽略 .git / node_modules，限制条目数与层级
  function listWorkspaceTree(cwd, input) {
    const opts = input || {}
    let root
    try { root = resolveManagedEntry(cwd, '', {}) } catch (err) { return fail(err.message) }
    const maxEntries = Math.max(1, Math.min(MAX_TREE_ENTRIES, Number(opts.maxEntries) || MAX_TREE_ENTRIES))
    const maxDepth = Math.max(0, Math.min(20, Number(opts.maxDepth) || DEFAULT_TREE_DEPTH))
    const out = []
    const queue = [{ rel: '', depth: 0 }]
    while (queue.length && out.length < maxEntries) {
      const cur = queue.shift()
      let names = []
      try { names = fs.readdirSync(cur.rel ? path.join(root.rootReal, cur.rel) : root.rootReal) } catch (_) { continue }
      names.sort((a, b) => a.localeCompare(b))
      for (const name of names) {
        if (out.length >= maxEntries) break
        const lower = name.toLowerCase()
        if (IGNORE_NAMES.has(lower) || lower.startsWith('.pideck-')) continue
        const rel = cur.rel ? `${cur.rel}/${name}` : name
        const abs = path.join(root.rootReal, rel)
        let lst
        try { lst = fs.lstatSync(abs) } catch (_) { continue }
        // 目录树不跟随软链，避免把工作区外内容混入 UI
        if (lst.isSymbolicLink()) continue
        const isDir = lst.isDirectory()
        out.push({
          path: rel,
          dir: isDir,
          size: isDir ? 0 : lst.size,
          mtime: lst.mtimeMs || 0,
          depth: cur.depth,
        })
        if (isDir && cur.depth + 1 < maxDepth) queue.push({ rel, depth: cur.depth + 1 })
      }
    }
    return { ok: true, entries: out, truncated: out.length >= maxEntries }
  }

  return {
    resolveManagedEntry,
    readWorkspaceFile,
    readWorkspaceImage,
    writeWorkspaceFile,
    createWorkspaceEntry,
    moveWorkspaceEntry,
    deleteWorkspaceEntry,
    importWorkspaceFiles,
    listWorkspaceTree,
    constants: {
      MAX_PREVIEW_BYTES, MAX_EDIT_BYTES, MAX_IMAGE_BYTES, MAX_IMPORT_BYTES, MAX_TREE_ENTRIES,
    },
  }
}

const defaultFs = createWorkspaceFs()

module.exports = {
  ...defaultFs,
  createWorkspaceFs,
  normalizeRel,
  isForbiddenSegment,
  decodeText,
  encodeText,
}

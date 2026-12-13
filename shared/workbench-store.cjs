// 工作台本地会话存储：全文与索引仅存本机插件数据目录，不进入云同步
// 目录：<localRoot>/workbench/index.json + sessions/<id>.json
// 主目录写入失败时写入 recovery/<id>.json（本机恢复副本），list/get 会合并读取
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const localStore = require('./local-store.cjs')

const SESSION_ID_RE = /^s-[a-z0-9]{4,60}$/i
const PI_SESSION_ID_RE = /^(?:pideck-[a-z0-9]{4,40}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i
const MAX_SESSION_BYTES = 16 * 1024 * 1024
const MAX_INDEX_ENTRIES = 5000
const MAX_UI_STATE_BYTES = 512 * 1024
const MAX_EXCERPT_CHARS = 16000
const MAX_NATIVE_FILES = 5000

function isSafeId(id) {
  return SESSION_ID_RE.test(String(id || ''))
}

function collectImagePaths(s) {
  if (!s || !Array.isArray(s.messages)) return []
  const out = []
  const seen = new Set()
  const push = p => {
    if (typeof p === 'string' && p.trim() && !seen.has(p)) {
      seen.add(p)
      out.push(p)
    }
  }
  for (const m of s.messages) {
    if (!m) continue
    if (Array.isArray(m.imagePaths)) for (const p of m.imagePaths) push(p)
    if (Array.isArray(m.images)) for (const img of m.images) push(img && img.path)
  }
  return out
}

function entryOf(s) {
  return {
    id: s.id,
    groupId: s.groupId,
    config: s.config || {},
    title: s.title || '新对话',
    mode: 'workbench',
    kind: s.kind || '',
    piSessionId: s.piSessionId || '',
    imagePaths: collectImagePaths(s),
    messageCount: Array.isArray(s.messages) ? s.messages.length : 0,
    usage: s.usage || null,
    createdAt: s.createdAt || 0,
    updatedAt: s.updatedAt || 0,
  }
}

function createWorkbenchStore(options) {
  const opts = options || {}
  const root = opts.root || path.join(require('node:os').homedir(), '.pideck', 'workbench')
  const indexFile = path.join(root, 'index.json')
  const sessionDir = path.join(root, 'sessions')
  const recoveryDir = path.join(root, 'recovery')
  const uiStateFile = path.join(root, 'ui-state.json')
  const piAgentDir = process.env.PI_CODING_AGENT_DIR || path.join(os.homedir(), '.pi', 'agent')
  const piSessionsRoot = opts.piSessionsRoot || path.join(piAgentDir, 'sessions')

  function sessionPath(id) { return path.join(sessionDir, id + '.json') }
  function recoveryPath(id) { return path.join(recoveryDir, id + '.json') }

  function readSessionFile(file, id) {
    try {
      const s = JSON.parse(fs.readFileSync(file, 'utf8'))
      return (s && s.id === id) ? { ...s, mode: 'workbench' } : null
    } catch (_) {
      return null
    }
  }

  let _indexCache = null
  let _indexMtime = -1

  function readIndex() {
    try {
      const st = fs.statSync(indexFile)
      if (_indexCache && _indexMtime === st.mtimeMs) return _indexCache.slice()
      const arr = JSON.parse(fs.readFileSync(indexFile, 'utf8'))
      const valid = Array.isArray(arr) ? arr.filter(e => e && isSafeId(e.id)) : []
      _indexCache = valid
      _indexMtime = st.mtimeMs
      return valid.slice()
    } catch (_) {
      _indexCache = null
      _indexMtime = -1
      return []
    }
  }

  function writeIndex(list) {
    const next = list.slice(0, MAX_INDEX_ENTRIES)
    const ok = localStore.writeJsonAtomic(indexFile, next, { pretty: false, mode: 0o600 })
    if (ok) {
      _indexCache = next.slice()
      try { _indexMtime = fs.statSync(indexFile).mtimeMs } catch (_) { _indexMtime = -1 }
    } else {
      _indexCache = null
      _indexMtime = -1
    }
    return ok
  }

  function list() {
    const merged = new Map()
    for (const e of readIndex()) merged.set(e.id, { ...e, mode: 'workbench' })
    let files = []
    try { files = fs.readdirSync(recoveryDir) } catch (_) {}
    for (const f of files) {
      const id = f.slice(0, -5)
      if (!f.endsWith('.json') || !isSafeId(id)) continue
      const s = readSessionFile(path.join(recoveryDir, f), id)
      if (!s) continue
      const prev = merged.get(id)
      // 恢复副本代表一次未完成的主目录写入；updatedAt 更新时覆盖索引里的旧条目
      if (!prev || (Number(s.updatedAt) || 0) >= (Number(prev.updatedAt) || 0)) merged.set(id, entryOf(s))
      if (merged.size >= MAX_INDEX_ENTRIES) break
    }
    return [...merged.values()]
  }

  function get(id) {
    if (!isSafeId(id)) return null
    const recovery = readSessionFile(recoveryPath(id), id)
    const primary = readSessionFile(sessionPath(id), id)
    if (recovery && primary) {
      return (Number(recovery.updatedAt) || 0) >= (Number(primary.updatedAt) || 0) ? recovery : primary
    }
    return recovery || primary
  }

  function trimToBudget(session) {
    const out = {
      ...session,
      messages: Array.isArray(session.messages) ? session.messages.map(m => ({ ...m })) : [],
    }
    let bytes = Buffer.byteLength(JSON.stringify(out), 'utf8')
    if (bytes <= MAX_SESSION_BYTES) return out
    const TRIM_MARK = '…（本地转录过大，最早消息已裁剪）'
    const total = out.messages.length
    if (total > 1) {
      // 先按单条字节数一次算出需丢弃的前缀长度，避免每丢一条就重新序列化整份会话
      const sizes = out.messages.map(m => Buffer.byteLength(JSON.stringify(m), 'utf8'))
      const rest = bytes - sizes.reduce((sum, n) => sum + n, 0) - (total - 1)
      const suffixSums = new Array(total)
      for (let i = total - 1, suffix = 0; i >= 0; i--) suffixSums[i] = (suffix += sizes[i])
      let drop = 0
      while (drop < total - 1 && rest + suffixSums[drop] + (total - drop - 1) > MAX_SESSION_BYTES) drop++
      if (drop) out.messages = out.messages.slice(drop)
      bytes = Buffer.byteLength(JSON.stringify(out), 'utf8')
    }
    if (bytes > MAX_SESSION_BYTES) {
      const last = out.messages[out.messages.length - 1]
      if (last && typeof last.text === 'string') {
        last.text = TRIM_MARK
        if (Array.isArray(last.tools)) {
          for (const t of last.tools) { if (t) { t.args = TRIM_MARK; t.result = TRIM_MARK } }
        }
        bytes = Buffer.byteLength(JSON.stringify(out), 'utf8')
      }
    }
    // 兜底：图片 Base64 只用于当前渲染，落盘前剥离，仍超限则拒绝写入
    if (bytes > MAX_SESSION_BYTES) {
      out.messages = out.messages.map(m => {
        if (!m || !Array.isArray(m.images)) return m
        return {
          ...m,
          images: m.images.map(img => {
            if (!img || !img.dataUrl) return img
            const copy = { ...img }
            delete copy.dataUrl
            return copy
          }),
        }
      })
      bytes = Buffer.byteLength(JSON.stringify(out), 'utf8')
    }
    if (bytes > MAX_SESSION_BYTES) return null
    return out
  }

  function saveRecovery(next) {
    try {
      fs.mkdirSync(recoveryDir, { recursive: true })
      return localStore.writeJsonAtomic(recoveryPath(next.id), next, { mode: 0o600 })
    } catch (_) {
      return false
    }
  }
  function clearRecovery(id) {
    try {
      const p = recoveryPath(id)
      if (fs.existsSync(p)) fs.unlinkSync(p)
    } catch (_) {}
  }

  function save(session) {
    if (!session || typeof session !== 'object' || !isSafeId(session.id)) return false
    const next = trimToBudget({ ...session, mode: 'workbench' })
    if (!next) return false
    try {
      fs.mkdirSync(sessionDir, { recursive: true })
      if (!localStore.writeJsonAtomic(sessionPath(next.id), next, { mode: 0o600 })) throw new Error('write failed')
      const idx = readIndex()
      const entry = entryOf(next)
      const i = idx.findIndex(e => e.id === entry.id)
      if (i >= 0) idx[i] = { ...idx[i], ...entry }
      else idx.unshift(entry)
      if (!writeIndex(idx)) throw new Error('index failed')
      clearRecovery(next.id)
      return true
    } catch (_) {
      return saveRecovery(next)
    }
  }

  function remove(id) {
    if (!isSafeId(id)) return null
    const cur = get(id)
    let removed = 0
    for (const p of [sessionPath(id), recoveryPath(id)]) {
      try {
        if (fs.existsSync(p)) { fs.unlinkSync(p); removed++ }
      } catch (_) {}
    }
    writeIndex(readIndex().filter(e => e.id !== id))
    return { removed, session: cur }
  }

  function clear() {
    const sessions = list()
    const paths = new Set()
    for (const s of sessions) {
      paths.add(sessionPath(s.id))
      paths.add(recoveryPath(s.id))
    }
    // 索引失步或解析失败的孤儿主文件 / 恢复副本也一并清理
    for (const dir of [sessionDir, recoveryDir]) {
      try {
        for (const f of fs.readdirSync(dir)) {
          const id = f.slice(0, -5)
          if (f.endsWith('.json') && isSafeId(id)) paths.add(path.join(dir, f))
        }
      } catch (_) {}
    }
    let removed = 0
    for (const p of paths) {
      try {
        if (fs.existsSync(p)) { fs.unlinkSync(p); removed++ }
      } catch (_) {}
    }
    writeIndex([])
    return { removed, sessions }
  }

  // ---------- UI 状态（置顶/归档/排序/别名/未读水位）：只存本机，绝不写入 .jsonl 或同步库 ----------
  function uiGet() {
    try {
      const parsed = JSON.parse(fs.readFileSync(uiStateFile, 'utf8'))
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('bad')
      return {
        version: 1,
        projects: (parsed.projects && typeof parsed.projects === 'object') ? parsed.projects : {},
        sessions: (parsed.sessions && typeof parsed.sessions === 'object') ? parsed.sessions : {},
        updatedAt: Number(parsed.updatedAt) || 0,
        trimmedAt: Number(parsed.trimmedAt) || 0,
      }
    } catch (_) {
      return { version: 1, projects: {}, sessions: {}, updatedAt: 0 }
    }
  }

  function sanitizeProjectPatch(v) {
    const src = (v && typeof v === 'object') ? v : {}
    const out = {}
    if (Object.prototype.hasOwnProperty.call(src, 'pinned')) out.pinned = !!src.pinned
    if (Object.prototype.hasOwnProperty.call(src, 'alias')) out.alias = String(src.alias || '').slice(0, 60)
    if (Object.prototype.hasOwnProperty.call(src, 'order')) out.order = Number.isFinite(Number(src.order)) ? Number(src.order) : 0
    if (Object.prototype.hasOwnProperty.call(src, 'collapsed')) out.collapsed = !!src.collapsed
    if (Object.prototype.hasOwnProperty.call(src, 'showArchived')) out.showArchived = !!src.showArchived
    if (Object.prototype.hasOwnProperty.call(src, 'worktree')) out.worktree = String(src.worktree || '').slice(0, 120)
    return out
  }
  function sanitizeSessionPatch(v) {
    const src = (v && typeof v === 'object') ? v : {}
    const out = {}
    if (Object.prototype.hasOwnProperty.call(src, 'pinned')) out.pinned = !!src.pinned
    if (Object.prototype.hasOwnProperty.call(src, 'archived')) out.archived = !!src.archived
    if (Object.prototype.hasOwnProperty.call(src, 'archivedAt')) out.archivedAt = Math.max(0, Number(src.archivedAt) || 0)
    if (Object.prototype.hasOwnProperty.call(src, 'unreadAt')) out.unreadAt = Math.max(0, Number(src.unreadAt) || 0)
    if (Object.prototype.hasOwnProperty.call(src, 'lastReadAt')) out.lastReadAt = Math.max(0, Number(src.lastReadAt) || 0)
    if (Object.prototype.hasOwnProperty.call(src, 'alias')) out.alias = String(src.alias || '').trim().slice(0, 60)
    return out
  }
  // UI 状态会话键：本地会话 s-xxx、原生会话 s-nat-<piId>，以及直接 pi 会话 id
  function isUiSessionKey(key) {
    const k = String(key || '')
    if (isSafeId(k) || PI_SESSION_ID_RE.test(k)) return true
    return /^s-nat-(?:pideck-[a-z0-9]{4,40}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.test(k)
  }

  function uiUpdate(patch) {
    const p = (patch && typeof patch === 'object') ? patch : {}
    const next = uiGet()
    if (p.projects && typeof p.projects === 'object' && !Array.isArray(p.projects)) {
      let n = 0
      for (const [key, value] of Object.entries(p.projects)) {
        if (n++ >= 500) break
        if (typeof key !== 'string' || !key.trim() || key.length > 500 || /[\r\n\0]/.test(key)) continue
        if (key.split(/[\\/]/).includes('..')) continue
        next.projects[key] = { ...(next.projects[key] || {}), ...sanitizeProjectPatch(value) }
      }
    }
    if (p.sessions && typeof p.sessions === 'object' && !Array.isArray(p.sessions)) {
      let n = 0
      for (const [key, value] of Object.entries(p.sessions)) {
        if (n++ >= 500) break
        if (!isUiSessionKey(key)) continue
        next.sessions[key] = { ...(next.sessions[key] || {}), ...sanitizeSessionPatch(value) }
      }
    }
    next.updatedAt = Date.now()
    try {
      let bytes = Buffer.byteLength(JSON.stringify(next), 'utf8')
      if (bytes > MAX_UI_STATE_BYTES) {
        // 超限时优先丢弃已归档、最久未读的会话标记，保证剩余 UI 状态仍能落盘
        const sessions = next.sessions || {}
        const score = m => (m && m.archived ? -1e15 : 0) + (Number(m && m.lastReadAt) || 0) + (Number(m && m.archivedAt) || 0) / 1e6
        const ids = Object.keys(sessions).sort((a, b) => score(sessions[a]) - score(sessions[b]))
        for (const id of ids) {
          if (bytes <= MAX_UI_STATE_BYTES) break
          bytes -= Buffer.byteLength(JSON.stringify(id) + ':' + JSON.stringify(sessions[id]) + ',', 'utf8')
          delete sessions[id]
          next.trimmedAt = Date.now()
        }
        let finalBytes = Buffer.byteLength(JSON.stringify(next), 'utf8')
        while (finalBytes > MAX_UI_STATE_BYTES && Object.keys(sessions).length) {
          delete sessions[Object.keys(sessions).pop()]
          finalBytes = Buffer.byteLength(JSON.stringify(next), 'utf8')
        }
        if (finalBytes > MAX_UI_STATE_BYTES) return false
      }
    } catch (_) { return false }
    try { fs.mkdirSync(root, { recursive: true }) } catch (_) {}
    return localStore.writeJsonAtomic(uiStateFile, next, { mode: 0o600 })
  }

  // ---------- pi 原生 .jsonl 会话互通（只读扫描已授权工作区） ----------
  const nativeCache = new Map()
  const titleCache = new Map()
  function normPath(p) {
    return String(p || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
  }
  function blocksText(content) {
    if (typeof content === 'string') return content
    if (!Array.isArray(content)) return ''
    return content.filter(b => b && b.type === 'text' && typeof b.text === 'string').map(b => b.text).join('\n')
  }
  // 只读会话头（id/cwd/时间）：目录扫描阶段不读取正文标题
  function readNativeMeta(file) {
    let st
    try { st = fs.statSync(file) } catch (_) { return null }
    const cached = nativeCache.get(file)
    if (cached && cached.mtime === st.mtimeMs && cached.size === st.size) return cached
    let header = null
    let fd = null
    try {
      fd = fs.openSync(file, 'r')
      const buf = Buffer.alloc(64 * 1024)
      const n = fs.readSync(fd, buf, 0, buf.length, 0)
      const first = buf.slice(0, n).toString('utf8').split(/\r?\n/).find(Boolean)
      const rec = first ? JSON.parse(first) : null
      if (rec && rec.type === 'session') {
        header = { id: String(rec.id || ''), cwd: String(rec.cwd || ''), createdAt: Date.parse(rec.timestamp || '') || 0 }
      }
    } catch (_) { header = null }
    finally { if (fd != null) { try { fs.closeSync(fd) } catch (_) {} } }
    if (!header || !header.id || !header.cwd) return null
    const entry = {
      file,
      id: header.id,
      cwd: header.cwd,
      createdAt: header.createdAt,
      updatedAt: st.mtimeMs || 0,
      mtime: st.mtimeMs,
      size: st.size,
    }
    nativeCache.set(file, entry)
    return entry
  }
  // 仅对通过 cwd 过滤的会话读取标题与消息数（最多 512KB）
  function readNativeTitle(file, meta) {
    const cached = titleCache.get(file)
    if (cached && cached.mtime === meta.mtime && cached.size === meta.size) return cached
    let title = ''
    let count = 0
    let fd = null
    try {
      fd = fs.openSync(file, 'r')
      const buf = Buffer.alloc(512 * 1024)
      const n = fs.readSync(fd, buf, 0, buf.length, 0)
      for (const line of buf.slice(0, n).toString('utf8').split(/\r?\n/)) {
        if (!line.trim()) continue
        let rec
        try { rec = JSON.parse(line) } catch (_) { continue }
        if (rec.type !== 'message' || !rec.message) continue
        const role = rec.message.role
        if (role !== 'user' && role !== 'assistant') continue
        count++
        if (title || role !== 'user') continue
        const text = blocksText(rec.message.content).replace(/\s+/g, ' ').trim()
        if (text) title = text.slice(0, 40) + (text.length > 40 ? '…' : '')
      }
    } catch (_) {}
    finally { if (fd != null) { try { fs.closeSync(fd) } catch (_) {} } }
    const out = { mtime: meta.mtime, size: meta.size, title, count }
    titleCache.set(file, out)
    return out
  }
  function walkNative(dir, depth, out) {
    if (depth > 3 || out.length >= MAX_NATIVE_FILES) return
    let names = []
    try { names = fs.readdirSync(dir, { withFileTypes: true }) } catch (_) { return }
    for (const ent of names) {
      if (out.length >= MAX_NATIVE_FILES) break
      const p = path.join(dir, ent.name)
      if (ent.isDirectory()) { walkNative(p, depth + 1, out); continue }
      if (!ent.isFile() || !ent.name.endsWith('.jsonl')) continue
      const h = readNativeMeta(p)
      if (h) out.push(h)
    }
  }
  function scanNative(cwds) {
    const files = []
    walkNative(piSessionsRoot, 0, files)
    const byId = new Map()
    for (const f of files) {
      if (Array.isArray(cwds) && !cwdAllowed(f.cwd, cwds)) continue
      const prev = byId.get(f.id)
      if (!prev || f.updatedAt >= prev.updatedAt) byId.set(f.id, f)
    }
    return [...byId.values()].sort((a, b) => b.updatedAt - a.updatedAt)
  }
  function cwdAllowed(cwd, cwds) {
    const n = normPath(cwd)
    for (const raw of (cwds || [])) {
      const r = normPath(raw)
      if (!r) continue
      if (n === r || n.startsWith(r + '/')) return true
    }
    return false
  }
  function nativeList(cwds) {
    const roots = Array.isArray(cwds) ? cwds : []
    const out = []
    for (const f of scanNative(roots)) {
      const t = readNativeTitle(f.file, f) || { title: '', count: 0 }
      out.push({
        id: 's-nat-' + f.id,
        native: true,
        piSessionId: f.id,
        cwd: f.cwd,
        title: t.title || `会话 ${f.id.slice(-6)}`,
        messageCount: t.count || 0,
        createdAt: f.createdAt,
        updatedAt: f.updatedAt,
        mode: 'workbench',
      })
      if (out.length >= 500) break
    }
    return out
  }
  function parseNativeSession(file, header) {
    let text = ''
    try {
      const st = fs.statSync(file)
      if (st.size > MAX_SESSION_BYTES) return null
      text = fs.readFileSync(file, 'utf8')
    } catch (_) { return null }
    const messages = []
    const toolById = new Map()
    const config = {}
    for (const line of text.split(/\r?\n/)) {
      if (!line.trim()) continue
      let rec
      try { rec = JSON.parse(line) } catch (_) { continue }
      if (rec.type === 'model_change') {
        const modelId = String(rec.modelId || '')
        config.model = rec.provider ? `${rec.provider}/${modelId}` : modelId
        continue
      }
      if (rec.type === 'thinking_level_change') { config.thinking = String(rec.thinkingLevel || ''); continue }
      if (rec.type !== 'message' || !rec.message) continue
      const m = rec.message
      const mid = String(rec.id || '')
      if (m.role === 'system') continue
      if (m.role === 'user') {
        messages.push({ id: mid, role: 'user', text: blocksText(m.content) })
        continue
      }
      if (m.role === 'assistant') {
        const thinking = Array.isArray(m.content)
          ? m.content.filter(b => b && b.type === 'thinking').map(b => String(b.thinking || b.text || '')).join('\n')
          : ''
        const tools = (Array.isArray(m.content) ? m.content : [])
          .filter(b => b && b.type === 'toolCall')
          .map(b => ({ id: String(b.id || ''), name: String(b.name || ''), args: b.arguments || {} }))
        const msg = {
          id: mid,
          role: 'assistant',
          text: blocksText(m.content),
          thinking,
          tools,
          usage: m.usage || null,
          durationMs: Number(m.durationMs) || 0,
        }
        messages.push(msg)
        for (const t of tools) if (t.id) toolById.set(t.id, t)
        continue
      }
      if (m.role === 'toolResult') {
        const t = toolById.get(String(m.toolCallId || ''))
        if (t) {
          t.result = blocksText(m.content)
          if (m.isError) t.isError = true
          if (Number(m.durationMs)) t.durationMs = Number(m.durationMs)
        }
        continue
      }
    }
    const titleMsg = messages.find(m => m.role === 'user' && m.text && m.text.trim())
    return {
      id: 's-nat-' + header.id,
      native: true,
      piSessionId: header.id,
      cwd: header.cwd,
      title: titleMsg ? String(titleMsg.text).replace(/\s+/g, ' ').slice(0, 40) : `会话 ${header.id.slice(-6)}`,
      messages,
      config,
      mode: 'workbench',
      createdAt: header.createdAt,
      updatedAt: header.updatedAt,
    }
  }
  function nativeRead(piSessionId, cwds) {
    const id = String(piSessionId || '').replace(/^s-nat-/, '')
    if (!PI_SESSION_ID_RE.test(id)) return { ok: false, error: '会话 ID 无效' }
    for (const f of scanNative()) {
      if (f.id !== id) continue
      if (Array.isArray(cwds) && !cwdAllowed(f.cwd, cwds)) return { ok: false, error: '会话不在已授权工作区' }
      const session = parseNativeSession(f.file, f)
      return session ? { ok: true, session } : { ok: false, error: '会话读取失败' }
    }
    return { ok: false, error: '会话文件不存在' }
  }

  // ---------- 有界整轮裁剪：单会话 16k 字符，头 1/4 + 尾 3/4 ----------
  function buildExcerptFromMessages(messages, maxChars) {
    const limit = Math.max(1000, Math.min(MAX_EXCERPT_CHARS, Number(maxChars) || MAX_EXCERPT_CHARS))
    const turns = []
    let cur = null
    for (const m of (messages || [])) {
      if (!m) continue
      if (m.role === 'user') {
        if (cur && (cur.user || cur.assistant)) turns.push(cur)
        cur = { user: String(m.text || '').trim(), assistant: '' }
      } else if (m.role === 'assistant' && cur) {
        const t = String(m.text || '').trim()
        if (t) cur.assistant = cur.assistant ? cur.assistant + '\n' + t : t
      }
    }
    if (cur && (cur.user || cur.assistant)) turns.push(cur)
    const render = list => list.map(t => `用户：${t.user}\n助手：${t.assistant}`.trim()).join('\n\n')
    const total = render(turns).length
    if (total <= limit) return { excerpt: render(turns), truncated: false, turns: turns.length }
    const headBudget = Math.floor(limit / 4)
    const tailBudget = limit - headBudget
    const head = []
    let headLen = 0
    for (const t of turns) {
      const s = render([t])
      if (headLen + s.length > headBudget) break
      head.push(t); headLen += s.length + 2
    }
    const tail = []
    let tailLen = 0
    for (let i = turns.length - 1; i >= 0; i--) {
      const t = turns[i]
      if (head.length && i < head.length) break
      const s = render([t])
      if (tailLen + s.length > tailBudget) break
      tail.unshift(t); tailLen += s.length + 2
    }
    const omitted = Math.max(0, turns.length - head.length - tail.length)
    const excerpt = `${render(head)}\n\n…（省略 ${omitted} 轮）…\n\n${render(tail)}`.slice(0, limit)
    return { excerpt, truncated: true, turns: turns.length, omitted }
  }
  function excerptFor(id, opts) {
    const o = opts || {}
    const key = String(id || '')
    let s = null
    if (key.startsWith('s-nat-')) {
      const r = nativeRead(key, o.cwds)
      if (!r.ok) return { ok: false, error: r.error }
      s = r.session
    } else {
      s = get(key)
    }
    if (!s) return { ok: false, error: '会话不存在' }
    const built = buildExcerptFromMessages(s.messages, o.maxChars)
    return { ok: true, id: key, title: s.title || '', messageCount: (s.messages || []).length, ...built }
  }

  return {
    root, list, get, save, remove, clear,
    uiGet, uiUpdate,
    nativeList, nativeRead, excerptFor,
  }
}

const defaultStore = createWorkbenchStore()

module.exports = {
  ...defaultStore,
  createWorkbenchStore,
  isSafeId,
}

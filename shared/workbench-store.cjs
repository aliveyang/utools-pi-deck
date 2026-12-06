// 工作台本地会话存储：全文与索引仅存本机插件数据目录，不进入云同步
// 目录：<localRoot>/workbench/index.json + sessions/<id>.json
// 主目录写入失败时写入 recovery/<id>.json（本机恢复副本），list/get 会合并读取
const fs = require('node:fs')
const path = require('node:path')
const localStore = require('./local-store.cjs')

const SESSION_ID_RE = /^s-[a-z0-9]{4,60}$/i
const MAX_SESSION_BYTES = 16 * 1024 * 1024
const MAX_INDEX_ENTRIES = 5000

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

  return { root, list, get, save, remove, clear }
}

const defaultStore = createWorkbenchStore()

module.exports = {
  ...defaultStore,
  createWorkbenchStore,
  isSafeId,
}

// 工作台本地会话存储：全文与索引仅存本机插件数据目录，不进入云同步
// 目录：<localRoot>/workbench/index.json + sessions/<id>.json（原子写、0600）
const fs = require('node:fs')
const path = require('node:path')
const localStore = require('./local-store.cjs')

const SESSION_ID_RE = /^s-[a-z0-9]{4,60}$/i
const MAX_SESSION_BYTES = 16 * 1024 * 1024
const MAX_INDEX_ENTRIES = 5000

function isSafeId(id) {
  return SESSION_ID_RE.test(String(id || ''))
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

  function readIndex() {
    try {
      const arr = JSON.parse(fs.readFileSync(indexFile, 'utf8'))
      return Array.isArray(arr) ? arr.filter(e => e && isSafeId(e.id)) : []
    } catch (_) {
      return []
    }
  }

  function writeIndex(list) {
    return localStore.writeJsonAtomic(indexFile, list.slice(0, MAX_INDEX_ENTRIES), { pretty: false, mode: 0o600 })
  }

  function list() {
    return readIndex().map(e => ({ ...e, mode: 'workbench' }))
  }

  function get(id) {
    if (!isSafeId(id)) return null
    try {
      const s = JSON.parse(fs.readFileSync(path.join(sessionDir, id + '.json'), 'utf8'))
      return (s && s.id === id) ? { ...s, mode: 'workbench' } : null
    } catch (_) {
      return null
    }
  }

  function trimToBudget(session) {
    const out = {
      ...session,
      messages: Array.isArray(session.messages) ? session.messages.map(m => ({ ...m })) : [],
    }
    let bytes = Buffer.byteLength(JSON.stringify(out), 'utf8')
    if (bytes <= MAX_SESSION_BYTES) return out
    const TRIM_MARK = '…（本地转录过大，最早消息已裁剪）'
    while (out.messages.length > 1 && bytes > MAX_SESSION_BYTES) {
      out.messages.shift()
      bytes = Buffer.byteLength(JSON.stringify(out), 'utf8')
    }
    if (bytes > MAX_SESSION_BYTES) {
      const last = out.messages[out.messages.length - 1]
      if (last && typeof last.text === 'string') {
        last.text = TRIM_MARK
        if (Array.isArray(last.tools)) {
          for (const t of last.tools) { if (t) { t.args = TRIM_MARK; t.result = TRIM_MARK } }
        }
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

  function save(session) {
    if (!session || typeof session !== 'object' || !isSafeId(session.id)) return false
    const next = trimToBudget({ ...session, mode: 'workbench' })
    if (!next) return false
    try {
      fs.mkdirSync(sessionDir, { recursive: true })
      if (!localStore.writeJsonAtomic(path.join(sessionDir, next.id + '.json'), next, { mode: 0o600 })) return false
    } catch (_) {
      return false
    }
    const idx = readIndex()
    const entry = entryOf(next)
    const i = idx.findIndex(e => e.id === entry.id)
    if (i >= 0) idx[i] = { ...idx[i], ...entry }
    else idx.unshift(entry)
    if (!writeIndex(idx)) return false
    return true
  }

  function remove(id) {
    if (!isSafeId(id)) return null
    const cur = get(id)
    try {
      const p = path.join(sessionDir, id + '.json')
      if (fs.existsSync(p)) fs.unlinkSync(p)
    } catch (_) {}
    writeIndex(readIndex().filter(e => e.id !== id))
    return cur
  }

  function clear() {
    const idx = readIndex()
    for (const e of idx) {
      try {
        const p = path.join(sessionDir, e.id + '.json')
        if (fs.existsSync(p)) fs.unlinkSync(p)
      } catch (_) {}
    }
    writeIndex([])
    return idx
  }

  return { root, list, get, save, remove, clear }
}

const defaultStore = createWorkbenchStore()

module.exports = {
  ...defaultStore,
  createWorkbenchStore,
  isSafeId,
}

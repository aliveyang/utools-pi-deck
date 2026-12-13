// 工作区目录树构建与默认展示规则（纯函数，零依赖）

export const WRAP_EXTS = new Set([
  'md', 'markdown', 'txt', 'text', 'rst', 'adoc',
])
export const NO_WRAP_EXTS = new Set([
  'log', 'js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx', 'vue', 'json', 'css', 'scss',
  'less', 'html', 'py', 'go', 'rs', 'java', 'kt', 'c', 'h', 'cpp', 'sh', 'ps1',
])

function extOf(rel) {
  const m = /\.([A-Za-z0-9]+)$/.exec(String(rel || ''))
  return m ? m[1].toLowerCase() : ''
}

// .md/.txt 默认自动换行；代码与 .log 默认不换行
export function defaultWrap(rel, isDir) {
  if (isDir) return false
  const ext = extOf(rel)
  if (WRAP_EXTS.has(ext)) return true
  if (NO_WRAP_EXTS.has(ext)) return false
  return false
}

export function isMarkdown(rel) {
  const ext = extOf(rel)
  return ext === 'md' || ext === 'markdown'
}

function sortEntries(list) {
  return list.slice().sort((a, b) => {
    if (!!a.dir !== !!b.dir) return a.dir ? -1 : 1
    return String(a.path || '').localeCompare(String(b.path || ''))
  })
}

// 扁平条目 → 嵌套树（root 节点 path=''）
export function buildTree(entries) {
  const root = { name: '', path: '', dir: true, children: [], size: 0, mtime: 0 }
  const dirMap = new Map([['', root]])
  for (const e of sortEntries(Array.isArray(entries) ? entries : [])) {
    if (!e || typeof e.path !== 'string' || !e.path) continue
    const parts = e.path.split('/').filter(Boolean)
    if (!parts.length) continue
    let parentPath = ''
    let parent = root
    for (let i = 0; i < parts.length - 1; i++) {
      const name = parts[i]
      const p = parentPath ? `${parentPath}/${name}` : name
      let node = dirMap.get(p)
      if (!node) {
        node = { name, path: p, dir: true, children: [], size: 0, mtime: 0 }
        dirMap.set(p, node)
        parent.children.push(node)
      }
      parent = node
      parentPath = p
    }
    const leafPath = e.path
    if (!dirMap.has(leafPath)) {
      const node = {
        name: parts[parts.length - 1],
        path: leafPath,
        dir: !!e.dir,
        children: [],
        size: Number(e.size) || 0,
        mtime: Number(e.mtime) || 0,
      }
      dirMap.set(leafPath, node)
      parent.children.push(node)
    }
  }
  const prune = node => {
    node.children = sortEntries(node.children).map(prune)
    return node
  }
  return prune(root)
}

// 搜索时切扁平过滤（仅返回匹配节点，保留匹配目录）
export function flattenFilter(tree, query) {
  const q = String(query || '').trim().toLowerCase()
  const out = []
  const walk = node => {
    for (const child of node.children || []) {
      if (!q || child.path.toLowerCase().includes(q)) {
        out.push({ path: child.path, dir: child.dir, size: child.size, mtime: child.mtime, depth: child.path.split('/').length - 1 })
      }
      if (child.dir) walk(child)
    }
  }
  walk(tree || { children: [] })
  return sortEntries(out)
}

// 展开态 LRU：只保留最近 N 个工作区的展开目录集合
export function rememberExpanded(map, key, set, limit = 20) {
  const next = { ...(map || {}) }
  if (set) next[key] = [...set]
  else delete next[key]
  const keys = Object.keys(next)
  if (keys.length > limit) {
    // 先删最久未更新（对象键顺序近似插入顺序）
    for (const k of keys.slice(0, keys.length - limit)) delete next[k]
  }
  return next
}

export function findNode(tree, pathValue) {
  const target = String(pathValue || '')
  if (!target) return tree
  const parts = target.split('/').filter(Boolean)
  let cur = tree
  for (const part of parts) {
    const next = (cur && cur.children || []).find(c => c.name === part && c.dir)
    if (!next) return null
    cur = next
  }
  return cur
}

export function ancestorsOf(pathValue) {
  const parts = String(pathValue || '').split('/').filter(Boolean)
  const out = ['']
  let cur = ''
  for (let i = 0; i < parts.length - 1; i++) {
    cur = cur ? `${cur}/${parts[i]}` : parts[i]
    out.push(cur)
  }
  return out
}

// 绝对路径 → 当前工作区相对路径；不在工作区内返回 ''（相对路径原样返回）
export function toWorkspaceRel(cwd, value) {
  const root = String(cwd || '').replace(/\\/g, '/').replace(/\/+$/, '')
  const raw = String(value || '').replace(/\\/g, '/').trim()
  if (!raw) return ''
  const isAbs = /^[A-Za-z]:/.test(raw) || raw.startsWith('/')
  if (!isAbs) return raw.replace(/^\.\/+/, '')
  if (!root) return ''
  const a = root.toLowerCase()
  const b = raw.toLowerCase()
  if (b === a) return ''
  if (b.startsWith(a + '/')) return raw.slice(root.length + 1)
  return ''
}

export function fileExtension(rel) {
  return extOf(rel)
}

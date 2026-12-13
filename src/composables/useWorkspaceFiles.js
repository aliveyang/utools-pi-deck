// 工作区文件：目录树、原地编辑草稿、sha256 保存、增删移导入与 Worktree 信息
import { ref, computed } from 'vue'
import { defaultWrap, ancestorsOf, toWorkspaceRel } from '../file-tree.js'

const IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif|bmp|avif)$/i
const MARKDOWN_EXT_RE = /\.(md|markdown)$/i
const EXPANDED_STORE_KEY = 'pideck.wb.expanded'
const EXPANDED_MAX_PROJECTS = 20

function readExpandedStore() {
  try {
    const v = JSON.parse(localStorage.getItem(EXPANDED_STORE_KEY) || '{}')
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {}
  } catch (_) { return {} }
}

function bridge() {
  return (typeof window !== 'undefined' && window.piBridge) ? window.piBridge : null
}

export function useWorkspaceFiles({ getCwd, isRunning, showToast }) {
  const entries = ref([])
  const loading = ref(false)
  const error = ref('')
  const query = ref('')
  const expanded = ref({})
  const editor = ref(null)
  const saving = ref(false)
  const worktree = ref(null)
  const drafts = new Map()
  let treeSeq = 0
  let fileSeq = 0
  let worktreeSeq = 0

  function sameCwd(cwd) { return (getCwd() || '') === (cwd || '') }

  const treePath = computed(() => getCwd() || '')
  const isReadOnly = computed(() => !!isRunning())

  function draftKey(p) { return `${treePath.value}\u0000${p}` }

  function clearDraftsFor(rel) {
    const exact = draftKey(rel)
    const prefix = exact + '/'
    for (const k of [...drafts.keys()]) if (k === exact || k.startsWith(prefix)) drafts.delete(k)
  }

  async function refreshTree() {
    const b = bridge()
    if (!b || !b.listWorkspaceTree) return
    const cwd = getCwd()
    if (cwd == null) { entries.value = []; return }
    const seq = ++treeSeq
    loading.value = true
    error.value = ''
    try {
      const r = await b.listWorkspaceTree(cwd, { maxEntries: 2000, maxDepth: 10 })
      if (seq !== treeSeq || !sameCwd(cwd)) return
      if (r && r.ok) entries.value = Array.isArray(r.entries) ? r.entries : []
      else { entries.value = []; error.value = (r && r.error) || '读取目录失败' }
    } catch (e) {
      if (seq !== treeSeq || !sameCwd(cwd)) return
      entries.value = []
      error.value = String((e && e.message) || e)
    } finally {
      if (seq === treeSeq) loading.value = false
    }
  }

  // 每个工作区只记住展开的目录（LRU 20 个项目），避免重新进入时全部折叠
  function writeExpandedStore(store) {
    const kept = Object.keys(store)
      .sort((a, b) => (Number(store[b] && store[b].at) || 0) - (Number(store[a] && store[a].at) || 0))
      .slice(0, EXPANDED_MAX_PROJECTS)
    const next = {}
    for (const k of kept) next[k] = store[k]
    try { localStorage.setItem(EXPANDED_STORE_KEY, JSON.stringify(next)) } catch (_) {}
  }

  function rememberExpanded() {
    const key = treePath.value
    if (!key) return
    const store = readExpandedStore()
    const dirs = Object.keys(expanded.value).filter(p => expanded.value[p])
    store[key] = { dirs, at: Date.now() }
    writeExpandedStore(store)
  }

  function restoreExpanded() {
    const key = getCwd()
    if (!key) { expanded.value = {}; return }
    const store = readExpandedStore()
    const rec = store[key]
    const next = {}
    if (rec && Array.isArray(rec.dirs)) for (const p of rec.dirs) if (typeof p === 'string' && p) next[p] = true
    expanded.value = next
    if (rec) { rec.at = Date.now(); writeExpandedStore(store) }
  }

  function toggleDir(path) {
    const next = { ...expanded.value }
    next[path] = !next[path]
    expanded.value = next
    rememberExpanded()
  }
  function expandTo(path) {
    const next = { ...expanded.value }
    for (const a of ancestorsOf(path)) if (a) next[a] = true
    expanded.value = next
    rememberExpanded()
  }

  function visibleEntries() {
    const q = query.value.trim().toLowerCase()
    if (q) return entries.value.filter(e => e.path.toLowerCase().includes(q))
    const out = []
    const sorted = entries.value.slice().sort((a, b) => {
      const da = a.path.split('/').length
      const db = b.path.split('/').length
      if (da !== db) return da - db
      if (!!a.dir !== !!b.dir) return a.dir ? -1 : 1
      return a.path.localeCompare(b.path)
    })
    for (const e of sorted) {
      const parts = e.path.split('/')
      let visible = true
      for (let i = 1; i < parts.length; i++) {
        const parent = parts.slice(0, i).join('/')
        const pe = entries.value.find(x => x.path === parent)
        if (pe && pe.dir && !expanded.value[parent]) { visible = false; break }
      }
      if (visible) out.push(e)
    }
    return out
  }

  async function openFile(inputPath) {
    const b = bridge()
    if (!b || !b.readWorkspaceFile) return showToast && showToast('当前环境不支持文件读取')
    const cwd = getCwd()
    if (cwd == null) return
    const path = toWorkspaceRel(cwd, inputPath)
    if (!path) return showToast && showToast('文件不在当前项目内')
    const seq = ++fileSeq
    expandTo(path)
    if (IMAGE_EXT_RE.test(path)) {
      editor.value = { path, cwd, kind: 'image', loading: true, error: '', image: null, wrap: false }
      try {
        const r = await b.readWorkspaceImage(cwd, path)
        if (seq !== fileSeq || !sameCwd(cwd)) return
        editor.value = r && r.ok
          ? { path, cwd, kind: 'image', loading: false, error: '', image: { dataUrl: r.dataUrl, size: r.size }, wrap: false }
          : { path, cwd, kind: 'image', loading: false, error: (r && r.error) || '图片读取失败', image: null, wrap: false }
      } catch (e) {
        if (seq !== fileSeq || !sameCwd(cwd)) return
        editor.value = { path, cwd, kind: 'image', loading: false, error: String((e && e.message) || e), image: null, wrap: false }
      }
      return
    }
    editor.value = { path, cwd, kind: 'text', loading: true, error: '', text: '', sha256: '', mode: MARKDOWN_EXT_RE.test(path) ? 'preview' : 'source', wrap: defaultWrap(path), dirty: false, editable: true, reason: '' }
    try {
      const r = await b.readWorkspaceFile(cwd, path)
      if (seq !== fileSeq || !sameCwd(cwd)) return
      if (!r || !r.ok) {
        editor.value = { ...editor.value, loading: false, error: (r && r.error) || '读取失败' }
        return
      }
      const key = draftKey(path)
      let cached = drafts.get(key)
      // 草稿只在文件仍为编辑时基线时才回填；外部已修改则丢弃旧草稿，避免覆盖新内容
      if (cached && cached.baseSha256 !== r.sha256) { drafts.delete(key); cached = null }
      const base = {
        path,
        cwd,
        kind: 'text',
        loading: false,
        error: '',
        text: cached ? cached.text : r.text,
        sha256: r.sha256,
        baseSha256: r.sha256,
        mode: MARKDOWN_EXT_RE.test(path) ? 'preview' : 'source',
        wrap: defaultWrap(path),
        dirty: !!cached,
        editable: !!r.editable,
        reason: r.reason || '',
        size: r.size,
      }
      editor.value = base
    } catch (e) {
      if (seq !== fileSeq || !sameCwd(cwd)) return
      editor.value = { ...editor.value, loading: false, error: String((e && e.message) || e) }
    }
  }

  function setMode(mode) {
    if (!editor.value || editor.value.kind !== 'text') return
    editor.value = { ...editor.value, mode }
  }
  function toggleWrap() {
    if (!editor.value) return
    editor.value = { ...editor.value, wrap: !editor.value.wrap }
  }
  function updateText(text) {
    if (!editor.value || editor.value.kind !== 'text') return
    const next = { ...editor.value, text: String(text == null ? '' : text), dirty: true }
    editor.value = next
    drafts.set(draftKey(next.path), { text: next.text, baseSha256: next.baseSha256 })
  }
  function closeEditor() {
    editor.value = null
  }

  async function saveFile() {
    const b = bridge()
    const ed = editor.value
    if (!b || !b.writeWorkspaceFile || !ed || ed.kind !== 'text') return
    if (isReadOnly.value) return showToast && showToast('Agent 正在运行，文件编辑暂时只读')
    const cwd = getCwd()
    if (ed.cwd && !sameCwd(ed.cwd)) return showToast && showToast('已切换工作区，请重新打开文件后再保存')
    saving.value = true
    const targetPath = ed.path
    try {
      const r = await b.writeWorkspaceFile(cwd, targetPath, { text: ed.text, baseSha256: ed.baseSha256 || ed.sha256 })
      if (r && r.ok) {
        drafts.delete(draftKey(targetPath))
        // 保存期间可能已切换文件或工作区，只回写仍在打开的那个文件
        if (sameCwd(cwd) && editor.value && editor.value.path === targetPath) {
          editor.value = { ...editor.value, baseSha256: r.sha256, sha256: r.sha256, dirty: false, size: r.size }
        }
        showToast && showToast('已保存 ' + targetPath)
        refreshTree()
        return true
      }
      if (r && r.conflict) {
        showToast && showToast('文件已被外部修改，请重新打开后再编辑')
        return false
      }
      showToast && showToast('保存失败：' + ((r && r.error) || '未知错误'))
      return false
    } catch (e) {
      showToast && showToast('保存失败：' + String((e && e.message) || e))
      return false
    } finally {
      saving.value = false
    }
  }

  async function createEntry(rel, type, text) {
    const b = bridge()
    if (!b || !b.createWorkspaceEntry) return false
    try {
      const r = await b.createWorkspaceEntry(getCwd(), rel, { type, text })
      if (r && r.ok) {
        showToast && showToast(`已创建${type === 'dir' ? '文件夹' : '文件'} ${rel}`)
        await refreshTree()
        expandTo(rel)
        if (type !== 'dir') await openFile(rel)
        return true
      }
      showToast && showToast('创建失败：' + ((r && r.error) || '未知错误'))
    } catch (e) {
      showToast && showToast('创建失败：' + String((e && e.message) || e))
    }
    return false
  }

  async function moveEntry(from, to) {
    const b = bridge()
    if (!b || !b.moveWorkspaceEntry) return false
    try {
      const r = await b.moveWorkspaceEntry(getCwd(), from, to)
      if (r && r.ok) {
        const fromKey = draftKey(from)
        const moved = drafts.get(fromKey)
        if (moved) { drafts.delete(fromKey); drafts.set(draftKey(r.to), moved) }
        if (editor.value && editor.value.path === from) editor.value = { ...editor.value, path: r.to }
        showToast && showToast(`已重命名 ${from} → ${r.to}`)
        await refreshTree()
        return true
      }
      showToast && showToast('重命名失败：' + ((r && r.error) || '未知错误'))
    } catch (e) {
      showToast && showToast('重命名失败：' + String((e && e.message) || e))
    }
    return false
  }

  async function deleteEntry(rel, opts) {
    const b = bridge()
    if (!b || !b.deleteWorkspaceEntry) return false
    try {
      let r = await b.deleteWorkspaceEntry(getCwd(), rel, opts || {})
      if (r && r.needsPermanentConfirm && !(opts && opts.permanent)) {
        return { needsPermanentConfirm: true }
      }
      if (r && r.ok) {
        if (editor.value && editor.value.path === rel) editor.value = null
        clearDraftsFor(rel)
        showToast && showToast(r.trashed ? '已移入系统回收站' : '已永久删除 ' + rel)
        await refreshTree()
        return true
      }
      showToast && showToast('删除失败：' + ((r && r.error) || '未知错误'))
    } catch (e) {
      showToast && showToast('删除失败：' + String((e && e.message) || e))
    }
    return false
  }

  async function importFiles(srcPaths, dirRel, strategy) {
    const b = bridge()
    if (!b || !b.importWorkspaceFiles) return null
    try {
      const r = await b.importWorkspaceFiles(getCwd(), dirRel || '', srcPaths, { strategy: strategy || 'ask' })
      if (r && r.ok) {
        showToast && showToast(`已导入 ${r.imported.length} 个文件${r.skipped.length ? `，跳过 ${r.skipped.length} 个` : ''}`)
        await refreshTree()
      }
      return r
    } catch (e) {
      showToast && showToast('导入失败：' + String((e && e.message) || e))
      return { ok: false, error: String((e && e.message) || e) }
    }
  }

  async function loadWorktree() {
    const b = bridge()
    if (!b || !b.gitWorktreeList) { worktree.value = null; return }
    const cwd = getCwd()
    const seq = ++worktreeSeq
    try {
      const r = await b.gitWorktreeList(cwd)
      if (seq !== worktreeSeq || !sameCwd(cwd)) return
      worktree.value = r && r.ok ? r : null
    } catch (_) {
      if (seq === worktreeSeq && sameCwd(cwd)) worktree.value = null
    }
  }

  async function addWorktree(parentDir, branch, createBranch) {
    const b = bridge()
    if (!b || !b.gitWorktreeAdd) return { ok: false, error: '当前环境不支持 Worktree' }
    const r = await b.gitWorktreeAdd(getCwd(), parentDir, branch, { createBranch })
    if (r && r.ok) { showToast && showToast('已创建 Worktree：' + r.path); loadWorktree() }
    return r || { ok: false }
  }

  async function removeWorktree(targetPath, force) {
    const b = bridge()
    if (!b || !b.gitWorktreeRemove) return { ok: false, error: '当前环境不支持 Worktree' }
    const r = await b.gitWorktreeRemove(getCwd(), targetPath, { force })
    if (r && r.ok) { showToast && showToast('已移除 Worktree'); loadWorktree() }
    return r || { ok: false }
  }

  function revealFile(rel) {
    const b = bridge()
    const cwd = getCwd()
    if (!b || !b.revealWorkspacePath) return showToast && showToast('当前环境不支持在文件夹中定位')
    const path = toWorkspaceRel(cwd, rel)
    if (!path) return showToast && showToast('文件不在当前项目内')
    let ok = false
    try { ok = b.revealWorkspacePath(cwd, path) } catch (_) { ok = false }
    if (!ok) showToast && showToast('定位失败：仅支持已授权工作区内的路径')
  }

  function resetForCwd() {
    treeSeq++
    fileSeq++
    worktreeSeq++
    entries.value = []
    editor.value = null
    expanded.value = {}
    query.value = ''
    worktree.value = null
    restoreExpanded()
    refreshTree()
    loadWorktree()
  }

  return {
    entries, loading, error, query, expanded, editor, saving, worktree,
    treePath, isReadOnly,
    refreshTree, toggleDir, expandTo, visibleEntries, rememberExpanded, restoreExpanded,
    openFile, revealFile, closeEditor, setMode, toggleWrap, updateText, saveFile,
    createEntry, moveEntry, deleteEntry, importFiles,
    loadWorktree, addWorktree, removeWorktree, resetForCwd,
  }
}

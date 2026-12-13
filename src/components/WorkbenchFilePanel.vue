<script setup>
// 工作区文件面板：目录树 + 原地编辑（sha256 乐观锁）+ 新建/重命名/删除/导入 + Worktree 信息
import { ref, computed, watch, nextTick, onMounted, onUnmounted } from 'vue'
import Icon from './Icon.vue'
import { formatText } from '../format.js'
import { fmtSize } from '../constants.js'

const props = defineProps({
  files: { type: Object, required: true },
  sessionRunning: { type: Boolean, default: false },
  cwdLabel: { type: String, default: '~' },
  changeMsg: { type: Object, default: null },
})

const emit = defineEmits(['insert-at', 'notify'])

const newOpen = ref(false)
const newType = ref('file')
const newName = ref('')
const renaming = ref('')
const renameValue = ref('')
const deleting = ref('')
const permanentAsk = ref('')
const permanentCancelRef = ref(null)
watch(permanentAsk, v => {
  if (v) nextTick(() => { const el = permanentCancelRef.value; if (el) el.focus() })
})
const importConflicts = ref(null)
const importedPaths = ref([])
const dragDepth = ref(0)
const dropActive = computed(() => dragDepth.value > 0)
const worktreeOpen = ref(false)
const wtBranch = ref('')
const wtCreate = ref(true)
const wtRemoving = ref('')
const wtForceAsk = ref('')

const entries = computed(() => props.files.entries.value || [])
const loading = computed(() => props.files.loading.value)
const error = computed(() => props.files.error.value)
const query = computed({
  get: () => props.files.query.value,
  set: v => { props.files.query.value = v },
})
const editor = computed(() => props.files.editor.value)
const saving = computed(() => props.files.saving.value)
const worktree = computed(() => props.files.worktree.value)
const readOnly = computed(() => props.sessionRunning || (editor.value && editor.value.kind === 'text' && editor.value.editable === false))

const changeMap = computed(() => {
  const m = new Map()
  const files = (props.changeMsg && props.changeMsg.gitChanges && props.changeMsg.gitChanges.files) || []
  for (const f of files) m.set(f.path, f.untracked ? 'A' : 'M')
  return m
})

const visible = computed(() => props.files.visibleEntries())
const previewHtml = computed(() => formatText(editor.value && editor.value.text || ''))

async function refresh() { await props.files.refreshTree() }
function toggleDir(e) { props.files.toggleDir(e.path) }
async function openFile(e) { await props.files.openFile(e.path) }
function back() { props.files.closeEditor() }
function setMode(m) { props.files.setMode(m) }
function toggleWrap() { props.files.toggleWrap() }
function onEditInput(e) { props.files.updateText(e.target.value) }
async function save() {
  const ok = await props.files.saveFile()
  if (ok) emit('notify', '已保存')
}
function onEditorKeydown(e) {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); save() }
  if (e.key === 'Tab') {
    e.preventDefault()
    const el = e.target
    const s = el.selectionStart, t = el.selectionEnd
    const v = el.value
    const indent = '  '
    props.files.updateText(v.slice(0, s) + indent + v.slice(t))
    nextTick(() => { el.selectionStart = el.selectionEnd = s + indent.length })
  }
}
function insertAt(path) { emit('insert-at', path) }

function startNew(type) {
  newOpen.value = true
  newType.value = type
  newName.value = ''
  nextTick(() => {
    const el = document.querySelector('.new-entry-input')
    if (el) el.focus()
  })
}
async function submitNew() {
  const name = newName.value.trim()
  if (!name) return
  const prefix = currentDir()
  const rel = prefix ? `${prefix}/${name}` : name
  const ok = await props.files.createEntry(rel, newType.value)
  if (ok) { newOpen.value = false; newName.value = '' }
}
function currentDir() {
  if (!editor.value) return ''
  const parts = editor.value.path.split('/')
  parts.pop()
  return parts.join('/')
}
function startRename(e) {
  renaming.value = e.path
  renameValue.value = e.name || e.path.split('/').pop()
  nextTick(() => {
    const el = document.querySelector('.rename-entry-input')
    if (el) el.select()
  })
}
async function submitRename(e) {
  const v = renameValue.value.trim()
  renaming.value = ''
  if (!v || v === e.name) return
  const parts = e.path.split('/')
  parts.pop()
  const to = parts.length ? `${parts.join('/')}/${v}` : v
  await props.files.moveEntry(e.path, to)
}
async function askDelete(e) {
  if (deleting.value !== e.path) {
    deleting.value = e.path
    permanentAsk.value = ''
    return
  }
  deleting.value = ''
  const r = await props.files.deleteEntry(e.path, {})
  if (r && r.needsPermanentConfirm) permanentAsk.value = e.path
}
async function confirmPermanent(path) {
  permanentAsk.value = ''
  await props.files.deleteEntry(path, { permanent: true })
}
async function beginImport() {
  if (!window.piBridge || !window.piBridge.pickFiles) return emit('notify', '当前环境不支持文件选择')
  const picked = window.piBridge.pickFiles()
  if (!Array.isArray(picked) || !picked.length) return
  const dir = currentDir()
  const r = await props.files.importFiles(picked, dir, 'ask')
  if (r && r.needDecision) importConflicts.value = { paths: picked, dir, conflicts: r.conflicts }
  else if (r && r.ok) importedPaths.value = (r.imported || []).slice(0, 30)
}
async function resolveImport(strategy) {
  const c = importConflicts.value
  importConflicts.value = null
  if (!c) return
  const r = await props.files.importFiles(c.paths, c.dir, strategy)
  if (r && r.ok) importedPaths.value = (r.imported || []).slice(0, 30)
}
function insertImported(path) {
  emit('insert-at', path)
  emit('notify', '已插入 @' + path)
}
function hasDroppedFiles(e) {
  const t = e && e.dataTransfer && e.dataTransfer.types
  return !!(t && Array.from(t).includes('Files'))
}
let lastDropHandled = 0
function onDragEnter(e) {
  if (!hasDroppedFiles(e)) return
  e.preventDefault()
  dragDepth.value++
}
function onDragOver(e) {
  if (!hasDroppedFiles(e)) return
  e.preventDefault()
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'
}
function onDragLeave(e) {
  if (!hasDroppedFiles(e) && !(e && e.dataTransfer)) return
  dragDepth.value = Math.max(0, dragDepth.value - 1)
}
function onDrop(e) {
  if (!hasDroppedFiles(e)) return
  e.preventDefault()
  dragDepth.value = 0
  // uTools 内由 preload 的真实拖入事件登记路径并通过 pideck:workspace-drop 通知
  setTimeout(() => {
    if (Date.now() - lastDropHandled < 400) return
    emit('notify', '未能导入拖入的文件：仅支持普通文件（目录会被忽略）')
  }, 0)
}
async function onWorkspaceDropEvent() {
  const b = window.piBridge
  const paths = b && typeof b.takeDroppedFiles === 'function' ? (b.takeDroppedFiles() || []) : []
  if (!paths.length) return
  lastDropHandled = Date.now()
  const dir = currentDir()
  const r = await props.files.importFiles(paths, dir, 'ask')
  if (r && r.needDecision) importConflicts.value = { paths, dir, conflicts: r.conflicts }
  else if (r && r.ok) importedPaths.value = (r.imported || []).slice(0, 30)
}
onMounted(() => document.addEventListener('pideck:workspace-drop', onWorkspaceDropEvent))
onUnmounted(() => document.removeEventListener('pideck:workspace-drop', onWorkspaceDropEvent))

async function toggleWorktree() {
  worktreeOpen.value = !worktreeOpen.value
  if (worktreeOpen.value) await props.files.loadWorktree()
}
async function addWorktree() {
  const branch = wtBranch.value.trim()
  if (!branch) return emit('notify', '请输入分支名')
  if (!window.piBridge || !window.piBridge.pickFolder) return emit('notify', '当前环境不支持选择目录')
  const parent = window.piBridge.pickFolder()
  if (!parent) return
  const r = await props.files.addWorktree(parent, branch, wtCreate.value)
  if (r && !r.ok) emit('notify', r.error || '创建 Worktree 失败')
  else wtBranch.value = ''
}
async function removeWorktree(w) {
  if (wtRemoving.value !== w.path) { wtRemoving.value = w.path; wtForceAsk.value = ''; return }
  wtRemoving.value = ''
  const r = await props.files.removeWorktree(w.path, false)
  if (r && r.dirty) wtForceAsk.value = w.path
  else if (r && !r.ok) emit('notify', r.error || '移除失败')
}
async function forceRemoveWorktree(path) {
  wtForceAsk.value = ''
  const r = await props.files.removeWorktree(path, true)
  if (r && !r.ok) emit('notify', r.error || '强制移除失败')
}
</script>

<template>
  <div
    class="file-panel" :class="{ 'drop-active': dropActive }" data-pideck-workspace-drop
    @dragenter="onDragEnter" @dragover="onDragOver" @dragleave="onDragLeave" @drop="onDrop"
  >
    <div v-if="dropActive" class="ft-drop-hint">松开以导入到 {{ currentDir() || '工作区根目录' }}</div>
    <template v-if="editor">
      <div class="fe-head">
        <button class="btn-xs" @click="back"><Icon name="back" :size="10" />返回</button>
        <span class="fe-path" :title="editor.path">{{ editor.path }}</span>
        <button class="btn-xs" title="插入 @ 引用" @click="insertAt(editor.path)">@引用</button>
        <template v-if="editor.kind === 'text'">
          <button v-if="editor.mode === 'preview' || editor.mode === 'source'" class="btn-xs" @click="setMode('edit')">编辑</button>
          <button v-else class="btn-xs" @click="setMode('preview')">预览</button>
          <button v-if="editor.mode !== 'source'" class="btn-xs" @click="setMode('source')">源码</button>
          <button class="btn-xs" :class="{ primary: editor.dirty }" :disabled="saving || readOnly" @click="save">保存 Ctrl+S</button>
          <button class="btn-xs" :title="editor.wrap ? '关闭自动换行' : '开启自动换行'" @click="toggleWrap">{{ editor.wrap ? '不换行' : '换行' }}</button>
        </template>
        <button v-else class="btn-xs" title="在文件夹中定位" @click="props.files.revealFile(editor.path)">定位</button>
      </div>

      <div v-if="readOnly" class="fe-readonly">Agent 正在运行或文件不可编辑，当前仅只读查看<span v-if="editor && editor.reason">：{{ editor.reason }}</span></div>
      <div v-if="editor.loading" class="fe-empty">读取中…</div>
      <div v-else-if="editor.error" class="fe-empty">{{ editor.error }}</div>
      <template v-else-if="editor.kind === 'image'">
        <img v-if="editor.image" class="fe-image" :src="editor.image.dataUrl" alt="图片预览" />
        <div v-if="editor.image" class="fe-foot">{{ fmtSize(editor.image.size) }}</div>
      </template>
      <template v-else>
        <textarea
          v-if="editor.mode === 'edit'" class="fe-editor"
          :class="{ nowrap: !editor.wrap }"
          :value="editor.text" :readonly="readOnly"
          @input="onEditInput" @keydown="onEditorKeydown"
        ></textarea>
        <pre v-else-if="editor.mode === 'preview'" class="fe-preview" :class="{ nowrap: !editor.wrap }" v-html="previewHtml"></pre>
        <pre v-else class="fe-source" :class="{ nowrap: !editor.wrap }">{{ editor.text }}</pre>
        <div class="fe-foot">
          <span>{{ editor.dirty ? '未保存' : '已保存' }}</span>
          <span v-if="editor.size != null">{{ fmtSize(editor.size) }}</span>
          <span class="spacer"></span>
          <span>UTF-8 · sha256 乐观锁</span>
        </div>
      </template>
    </template>

    <template v-else>
      <div class="ft-toolbar">
        <input v-model="query" class="ft-search" placeholder="过滤工作区文件…" />
        <button class="btn-xs" title="刷新" @click="refresh"><Icon name="refresh" :size="10" /></button>
        <button class="btn-xs" title="新建文件" @click="startNew('file')">+ 文件</button>
        <button class="btn-xs" title="新建文件夹" @click="startNew('dir')">+ 目录</button>
        <button class="btn-xs" title="导入文件" @click="beginImport">导入</button>
      </div>

      <div v-if="newOpen" class="ft-new">
        <span class="ft-new-dir">{{ currentDir() || '工作区根目录' }}/</span>
        <input v-model="newName" class="new-entry-input" :placeholder="newType === 'dir' ? '新文件夹名' : '新文件名'" @keydown.enter.prevent="submitNew" @keydown.esc.prevent="newOpen = false" />
        <button class="btn-xs" @click="submitNew">创建</button>
        <button class="btn-xs" @click="newOpen = false">取消</button>
      </div>

      <div v-if="importConflicts" class="ft-conflict">
        <span>有 {{ importConflicts.conflicts.length }} 个同名文件：</span>
        <code>{{ importConflicts.conflicts[0] }}</code>
        <span class="spacer"></span>
        <button class="btn-xs primary" @click="resolveImport('replace')">替换</button>
        <button class="btn-xs" @click="resolveImport('skip')">跳过</button>
      </div>

      <div v-if="importedPaths.length" class="ft-imported">
        <span class="ft-imported-label">已导入 {{ importedPaths.length }} 个，点击插入：</span>
        <button v-for="p in importedPaths" :key="p" class="ft-import-chip" :title="'插入 @' + p" @click="insertImported(p)">@{{ p }}</button>
        <button class="btn-xs" title="关闭" @click="importedPaths = []">×</button>
      </div>

      <div v-if="loading" class="fe-empty">加载中…</div>
      <div v-else-if="error" class="fe-empty">{{ error }}</div>
      <div v-else-if="!visible.length" class="fe-empty">{{ query ? '没有匹配文件' : '工作区暂无文件' }}</div>
      <div v-else class="ft-tree">
        <div
          v-for="e in visible" :key="e.path" class="ft-row"
          :style="{ paddingLeft: (6 + (query ? 0 : (e.path.split('/').length - 1) * 12)) + 'px' }"
          @dblclick="e.dir ? toggleDir(e) : openFile(e)"
        >
          <button v-if="e.dir" class="chev" :class="{ open: props.files.expanded.value[e.path] }" @click.stop="toggleDir(e)">
            <Icon name="chevron" :size="9" />
          </button>
          <span v-else class="ft-spacer"></span>
          <Icon :name="e.dir ? 'folder' : 'file'" :size="10" class="ft-ico" />
          <input
            v-if="renaming === e.path" v-model="renameValue" class="rename-entry-input"
            @click.stop @keydown.enter.prevent="submitRename(e)" @keydown.esc.prevent="renaming = ''" @blur="submitRename(e)"
          />
          <span v-else class="ft-name" :title="e.path" @click="e.dir ? toggleDir(e) : openFile(e)">{{ e.name || e.path.split('/').pop() }}</span>
          <span v-if="changeMap.get(e.path)" class="ft-git" :class="changeMap.get(e.path) === 'A' ? 'a' : 'm'">{{ changeMap.get(e.path) }}</span>
          <span class="ft-acts">
            <button class="ft-act" title="插入 @ 引用" @click.stop="insertAt(e.path)">@</button>
            <button class="ft-act" title="重命名" @click.stop="startRename(e)">改名</button>
            <button class="ft-act del" :title="deleting === e.path ? '再点一次确认删除' : '删除'" @click.stop="askDelete(e)">{{ deleting === e.path ? '确认' : '删' }}</button>
          </span>
          <span v-if="permanentAsk === e.path" class="ft-perm">
            <span>回收站不可用</span>
            <button class="btn-xs danger" @click.stop="confirmPermanent(e.path)">永久删除</button>
            <button class="btn-xs" ref="permanentCancelRef" @click.stop="permanentAsk = ''">取消</button>
          </span>
        </div>
      </div>

      <div class="wt-block">
        <button class="wt-head" @click="toggleWorktree">
          <Icon name="branch" :size="10" />
          <span>Git Worktree</span>
          <span v-if="worktree && worktree.current" class="wt-cur">{{ worktree.current }}</span>
          <span class="spacer"></span>
          <Icon name="chevron" :size="9" :class="['wt-chev', { open: worktreeOpen }]" />
        </button>
        <template v-if="worktreeOpen">
          <div v-if="!worktree" class="fe-empty">非 Git 仓库或无法读取 Worktree</div>
          <template v-else>
            <div v-for="w in worktree.worktrees" :key="w.path" class="wt-row">
              <span class="wt-branch">{{ w.branch || (w.detached ? '(detached)' : '(bare)') }}</span>
              <span class="wt-path" :title="w.path">{{ w.path }}</span>
              <button v-if="!w.main && !w.bare" class="ft-act del" :title="wtRemoving === w.path ? '再点一次确认移除' : '移除 Worktree'" @click="removeWorktree(w)">{{ wtRemoving === w.path ? '确认' : '移除' }}</button>
              <span v-if="wtForceAsk === w.path" class="wt-force">
                <span>含未提交修改</span>
                <button class="btn-xs danger" @click="forceRemoveWorktree(w.path)">强制移除</button>
                <button class="btn-xs" @click="wtForceAsk = ''">取消</button>
              </span>
            </div>
            <div class="wt-add">
              <input v-model="wtBranch" class="ft-search" placeholder="新分支名，如 feat/x" />
              <label class="wt-check"><input v-model="wtCreate" type="checkbox" />新建分支</label>
              <button class="btn-xs primary" @click="addWorktree">选择父目录并创建</button>
            </div>
          </template>
        </template>
      </div>
    </template>
  </div>
</template>

<style scoped>
.file-panel { display: flex; flex-direction: column; gap: 8px; min-height: 0; position: relative; }
.file-panel.drop-active { outline: 1px dashed var(--accent); outline-offset: 3px; border-radius: 8px; }
.ft-drop-hint {
  position: absolute; inset: 6px; z-index: 25; display: flex; align-items: center; justify-content: center;
  border-radius: 8px; background: var(--accent-soft); color: var(--accent); font-size: 12px;
  border: 1px dashed var(--accent); pointer-events: none;
}
.ft-toolbar { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; }
.ft-search { flex: 1; min-width: 80px; height: 26px; padding: 0 8px; border: 1px solid var(--line); border-radius: 5px; background: var(--surface); font-size: 11.5px; outline: 0; color: var(--ink); }
.ft-search:focus { border-color: var(--accent); background: var(--paper); }
.btn-xs { padding: 3px 8px; border-radius: 5px; font-size: 10.5px; border: 1px solid var(--line-2); background: var(--paper); color: var(--ink); white-space: nowrap; }
.btn-xs:hover { border-color: var(--accent); color: var(--accent); }
.btn-xs.primary { background: var(--accent); color: var(--on-accent); border-color: var(--accent); }
.btn-xs.danger { color: var(--danger); border-color: rgba(179,55,44,.4); }
.btn-xs:disabled { opacity: .5; }
.ft-new { display: flex; align-items: center; gap: 5px; font-size: 10.5px; color: var(--ink-3); }
.ft-new-dir { font-family: var(--mono); max-width: 120px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.new-entry-input, .rename-entry-input { min-width: 0; flex: 1; height: 22px; font-size: 11px; border: 1px solid var(--accent); border-radius: 4px; background: var(--raised); outline: 0; padding: 0 4px; }
.ft-conflict { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; font-size: 10.5px; color: var(--warn-ink); background: var(--warn-soft); border: 1px solid var(--warn-line); border-radius: 6px; padding: 5px 7px; }
.ft-conflict code { font-size: 10px; color: var(--ink-2); }
.ft-imported { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; font-size: 10.5px; color: var(--ink-2); background: var(--surface-2); border: 1px solid var(--line); border-radius: 6px; padding: 5px 7px; }
.ft-imported-label { color: var(--ink-3); }
.ft-import-chip { padding: 1px 6px; border-radius: 4px; border: 1px solid var(--line-2); background: var(--raised); color: var(--accent); font-family: var(--mono); font-size: 10px; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ft-import-chip:hover { border-color: var(--accent); }
.ft-tree { display: flex; flex-direction: column; gap: 1px; max-height: 42vh; overflow-y: auto; }
.ft-row { display: flex; align-items: center; gap: 5px; min-height: 25px; padding: 0 6px; border-radius: 5px; font-size: 11.5px; color: var(--ink-2); cursor: pointer; position: relative; }
.ft-row:hover { background: var(--surface-2); color: var(--ink); }
.ft-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: var(--mono); font-size: 11px; }
.chev { width: 12px; height: 12px; display: inline-flex; align-items: center; justify-content: center; flex: none; color: var(--ink-3); }
.chev :deep(svg) { transition: transform .15s; }
.chev.open :deep(svg) { transform: rotate(90deg); }
.ft-spacer { width: 12px; flex: none; }
.ft-ico { color: var(--ink-3); flex: none; }
.ft-git { font-family: var(--mono); font-size: 10px; font-weight: 600; flex: none; }
.ft-git.m { color: var(--warn-ink); }
.ft-git.a { color: var(--ok); }
.ft-acts { display: none; align-items: center; gap: 2px; flex: none; }
.ft-row:hover .ft-acts { display: inline-flex; }
.ft-act { padding: 1px 4px; border-radius: 4px; font-size: 10px; color: var(--ink-2); background: var(--raised); border: 1px solid var(--line); }
.ft-act:hover { color: var(--accent); border-color: var(--accent); }
.ft-act.del:hover { color: var(--danger); border-color: var(--danger); }
.ft-perm { position: absolute; right: 4px; top: 26px; z-index: 3; display: flex; align-items: center; gap: 4px; background: var(--raised); border: 1px solid var(--warn-line); border-radius: 5px; padding: 3px 5px; font-size: 10px; color: var(--warn-ink); box-shadow: 0 4px 14px rgba(0,0,0,.12); }
.fe-head { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; }
.fe-path { font-family: var(--mono); font-size: 11px; color: var(--ink); font-weight: 500; flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.fe-readonly { font-size: 10.5px; color: var(--warn-ink); background: var(--warn-soft); border: 1px solid var(--warn-line); border-radius: 5px; padding: 5px 7px; }
.fe-empty { font-size: 11px; color: var(--ink-3); padding: 14px 4px; text-align: center; }
.fe-editor, .fe-source, .fe-preview { width: 100%; min-height: 280px; max-height: 48vh; flex: 1; padding: 9px 10px; font-family: var(--mono); font-size: 11.5px; line-height: 1.55; border: 1px solid var(--line-2); border-radius: 6px; background: var(--raised); outline: 0; resize: vertical; tab-size: 2; color: var(--ink); white-space: pre-wrap; word-break: break-word; overflow: auto; margin: 0; }
.fe-editor:focus { border-color: var(--accent); }
.fe-editor.nowrap, .fe-source.nowrap, .fe-preview.nowrap { white-space: pre; word-break: normal; }
.fe-preview { font-family: var(--sans); font-size: 12px; }
.fe-preview :deep(p) { margin: 0 0 8px; }
.fe-preview :deep(code) { font-family: var(--mono); background: var(--surface); padding: 1px 4px; border-radius: 4px; }
.fe-image { max-width: 100%; max-height: 42vh; object-fit: contain; border: 1px solid var(--line); border-radius: 6px; }
.fe-foot { display: flex; align-items: center; gap: 8px; font-size: 10.5px; color: var(--ink-3); }
.wt-block { border-top: 1px solid var(--line); padding-top: 6px; margin-top: 4px; }
.wt-head { display: flex; align-items: center; gap: 5px; width: 100%; padding: 4px; border-radius: 5px; font-size: 11px; color: var(--ink-2); }
.wt-head:hover { background: var(--surface-2); color: var(--ink); }
.wt-cur { font-family: var(--mono); font-size: 10px; color: var(--accent); background: var(--accent-soft); padding: 1px 4px; border-radius: 3px; }
.wt-chev { transition: transform .15s; }
.wt-chev.open { transform: rotate(90deg); }
.wt-row { display: flex; align-items: center; gap: 5px; padding: 4px 6px; border-radius: 5px; font-size: 10.5px; position: relative; }
.wt-row:hover { background: var(--surface); }
.wt-branch { font-family: var(--mono); color: var(--ink); flex: none; max-width: 90px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.wt-path { flex: 1; min-width: 0; color: var(--ink-3); font-family: var(--mono); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.wt-force { position: absolute; right: 4px; top: 26px; z-index: 3; display: flex; align-items: center; gap: 4px; background: var(--raised); border: 1px solid var(--warn-line); border-radius: 5px; padding: 3px 5px; color: var(--warn-ink); box-shadow: 0 4px 14px rgba(0,0,0,.12); }
.wt-add { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; margin-top: 4px; }
.wt-check { display: inline-flex; align-items: center; gap: 3px; font-size: 10.5px; color: var(--ink-3); }
</style>

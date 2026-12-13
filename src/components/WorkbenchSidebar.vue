<script setup>
// 工作台项目侧边栏：按已授权 cwd 聚合项目 + 会话单状态槽（审批 > 运行 > 未读 > 时间）
import { ref, computed, nextTick, onMounted, onUnmounted } from 'vue'
import { relTime, splitTitleSuffix } from '../sessions.js'
import { sessionPage } from '../session-list.js'
import Icon from './Icon.vue'

const props = defineProps({
  projects: { type: Array, default: () => [] },
  currentSessionId: { type: String, default: '' },
  runningSessionIds: { type: Array, default: () => [] },
  pendingApprovals: { type: Array, default: () => [] },
  sessionUnread: { type: Function, default: () => false },
  worktrees: { type: Object, default: () => ({}) },
})

const emit = defineEmits([
  'new-session', 'select-session', 'remove-session', 'toggle-collapse', 'toggle-pin',
  'rename-project', 'rename-session', 'open-settings', 'add-project', 'switch-mode',
  'collapse', 'open-native', 'mark-read', 'toggle-archived', 'toggle-show-archived', 'move-project',
])

const search = ref('')
const editingProject = ref('')
const editingSession = ref('')
const editValue = ref('')
const confirmDeleteId = ref('')
const expanded = ref({})
const menuProjectKey = ref('')

function norm(s) { return String(s || '').toLowerCase() }
const filteredProjects = computed(() => {
  const q = norm(search.value.trim())
  return (props.projects || []).map(p => {
    if (!q) return p
    const hitProject = norm(p.name).includes(q) || norm(p.cwd).includes(q)
    const sessions = (p.sessions || []).filter(s => hitProject || norm(s.title).includes(q))
    return { ...p, sessions, hit: hitProject || sessions.length > 0 }
  }).filter(p => p.hit !== false)
})

const defaultNewProject = computed(() => {
  return filteredProjects.value.find(p => (p.sessions || []).some(s => s.id === props.currentSessionId)) || filteredProjects.value[0] || null
})

function archivedCount(p) {
  return (p.sessions || []).filter(s => s.archived).length
}
function visibleSessions(p) {
  return (p.sessions || []).filter(s => {
    if (!s.archived) return true
    if (p.showArchived) return true
    // 当前正在查看的归档会话保持可见，便于取消归档
    return s.id === props.currentSessionId
  })
}
function pageOf(p) {
  const list = visibleSessions(p)
  if (search.value.trim()) return { items: list, shown: list.length, total: list.length, remaining: 0 }
  return sessionPage(list, { activeId: props.currentSessionId, expanded: expanded.value[p.key] || 0 })
}
const pagedProjects = computed(() => filteredProjects.value.map(p => ({
  ...p,
  page: pageOf(p),
  archivedCount: archivedCount(p),
})))

function toggleProjectMenu(p) {
  menuProjectKey.value = menuProjectKey.value === p.key ? '' : p.key
}
function closeProjectMenu() { menuProjectKey.value = '' }
function canMoveProject(p, delta) {
  if (search.value.trim()) return false
  const list = filteredProjects.value
  const i = list.findIndex(x => x.key === p.key)
  return i >= 0 && i + delta >= 0 && i + delta < list.length
}
function expandMore(p) {
  expanded.value = { ...expanded.value, [p.key]: (Number(expanded.value[p.key]) || 0) + 1 }
}
function collapseMore(p) {
  expanded.value = { ...expanded.value, [p.key]: 0 }
}

onMounted(() => document.addEventListener('click', closeProjectMenu))
onUnmounted(() => document.removeEventListener('click', closeProjectMenu))

const approvalBySession = computed(() => {
  const m = new Map()
  for (const a of (props.pendingApprovals || [])) {
    if (!a || !a.sessionId) continue
    m.set(a.sessionId, (m.get(a.sessionId) || 0) + 1)
  }
  return m
})

function projectOfSession(s) {
  return (props.projects || []).find(p => (p.sessions || []).some(x => x.id === s.id))
}
function projectWorktree(p) {
  const w = props.worktrees && props.worktrees[p.key]
  return (w && (w.current || (w.worktrees && w.worktrees[0] && w.worktrees[0].branch))) || ''
}

function startRenameProject(p) {
  editingProject.value = p.cwd || p.key
  editValue.value = p.name
  nextTick(() => {
    const el = document.querySelector('.proj-rename-input')
    if (el && el.select) el.select()
  })
}
function commitProjectName(p) {
  const v = editValue.value.trim()
  editingProject.value = ''
  if (v && v !== p.name) emit('rename-project', p, v)
}
function startRenameSession(s) {
  const p = projectOfSession(s)
  if (p) {
    editingSession.value = s.id
    editValue.value = s.title
    nextTick(() => {
      const el = document.querySelector('.sess-rename-input')
      if (el && el.select) el.select()
    })
  }
}
function commitSessionName(s) {
  const v = editValue.value.trim()
  editingSession.value = ''
  if (v && v !== s.title) emit('rename-session', s, v)
}
function onRowClick(s) {
  emit('mark-read', s)
  if (s.native) emit('open-native', s)
  else emit('select-session', s)
}
function onDelete(s) {
  if (confirmDeleteId.value === s.id) {
    confirmDeleteId.value = ''
    emit('remove-session', s)
  } else {
    confirmDeleteId.value = s.id
  }
}
function titleParts(s) { return splitTitleSuffix(s.title || '新对话') }

function statusOf(s) {
  if (approvalBySession.value.has(s.id)) return 'approval'
  if (props.runningSessionIds.includes(s.id)) return 'running'
  if (props.sessionUnread(s)) return 'unread'
  return 'time'
}
</script>

<template>
  <aside class="wb-sidebar">
    <div class="side-top">
      <span class="side-logo">π</span>
      <span class="side-brand">PiDeck</span>
      <span class="spacer"></span>
      <button class="icon-btn" title="收起侧边栏" @click="emit('collapse')">
        <Icon name="panel" :size="13" />
      </button>
    </div>

    <div class="mode-pill">
      <button @click="emit('switch-mode', 'quick')">快速</button>
      <button class="active" @click="emit('switch-mode', 'workbench')">工作台</button>
    </div>

    <div class="side-tools">
      <div class="search-box">
        <Icon name="search" :size="12" />
        <input v-model="search" class="side-search" placeholder="搜索项目或会话…" />
      </div>
      <button class="side-new-btn" title="在当前项目新建会话" @click="defaultNewProject && emit('new-session', defaultNewProject)">+ 新建</button>
    </div>

    <div class="side-tree">
      <div v-for="p in pagedProjects" :key="p.key" class="proj-group">
        <div class="proj-head" :class="{ current: p.sessions.some(s => s.id === currentSessionId) }" @dblclick="startRenameProject(p)">
          <button class="chev" :class="{ open: !p.collapsed }" @click="emit('toggle-collapse', p)">
            <Icon name="chevron" :size="10" />
          </button>
          <input
            v-if="editingProject === (p.cwd || p.key)" v-model="editValue" class="proj-rename-input"
            @keydown.enter.prevent="commitProjectName(p)" @keydown.esc.prevent="editingProject = ''" @blur="commitProjectName(p)"
          />
          <span v-else class="proj-name" :title="p.cwd || '默认工作区'">{{ p.name }}</span>
          <span v-if="projectWorktree(p)" class="proj-wt" :title="'当前 Worktree 分支'">{{ projectWorktree(p) }}</span>
          <button class="proj-act" :class="{ pinned: p.pinned }" :title="p.pinned ? '取消置顶' : '置顶项目'" @click.stop="emit('toggle-pin', p)">
            <Icon name="pin" :size="10" />
          </button>
          <button class="proj-act" title="在此项目新建会话" @click.stop="emit('new-session', p)">+</button>
          <div class="proj-menu-wrap">
            <button class="proj-act" :class="{ open: menuProjectKey === p.key }" title="项目菜单" @click.stop="toggleProjectMenu(p)">
              <Icon name="more" :size="10" />
            </button>
            <div v-if="menuProjectKey === p.key" class="proj-menu" @click.stop>
              <button @click="emit('toggle-show-archived', p); closeProjectMenu()">
                {{ p.showArchived ? '隐藏归档会话' : '显示归档会话' }}<span v-if="p.archivedCount" class="pm-count"> · {{ p.archivedCount }}</span>
              </button>
              <div class="pm-sep"></div>
              <button :disabled="!canMoveProject(p, -1)" @click="emit('move-project', p, -1); closeProjectMenu()">上移项目</button>
              <button :disabled="!canMoveProject(p, 1)" @click="emit('move-project', p, 1); closeProjectMenu()">下移项目</button>
            </div>
          </div>
        </div>

        <template v-if="!p.collapsed">
          <div
            v-for="s in p.page.items" :key="s.id" class="sess-row"
            :class="{ active: s.id === currentSessionId, archived: s.archived }"
            @click="onRowClick(s)"
          >
            <input
              v-if="editingSession === s.id" v-model="editValue" class="sess-rename-input"
              @click.stop @keydown.enter.prevent="commitSessionName(s)" @keydown.esc.prevent="editingSession = ''" @blur="commitSessionName(s)"
            />
            <span v-else class="sess-title-wrap">
              <span class="sess-title">{{ titleParts(s).body }}</span>
              <span v-if="titleParts(s).suffix" class="sess-suffix">{{ titleParts(s).suffix }}</span>
              <span v-if="s.native" class="sess-suffix"> · CLI</span>
            </span>
            <span class="sess-meta">
              <span v-if="statusOf(s) === 'approval'" class="badge-approval">需审批</span>
              <span v-else-if="statusOf(s) === 'running'" class="spin-dot" title="运行中"></span>
              <span v-else-if="statusOf(s) === 'unread'" class="unread-dot" title="有新回复"></span>
              <template v-else>
                <span v-if="s.archived" class="sess-archived">已归档</span>
                <span class="sess-time">{{ relTime(s.updatedAt) }}</span>
              </template>
              <span class="sess-hover-acts">
                <button class="sess-act-btn" :title="s.archived ? '取消归档' : '归档会话'" @click.stop="emit('toggle-archived', s)">
                  <Icon name="archive" :size="10" />
                </button>
                <button class="sess-act-btn" title="重命名" @click.stop="startRenameSession(s)">✎</button>
                <button class="sess-act-btn" :title="confirmDeleteId === s.id ? '再点一次确认删除' : '删除会话'" @click.stop="onDelete(s)">{{ confirmDeleteId === s.id ? '确认' : '×' }}</button>
              </span>
            </span>
          </div>
          <button v-if="p.page.remaining > 0" class="sess-more" @click="expandMore(p)">展开更多 · 20</button>
          <button v-else-if="expanded[p.key] && p.page.total > 6 && !search.trim()" class="sess-more" @click="collapseMore(p)">收起</button>
          <div v-if="!p.page.total && !p.archivedCount" class="proj-empty">暂无会话</div>
          <div v-else-if="!p.page.total" class="proj-empty">已归档 {{ p.archivedCount }} 个会话</div>
        </template>
      </div>
      <div v-if="!filteredProjects.length" class="side-empty">{{ search ? '没有匹配的项目或会话' : '还没有项目，点击下方「添加项目」开始' }}</div>
    </div>

    <div class="side-foot">
      <button class="side-foot-btn" @click="emit('add-project')">+ 添加项目</button>
      <span class="spacer"></span>
      <button class="side-foot-btn" @click="emit('open-settings')">设置</button>
    </div>
  </aside>
</template>

<style scoped>
.wb-sidebar {
  width: 224px; flex: none; background: var(--surface); border-right: 1px solid var(--line);
  display: flex; flex-direction: column; padding: 10px 8px; gap: 8px; overflow: hidden;
}
.side-top { display: flex; align-items: center; gap: 7px; padding: 2px 4px; }
.side-logo {
  width: 22px; height: 22px; border-radius: 6px; background: var(--accent); color: var(--on-accent);
  display: flex; align-items: center; justify-content: center; font-weight: 700; font-size: 12px; flex: none;
}
.side-brand { font-size: 12.5px; font-weight: 600; color: var(--ink); }
.icon-btn { width: 26px; height: 26px; border-radius: 6px; color: var(--ink-2); display: inline-flex; align-items: center; justify-content: center; flex: none; }
.icon-btn:hover { background: var(--surface-2); color: var(--ink); }
.mode-pill { display: grid; grid-template-columns: 1fr 1fr; padding: 2px; background: var(--surface-2); border-radius: 6px; font-size: 11px; }
.mode-pill button { padding: 4px 0; border-radius: 4px; color: var(--ink-2); text-align: center; }
.mode-pill button.active { background: var(--raised); color: var(--ink); font-weight: 500; box-shadow: 0 1px 2px rgba(0,0,0,.05); }
.side-tools { display: flex; gap: 5px; }
.search-box { flex: 1; position: relative; display: flex; align-items: center; }
.search-box :deep(svg) { position: absolute; left: 7px; color: var(--ink-3); pointer-events: none; }
.side-search {
  flex: 1; min-width: 0; height: 27px; padding: 0 8px 0 24px; border: 1px solid transparent; border-radius: 6px;
  background: var(--surface-2); font-size: 11.5px; outline: 0;
}
.side-search:focus { border-color: var(--accent); background: var(--paper); }
.side-new-btn {
  height: 27px; padding: 0 8px; border-radius: 6px; border: 1px solid var(--line-2); background: var(--paper);
  font-size: 11.5px; color: var(--ink); display: inline-flex; align-items: center; gap: 4px; flex: none;
}
.side-new-btn:hover { border-color: var(--accent); color: var(--accent); }
.side-tree { flex: 1; min-height: 0; overflow-y: auto; scrollbar-gutter: stable; display: flex; flex-direction: column; gap: 1px; padding-right: 2px; }
.proj-group { margin-top: 6px; }
.proj-group:first-child { margin-top: 0; }
.proj-head {
  display: flex; align-items: center; gap: 4px; height: 26px; padding: 0 4px;
  border-radius: 5px; color: var(--ink-2); font-size: 11.5px; font-weight: 600;
}
.proj-head:hover { background: var(--surface-2); color: var(--ink); }
.proj-head.current { color: var(--ink); }
.chev { width: 12px; height: 12px; display: inline-flex; align-items: center; justify-content: center; color: var(--ink-3); flex: none; transition: transform .15s; }
.chev :deep(svg) { transform: rotate(0deg); }
.chev.open :deep(svg) { transform: rotate(90deg); }
.proj-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.proj-rename-input { flex: 1; min-width: 0; height: 20px; font-size: 11.5px; border: 1px solid var(--accent); border-radius: 4px; background: var(--raised); outline: 0; padding: 0 4px; }
.proj-wt {
  font-size: 10px; font-weight: 400; font-family: var(--mono); color: var(--ink-3);
  padding: 1px 4px; border-radius: 3px; background: var(--surface-2); max-width: 70px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.proj-act { opacity: 0; width: 20px; height: 20px; border-radius: 4px; display: inline-flex; align-items: center; justify-content: center; color: var(--ink-3); flex: none; }
.proj-head:hover .proj-act { opacity: 1; }
.proj-act.pinned { opacity: 1; color: var(--accent); }
.proj-act.open { opacity: 1; color: var(--accent); }
.proj-act:hover { background: var(--raised); color: var(--accent); }
.proj-menu-wrap { position: relative; flex: none; }
.proj-menu {
  position: absolute; right: 0; top: 22px; z-index: 30; min-width: 150px;
  padding: 4px; border: 1px solid var(--line-2); border-radius: 7px; background: var(--raised);
  box-shadow: 0 8px 24px rgba(0,0,0,.14); display: flex; flex-direction: column; gap: 1px;
}
.proj-menu button {
  text-align: left; padding: 5px 8px; border-radius: 5px; font-size: 11.5px; color: var(--ink-2);
  display: inline-flex; align-items: center; white-space: nowrap;
}
.proj-menu button:hover:not(:disabled) { background: var(--surface-2); color: var(--ink); }
.proj-menu button:disabled { opacity: .42; cursor: default; }
.pm-count { color: var(--ink-3); font-size: 10px; }
.pm-sep { height: 1px; background: var(--line); margin: 3px 2px; }
.sess-row.archived { opacity: .62; }
.sess-row.archived.active { opacity: 1; }
.sess-archived { padding: 0 4px; border-radius: 3px; background: var(--surface-2); color: var(--ink-3); font-size: 9px; }
.sess-more {
  display: block; width: calc(100% - 20px); margin: 1px 0 1px 20px; padding: 3px 4px; text-align: left;
  border-radius: 5px; font-size: 10.5px; color: var(--ink-3);
}
.sess-more:hover { background: var(--surface-2); color: var(--accent); }
.sess-row {
  position: relative; display: flex; align-items: center; gap: 6px; height: 28px; padding: 0 6px 0 20px;
  border-radius: 6px; font-size: 12px; color: var(--ink-2); cursor: pointer;
}
.sess-row:hover { background: var(--surface-2); color: var(--ink); }
.sess-row.active { background: var(--raised); color: var(--ink); font-weight: 500; }
.sess-row.active::before { content: ''; position: absolute; left: 0; top: 7px; bottom: 7px; width: 3px; border-radius: 2px; background: var(--accent); }
.sess-title-wrap { flex: 1; min-width: 0; display: flex; align-items: center; overflow: hidden; }
.sess-title { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sess-suffix { flex: none; color: var(--ink-3); font-family: var(--mono); font-size: 10.5px; }
.sess-rename-input { flex: 1; min-width: 0; height: 20px; font-size: 11.5px; border: 1px solid var(--accent); border-radius: 4px; background: var(--raised); outline: 0; padding: 0 4px; }
.sess-meta { flex: none; font-size: 10px; color: var(--ink-3); display: inline-flex; align-items: center; gap: 4px; }
.sess-row:hover .sess-time { display: none; }
.sess-hover-acts { display: none; align-items: center; gap: 2px; }
.sess-row:hover .sess-hover-acts { display: inline-flex; }
.sess-act-btn { min-width: 20px; height: 20px; padding: 0 3px; border-radius: 4px; display: inline-flex; align-items: center; justify-content: center; color: var(--ink-3); }
.sess-act-btn:hover { background: var(--raised); color: var(--ink); }
.badge-approval {
  padding: 1px 5px; border-radius: 99px; font-size: 9.5px; font-weight: 600;
  background: var(--danger-soft); color: var(--danger); border: 1px solid rgba(179,55,44,.28);
  animation: pulse-soft 1.8s infinite;
}
@keyframes pulse-soft { 0%, 100% { opacity: 1 } 50% { opacity: .62 } }
.spin-dot { width: 9px; height: 9px; border-radius: 50%; border: 1.5px solid var(--accent); border-top-color: transparent; animation: spin .8s linear infinite; }
@keyframes spin { to { transform: rotate(360deg) } }
.unread-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--accent); }
.proj-empty { font-size: 10.5px; color: var(--ink-3); padding: 3px 10px 3px 20px; }
.side-empty { font-size: 11px; color: var(--ink-3); padding: 14px 8px; text-align: center; line-height: 1.6; }
.side-foot { border-top: 1px solid var(--line); padding-top: 7px; display: flex; align-items: center; gap: 4px; font-size: 11.5px; color: var(--ink-2); }
.side-foot-btn { display: inline-flex; align-items: center; gap: 5px; padding: 4px 6px; border-radius: 5px; }
.side-foot-btn:hover { background: var(--surface-2); color: var(--ink); }
</style>

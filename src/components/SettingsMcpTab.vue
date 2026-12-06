<script setup>
// 工作台 MCP 管理：列出/新增/删除/测试（列表只读配置，测试时经 pi mcp 子命令连接）
import { ref, onMounted, computed } from 'vue'
import ConfirmModal from './ConfirmModal.vue'
import { useConfirm } from '../composables/useConfirm.js'

const props = defineProps({
  defaultCwd: { type: String, default: '' },
})
const emit = defineEmits(['notify'])

const loading = ref(false)
const saving = ref(false)
const servers = ref([])
const error = ref('')
const showForm = ref(false)
const testing = ref('')
const pendingSave = ref(null)
const { isConfirming, confirm } = useConfirm()
const pendingDetail = computed(() => {
  const p = pendingSave.value
  if (!p) return []
  const i = p.input
  const lines = [
    `名称：${i.name}`,
    `类型：${i.transport === 'http' ? 'HTTP 服务' : '本地命令（stdio）'}`,
    i.transport === 'http' ? `URL：${i.url}` : `命令：${i.command} ${(i.args || []).join(' ')}`.trim(),
    `范围：${i.local ? '当前项目（.pi/mcp.json）' : '全局（~/.pi/agent/mcp.json）'}`,
  ]
  if (i.description) lines.push(`说明：${i.description}`)
  return lines
})
const editingName = ref('')
function isDirty() { return showForm.value && formSnapshot() !== formBaseline.value }
const editingLocal = ref(false)
const form = ref({ name: '', transport: 'stdio', command: '', args: '', url: '', description: '', local: false })
const formBaseline = ref('')
function formSnapshot() {
  const f = form.value
  return JSON.stringify([f.name, f.transport, f.command, f.args, f.url, f.description, !!f.local])
}

const cwd = computed(() => props.defaultCwd || '')

async function load() {
  if (!window.piBridge || !window.piBridge.mcpListAsync) {
    error.value = '当前环境不支持 MCP 管理'
    return
  }
  loading.value = true
  error.value = ''
  try {
    const r = await window.piBridge.mcpListAsync(cwd.value)
    servers.value = (r && r.servers) || []
    if (!r || !r.ok) error.value = (r && r.error) || '读取 MCP 列表失败'
  } catch (e) {
    error.value = String((e && e.message) || e)
    servers.value = []
  } finally {
    loading.value = false
  }
}

function serverName(s) {
  return s && (s.name || s.id || s.server) || '未命名'
}
// 全局与项目级可出现同名服务器：列表 key 与状态回写都要带 scope 区分
function serverScope(s) {
  return (s && (s.scope || (s.local ? 'project' : 'global'))) || 'global'
}
function serverState(s) {
  if (!s) return ''
  return s.state || s.status || (s.error ? 'error' : (s.connected ? 'connected' : ''))
}
function serverStateLabel(s) {
  // 列表只读配置、不含连接状态：未测试过的服务器不显示状态猜测
  if (!serverState(s)) return s && s.enabled === false ? '已禁用' : '未测试'
  const st = serverState(s)
  if (st === 'connected' || st === 'ready') return '已连接'
  if (st === 'error' || st === 'failed') return '连接失败'
  if (st === 'disabled') return '已禁用'
  return st || '未知状态'
}
function serverTools(s) {
  const tools = s && (s.tools || s.toolNames)
  if (Array.isArray(tools)) return `${tools.length} 个工具`
  if (typeof tools === 'number') return `${tools} 个工具`
  return '点「测试」获取'
}

function editServer(s) {
  editingName.value = serverName(s)
  editingLocal.value = !!(s && (s.scope === 'project' || s.local))
  showForm.value = true
  form.value = {
    name: serverName(s),
    transport: s && s.transport === 'http' ? 'http' : 'stdio',
    command: (s && s.command) || '',
    args: Array.isArray(s && s.args) ? s.args.join(' ') : '',
    url: (s && s.url) || '',
    description: (s && s.description) || '',
    local: !!(s && s.scope === 'project'),
  }
  formBaseline.value = formSnapshot()
}
function addNew() {
  editingName.value = ''
  editingLocal.value = false
  showForm.value = true
  form.value = { name: '', transport: 'stdio', command: '', args: '', url: '', description: '', local: false }
  formBaseline.value = formSnapshot()
}

function save() {
  if (saving.value) return
  const f = form.value
  const input = {
    name: f.name.trim(),
    transport: f.transport,
    description: f.description.trim(),
    local: !!f.local,
  }
  if (f.transport === 'http') input.url = f.url.trim()
  else {
    input.command = f.command.trim()
    input.args = f.args.split(/\s+/).map(x => x.trim()).filter(Boolean)
  }
  // 新增/修改 MCP 服务器属于高信任操作：先展示名称、命令/URL 与范围，再显式确认
  pendingSave.value = { input, isEdit: !!editingName.value }
}

async function confirmSave() {
  const pending = pendingSave.value
  if (!pending || saving.value) return
  saving.value = true
  try {
    const r = await window.piBridge.mcpSaveAsync(pending.input, cwd.value)
    if (!r || !r.ok) return emit('notify', (r && r.error) || '保存 MCP 失败')
    // 改名或切换作用域（项目级 <-> 全局）时清理旧配置，避免同名或跨作用域残留
    const oldName = editingName.value
    const oldLocal = editingLocal.value
    if (oldName && (oldName !== pending.input.name || oldLocal !== pending.input.local)) {
      const rm = await window.piBridge.mcpRemoveAsync(oldName, oldLocal, cwd.value)
      if (!rm || !rm.ok || rm.removed === false) {
        emit('notify', `已保存，但旧${oldLocal ? '项目级' : '全局'}配置未能移除，请手动清理`)
      }
    }
    emit('notify', 'MCP 服务器已保存')
    showForm.value = false
    editingName.value = ''
    editingLocal.value = false
    form.value = { name: '', transport: 'stdio', command: '', args: '', url: '', description: '', local: false }
    await load()
  } catch (e) {
    emit('notify', '保存 MCP 失败：' + String((e && e.message) || e))
  } finally {
    saving.value = false
    pendingSave.value = null
  }
}

function remove(s) {
  const name = serverName(s)
  if (!name) return
  confirm('del:' + name, async () => {
    // 项目级服务器写在 <cwd>/.pi/mcp.json，必须按 scope 选择删除位置
    const local = !!(s && (s.scope === 'project' || s.local))
    const r = await window.piBridge.mcpRemoveAsync(name, local, cwd.value)
    if (!r || !r.ok) return emit('notify', (r && r.error) || '删除 MCP 失败')
    if (r.removed === false) {
      emit('notify', '未找到该 MCP 服务器，列表已刷新')
      await load()
      return
    }
    emit('notify', '已删除 MCP 服务器')
    await load()
  })
}

async function testServer(s) {
  const name = serverName(s)
  testing.value = name
  try {
    const r = await window.piBridge.mcpTestAsync(name, cwd.value)
    if (r && r.ok) {
      emit('notify', `连接成功：${name}${Array.isArray(r.tools) ? '（' + r.tools.length + ' 个工具）' : ''}`)
    } else {
      emit('notify', `连接失败：${(r && r.error) || '未知错误'}`)
    }
    servers.value = servers.value.map(x => (serverName(x) === name && serverScope(x) === serverScope(s)
      ? { ...x, state: (r && r.state) || x.state, tools: (r && r.tools) || x.tools, error: (r && r.error) || '' }
      : x))
  } catch (e) {
    emit('notify', '连接失败：' + String((e && e.message) || e))
  } finally {
    testing.value = ''
  }
}

onMounted(load)
defineExpose({ isDirty })
</script>

<template>
  <div class="mcp-pane">
    <div class="mcp-head">
      <span class="mcp-title">MCP 服务器</span>
      <span class="mcp-sub">新增后按分组启用才会进入模型上下文；「测试」会实际启动所有已启用服务器的进程</span>
      <span class="spacer"></span>
      <button class="mini-btn" :disabled="loading" @click="load">{{ loading ? '读取中…' : '刷新' }}</button>
      <button class="mini-btn accent-btn" @click="showForm ? (showForm = false) : addNew()">{{ showForm ? '收起' : '+ 新增服务器' }}</button>
    </div>

    <div v-if="error" class="mcp-error">{{ error }}</div>

    <div v-for="s in servers" :key="serverScope(s) + ':' + serverName(s)" class="mcp-row">
      <span class="mcp-name">{{ serverName(s) }}</span>
      <span class="mcp-badge" :class="{ ok: serverState(s) === 'connected' || serverState(s) === 'ready', bad: serverState(s) === 'error' }">
        {{ serverStateLabel(s) }}
      </span>
      <span class="mcp-tools">{{ serverTools(s) }}</span>
      <span v-if="s.error" class="mcp-errmsg">{{ s.error }}</span>
      <span class="spacer"></span>
      <button class="mini-btn" :disabled="testing === serverName(s)" @click="testServer(s)">{{ testing === serverName(s) ? '测试中…' : '测试' }}</button>
      <button class="mini-btn" @click="editServer(s)">编辑</button>
      <button
        class="mini-btn danger" :class="{ confirming: isConfirming('del:' + serverName(s)) }"
        @click="remove(s)"
      >{{ isConfirming('del:' + serverName(s)) ? '再点一次确认' : '删除' }}</button>
    </div>
    <div v-if="!loading && !servers.length && !error" class="mcp-empty">还没有 MCP 服务器</div>

    <div v-if="showForm" class="mcp-form">
      <div v-if="editingName" class="mcp-form-note">正在编辑：<code>{{ editingName }}</code>（保存会覆盖同名配置）</div>
      <div class="mcp-form-row">
        <label>名称<input v-model="form.name" placeholder="my-server" /></label>
        <label>类型
          <select v-model="form.transport">
            <option value="stdio">本地命令（stdio）</option>
            <option value="http">HTTP 服务</option>
          </select>
        </label>
        <label class="mcp-check"><input v-model="form.local" type="checkbox" /> 仅当前项目（.pi/mcp.json）</label>
      </div>
      <div v-if="form.transport === 'http'" class="mcp-form-row">
        <label>URL<input v-model="form.url" placeholder="https://mcp.example.com/mcp" /></label>
      </div>
      <div v-else class="mcp-form-row">
        <label>命令<input v-model="form.command" placeholder="npx" /></label>
        <label>参数<input v-model="form.args" placeholder="-y @modelcontextprotocol/server-filesystem ./" /></label>
      </div>
      <div class="mcp-form-row">
        <label>说明<input v-model="form.description" placeholder="可选：这个服务器提供什么" /></label>
      </div>
      <div class="mcp-form-actions">
        <button class="mini-btn" @click="showForm = false">取消</button>
        <button class="mini-btn accent-btn" :disabled="saving" @click="save">{{ saving ? '保存中…' : '保存' }}</button>
      </div>
    </div>

    <ConfirmModal
      :open="!!pendingSave"
      :title="pendingSave && pendingSave.isEdit ? '确认修改 MCP 服务器' : '确认添加 MCP 服务器'"
      message="MCP 服务器可能运行本地命令或访问网络。请只添加你信任的来源，并确认其权限范围。"
      :detail="pendingDetail"
      confirm-text="确认保存"
      danger
      @confirm="confirmSave"
      @cancel="pendingSave = null"
    />
  </div>
</template>

<style scoped>
.mcp-pane { display: flex; flex-direction: column; gap: 8px; padding-bottom: 6px; }
.mcp-head { display: flex; align-items: baseline; gap: 8px; }
.mcp-title { font-size: 12.5px; font-weight: 500; color: var(--ink); }
.mcp-sub { font-size: 10.5px; color: var(--ink-3); }
.spacer { flex: 1; }
.mcp-row { display: flex; align-items: center; gap: 8px; border: 1px solid var(--line); border-radius: 7px; padding: 6px 9px; font-size: 11.5px; }
.mcp-name { color: var(--ink); font-weight: 500; }
.mcp-badge { font-size: 10px; color: var(--ink-3); border: 1px solid var(--line-2); border-radius: 4px; padding: 1px 4px; }
.mcp-badge.ok { color: var(--accent); border-color: var(--accent); }
.mcp-badge.bad { color: var(--danger); border-color: var(--danger); }
.mcp-tools { color: var(--ink-3); font-size: 10.5px; }
.mcp-errmsg { color: var(--danger); font-size: 10px; max-width: 220px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mcp-empty { font-size: 11px; color: var(--ink-3); padding: 10px; text-align: center; }
.mcp-error { font-size: 11px; color: var(--danger); background: var(--danger-soft); border-radius: 6px; padding: 6px 9px; }
.mcp-form { border: 1px solid var(--line-2); border-radius: 7px; padding: 10px; display: flex; flex-direction: column; gap: 8px; background: var(--surface); }
.mcp-form-note { font-size: 10.5px; color: var(--ink-3); }
.mcp-form-note code { color: var(--ink); }
.mcp-form-row { display: flex; gap: 10px; flex-wrap: wrap; }
.mcp-form-row > label { flex: 1 1 160px; min-width: 0; display: flex; flex-direction: column; gap: 4px; font-size: 10.5px; color: var(--ink-3); }
.mcp-form-row input, .mcp-form-row select {
  font-size: 12px; color: var(--ink); background: var(--paper); border: 1px solid var(--line-2);
  border-radius: 5px; padding: 5px 7px; outline: 0; min-width: 0; width: 100%;
}
.mcp-form-row .mcp-check { flex-direction: row; align-items: center; gap: 6px; padding-top: 16px; }
.mcp-form-row .mcp-check input { width: auto; }
.mcp-form-actions { display: flex; justify-content: flex-end; gap: 6px; }
.accent-btn { background: var(--accent); color: var(--on-accent); border-color: var(--accent); }
.accent-btn:hover { background: var(--accent-strong); }
</style>

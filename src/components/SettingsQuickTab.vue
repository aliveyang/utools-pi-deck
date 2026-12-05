<script setup>
// 快速模式设置：供应商（本机 Key）+ 快速分组（工作台式列表/编辑，可增删改）
import { ref, computed, onMounted } from 'vue'
import Icon from './Icon.vue'
import { useConfirm } from '../composables/useConfirm.js'
import { normalizeQuickGroup, newQuickGroup, resolveQuickModel } from '../quick/groups.js'
import { TARGET_LANGS } from '../constants.js'

const props = defineProps({
  quickState: { type: Object, default: () => ({ providers: [], activeId: '', presets: [] }) },
  quickGroups: { type: Array, default: () => [] },
})
const emit = defineEmits(['updated', 'quick-groups', 'delete-quick-group', 'notify', 'editing-change'])

const providers = computed(() => props.quickState.providers || [])
const groups = computed(() => props.quickGroups || [])
const activeProviderId = computed(() => props.quickState.activeId || '')
const { isConfirming, confirm, reset } = useConfirm()

const KIND_LABELS = { chat: '对话', translate: '翻译', image: '生图' }
const GROUP_KINDS = ['chat', 'translate', 'image']
const TARGET_LANG_OPTIONS = TARGET_LANGS.filter(Boolean)

const editingId = ref('')
const form = ref({ name: '', baseUrl: '', apiKey: '', model: '', imageModel: '', vision: false })
const testing = ref('')
const modelsLoading = ref('')
const modelOptions = ref([])
const editingGroup = ref(null)
const formBaseline = ref('')
function providerSnapshot() { return JSON.stringify(form.value) }

function startEdit(p) {
  editingId.value = p.id
  form.value = {
    name: p.name || '', baseUrl: p.baseUrl || '', apiKey: '',
    model: p.model || '', imageModel: p.imageModel || '', vision: !!p.vision,
  }
  modelOptions.value = []
  formBaseline.value = providerSnapshot()
}
function cancelEdit() { editingId.value = '' }

function applyState(state) {
  if (state) emit('updated', state)
}
function saveProvider() {
  const p = providers.value.find(x => x.id === editingId.value)
  if (!p) return
  const input = {
    id: p.id,
    name: form.value.name,
    baseUrl: form.value.baseUrl,
    model: form.value.model,
    imageModel: form.value.imageModel,
    vision: form.value.vision,
  }
  if (form.value.apiKey.trim()) input.apiKey = form.value.apiKey.trim()
  const r = window.piBridge && window.piBridge.quickSaveProvider
    ? window.piBridge.quickSaveProvider(input)
    : { ok: false, error: '当前环境不支持保存快速供应商' }
  if (!r || !r.ok) return emit('notify', (r && r.error) || '保存失败')
  applyState(r.state)
  editingId.value = ''
  form.value.apiKey = ''
  emit('notify', '供应商已保存')
}
function addCustom() {
  editingId.value = '__new__'
  form.value = { name: '自定义端点', baseUrl: '', apiKey: '', model: '', imageModel: '', vision: false }
  modelOptions.value = []
  formBaseline.value = providerSnapshot()
}
function saveNew() {
  const input = {
    name: form.value.name || '自定义端点',
    baseUrl: form.value.baseUrl,
    apiKey: form.value.apiKey,
    model: form.value.model,
    imageModel: form.value.imageModel,
    vision: form.value.vision,
  }
  const r = window.piBridge && window.piBridge.quickSaveProvider
    ? window.piBridge.quickSaveProvider(input)
    : { ok: false, error: '当前环境不支持保存快速供应商' }
  if (!r || !r.ok) return emit('notify', (r && r.error) || '保存失败')
  applyState(r.state)
  editingId.value = ''
  emit('notify', '已添加自定义供应商')
}
function removeKey(id) {
  confirm('key:' + id, () => {
    const r = window.piBridge && window.piBridge.quickRemoveKey ? window.piBridge.quickRemoveKey(id) : null
    if (!r || !r.ok) return emit('notify', (r && r.error) || '清除失败')
    applyState(r.state)
    emit('notify', '已清除 API Key')
  })
}
function removeProvider(id) {
  confirm('prov:' + id, () => {
    const r = window.piBridge && window.piBridge.quickRemoveProvider ? window.piBridge.quickRemoveProvider(id) : null
    if (!r || !r.ok) return emit('notify', (r && r.error) || '删除失败')
    applyState(r.state)
    if (editingId.value === id) editingId.value = ''
    // 引用该供应商的分组改回默认供应商，避免留下悬空 providerId
    if (groups.value.some(g => g.providerId === id)) {
      const next = groups.value.map(g => (g.providerId === id ? normalizeQuickGroup({ ...g, providerId: '' }) : g))
      emit('quick-groups', next)
      emit('notify', '已删除供应商；引用它的分组已改回默认供应商')
    } else {
      emit('notify', '已删除供应商')
    }
  })
}
function providerOptionLabel(p) {
  return p.name + (p.configured ? '' : '（未配置 Key）')
}
function defaultProviderName() {
  const p = providers.value.find(x => x.id === activeProviderId.value)
  return p ? p.name : ''
}
function setActiveProvider(id) {
  if (!id || id === activeProviderId.value) return
  const r = window.piBridge && window.piBridge.quickSetActive
    ? window.piBridge.quickSetActive(id)
    : { ok: false, error: '当前环境不支持切换默认供应商' }
  if (!r || !r.ok) return emit('notify', (r && r.error) || '切换默认供应商失败')
  applyState(r.state)
  emit('notify', '已切换默认供应商')
}

async function testProvider(p) {
  testing.value = p.id
  try {
    const r = await window.piBridge.quickTest(p.id)
    if (r && r.ok) emit('notify', r.kind === 'models' ? `连接成功，可拉取 ${r.models.length} 个模型` : '连接成功')
    else emit('notify', '连接失败：' + ((r && r.error) || '未知错误'))
  } catch (e) {
    emit('notify', '连接失败：' + String((e && e.message) || e))
  } finally {
    testing.value = ''
  }
}
async function loadModels(id) {
  modelsLoading.value = id
  try {
    const r = await window.piBridge.quickListModels(id)
    if (r && r.ok) {
      modelOptions.value = r.models || []
      emit('notify', `已拉取 ${modelOptions.value.length} 个模型`)
    } else {
      emit('notify', '拉取失败：' + ((r && r.error) || '该供应商可能不支持模型列表，请手动填写'))
    }
  } catch (e) {
    emit('notify', '拉取失败：' + String((e && e.message) || e))
  } finally {
    modelsLoading.value = ''
  }
}

// 上次退出时若停在工作台，快速供应商状态可能还没水合；进入本页时补拉一次
function ensureQuickState() {
  if (providers.value.length) return
  if (!window.piBridge || !window.piBridge.quickState) return
  try {
    const st = window.piBridge.quickState()
    if (st && st.providers) emit('updated', st)
  } catch (_) {}
}
onMounted(ensureQuickState)

function kindLabel(kind) { return KIND_LABELS[kind] || '对话' }
function providerOf(g) { return providers.value.find(p => p.id === g.providerId) || null }
function groupSummary(g) {
  const parts = []
  // 名称已经表达了类型时不再重复（如「翻译 · 翻译」）
  if (g.name !== kindLabel(g.kind)) parts.push(kindLabel(g.kind))
  const p = providerOf(g)
  if (!g.providerId) parts.push('默认供应商')
  else if (!p) parts.push('供应商已失效')
  else parts.push(p.name + (p.configured ? '' : '（未配置）'))
  const model = resolveQuickModel(g, p)
  if (model) parts.push(String(model).split('/').pop())
  if (g.kind === 'translate' && g.targetLang) parts.push(g.targetLang)
  if (g.kind === 'image' && g.size) parts.push(g.size.replace('x', '×'))
  return parts
}
function modelPlaceholder() {
  const g = editingGroup.value
  const p = g && providerOf(g)
  return (p && p.model) || '默认模型'
}

const canDeleteGroup = computed(() => {
  const g = editingGroup.value
  return !!g && groups.value.length > 1 && groups.value.some(x => x.id === g.id)
})

function editGroup(g) {
  reset()
  editingGroup.value = normalizeQuickGroup({ ...g })
  emit('editing-change', editingGroup.value)
}
function addGroup() {
  reset()
  editingGroup.value = newQuickGroup('chat')
  emit('editing-change', editingGroup.value)
}
function clearEditing() {
  reset()
  editingGroup.value = null
  editingId.value = ''
  emit('editing-change', null)
}
function setGroupKind(kind) {
  const g = editingGroup.value
  if (!g || !GROUP_KINDS.includes(kind)) return
  g.kind = kind
  if (kind === 'translate' && !g.targetLang) g.targetLang = '中英互译'
}
function saveGroup() {
  const g = editingGroup.value
  if (!g) return
  if (!String(g.name || '').trim()) return emit('notify', '请填写分组名称')
  const nextGroup = normalizeQuickGroup(g)
  const exists = groups.value.some(x => x.id === nextGroup.id)
  const next = exists
    ? groups.value.map(x => (x.id === nextGroup.id ? nextGroup : x))
    : [...groups.value, nextGroup]
  emit('quick-groups', next)
  clearEditing()
  emit('notify', exists ? '分组已保存' : '已创建分组')
}
function requestDeleteGroup() {
  const g = editingGroup.value
  if (!g) return
  if (!canDeleteGroup.value) {
    return emit('notify', groups.value.length <= 1 ? '至少保留一个快速分组' : '请先保存分组再删除')
  }
  // 不在子组件里清空编辑态：父级删除成功会关闭设置；失败（如任务运行中）时保留用户已填内容
  confirm('delGroup', () => emit('delete-quick-group', g))
}

async function importFromPi() {
  if (!window.piBridge || !window.piBridge.configState) return emit('notify', '当前环境不支持读取 Pi 配置')
  const st = window.piBridge.configState()
  if (!st || !st.ok) return emit('notify', '读取 Pi 配置失败：' + ((st && st.error) || '未知错误'))
  const list = (st.providers || []).filter(p => p.api === 'openai-completions' && p.baseUrl)
  if (!list.length) return emit('notify', '没有可导入的 OpenAI 兼容供应商')
  let imported = 0
  for (const p of list) {
    const r = window.piBridge.quickSaveProvider({
      name: p.name || p.id, baseUrl: p.baseUrl, model: (p.models && p.models[0]) || '', vision: false,
    })
    if (r && r.ok) imported++
    if (r && r.state) emit('updated', r.state)
  }
  emit('notify', `已导入 ${imported} 个供应商（Key 需在快速设置中重新填写）`)
}

function openGroupById(id) {
  const g = groups.value.find(x => x.id === id)
  if (g) editGroup(g)
}
function isDirty() {
  return !!editingGroup.value || (!!editingId.value && providerSnapshot() !== formBaseline.value)
}

defineExpose({ clearEditing, openGroupById, isDirty })
</script>

<template>
  <div class="quick-settings" :class="{ editing: !!editingGroup }">
    <template v-if="editingGroup">
      <div class="qs-form">
        <label class="field">
          <span>分组名称</span>
          <input v-model="editingGroup.name" type="text" maxlength="30" placeholder="如：技术翻译" />
        </label>
        <div class="form-row">
          <label>类型
            <select :value="editingGroup.kind" @change="setGroupKind($event.target.value)">
              <option v-for="k in GROUP_KINDS" :key="k" :value="k">{{ KIND_LABELS[k] }}</option>
            </select>
          </label>
          <label>供应商
            <select v-model="editingGroup.providerId">
              <option value="">跟随默认供应商{{ defaultProviderName() ? '（' + defaultProviderName() + '）' : '' }}</option>
              <option v-for="p in providers" :key="p.id" :value="p.id">{{ p.name }}</option>
            </select>
          </label>
        </div>
        <div v-if="editingGroup.kind === 'image'" class="form-row">
          <label>生图模型
            <input v-model="editingGroup.imageModel" placeholder="沿用供应商生图模型" />
          </label>
          <label>默认尺寸
            <select v-model="editingGroup.size">
              <option value="1024x1024">1024×1024</option>
              <option value="1024x1536">1024×1536</option>
              <option value="1536x1024">1536×1024</option>
              <option value="512x512">512×512</option>
            </select>
          </label>
          <label>默认数量
            <select v-model.number="editingGroup.n">
              <option v-for="c in [1, 2, 3, 4]" :key="c" :value="c">{{ c }}</option>
            </select>
          </label>
        </div>
        <div v-else class="form-row">
          <label>模型
            <input v-model="editingGroup.model" :placeholder="modelPlaceholder()" />
          </label>
          <label v-if="editingGroup.kind === 'translate'">目标语言
            <select v-model="editingGroup.targetLang">
              <option value="">不指定</option>
              <option v-for="l in TARGET_LANG_OPTIONS" :key="l" :value="l">{{ l }}</option>
            </select>
          </label>
        </div>
        <label v-if="editingGroup.kind !== 'image'" class="field">
          <span>系统提示词（作为每次对话前缀）</span>
          <textarea v-model="editingGroup.prompt" rows="4" placeholder="定义该分组的角色、语气、输出格式…"></textarea>
        </label>
        <div class="form-actions">
          <button v-if="canDeleteGroup" class="danger-link" @click="requestDeleteGroup">
            <Icon name="trash" :size="12" />{{ isConfirming('delGroup') ? '再点一次确认删除（含该分组对话）' : '删除这个分组' }}
          </button>
          <span class="spacer"></span>
          <button class="mini-btn" @click="clearEditing">取消</button>
          <button class="mini-btn accent-btn" @click="saveGroup">保存</button>
        </div>
      </div>
    </template>

    <template v-else>
      <section class="qs-sec">
        <div class="qs-head">
          <span class="qs-title">供应商</span>
          <span class="qs-sub">Key 只存本机，不参与云同步</span>
          <span class="spacer"></span>
          <button class="mini-btn" :disabled="!providers.length" @click="importFromPi">从 Pi 配置导入</button>
          <button class="mini-btn accent-btn" @click="addCustom">+ 自定义端点</button>
        </div>

        <div class="qs-default-row">
          <span class="qs-default-label">默认供应商</span>
          <select class="qs-default-select" :value="activeProviderId" @change="setActiveProvider($event.target.value)">
            <option value="" disabled>请选择</option>
            <option v-for="p in providers" :key="p.id" :value="p.id">{{ providerOptionLabel(p) }}</option>
          </select>
          <span class="qs-sub">分组未单独指定时使用</span>
        </div>

        <div v-for="p in providers" :key="p.id" class="prov-row">
          <span class="prov-name">{{ p.name }}</span>
          <span class="prov-badge" :class="{ ok: p.hasKey, def: p.id === activeProviderId }">
            {{ p.id === activeProviderId ? '默认 · ' : '' }}{{ p.hasKey ? '已配置' : (p.optionalKey ? '无需 Key' : '未配置') }}
          </span>
          <span class="prov-url">{{ p.baseUrl }}</span>
          <span class="prov-model">{{ p.model }}</span>
          <span class="spacer"></span>
          <button class="mini-btn" @click="startEdit(p)">编辑</button>
          <button class="mini-btn" :disabled="testing === p.id" @click="testProvider(p)">{{ testing === p.id ? '测试中…' : '测试' }}</button>
          <button
            v-if="p.hasKey" class="mini-btn" :class="{ danger: isConfirming('key:' + p.id) }"
            @click="removeKey(p.id)"
          >{{ isConfirming('key:' + p.id) ? '再点一次确认' : '清除 Key' }}</button>
          <button v-if="!p.preset" class="mini-btn danger" @click="removeProvider(p.id)">
            {{ isConfirming('prov:' + p.id) ? '再点一次确认' : '删除' }}
          </button>
        </div>

        <div v-if="editingId" class="prov-form">
          <div class="form-row">
            <label>名称<input v-model="form.name" placeholder="例如：公司中转站" /></label>
            <label>Base URL<input v-model="form.baseUrl" placeholder="https://api.example.com/v1" /></label>
          </div>
          <div class="form-row">
            <label>API Key<input v-model="form.apiKey" type="password" :placeholder="editingId === '__new__' ? 'sk-…（Ollama 可留空）' : '留空保持不变'" autocomplete="off" /></label>
            <label>默认模型<input v-model="form.model" list="quick-model-options" placeholder="gpt-4o-mini" /></label>
          </div>
          <div class="form-row">
            <label>生图模型<input v-model="form.imageModel" placeholder="gpt-image-1（可留空）" /></label>
            <label class="check"><input v-model="form.vision" type="checkbox" /> 支持图片输入（视觉）</label>
          </div>
          <datalist id="quick-model-options">
            <option v-for="m in modelOptions" :key="m" :value="m" />
          </datalist>
          <div class="form-actions">
            <button class="mini-btn" @click="cancelEdit">取消</button>
            <button v-if="editingId !== '__new__'" class="mini-btn" :disabled="modelsLoading === editingId" @click="loadModels(editingId)">
              {{ modelsLoading === editingId ? '拉取中…' : '拉取模型列表' }}
            </button>
            <button class="mini-btn accent-btn" @click="editingId === '__new__' ? saveNew() : saveProvider()">保存</button>
          </div>
        </div>
      </section>

      <section class="qs-sec">
        <div class="qs-head">
          <span class="qs-title">快速分组</span>
          <span class="qs-sub">可新建、重命名或删除；每个分组独立指定供应商与提示词</span>
        </div>
        <button v-for="g in groups" :key="g.id" class="grp-row" @click="editGroup(g)">
          <span class="grp-name">{{ g.name }}</span>
          <span class="grp-sum">
            <span v-for="(part, i) in groupSummary(g)" :key="i" class="sum-i">{{ part }}</span>
          </span>
          <Icon name="chevron" :size="12" class="grp-chev" />
        </button>
        <button class="add-row" @click="addGroup"><Icon name="plus" :size="12" />新建分组</button>
      </section>
    </template>
  </div>
</template>

<style scoped>
.quick-settings { display: flex; flex-direction: column; gap: 18px; padding-bottom: 6px; }
.quick-settings.editing { padding-bottom: 0; }
.qs-sec { display: flex; flex-direction: column; gap: 8px; }
.qs-head { display: flex; align-items: baseline; gap: 8px; }
.qs-title { font-size: 12.5px; font-weight: 500; color: var(--ink); }
.qs-sub { font-size: 10.5px; color: var(--ink-3); }
.spacer { flex: 1; }
.qs-default-row { display: flex; align-items: center; gap: 8px; }
.qs-default-label { font-size: 10.5px; color: var(--ink-3); }
.qs-default-select {
  font-size: 11px; color: var(--ink-2); background: var(--paper);
  border: 1px solid var(--line); border-radius: 5px; padding: 3px 6px; outline: 0; max-width: 220px;
}
.qs-default-select:focus { border-color: var(--accent); }
.prov-row { display: flex; align-items: center; gap: 8px; border: 1px solid var(--line); border-radius: 7px; padding: 6px 9px; font-size: 11.5px; }
.prov-name { color: var(--ink); font-weight: 500; white-space: nowrap; flex: none; max-width: 110px; overflow: hidden; text-overflow: ellipsis; }
.prov-badge { font-size: 10px; color: var(--ink-3); border: 1px solid var(--line-2); border-radius: 4px; padding: 1px 4px; white-space: nowrap; flex: none; }
.prov-badge.ok { color: var(--accent); border-color: var(--accent); }
.prov-badge.def { border-color: var(--accent); color: var(--accent); }
.prov-url { color: var(--ink-3); font-family: var(--mono); font-size: 10px; max-width: 160px; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.prov-model { color: var(--ink-3); font-size: 10px; max-width: 100px; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mini-btn.danger { color: var(--danger); }
.prov-form { border: 1px solid var(--line-2); border-radius: 7px; padding: 10px; display: flex; flex-direction: column; gap: 8px; background: var(--surface); }
.form-row { display: flex; gap: 10px; flex-wrap: wrap; }
.form-row > label { flex: 1 1 160px; min-width: 0; display: flex; flex-direction: column; gap: 4px; font-size: 10.5px; color: var(--ink-3); }
.form-row input, .form-row select, .form-row textarea {
  font-size: 12px; color: var(--ink); background: var(--paper); border: 1px solid var(--line-2);
  border-radius: 5px; padding: 5px 7px; outline: 0; min-width: 0; width: 100%;
}
.form-row input:focus, .form-row select:focus, .form-row textarea:focus { border-color: var(--accent); }
.form-row .check { flex-direction: row; align-items: center; gap: 6px; padding-top: 16px; }
.form-row .check input { width: auto; }
.form-actions { display: flex; justify-content: flex-end; gap: 6px; }
.accent-btn { background: var(--accent); color: var(--on-accent); border-color: var(--accent); }
.accent-btn:hover { background: var(--accent-strong); }

.grp-row {
  display: grid; grid-template-columns: auto minmax(0, 1fr) auto; align-items: center; gap: 12px;
  width: 100%; text-align: left; padding: 9px 2px; border-bottom: 1px solid var(--line);
}
.grp-row:hover { background: var(--surface); }
.grp-name { font-size: 12.5px; color: var(--ink); font-weight: 500; }
.grp-sum { display: flex; gap: 8px; min-width: 0; overflow: hidden; }
.sum-i {
  font-size: 10.5px; color: var(--ink-3); white-space: nowrap; overflow: hidden;
  text-overflow: ellipsis; max-width: 150px; flex: none;
}
.sum-i + .sum-i { padding-left: 8px; border-left: 1px solid var(--line); }
.grp-chev { color: var(--ink-3); }
.add-row {
  display: flex; align-items: center; justify-content: center; gap: 5px;
  margin-top: 4px; padding: 8px; border-radius: var(--r-sm);
  font-size: 12px; color: var(--accent); background: var(--surface);
}
.add-row:hover { background: var(--accent-soft); }

.qs-form { display: flex; flex-direction: column; gap: 11px; }
.qs-form label { display: flex; flex-direction: column; gap: 4px; }
.qs-form label > span { font-size: 11.5px; color: var(--ink-2); }
.qs-form input[type="text"], .qs-form textarea, .qs-form select {
  border: 1px solid var(--line-2); border-radius: 5px; padding: 6px 8px; font-size: 12px;
  background: var(--raised); color: var(--ink);
}
.qs-form input[type="text"]:focus, .qs-form textarea:focus, .qs-form select:focus {
  outline: 0; border-color: var(--accent);
}
.qs-form .form-actions {
  display: flex; align-items: center; gap: 8px;
  position: sticky; bottom: -16px; z-index: 1;
  margin: 2px -18px -16px; padding: 10px 18px;
  background: var(--paper); border-top: 1px solid var(--line);
}
.danger-link { display: inline-flex; align-items: center; gap: 4px; font-size: 11.5px; color: var(--ink-3); padding: 3px 4px; border-radius: 4px; }
.danger-link:hover { color: var(--danger); background: var(--danger-soft); }

@media (max-width: 560px) {
  .prov-row { flex-wrap: wrap; }
  .prov-url, .prov-model { max-width: 100%; }
}
</style>

<script setup>
// 工作台默认配置：替代原分组页的全局项，作用于新建会话与未显式覆盖的会话
import { ref, computed, watch } from 'vue'
import { PRESET_LIST, PRESET_LABEL } from '../workbench-presets.js'
import { THINKING_LEVELS, THINKING_LABELS, riskKeysOf } from '../constants.js'
import { normalizeWorkbenchDefaults, buildWorkbenchTool } from '../workbench-config.js'
import { useConfirm } from '../composables/useConfirm.js'

const props = defineProps({
  defaults: { type: Object, default: () => ({}) },
  models: { type: Array, default: () => [] },
})
const emit = defineEmits(['save', 'notify'])

const APPROVAL_MODES = [
  { id: 'standard', label: '标准审批' },
  { id: 'auto-edit', label: '自动放行编辑' },
  { id: 'yolo', label: '完全自主（免审批）' },
]

const form = ref(normalizeWorkbenchDefaults(props.defaults))
watch(() => props.defaults, v => { form.value = normalizeWorkbenchDefaults(v) }, { deep: true })

const dirty = computed(() => JSON.stringify(normalizeWorkbenchDefaults(form.value)) !== JSON.stringify(normalizeWorkbenchDefaults(props.defaults)))
function isDirty() { return dirty.value }

const modelOptions = computed(() => {
  const out = [{ id: '', label: '默认（继承 pi 设置）' }]
  for (const m of (props.models || [])) {
    const id = m && (m.display || m.id || m.modelId || m.model)
    if (!id) continue
    out.push({ id, label: (m && (m.display || m.name || m.label)) || id })
  }
  return out
})

const skillMcp = computed({
  get() {
    if (form.value.skills === 'off') return 'off'
    if (form.value.mcp === 'off') return 'skills-only'
    return 'all'
  },
  set(v) {
    if (v === 'off') form.value = { ...form.value, skills: 'off', mcp: 'off' }
    else if (v === 'skills-only') form.value = { ...form.value, skills: 'all', mcp: 'off' }
    else form.value = { ...form.value, skills: 'all', mcp: 'all' }
  },
})

function patch(k, v) { form.value = { ...form.value, [k]: v } }
const { isConfirming, confirm } = useConfirm()

function doSave() { emit('save', normalizeWorkbenchDefaults(form.value)) }
function save() {
  const orig = buildWorkbenchTool(normalizeWorkbenchDefaults(props.defaults))
  const next = buildWorkbenchTool(form.value)
  const origRisk = riskKeysOf(orig)
  const addedRisk = [...riskKeysOf(next)].some(k => !origRisk.has(k))
  const addedToolset = (orig.mcp === 'off' && next.mcp !== 'off') || (!orig.ext && !!next.ext)
  const addedApproval = next.approvalMode !== orig.approvalMode && next.approvalMode !== 'standard'
  if (addedRisk || addedToolset || addedApproval) { confirm('riskSave', doSave); return }
  doSave()
}

defineExpose({ isDirty })
</script>

<template>
  <div class="wb-defaults">
    <div class="field-label">默认权限预设</div>
    <div class="choice-row">
      <button
        v-for="p in PRESET_LIST" :key="p.id" class="choice"
        :class="{ active: form.toolPreset === p.id }"
        @click="patch('toolPreset', p.id)"
      >{{ p.label }}</button>
    </div>
    <span class="hint">新建会话继承此预设；会话内仍可随时切换，当前值：{{ PRESET_LABEL[form.toolPreset] || form.toolPreset }}</span>

    <div class="field-label">默认审批策略</div>
    <div class="choice-row">
      <button
        v-for="m in APPROVAL_MODES" :key="m.id" class="choice"
        :class="{ active: form.approvalMode === m.id, danger: m.id !== 'standard' }"
        @click="patch('approvalMode', m.id)"
      >{{ m.label }}</button>
    </div>
    <span class="hint">完全自主仍会把每次工具调用写入本机审计；会话内可随时切回标准审批。</span>

    <div class="field-label">默认模型与思考</div>
    <div class="inline-fields">
      <select :value="form.model" @change="patch('model', $event.target.value)">
        <option v-for="m in modelOptions" :key="m.id" :value="m.id">{{ m.label }}</option>
      </select>
      <select :value="form.thinking" @change="patch('thinking', $event.target.value)">
        <option value="">默认（继承 pi 设置）</option>
        <option v-for="lv in THINKING_LEVELS.filter(Boolean)" :key="lv" :value="lv">{{ THINKING_LABELS[lv] || lv }}</option>
      </select>
    </div>

    <div class="field-label">技能与 MCP</div>
    <div class="choice-row">
      <button class="choice" :class="{ active: skillMcp === 'off' }" @click="skillMcp = 'off'">全部关闭</button>
      <button class="choice" :class="{ active: skillMcp === 'skills-only' }" @click="skillMcp = 'skills-only'">仅技能</button>
      <button class="choice" :class="{ active: skillMcp === 'all', danger: true }" @click="skillMcp = 'all'">技能 + MCP</button>
    </div>

    <div class="field-label">高级项</div>
    <label class="check-row"><input type="checkbox" :checked="!!form.ext" @change="patch('ext', $event.target.checked)" /> 加载扩展（Plan / Todo / Subagent）</label>
    <label class="check-row"><input type="checkbox" :checked="!!form.context" @change="patch('context', $event.target.checked)" /> 读取项目 AGENTS.md 规范</label>
    <label class="check-row"><input type="checkbox" :checked="!!form.templates" @change="patch('templates', $event.target.checked)" /> 启用提示词模板</label>

    <div class="field-label">附加提示词</div>
    <textarea
      class="prompt-box" rows="4" :value="form.prompt"
      placeholder="对工作台所有新会话生效的附加系统提示词，留空表示不附加"
      @input="patch('prompt', $event.target.value)"
    ></textarea>

    <div class="actions">
      <button class="btn-primary" :disabled="!dirty" @click="save">{{ isConfirming('riskSave') ? '再点一次确认保存高风险配置' : '保存默认配置' }}</button>
      <span v-if="dirty" class="hint">{{ isConfirming('riskSave') ? '新增了写文件、命令、MCP/扩展能力或放宽审批策略，请确认后保存' : '有未保存修改' }}</span>
    </div>
  </div>
</template>

<style scoped>
.wb-defaults { display: flex; flex-direction: column; gap: 8px; padding: 4px 2px 12px; }
.field-label { font-size: 12px; color: var(--ink-2); margin-top: 8px; }
.choice-row { display: flex; flex-wrap: wrap; gap: 6px; }
.choice { padding: 4px 10px; border: 1px solid var(--line); background: transparent; color: var(--ink-2); border-radius: 6px; cursor: pointer; }
.choice.active { border-color: var(--accent); color: var(--ink); }
.choice.danger.active { border-color: var(--danger, #d9534f); color: var(--danger, #d9534f); }
.inline-fields { display: flex; gap: 8px; flex-wrap: wrap; }
.inline-fields select { flex: 1; min-width: 160px; padding: 4px 8px; border: 1px solid var(--line); background: transparent; color: var(--ink); border-radius: 6px; }
.check-row { display: flex; align-items: center; gap: 6px; font-size: 12px; color: var(--ink-2); }
.prompt-box { width: 100%; box-sizing: border-box; padding: 8px; border: 1px solid var(--line); background: transparent; color: var(--ink); border-radius: 6px; resize: vertical; font: inherit; }
.hint { font-size: 11px; color: var(--ink-3); }
.actions { display: flex; align-items: center; gap: 10px; margin-top: 10px; }
.btn-primary { padding: 5px 14px; border-radius: 6px; border: 1px solid var(--accent); background: var(--accent); color: #fff; cursor: pointer; }
.btn-primary:disabled { opacity: .5; cursor: default; }
</style>

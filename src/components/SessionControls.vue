<script setup>
// 按会话覆盖：模型、思考强度、技能开关、MCP 开关
import { computed } from 'vue'
import { THINKING_LEVELS, THINKING_LABELS } from '../constants.js'

const props = defineProps({
  session: { type: Object, default: null },
  group: { type: Object, default: null },
  models: { type: Array, default: () => [] },
  defaults: { type: Object, default: () => ({}) },
  disabled: { type: Boolean, default: false },
})
const emit = defineEmits(['change'])

const ov = computed(() => (props.session && props.session.overrides) || {})
const levels = THINKING_LEVELS.filter(Boolean)
const groupModel = computed(() => {
  const raw = (props.group && props.group.model) ||
    (props.defaults && (props.defaults.modelName || props.defaults.modelId)) || ''
  return raw ? String(raw).split('·')[0].trim() : ''
})
const groupThink = computed(() => {
  const lv = (props.group && props.group.thinking) || (props.defaults && props.defaults.thinkingLevel) || ''
  return lv ? (THINKING_LABELS[lv] || lv) : ''
})

function set(key, value) {
  emit('change', { [key]: value === '' ? null : value })
}
</script>

<template>
  <div class="sc-bar">
    <span class="sc-label">本会话</span>
    <select class="sc-select" :value="ov.model || ''" :disabled="disabled" title="按会话覆盖模型" @change="set('model', $event.target.value)">
      <option value="">{{ groupModel ? '模型跟随分组（' + groupModel + '）' : '模型跟随分组' }}</option>
      <option v-if="ov.model && !models.some(m => m.display === ov.model)" :value="ov.model">{{ ov.model }}</option>
      <option v-for="m in models" :key="m.display" :value="m.display">{{ m.display }}</option>
    </select>
    <select class="sc-select" :value="ov.thinking || ''" :disabled="disabled" title="按会话覆盖思考强度" @change="set('thinking', $event.target.value)">
      <option value="">{{ groupThink ? '思考跟随分组（' + groupThink + '）' : '思考跟随分组' }}</option>
      <option v-for="lv in levels" :key="lv" :value="lv">{{ THINKING_LABELS[lv] || lv }}</option>
    </select>
    <select class="sc-select" :value="ov.skills || ''" :disabled="disabled" title="按会话启用/停用技能" @change="set('skills', $event.target.value)">
      <option value="">技能跟随分组</option>
      <option value="off">技能关闭</option>
      <option value="all">技能全部</option>
    </select>
    <select class="sc-select" :value="ov.mcp || ''" :disabled="disabled" title="按会话启用/停用 MCP" @change="set('mcp', $event.target.value)">
      <option value="">MCP 跟随分组</option>
      <option value="off">MCP 关闭</option>
      <option value="all">MCP 全部</option>
    </select>
  </div>
</template>

<style scoped>
.sc-bar {
  flex: none; display: flex; align-items: center; gap: 6px; flex-wrap: wrap;
  padding: 4px 18px; border-top: 1px solid var(--line); font-size: 10.5px; color: var(--ink-3);
}
.sc-label { color: var(--ink-3); }
.sc-select {
  font-size: 10.5px; color: var(--ink-2); background: var(--paper);
  border: 1px solid var(--line); border-radius: 5px; padding: 2px 4px; outline: 0; max-width: 220px;
}
.sc-select:focus { border-color: var(--accent); }
.sc-select:disabled { opacity: .55; }
</style>

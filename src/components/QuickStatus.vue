<script setup>
// 快速模式状态读数：当前供应商 · 实际生效模型；点击打开当前分组设置
import { computed } from 'vue'

const props = defineProps({
  providerName: { type: String, default: '' },
  modelName: { type: String, default: '' },
  invalid: { type: Boolean, default: false },
  configured: { type: Boolean, default: true },
})

const emit = defineEmits(['open'])

const label = computed(() => {
  if (props.invalid) return '供应商已失效'
  if (!props.providerName) return '未配置供应商'
  return props.providerName + ' · ' + (props.modelName || '未填模型')
})
const warn = computed(() => props.invalid || !props.configured || !props.modelName)
</script>

<template>
  <button
    type="button" class="quick-status" :class="{ warn }"
    :title="invalid ? '当前分组的供应商已失效，点击重新选择' : '打开当前快速分组设置'"
    @click="emit('open')"
  >{{ label }}</button>
</template>

<style scoped>
.quick-status {
  font: inherit; font-size: 10.5px; color: var(--ink-3); text-align: left;
  background: transparent; border: 0; border-radius: 4px; padding: 2px 4px;
  max-width: 55%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  cursor: pointer; transition: color .14s var(--ease), background .14s var(--ease);
}
.quick-status:hover { color: var(--accent); background: var(--surface); }
.quick-status.warn { color: var(--warn-ink); }
.quick-status.warn:hover { color: var(--accent); }
</style>

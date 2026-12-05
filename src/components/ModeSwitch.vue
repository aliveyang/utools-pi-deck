<script setup>
// 顶部模式切换：快速 / 工作台
defineProps({
  mode: { type: String, default: 'quick' },
  compact: { type: Boolean, default: false },
})
const emit = defineEmits(['change'])
</script>

<template>
  <div class="mode-switch" :class="{ compact }" role="tablist" aria-label="PiDeck 模式">
    <button
      class="mode-btn" role="tab" :class="{ active: mode === 'quick' }"
      :aria-selected="mode === 'quick'" @click="emit('change', 'quick')"
    >快速</button>
    <button
      class="mode-btn" role="tab" :class="{ active: mode === 'workbench' }"
      :aria-selected="mode === 'workbench'" @click="emit('change', 'workbench')"
    >工作台</button>
  </div>
</template>

<style scoped>
.mode-switch {
  display: inline-flex; align-items: center; gap: 1px; flex: none;
  background: var(--surface-2); border: 1px solid var(--line); border-radius: 7px;
  padding: 2px;
}
.mode-btn {
  font-size: 11px; line-height: 1; padding: 5px 9px; border-radius: 5px;
  color: var(--ink-3); transition: background .14s var(--ease), color .14s var(--ease);
  white-space: nowrap;
}
.mode-btn:hover { color: var(--ink-2); }
.mode-btn.active { background: var(--paper); color: var(--ink); box-shadow: 0 1px 2px rgba(0,0,0,.06); }
.mode-switch.compact { padding: 1px; }
.mode-switch.compact .mode-btn { padding: 4px 7px; font-size: 10.5px; }
</style>

<script setup>
// 预留：会话内分支导航。当前版本按 spec 的降级条款只提供「从此处分叉」，
// 未接线 navigate_tree / get_tree；启用前需先补 piCapabilities 协议探测与消息树重载。
defineProps({
  index: { type: Number, default: 1 },
  total: { type: Number, default: 1 },
})
const emit = defineEmits(['branch'])
</script>

<template>
  <span class="branch-nav" title="会话内分支切换（navigate_tree）">
    <button :disabled="index <= 1" @click="emit('branch', -1)">‹</button>
    <span>{{ index }}/{{ total }}</span>
    <button :disabled="index >= total" @click="emit('branch', 1)">›</button>
  </span>
</template>

<style scoped>
.branch-nav {
  display: inline-flex; align-items: center; gap: 3px; padding: 1px 5px;
  border-radius: 4px; border: 1px solid var(--line); background: var(--surface);
  font-family: var(--mono); font-size: 10.5px; color: var(--ink-2);
}
.branch-nav button { padding: 0 3px; color: var(--ink-2); }
.branch-nav button:hover:not(:disabled) { color: var(--accent); }
.branch-nav button:disabled { opacity: .35; cursor: default; }
</style>

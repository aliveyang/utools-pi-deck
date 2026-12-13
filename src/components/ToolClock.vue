<script setup>
// 工具调用独立秒表：只让本组件按 100ms 重渲染，避免流式消息整体重算
import { ref, computed, onMounted, onBeforeUnmount, watch } from 'vue'
import { fmtDuration } from '../tool-format.js'

const props = defineProps({
  startedAt: { type: Number, default: 0 },
  durationMs: { type: Number, default: 0 },
  running: { type: Boolean, default: false },
})

const now = ref(Date.now())
let timer = null

const elapsed = computed(() => {
  if (Number(props.durationMs) > 0) return Number(props.durationMs)
  if (!props.running) return 0
  const start = Number(props.startedAt) || 0
  return start ? Math.max(0, now.value - start) : 0
})
const show = computed(() => elapsed.value >= 100)
const label = computed(() => fmtDuration(elapsed.value))

function syncTimer() {
  if (timer) { clearInterval(timer); timer = null }
  if (props.running && !(Number(props.durationMs) > 0)) {
    now.value = Date.now()
    timer = setInterval(() => { now.value = Date.now() }, 100)
  }
}

onMounted(syncTimer)
onBeforeUnmount(() => { if (timer) { clearInterval(timer); timer = null } })
watch(() => [props.running, props.durationMs], syncTimer)
</script>

<template>
  <span v-if="show" class="tool-clock">{{ label }}</span>
</template>

<style scoped>
.tool-clock {
  flex: none; font-family: var(--mono); font-size: 10.5px; color: var(--ink-3);
  font-variant-numeric: tabular-nums;
}
</style>

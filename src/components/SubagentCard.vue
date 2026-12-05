<script setup>
// 子代理卡片：运行状态、任务摘要、结果回填与取消入口
import { ref, computed } from 'vue'
import Icon from './Icon.vue'

const props = defineProps({
  agent: { type: Object, required: true },
  sessionRunning: { type: Boolean, default: false },
})
const emit = defineEmits(['cancel'])

const open = ref(false)
const status = computed(() => props.agent.status || 'running')
const label = computed(() => ({
  running: '运行中',
  done: '已完成',
  error: '失败',
  cancelled: '已取消',
  stopped: '未完成',
}[status.value] || '运行中'))
const task = computed(() => String(props.agent.task || '').slice(0, 300))
const result = computed(() => String(props.agent.result || ''))
</script>

<template>
  <div class="sub-card" :class="status">
    <div class="sub-head">
      <span class="sub-dot"></span>
      <span class="sub-title">子代理</span>
      <span class="sub-status">{{ label }}</span>
      <span class="spacer"></span>
      <button
        v-if="status === 'running' && sessionRunning"
        class="mini-btn" @click="emit('cancel', agent)"
      >取消</button>
      <button v-if="result" class="mini-btn" @click="open = !open">{{ open ? '收起结果' : '查看结果' }}</button>
    </div>
    <div v-if="task" class="sub-task">任务：{{ task }}</div>
    <pre v-if="open && result" class="sub-result">{{ result }}</pre>
  </div>
</template>

<style scoped>
.sub-card { border: 1px solid var(--line-2); border-radius: 8px; padding: 8px 10px; margin: 6px 0; background: var(--paper); }
.sub-card.running { border-color: var(--accent); }
.sub-card.error { border-color: var(--danger); }
.sub-head { display: flex; align-items: center; gap: 6px; font-size: 11px; color: var(--ink-2); }
.sub-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--ink-3); flex: none; }
.sub-card.running .sub-dot { background: var(--accent); animation: sub-pulse 1.2s ease infinite; }
.sub-card.error .sub-dot { background: var(--danger); }
.sub-card.cancelled .sub-dot, .sub-card.stopped .sub-dot { background: var(--warn-ink); }
@keyframes sub-pulse { 0%,100% { opacity: 1 } 50% { opacity: .35 } }
.sub-title { font-weight: 500; color: var(--ink); }
.sub-status { font-size: 10px; color: var(--ink-3); }
.spacer { flex: 1; }
.sub-task { margin-top: 5px; font-size: 11px; color: var(--ink-2); line-height: 1.5; word-break: break-word; }
.sub-result {
  margin: 6px 0 0; padding: 6px 8px; max-height: 220px; overflow: auto;
  background: var(--surface); border: 1px solid var(--line); border-radius: 6px;
  font-size: 10.5px; line-height: 1.55; color: var(--ink-2); white-space: pre-wrap; word-break: break-word;
}
</style>

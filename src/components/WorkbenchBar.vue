<script setup>
// 工作台状态条：上下文占用、压缩、并发运行数、排队位置、全部停止
import Icon from './Icon.vue'

const props = defineProps({
  context: { type: Object, default: null },
  runningCount: { type: Number, default: 0 },
  maxCount: { type: Number, default: 2 },
  currentRunning: { type: Boolean, default: false },
  queuePosition: { type: Number, default: 0 },
  compacting: { type: Boolean, default: false },
  cloning: { type: Boolean, default: false },
  canFork: { type: Boolean, default: false },
  approvalCount: { type: Number, default: 0 },
  subagentCount: { type: Number, default: 0 },
  changeCount: { type: Number, default: 0 },
  caps: { type: Object, default: () => ({ ok: true, reason: '' }) },
})
const emit = defineEmits(['compact', 'stopAll', 'fork', 'clone', 'openDrawer'])

function pct() {
  const c = props.context
  if (!c) return 0
  const p = Number(c.percent)
  if (Number.isFinite(p)) return Math.max(0, Math.min(100, Math.round(p)))
  if (c.tokens && c.contextWindow) return Math.max(0, Math.min(100, Math.round(c.tokens / c.contextWindow * 100)))
  return 0
}
function fmtTokens(n) {
  const v = Number(n) || 0
  if (v >= 1000000) return (v / 1000000).toFixed(1) + 'M'
  if (v >= 1000) return Math.round(v / 1000) + 'k'
  return String(v)
}
</script>

<template>
  <div class="wb-bar">
    <button class="wb-btn" @click="emit('openDrawer', 'context')">上下文</button>
    <button class="wb-btn" @click="emit('openDrawer', 'changes')">变更{{ changeCount ? ' ' + changeCount : '' }}</button>
    <button class="wb-btn" @click="emit('openDrawer', 'files')"><Icon name="folder" :size="10" />文件</button>
    <button class="wb-btn" @click="emit('openDrawer', 'subagents')">子代理{{ subagentCount ? ' ' + subagentCount : '' }}</button>
    <button class="wb-btn" :class="{ alert: approvalCount }" @click="emit('openDrawer', 'approvals')">待审批{{ approvalCount ? ' ' + approvalCount : '' }}</button>
    <span v-if="!caps.ok" class="wb-cap-warn" :title="caps.reason">Pi 版本过低</span>
    <span v-if="context" class="wb-ctx" :title="`上下文占用 ${pct()}%（${fmtTokens(context.tokens)} / ${fmtTokens(context.contextWindow)}）`">
      <span class="wb-ctx-track"><span class="wb-ctx-fill" :class="{ hot: pct() >= 80 }" :style="{ width: pct() + '%' }"></span></span>
      <span class="wb-ctx-label">上下文 {{ pct() }}%</span>
    </span>
    <button v-if="context" class="wb-btn" :disabled="currentRunning || compacting || !caps.ok" @click="emit('compact')">
      {{ compacting ? '压缩中…' : '压缩上下文' }}
    </button>
    <template v-if="canFork">
      <button class="wb-btn" :disabled="currentRunning || !caps.ok" @click="emit('fork')">分叉</button>
      <button class="wb-btn" :disabled="currentRunning || !caps.ok || cloning" @click="emit('clone')">{{ cloning ? '复制中…' : '复制会话' }}</button>
    </template>
    <span v-if="queuePosition" class="wb-queued">排队中 #{{ queuePosition }}</span>
    <span class="spacer"></span>
    <span v-if="runningCount" class="wb-run">{{ runningCount }}/{{ maxCount }} 运行中</span>
    <button v-if="runningCount" class="wb-btn danger" @click="emit('stopAll')">
      <Icon name="stop" :size="10" />全部停止
    </button>
  </div>
</template>

<style scoped>
.wb-bar {
  flex: none; display: flex; align-items: center; gap: 8px;
  padding: 4px 18px; border-top: 1px solid var(--line); font-size: 10.5px; color: var(--ink-3);
  min-height: 26px;
}
.wb-ctx { display: inline-flex; align-items: center; gap: 6px; }
.wb-ctx-track { width: 54px; height: 4px; border-radius: 2px; background: var(--surface-2); overflow: hidden; }
.wb-ctx-fill { display: block; height: 100%; background: var(--accent); border-radius: 2px; transition: width .2s var(--ease); }
.wb-ctx-fill.hot { background: var(--danger); }
.wb-btn {
  display: inline-flex; align-items: center; gap: 3px; padding: 2px 7px; border-radius: 4px;
  color: var(--ink-2); border: 1px solid var(--line); background: var(--paper); font-size: 10.5px;
}
.wb-btn:hover:not(:disabled) { color: var(--accent); border-color: var(--accent); }
.wb-btn:disabled { opacity: .5; }
.wb-btn.alert { color: var(--danger); border-color: var(--danger); }
.wb-cap-warn { color: var(--warn-ink); border: 1px solid var(--warn-line); background: var(--warn-soft); border-radius: 4px; padding: 1px 5px; }
.wb-btn.danger { color: var(--danger); border-color: var(--danger); }
.wb-btn.danger:hover { background: var(--danger); color: var(--paper); }
.wb-queued { color: var(--warn-ink); }
.wb-run { color: var(--accent); }
.spacer { flex: 1; }
</style>

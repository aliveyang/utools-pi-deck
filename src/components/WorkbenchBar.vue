<script setup>
// 工作台单行状态条（28px）：上下文进度 + 变更/文件/子代理/审批 + 运行态 + ⋯ 菜单
import { ref, computed, onBeforeUnmount } from 'vue'
import Icon from './Icon.vue'
import { guardRunEndClick } from '../composer-keys.js'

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
  lastRunEndAt: { type: Number, default: 0 },
  activeTab: { type: String, default: '' },
})
const emit = defineEmits(['compact', 'stop', 'stopAll', 'fork', 'clone', 'export', 'rename', 'openDrawer'])

const moreOpen = ref(false)

const pct = computed(() => {
  const c = props.context
  if (!c) return 0
  const p = Number(c.percent)
  if (Number.isFinite(p)) return Math.max(0, Math.min(100, Math.round(p)))
  if (c.tokens && c.contextWindow) return Math.max(0, Math.min(100, Math.round(c.tokens / c.contextWindow * 100)))
  return 0
})
function fmtTokens(n) {
  const v = Number(n) || 0
  if (v >= 1000000) return (v / 1000000).toFixed(1) + 'M'
  if (v >= 1000) return Math.round(v / 1000) + 'k'
  return String(v)
}
const ctxTitle = computed(() => {
  const c = props.context
  if (!c) return '暂无上下文数据'
  return `上下文占用 ${pct.value}%（${fmtTokens(c.tokens)} / ${fmtTokens(c.contextWindow)} tokens）`
})

function guarded(fn, e) {
  const source = e && e.detail === 0 ? 'keyboard' : 'mouse'
  if (guardRunEndClick(props.lastRunEndAt, Date.now(), source)) return
  fn()
}
function openTab(tab) { emit('openDrawer', tab) }
function toggleMore(e) {
  guarded(() => { moreOpen.value = !moreOpen.value }, e)
}
function more(fn) {
  moreOpen.value = false
  fn()
}
</script>

<template>
  <div class="wb-bar">
    <button class="ctx-pill" :title="ctxTitle" @click="openTab('context')">
      <span class="ctx-track"><span class="ctx-fill" :class="{ hot: pct >= 80 }" :style="{ width: pct + '%' }"></span></span>
      <span>{{ pct }}%</span>
    </button>
    <button class="bar-btn" :class="{ active: activeTab === 'changes' }" @click="openTab('changes')">变更{{ changeCount ? ' ' + changeCount : '' }}</button>
    <button class="bar-btn" :class="{ active: activeTab === 'files' }" @click="openTab('files')">文件</button>
    <button class="bar-btn" :class="{ active: activeTab === 'subagents' }" @click="openTab('subagents')">子代理{{ subagentCount ? ' ' + subagentCount : '' }}</button>
    <button class="bar-btn" :class="{ alert: approvalCount, active: activeTab === 'approvals' }" @click="openTab('approvals')">待审批{{ approvalCount ? ' ' + approvalCount : '' }}</button>
    <span class="spacer"></span>
    <span v-if="!caps.ok" class="bar-btn warn" :title="caps.reason">Pi 版本过低</span>
    <span v-if="queuePosition" class="bar-queued">排队 #{{ queuePosition }}</span>
    <span v-if="runningCount" class="bar-run"><span class="spin-dot"></span>{{ runningCount }}/{{ maxCount }} 运行中</span>
    <button v-if="currentRunning" class="bar-btn" @click="guarded(() => emit('stop'), $event)">停止</button>
    <button v-else-if="runningCount" class="bar-btn danger" @click="guarded(() => emit('stopAll'), $event)">全部停止</button>
    <div class="more-wrap">
      <button class="bar-btn" title="更多会话操作" @click="toggleMore">⋯</button>
      <div v-if="moreOpen" class="more-pop open" @mouseleave="moreOpen = false">
        <button :disabled="!context || currentRunning || compacting || !caps.ok" @click="guarded(() => more(() => emit('compact')), $event)">{{ compacting ? '压缩中…' : '压缩上下文' }}</button>
        <button :disabled="!canFork || currentRunning" @click="more(() => emit('fork'))">从历史消息分叉</button>
        <button :disabled="!canFork || currentRunning || cloning" @click="more(() => emit('clone'))">{{ cloning ? '复制中…' : '复制会话' }}</button>
        <button @click="more(() => emit('export'))">导出 Markdown</button>
        <button @click="more(() => emit('rename'))">重命名会话</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.wb-bar {
  flex: none; height: 28px; box-sizing: border-box; padding: 0 14px; border-top: 1px solid var(--line); background: var(--paper);
  display: flex; align-items: center; gap: 7px; font-size: 11px; color: var(--ink-2); position: relative;
}
.ctx-pill { display: inline-flex; align-items: center; gap: 5px; padding: 2px 6px; border-radius: 5px; }
.ctx-pill:hover { background: var(--surface); color: var(--ink); }
.ctx-track { width: 44px; height: 4px; border-radius: 2px; background: var(--surface-2); overflow: hidden; }
.ctx-fill { display: block; height: 100%; background: var(--accent); transition: width .2s var(--ease); }
.ctx-fill.hot { background: var(--danger); }
.bar-btn {
  display: inline-flex; align-items: center; gap: 4px; padding: 2px 7px; border-radius: 5px;
  border: 1px solid var(--line); background: var(--paper); color: var(--ink-2); font-size: 11px; white-space: nowrap;
}
.bar-btn:hover:not(:disabled) { border-color: var(--accent); color: var(--accent); }
.bar-btn.active { background: var(--accent-soft); border-color: var(--accent); color: var(--accent); }
.bar-btn.alert { border-color: var(--danger); color: var(--danger); background: var(--danger-soft); }
.bar-btn.danger { color: var(--danger); border-color: var(--danger); }
.bar-btn.warn { color: var(--warn-ink); border-color: var(--warn-line); background: var(--warn-soft); }
.bar-btn:disabled { opacity: .5; }
.bar-run { color: var(--accent); font-weight: 500; display: inline-flex; align-items: center; gap: 4px; white-space: nowrap; }
.bar-queued { color: var(--warn-ink); white-space: nowrap; }
.spin-dot { width: 9px; height: 9px; border-radius: 50%; border: 1.5px solid var(--accent); border-top-color: transparent; animation: spin .8s linear infinite; }
@keyframes spin { to { transform: rotate(360deg) } }
.more-wrap { position: relative; }
.more-pop {
  position: absolute; right: 0; bottom: 26px; width: 170px;
  background: var(--raised); border: 1px solid var(--line-2); border-radius: 8px;
  box-shadow: 0 8px 24px rgba(0,0,0,.12); padding: 4px; z-index: 25; display: flex; flex-direction: column; gap: 1px;
}
.more-pop button { padding: 6px 8px; border-radius: 5px; text-align: left; font-size: 11.5px; color: var(--ink-2); }
.more-pop button:hover:not(:disabled) { background: var(--surface); color: var(--ink); }
.more-pop button:disabled { opacity: .45; }
</style>

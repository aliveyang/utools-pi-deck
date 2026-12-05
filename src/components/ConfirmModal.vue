<script setup>
// 通用确认弹窗：用于 MCP 新增 / 按会话启用全部工具等高风险操作
import { onMounted, onUnmounted } from 'vue'

const props = defineProps({
  open: { type: Boolean, default: false },
  title: { type: String, default: '确认操作' },
  message: { type: String, default: '' },
  detail: { type: Array, default: () => [] },
  confirmText: { type: String, default: '确认' },
  danger: { type: Boolean, default: false },
})
const emit = defineEmits(['confirm', 'cancel'])

// Esc 应先取消确认框，而不是冒泡到外层把整个设置弹窗关掉
function onKeydown(e) {
  if (!props.open || e.key !== 'Escape') return
  e.preventDefault()
  e.stopImmediatePropagation()
  emit('cancel')
}
onMounted(() => { if (typeof window !== 'undefined') window.addEventListener('keydown', onKeydown, true) })
onUnmounted(() => { if (typeof window !== 'undefined') window.removeEventListener('keydown', onKeydown, true) })
</script>

<template>
  <div v-if="open" class="confirm-mask" @click.self="emit('cancel')">
    <div class="confirm-box">
      <div class="confirm-title" :class="{ danger }">{{ title }}</div>
      <p v-if="message" class="confirm-msg">{{ message }}</p>
      <div v-if="detail.length" class="confirm-detail">
        <div v-for="(line, i) in detail" :key="i">{{ line }}</div>
      </div>
      <div class="confirm-actions">
        <button class="mini-btn" @click="emit('cancel')">取消</button>
        <button class="mini-btn" :class="danger ? 'danger-btn' : 'accent-btn'" @click="emit('confirm')">{{ confirmText }}</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.confirm-mask { position: fixed; inset: 0; z-index: 15; background: rgba(20,22,26,.3); display: flex; align-items: center; justify-content: center; }
.confirm-box { width: min(440px, 92vw); background: var(--paper); border: 1px solid var(--line); border-radius: 10px; padding: 14px 16px; }
.confirm-title { font-size: 13px; font-weight: 500; color: var(--ink); margin-bottom: 8px; }
.confirm-title.danger { color: var(--danger); }
.confirm-msg { margin: 0 0 8px; font-size: 11.5px; line-height: 1.6; color: var(--ink-2); }
.confirm-detail { margin: 0 0 10px; padding: 8px 10px; background: var(--surface); border-radius: 6px; font-size: 10.5px; line-height: 1.6; color: var(--ink-3); word-break: break-all; }
.confirm-actions { display: flex; justify-content: flex-end; gap: 6px; }
.accent-btn { background: var(--accent); color: var(--on-accent); border-color: var(--accent); }
.accent-btn:hover { background: var(--accent-strong); }
.danger-btn { background: var(--danger); color: var(--paper); border-color: var(--danger); }
</style>

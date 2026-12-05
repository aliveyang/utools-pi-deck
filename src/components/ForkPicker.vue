<script setup>
// 分叉选择器：列出 Pi 提供的历史用户消息，从此处开启新会话
import Icon from './Icon.vue'

defineProps({
  messages: { type: Array, default: () => [] },
  loading: { type: Boolean, default: false },
  forking: { type: Boolean, default: false },
})
const emit = defineEmits(['close', 'pick'])
</script>

<template>
  <div class="fork-mask" @click.self="emit('close')">
    <div class="fork-box">
      <div class="fork-head">
        <strong>从历史消息分叉</strong>
        <span class="spacer"></span>
        <button class="icon-btn" title="关闭" @click="emit('close')"><Icon name="close" :size="12" /></button>
      </div>
      <div class="fork-list">
        <div v-if="loading" class="fork-empty">正在读取可分叉消息…</div>
        <button
          v-for="m in messages" :key="m.entryId" class="fork-row"
          :disabled="forking"
          @click="emit('pick', m)"
        >
          <span class="fork-idx">↳</span>
          <span class="fork-text">{{ m.text || '(空消息)' }}</span>
        </button>
        <div v-if="!loading && !messages.length" class="fork-empty">当前会话还没有可分叉的用户消息</div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.fork-mask { position: fixed; inset: 0; z-index: 12; background: rgba(20,22,26,.28); display: flex; align-items: center; justify-content: center; }
.fork-box { width: min(520px, 92vw); max-height: 70vh; background: var(--paper); border: 1px solid var(--line); border-radius: 10px; display: flex; flex-direction: column; overflow: hidden; }
.fork-head { display: flex; align-items: center; gap: 8px; padding: 10px 12px; border-bottom: 1px solid var(--line); }
.fork-head strong { font-size: 12.5px; font-weight: 500; }
.spacer { flex: 1; }
.fork-list { overflow-y: auto; padding: 6px; }
.fork-row {
  width: 100%; display: flex; gap: 8px; text-align: left; padding: 7px 9px; border-radius: 6px;
  font-size: 12px; color: var(--ink-2);
}
.fork-row:hover:not(:disabled) { background: var(--surface); color: var(--ink); }
.fork-row:disabled { opacity: .5; }
.fork-idx { color: var(--accent); flex: none; }
.fork-text { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.fork-empty { padding: 18px; text-align: center; font-size: 11.5px; color: var(--ink-3); }
</style>

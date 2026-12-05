<script setup>
// 生图输入区：提示词、尺寸、数量、生成/取消
import { computed } from 'vue'
import Icon from './Icon.vue'
import { sendKeyLabel } from '../constants.js'

const props = defineProps({
  variant: { type: String, default: 'classic' },
  modelValue: { type: String, default: '' },
  size: { type: String, default: '1024x1024' },
  n: { type: Number, default: 1 },
  running: { type: Boolean, default: false },
  configured: { type: Boolean, default: false },
  providerName: { type: String, default: '' },
  modelName: { type: String, default: '' },
  sendKeyMode: { type: String, default: 'ctrl' },
  isMac: { type: Boolean, default: false },
})
const emit = defineEmits(['update:modelValue', 'update:size', 'update:n', 'send', 'cancel', 'openSettings'])

const sizes = [
  { value: '1024x1024', label: '方形 1024×1024' },
  { value: '1024x1536', label: '竖版 1024×1536' },
  { value: '1536x1024', label: '横版 1536×1024' },
  { value: '512x512', label: '小图 512×512' },
]
const counts = [1, 2, 3, 4]
const canSend = computed(() => !!props.modelValue.trim())
const keyHint = computed(() => sendKeyLabel(props.sendKeyMode, props.isMac))
const placeholderText = computed(() => `描述你想生成的画面，${keyHint.value} 生成`)

function onKeydown(e) {
  if (props.running || !props.configured || e.isComposing || e.keyCode === 229) return
  const isCtrl = e.ctrlKey || e.metaKey
  if (props.sendKeyMode === 'enter') {
    if (e.key === 'Enter' && !e.shiftKey && !isCtrl) { e.preventDefault(); emit('send') }
  } else if (e.key === 'Enter' && isCtrl) {
    e.preventDefault()
    emit('send')
  }
}
</script>

<template>
  <div class="img-composer" :class="'v-' + variant">
    <div v-if="!configured" class="img-hint warn">
      <span>尚未配置生图供应商与 image model。</span>
      <button class="mini-btn" @click="emit('openSettings')">去设置</button>
    </div>
    <div class="img-inner">
      <div class="prompt-row">
        <span class="prompt-caret">✦</span>
        <textarea
          class="input" rows="2" :value="modelValue" :disabled="running"
          :placeholder="placeholderText"
          @input="emit('update:modelValue', $event.target.value)" @keydown="onKeydown"
        />
      </div>
      <div class="img-bar">
        <span v-if="variant === 'console'" class="img-meta" :title="providerName || ''">{{ providerName || '未选供应商' }} · {{ modelName || '未填生图模型' }}</span>
        <span class="spacer"></span>
        <label class="img-select">
          尺寸
          <select :value="size" :disabled="running" @change="emit('update:size', $event.target.value)">
            <option v-for="s in sizes" :key="s.value" :value="s.value">{{ s.label }}</option>
          </select>
        </label>
        <label class="img-select">
          数量
          <select :value="n" :disabled="running" @change="emit('update:n', Number($event.target.value))">
            <option v-for="c in counts" :key="c" :value="c">{{ c }}</option>
          </select>
        </label>
        <button v-if="running" class="send-btn stop" title="取消生成" @click="emit('cancel')"><Icon name="stop" :size="12" /></button>
        <button v-else class="send-btn" :disabled="!canSend || !configured" title="生成图片" @click="emit('send')">
          <Icon name="spark" :size="14" :stroke="1.9" />
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.img-composer { flex: none; border-top: 1px solid var(--line); padding: 10px 18px 14px; }
.img-inner { max-width: none; padding: 9px 11px 7px; border: 1px solid var(--line-2); border-radius: 10px; background: var(--paper); }
.img-composer.v-console { padding: 0 24px; }
.img-composer.v-console .img-inner {
  max-width: var(--measure); margin: 0 auto; padding: 13px 0 8px;
  border: 0; border-radius: 0; background: transparent;
}
.img-composer.v-console .img-inner:focus-within { border-color: transparent; box-shadow: none; }
.img-composer.v-console .prompt-row { display: grid; grid-template-columns: 20px minmax(0, 1fr); column-gap: 12px; }
.img-composer.v-console .prompt-caret {
  display: block; font-size: 14px; line-height: 1.65; color: var(--accent); font-weight: 500; user-select: none;
}
.img-composer.v-console .input { font-size: 13.5px; min-height: 44px; }
.img-inner:focus-within { border-color: var(--accent); box-shadow: 0 0 0 2px var(--accent-soft); }
.prompt-row { display: block; }
.prompt-caret { display: none; }
.input { width: 100%; border: 0; outline: 0; resize: none; background: transparent; font-size: 13px; line-height: 1.6; color: var(--ink); min-height: 42px; padding: 0; }
.input::placeholder { color: var(--ink-3); }
.img-bar { display: flex; align-items: center; gap: 8px; margin-top: 4px; }
.img-meta { font-size: 10.5px; color: var(--ink-3); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 42%; }
.spacer { flex: 1; }
.img-select { font-size: 10.5px; color: var(--ink-3); display: inline-flex; align-items: center; gap: 4px; }
.img-select select { font-size: 11px; color: var(--ink-2); background: var(--surface-2); border: 1px solid var(--line); border-radius: 5px; padding: 3px 4px; outline: 0; }
.send-btn { width: 26px; height: 26px; border-radius: 7px; background: var(--accent); color: var(--on-accent); display: flex; align-items: center; justify-content: center; flex: none; }
.send-btn:hover:not(:disabled) { background: var(--accent-strong); }
.send-btn:disabled { background: var(--surface-2); color: var(--ink-3); cursor: default; }
.send-btn.stop { background: var(--danger); color: var(--paper); }
.img-hint { max-width: none; margin: 0 0 8px; padding: 7px 10px; border-radius: var(--r-sm); border: 1px solid var(--warn-line); background: var(--warn-soft); display: flex; align-items: center; justify-content: space-between; gap: 10px; font-size: 11.5px; color: var(--warn-ink); }
@media (max-width: 720px) {
  .img-composer { padding: 8px 14px 12px; }
  .img-composer.v-console { padding: 0 16px; }
}
</style>

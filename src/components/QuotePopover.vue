<script setup>
// 划词引用气泡：独立于对话列表，Teleport 到 body，避免选区导致整树重渲染
import { ref, onMounted, onBeforeUnmount } from 'vue'

const emit = defineEmits(['quote'])
const visible = ref(false)
const left = ref(0)
const top = ref(0)
let selected = ''

function inAssistantSelectable(node) {
  let el = node && (node.nodeType === 1 ? node : node.parentElement)
  while (el) {
    if (el.classList && el.classList.contains('assistant-selectable')) return true
    el = el.parentElement
  }
  return false
}

function onPointerUp(e) {
  if (e.target && e.target.closest && e.target.closest('.quote-popover')) return
  const sel = typeof window !== 'undefined' ? window.getSelection() : null
  const text = sel ? sel.toString().trim() : ''
  const node = sel && sel.rangeCount ? sel.getRangeAt(0).commonAncestorContainer : null
  if (!text || text.length < 4 || !inAssistantSelectable(node)) {
    visible.value = false
    return
  }
  selected = text.slice(0, 260)
  const rect = sel.getRangeAt(0).getBoundingClientRect()
  const vv = window.visualViewport
  const width = 132
  const maxLeft = (vv ? vv.width : window.innerWidth) - width - 8
  const minTop = (vv ? vv.offsetTop : 0) + 6
  left.value = Math.max(8, Math.min(maxLeft, rect.left + rect.width / 2 - 48))
  top.value = Math.max(minTop, rect.top - 38)
  visible.value = true
}

function insert() {
  if (!selected) return
  emit('quote', selected)
  visible.value = false
  try { window.getSelection && window.getSelection().removeAllRanges() } catch (_) {}
}
function hide() { visible.value = false }

onMounted(() => {
  document.addEventListener('pointerup', onPointerUp)
  document.addEventListener('scroll', hide, true)
})
onBeforeUnmount(() => {
  document.removeEventListener('pointerup', onPointerUp)
  document.removeEventListener('scroll', hide, true)
})
defineExpose({ hide })
</script>

<template>
  <Teleport to="body">
    <div v-if="visible" class="quote-popover show" :style="{ left: left + 'px', top: top + 'px' }">
      <button class="qp-btn" @pointerdown.prevent @click="insert">❝ 引用回复</button>
    </div>
  </Teleport>
</template>

<style scoped>
.quote-popover { position: fixed; z-index: 999; background: var(--raised); border: 1px solid var(--line-2); border-radius: 7px; box-shadow: 0 6px 20px rgba(0,0,0,.16); padding: 3px; }
.qp-btn { padding: 4px 10px; border-radius: 5px; font-size: 11.5px; font-weight: 500; color: var(--ink); display: inline-flex; align-items: center; gap: 5px; }
.qp-btn:hover { background: var(--accent-soft); color: var(--accent); }
</style>

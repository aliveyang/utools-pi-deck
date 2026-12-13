<script setup>
// 自适应 Diff 视图：容器 >=520px 双列并排，<520px 单列交错
import { ref, computed, onMounted, onBeforeUnmount, watch } from 'vue'
import { parseUnifiedPatch, toUnifiedRows, toSplitRows } from '../diff.js'

const props = defineProps({
  patch: { type: String, default: '' },
  filePath: { type: String, default: '' },
  maxLines: { type: Number, default: 400 },
  untracked: { type: Boolean, default: false },
})
const emit = defineEmits(['open-file'])

const rootEl = ref(null)
const width = ref(0)
const split = ref(false)
const expanded = ref(false)
let ro = null

const parsed = computed(() => parseUnifiedPatch(props.patch))
const rows = computed(() => (split.value ? toSplitRows(parsed.value.hunks) : toUnifiedRows(parsed.value.hunks)))
const limit = computed(() => Math.max(1, Number(props.maxLines) || 400))
const shown = computed(() => (expanded.value ? rows.value : rows.value.slice(0, limit.value)))
const remaining = computed(() => Math.max(0, rows.value.length - limit.value))

function applyWidth(w) {
  width.value = Math.round(Number(w) || 0)
  split.value = width.value >= 520
}

onMounted(() => {
  if (!rootEl.value) return
  applyWidth(rootEl.value.parentElement ? rootEl.value.parentElement.getBoundingClientRect().width : 0)
  if (typeof ResizeObserver === 'function' && rootEl.value.parentElement) {
    ro = new ResizeObserver(entries => {
      for (const e of entries) applyWidth(e.contentRect.width)
    })
    ro.observe(rootEl.value.parentElement)
  }
})
onBeforeUnmount(() => {
  if (ro) { try { ro.disconnect() } catch (_) {} ro = null }
})
watch(() => props.patch, () => { expanded.value = false })

function expand() { expanded.value = true }
</script>

<template>
  <div ref="rootEl" class="diff-box">
    <div class="diff-bar">
      <button v-if="filePath" class="diff-file-btn" :title="filePath" @click="emit('open-file', filePath)">{{ filePath }}</button>
      <span v-else class="diff-file-btn">文件变更</span>
      <span class="diff-stat">
        <span class="stat-add">+{{ parsed.additions }}</span>
        <span class="stat-del">−{{ parsed.deletions }}</span>
      </span>
      <span class="spacer"></span>
      <span v-if="untracked" class="diff-mode-tag">新增</span>
      <span v-else class="diff-mode-tag" :title="`容器宽度 ${width}px（>=520px 双列）`">{{ split ? '双列' : '单列' }}</span>
    </div>

    <div v-if="parsed.binary" class="d-note">二进制文件，未展示 diff</div>
    <div v-else-if="!parsed.hunks.length" class="d-note">无文本变更</div>
    <div v-else class="diff-body" :class="{ 'is-split': split }">
      <template v-if="!split">
        <template v-for="(r, i) in shown" :key="'u' + i">
          <div v-if="r.type === 'gap'" class="d-gap">⋯ 省略 {{ r.skipped }} 行未变更</div>
          <div v-else class="d-row" :class="r.type">
            <span class="d-ln">{{ r.lineNo || '' }}</span>
            <span class="d-sig">{{ r.type === 'add' ? '+' : r.type === 'del' ? '−' : ' ' }}</span>
            <span class="d-code">{{ r.text }}</span>
          </div>
        </template>
      </template>
      <template v-else>
        <template v-for="(r, i) in shown" :key="'s' + i">
          <div v-if="r.type === 'gap'" class="d-gap">⋯ 省略 {{ r.skipped }} 行未变更</div>
          <div v-else class="d-split-row">
            <div class="d-cell" :class="r.left ? r.left.type : 'empty'">
              <span class="d-ln">{{ r.left ? r.left.line : '' }}</span>
              <span class="d-sig">{{ !r.left ? '' : r.left.type === 'add' ? '+' : r.left.type === 'del' ? '−' : ' ' }}</span>
              <span class="d-code">{{ r.left ? r.left.text : '' }}</span>
            </div>
            <div class="d-cell" :class="r.right ? r.right.type : 'empty'">
              <span class="d-ln">{{ r.right ? r.right.line : '' }}</span>
              <span class="d-sig">{{ !r.right ? '' : r.right.type === 'add' ? '+' : r.right.type === 'del' ? '−' : ' ' }}</span>
              <span class="d-code">{{ r.right ? r.right.text : '' }}</span>
            </div>
          </div>
        </template>
      </template>

      <button v-if="remaining" class="d-more" @click="expand">展开剩余 {{ remaining }} 行</button>
      <div v-if="parsed.truncated" class="d-note">{{ parsed.note || 'diff 已截断' }}</div>
    </div>
  </div>
</template>

<style scoped>
.diff-box { border: 1px solid var(--line); border-radius: 7px; overflow: hidden; background: var(--paper); }
.diff-bar { display: flex; align-items: center; gap: 8px; padding: 5px 9px; background: var(--surface); border-bottom: 1px solid var(--line); font-size: 11px; }
.diff-file-btn { font-family: var(--mono); color: var(--ink); font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; text-align: left; }
.diff-file-btn:hover { color: var(--accent); text-decoration: underline; }
.diff-stat { font-family: var(--mono); font-size: 10.5px; display: inline-flex; gap: 5px; flex: none; }
.stat-add { color: var(--diff-add-ink, var(--ok)); }
.stat-del { color: var(--diff-del-ink, var(--danger)); }
.diff-mode-tag { font-size: 10px; color: var(--ink-3); padding: 1px 5px; border-radius: 4px; border: 1px solid var(--line); background: var(--paper); flex: none; }
.diff-body { font-family: var(--mono); font-size: 11px; line-height: 1.55; max-height: 260px; overflow: auto; }
.d-row { display: grid; grid-template-columns: 36px 16px 1fr; }
.d-ln { text-align: right; padding: 0 6px; color: var(--ink-3); user-select: none; font-variant-numeric: tabular-nums; background: var(--surface); border-right: 1px solid var(--line); }
.d-sig { text-align: center; user-select: none; }
.d-code { padding: 0 8px; white-space: pre-wrap; word-break: break-word; }
.d-row.add { background: var(--diff-add-bg, var(--ok-soft)); }
.d-row.add .d-ln { background: var(--diff-add-gutter, var(--ok-soft)); color: var(--diff-add-ink, var(--ok)); }
.d-row.add .d-sig { color: var(--diff-add-ink, var(--ok)); font-weight: 600; }
.d-row.del { background: var(--diff-del-bg, var(--danger-soft)); }
.d-row.del .d-ln { background: var(--diff-del-gutter, var(--danger-soft)); color: var(--diff-del-ink, var(--danger)); }
.d-row.del .d-sig { color: var(--diff-del-ink, var(--danger)); font-weight: 600; }
.d-gap { padding: 2px 10px; font-size: 10.5px; color: var(--diff-gap-ink, var(--ink-3)); background: var(--diff-gap-bg, var(--surface)); border-top: 1px solid var(--line); border-bottom: 1px solid var(--line); }
.d-split-row { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); }
.d-cell { display: grid; grid-template-columns: 34px 14px minmax(0, 1fr); border-right: 1px solid var(--line); }
.d-cell:last-child { border-right: 0; }
.d-cell.add { background: var(--diff-add-bg, var(--ok-soft)); }
.d-cell.add .d-ln { background: var(--diff-add-gutter, var(--ok-soft)); color: var(--diff-add-ink, var(--ok)); }
.d-cell.add .d-sig { color: var(--diff-add-ink, var(--ok)); }
.d-cell.del { background: var(--diff-del-bg, var(--danger-soft)); }
.d-cell.del .d-ln { background: var(--diff-del-gutter, var(--danger-soft)); color: var(--diff-del-ink, var(--danger)); }
.d-cell.del .d-sig { color: var(--diff-del-ink, var(--danger)); }
.d-cell.empty { background: var(--surface); opacity: .5; }
.d-note { padding: 6px 10px; font-size: 10.5px; color: var(--ink-3); }
.d-more { display: block; width: 100%; padding: 5px; font-size: 11px; color: var(--accent); background: var(--surface); border-top: 1px solid var(--line); }
.d-more:hover { background: var(--accent-soft); }
</style>

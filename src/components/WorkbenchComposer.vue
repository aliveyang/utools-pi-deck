<script setup>
// 工作台输入区：唯一一套会话控制条 + / @ # ! 菜单 + 审批倒计时 + 附件
import { ref, computed, watch, onBeforeUnmount, nextTick } from 'vue'
import Icon from './Icon.vue'
import { THINKING_LEVELS, THINKING_LABELS, sendKeyLabel } from '../constants.js'
import { PRESET_LABEL } from '../workbench-presets.js'
import { detectTokenTrigger, resolveComposerKey, isShellMode, shellCommandOf } from '../composer-keys.js'
import { splitSessionReferences } from '../session-ref-parser.js'
import { stripAnsi } from '../tool-format.js'

const IMAGE_FILE_RE = /\.(png|jpe?g|webp|gif|bmp|svg|avif)$/i
const APPROVAL_MODES = [
  { id: 'standard', label: '标准审批' },
  { id: 'auto-edit', label: '自动放行编辑' },
  { id: 'yolo', label: '完全自主（免审批）' },
]
const PRESET_IDS = ['text', 'read', 'edit', 'full']

const props = defineProps({
  modelValue: { type: String, default: '' },
  images: { type: Array, default: () => [] },
  attachedFiles: { type: Array, default: () => [] },
  skills: { type: Array, default: () => [] },
  templates: { type: Array, default: () => [] },
  files: { type: Array, default: () => [] },
  filesLoading: { type: Boolean, default: false },
  session: { type: Object, default: null },
  wbDefaults: { type: Object, default: () => ({}) },
  models: { type: Array, default: () => [] },
  defaults: { type: Object, default: () => ({}) },
  running: { type: Boolean, default: false },
  sendKeyMode: { type: String, default: 'ctrl' },
  isMac: { type: Boolean, default: false },
  pendingApproval: { type: Object, default: null },
  pendingRiskConfirm: { type: Boolean, default: false },
  activeRiskSummary: { type: String, default: '' },
  cwdLabel: { type: String, default: '~' },
  rpcStatus: { type: String, default: '' },
  editingMessage: { type: Boolean, default: false },
  sessionOptions: { type: Array, default: () => [] },
  canSteer: { type: Boolean, default: false },
  historyLength: { type: Number, default: 0 },
  historyIndex: { type: Number, default: -1 },
})

const emit = defineEmits([
  'update:modelValue', 'send', 'send-shell', 'cancel', 'confirm-risk', 'cancel-risk',
  'resolve-approval', 'set-session-option', 'read-image-file', 'add-file',
  'remove-image', 'remove-file', 'preview', 'cancel-edit', 'notify',
  'request-session-ref', 'history-recall', 'toggle-send-key',
])

const inputEl = ref(null)
const fileInputEl = ref(null)
const dragDepth = ref(0)
const trigger = ref(null)
const menuIndex = ref(0)
const now = ref(Date.now())
let clock = null

const keyLabel = computed(() => sendKeyLabel(props.sendKeyMode, props.isMac))
const shellMode = computed(() => isShellMode(props.modelValue))
const canSend = computed(() => !!(props.modelValue.trim() || props.images.length || props.attachedFiles.length))

const refChips = computed(() => splitSessionReferences(props.modelValue).references)

const pendingApprovalVisible = computed(() => !!props.pendingApproval)
const approvalLeft = computed(() => {
  const a = props.pendingApproval
  if (!a || !a.expiresAt) return ''
  const left = Math.max(0, Math.ceil((a.expiresAt - now.value) / 1000))
  return String(Math.floor(left / 60)).padStart(2, '0') + ':' + String(left % 60).padStart(2, '0')
})
const approvalOptions = computed(() => {
  const opts = props.pendingApproval && props.pendingApproval.options
  return Array.isArray(opts) && opts.length ? opts : ['允许本次', '本会话允许同类', '本会话完全放行', '拒绝']
})

watch(pendingApprovalVisible, v => {
  if (clock) { clearInterval(clock); clock = null }
  if (v) { now.value = Date.now(); clock = setInterval(() => { now.value = Date.now() }, 1000) }
}, { immediate: true })
onBeforeUnmount(() => { if (clock) clearInterval(clock) })

const filteredSkills = computed(() => {
  const q = (trigger.value && trigger.value.kind === '/' ? trigger.value.query : '').toLowerCase()
  const a = props.skills
    .filter(s => !q || s.name.toLowerCase().includes(q) || String(s.description || '').toLowerCase().includes(q))
    .map(s => ({ kind: 'skill', name: s.name, label: '/skill:' + s.name, sub: s.description || '技能' }))
  const b = props.templates
    .filter(t => !q || t.name.toLowerCase().includes(q) || String(t.description || '').toLowerCase().includes(q))
    .map(t => ({ kind: 'template', name: t.name, label: '/' + t.name, sub: t.description || '提示词模板' }))
  return [...a, ...b]
})
const filteredFiles = computed(() => {
  const q = (trigger.value && trigger.value.kind === '@' ? trigger.value.query : '').toLowerCase()
  return (q ? props.files.filter(f => String(f.path || '').toLowerCase().includes(q)) : props.files).slice(0, 40)
})
const filteredSessions = computed(() => {
  const q = (trigger.value && trigger.value.kind === '#' ? trigger.value.query : '').toLowerCase()
  return (q ? props.sessionOptions.filter(s => String(s.title || '').toLowerCase().includes(q)) : props.sessionOptions).slice(0, 20)
})
const menuItems = computed(() => {
  const k = trigger.value && trigger.value.kind
  if (k === '/') return filteredSkills.value
  if (k === '@') return filteredFiles.value.map(f => ({ kind: 'file', label: '@' + f.path, sub: f.dir ? '目录' : '', path: f.path }))
  if (k === '#') return filteredSessions.value.map(s => ({ kind: 'session', label: '#' + (s.title || '会话'), sub: `${s.messageCount || ''} 条 · ${s.projectName || ''}`, session: s }))
  return []
})

const ov = computed(() => (props.session && props.session.overrides) || {})
const wb = computed(() => props.wbDefaults || {})
const currentModel = computed(() => ov.value.model || (props.session && props.session.config && props.session.config.model) || wb.value.model || '')
const currentThinking = computed(() => ov.value.thinking || (props.session && props.session.config && props.session.config.thinking) || wb.value.thinking || '')
const currentPreset = computed(() => ov.value.toolPreset || wb.value.toolPreset || 'read')
const currentApproval = computed(() => ov.value.approvalMode || wb.value.approvalMode || 'standard')
const currentSkills = computed(() => (ov.value.skills !== undefined && ov.value.skills !== '') ? ov.value.skills : (wb.value.skills || 'off'))
const currentMcp = computed(() => (ov.value.mcp !== undefined && ov.value.mcp !== '') ? ov.value.mcp : (wb.value.mcp || 'off'))
const defaultModelText = computed(() => {
  const raw = (props.defaults && (props.defaults.modelName || props.defaults.modelId)) || ''
  return raw ? `默认 (${String(raw).split('·')[0].trim()})` : '默认模型'
})
const defaultThinkText = computed(() => {
  const lv = (props.defaults || {}).thinkingLevel
  return lv ? `默认 (${THINKING_LABELS[lv] || lv})` : '默认思考'
})
const skillMcpValue = computed(() => {
  if (currentSkills.value === 'off') return 'off'
  if (currentMcp.value === 'off') return 'skills-only'
  return 'all'
})

function focusInput(pos) {
  const apply = () => {
    const el = inputEl.value
    if (!el) return
    el.focus()
    if (typeof pos === 'number') el.selectionStart = el.selectionEnd = Math.min(pos, el.value.length)
  }
  apply(); nextTick(apply)
}
function closeMenus() { trigger.value = null }
function hasOpenMenu() { return !!trigger.value }
defineExpose({ focusInput, closeMenus, hasOpenMenu, insertTextAtCaret })

function onInput(e) {
  const val = e.target.value
  emit('update:modelValue', val)
  const caret = e.target.selectionStart
  trigger.value = detectTokenTrigger(val, caret)
  menuIndex.value = 0
}

function moveMenu(delta) {
  const n = menuItems.value.length
  if (!n) return
  menuIndex.value = Math.min(n - 1, Math.max(0, menuIndex.value + delta))
}

function applyMenu(item) {
  if (!item) return
  const t = trigger.value
  const el = inputEl.value
  const v = props.modelValue || ''
  const caret = el ? el.selectionStart : v.length
  const before = v.slice(0, caret)
  const after = v.slice(caret)
  if (t && t.kind === '#') {
    const stripped = before.replace(/(?:^|[\s(（])#[^\s]*$/, '').replace(/\s+$/, '')
    emit('update:modelValue', (stripped + (stripped ? ' ' : '') + after).trimStart())
    trigger.value = null
    emit('request-session-ref', item.session)
    nextTick(() => focusInput())
    return
  }
  let replacement = ''
  if (item.kind === 'skill') replacement = `/skill:${item.name} `
  else if (item.kind === 'template') replacement = `/${item.name} `
  else if (item.kind === 'file') replacement = `@${item.path} `
  const m = /(?:^|[\s(（])([\/@])[^\s]*$/.exec(before)
  const start = m ? before.lastIndexOf(m[1]) : caret
  const prefix = before.slice(0, start)
  emit('update:modelValue', `${prefix}${replacement}${after}`)
  trigger.value = null
  nextTick(() => focusInput((prefix + replacement).length))
}

function onKeydown(e) {
  const state = {
    isComposing: e.isComposing,
    keyCode: e.keyCode,
    sendKeyMode: props.sendKeyMode,
    text: props.modelValue,
    menuOpen: !!trigger.value && menuItems.value.length > 0,
    menuIndex: menuIndex.value,
    menuCount: menuItems.value.length,
    historyLength: props.historyLength,
    historyIndex: props.historyIndex,
  }
  const act = resolveComposerKey(state, e)
  if (act.action === 'none') return
  if (act.action === 'menu-down') { e.preventDefault(); menuIndex.value = act.index; return }
  if (act.action === 'menu-up') { e.preventDefault(); menuIndex.value = act.index; return }
  if (act.action === 'menu-accept') { e.preventDefault(); applyMenu(menuItems.value[act.index || 0]); return }
  if (act.action === 'menu-close') { e.preventDefault(); e.stopPropagation(); trigger.value = null; return }
  if (act.action === 'cancel') { e.preventDefault(); e.stopPropagation(); emit('cancel'); return }
  if (act.action === 'send') { e.preventDefault(); emit('send'); return }
  if (act.action === 'send-shell') { e.preventDefault(); emit('send-shell', shellCommandOf(props.modelValue)); return }
  if (act.action === 'history-prev' || act.action === 'history-next') { e.preventDefault(); emit('history-recall', act.index); return }
}

function onPaste(e) {
  const items = e.clipboardData && e.clipboardData.items
  if (!items) return
  for (const it of items) {
    if (it.type && it.type.startsWith('image/')) {
      const f = it.getAsFile()
      if (f) emit('read-image-file', f)
    }
  }
}

function onDrop(e) {
  dragDepth.value = 0
  const list = e.dataTransfer && e.dataTransfer.files
  for (const file of Array.from(list || [])) {
    if ((file.type && file.type.startsWith('image/')) || IMAGE_FILE_RE.test(file.name)) emit('read-image-file', file)
    else emit('notify', '非图片文件请用回形针按钮授权导入，或使用 @ 引用工作区文件')
  }
}

function pickAttachments() {
  if (window.piBridge && window.piBridge.pickFiles) {
    // 取消原生对话框返回空数组：不再回退到浏览器 <input>，否则会二次弹窗
    const picked = window.piBridge.pickFiles()
    if (Array.isArray(picked)) {
      for (const p of picked) emit('add-file', p)
      return
    }
  }
  if (fileInputEl.value) { fileInputEl.value.value = ''; fileInputEl.value.click() }
}
function onBrowserFiles(e) {
  for (const f of Array.from(e.target.files || [])) {
    if ((f.type && f.type.startsWith('image/')) || IMAGE_FILE_RE.test(f.name)) emit('read-image-file', f)
    else emit('notify', '浏览器预览仅支持图片；文件请用 @ 或回形针授权')
  }
}

function setOption(key, value) {
  emit('set-session-option', { [key]: value })
}
function setSkillsMcp(v) {
  if (v === 'off') emit('set-session-option', { skills: 'off', mcp: 'off' })
  else if (v === 'skills-only') emit('set-session-option', { skills: 'all', mcp: 'off' })
  else emit('set-session-option', { skills: 'all', mcp: 'all' })
}
function insertTextAtCaret(text) {
  const t = String(text || '')
  if (!t) return
  const el = inputEl.value
  const v = props.modelValue || ''
  const pos = (el && typeof el.selectionStart === 'number') ? Math.min(el.selectionStart, v.length) : v.length
  emit('update:modelValue', v.slice(0, pos) + t + v.slice(pos))
  nextTick(() => focusInput(pos + t.length))
}
function removeRefChip(ref) {
  const v = props.modelValue || ''
  const raw = ref.raw || ''
  if (!raw) return
  const idx = v.indexOf(raw)
  const next = idx >= 0 ? (v.slice(0, idx) + v.slice(idx + raw.length)) : v
  emit('update:modelValue', next.replace(/\n{3,}/g, '\n\n').trim())
}
</script>

<template>
  <div class="composer-area" @dragenter.prevent="dragDepth++" @dragover.prevent @dragleave="dragDepth = Math.max(0, dragDepth - 1)" @drop.prevent="onDrop">
    <div v-if="editingMessage" class="edit-bar">
      <span>正在编辑历史消息，发送后将从这条消息重新开始</span>
      <button class="btn-xs" @click="emit('cancel-edit')">取消编辑</button>
    </div>

    <div v-if="pendingApproval" class="approval-bar">
      <span class="ap-text">
        <strong>待审批</strong>：{{ pendingApproval.title }}
      </span>
      <span v-if="approvalLeft" class="ap-timer">{{ approvalLeft }}</span>
      <span class="ap-btns">
        <button
          v-for="opt in approvalOptions" :key="opt" class="btn-xs"
          :class="{ primary: opt === '允许本次', danger: opt === '拒绝' }"
          @click="emit('resolve-approval', opt, pendingApproval)"
        >{{ opt }}</button>
      </span>
    </div>

    <div v-if="pendingRiskConfirm" class="risk-bar">
      <span class="risk-text"><strong>当前会话启用了高风险权限</strong>：{{ activeRiskSummary }}；工作区：<code>{{ cwdLabel }}</code></span>
      <span class="ap-btns">
        <button class="btn-xs" @click="emit('cancel-risk')">取消</button>
        <button class="btn-xs danger" @click="emit('confirm-risk')">确认执行</button>
      </span>
    </div>

    <div v-if="refChips.length" class="comp-chips">
      <span v-for="(r, i) in refChips" :key="i" class="comp-chip">
        <span>引用会话 · {{ r.title }}</span>
        <span class="chip-sub">{{ r.messageCount }} 条</span>
        <button title="移除引用" @click="removeRefChip(r)">×</button>
      </span>
    </div>

    <div v-if="trigger && menuItems.length" class="token-menu open">
      <div class="tm-head">{{ trigger.kind === '/' ? '技能与模板（/）' : trigger.kind === '@' ? '工作区文件（@）' : '引用历史会话（#）' }}</div>
      <button
        v-for="(item, i) in menuItems" :key="item.kind + ':' + item.label"
        class="tm-item" :class="{ active: i === menuIndex }"
        @mouseenter="menuIndex = i" @click="applyMenu(item)"
      >
        <span class="tm-label">{{ item.label }}</span>
        <span class="tm-sub">{{ item.sub }}</span>
      </button>
    </div>

    <div class="composer-box" :class="{ 'shell-mode': shellMode, dragging: dragDepth > 0 }">
      <div v-if="images.length || attachedFiles.length" class="attachments">
        <div v-for="(img, i) in images" :key="'i' + i" class="thumb">
          <img :src="img.dataUrl" alt="已粘贴图片" @click="emit('preview', img.dataUrl)" />
          <button class="thumb-x" title="移除" @click="emit('remove-image', i)"><Icon name="close" :size="10" :stroke="2" /></button>
        </div>
        <div v-for="(f, i) in attachedFiles" :key="'f' + i" class="file-chip">
          {{ String(f).split(/[\\/]/).pop() }}
          <button class="chip-x" @click="emit('remove-file', i)"><Icon name="close" :size="10" /></button>
        </div>
      </div>

      <div class="comp-input-row">
        <span class="shell-badge" :class="{ show: shellMode }">! 交给 pi（需审批）</span>
        <textarea
          ref="inputEl" class="comp-textarea" rows="2"
          :value="modelValue"
          placeholder="给 pi 发消息… 支持 / 技能、@ 文件、# 引用会话、! 快捷命令"
          @input="onInput" @keydown="onKeydown" @paste="onPaste"
        ></textarea>
      </div>

      <div class="comp-foot">
        <input ref="fileInputEl" type="file" accept="image/*" multiple class="hidden-file" @change="onBrowserFiles" />
        <button class="attach-btn" title="添加图片或文件" @click="pickAttachments"><Icon name="paperclip" :size="13" /></button>

        <select class="ctrl-select" :value="currentModel" title="当前会话模型（修改立即生效，自动平滑重启 RPC）" @change="setOption('model', $event.target.value)">
          <option value="">{{ defaultModelText }}</option>
          <option v-if="currentModel && !models.some(m => m.display === currentModel)" :value="currentModel">{{ currentModel }}</option>
          <option v-for="m in models" :key="m.display" :value="m.display">{{ m.display }}</option>
        </select>

        <select class="ctrl-select" :value="currentThinking" title="思考强度" @change="setOption('thinking', $event.target.value)">
          <option value="">{{ defaultThinkText }}</option>
          <option v-for="lv in THINKING_LEVELS.filter(Boolean)" :key="lv" :value="lv">{{ THINKING_LABELS[lv] || lv }}</option>
        </select>

        <select
          class="ctrl-select" :class="{ 'perm-full': currentPreset === 'full', 'perm-edit': currentPreset === 'edit' }"
          :value="currentPreset" title="工具权限预设（当前会话）"
          @change="setOption('toolPreset', $event.target.value)"
        >
          <option v-for="id in PRESET_IDS" :key="id" :value="id">{{ PRESET_LABEL[id] }}</option>
          <option v-if="!PRESET_IDS.includes(currentPreset)" value="custom">自定义</option>
        </select>

        <select
          class="ctrl-select" :class="{ 'perm-full': currentApproval === 'yolo', 'perm-edit': currentApproval === 'auto-edit' }"
          :value="currentApproval" title="审批策略（默认标准审批）"
          @change="setOption('approvalMode', $event.target.value)"
        >
          <option v-for="m in APPROVAL_MODES" :key="m.id" :value="m.id">{{ m.label }}</option>
        </select>

        <select class="ctrl-select" :class="{ 'perm-full': skillMcpValue === 'all' }" :value="skillMcpValue" title="技能与 MCP 开关" @change="setSkillsMcp($event.target.value)">
          <option value="all">技能+MCP 开</option>
          <option value="skills-only">仅技能 · MCP 关</option>
          <option value="off">全部关闭</option>
        </select>

        <span class="spacer"></span>
        <button class="sendkey" title="点击切换发送键" @click="emit('toggle-send-key')">{{ keyLabel }} 发送</button>
        <button v-if="running && canSteer && canSend" class="send-btn" title="插话" @click="emit('send')"><Icon name="send" :size="14" /></button>
        <button v-if="running" class="send-btn stop" title="停止" @click="emit('cancel')"><Icon name="stop" :size="12" /></button>
        <button v-else class="send-btn" :disabled="!canSend" title="发送" @click="shellMode ? emit('send-shell', shellCommandOf(modelValue)) : emit('send')">
          <Icon name="send" :size="14" :stroke="1.9" />
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.composer-area { flex: none; padding: 6px 14px 10px; position: relative; }
.composer-box { border: 1px solid var(--line-2); border-radius: 10px; background: var(--raised); display: flex; flex-direction: column; transition: border-color .15s, background .15s; }
.composer-box:focus-within { border-color: var(--accent); }
.composer-box.shell-mode { border-color: var(--warn-ink); background: var(--warn-soft); }
.composer-box.dragging { background: var(--accent-soft); }
.attachments { display: flex; gap: 6px; flex-wrap: wrap; padding: 7px 10px 0; }
.thumb { position: relative; width: 44px; height: 44px; border: 1px solid var(--line-2); border-radius: 6px; overflow: hidden; }
.thumb img { width: 100%; height: 100%; object-fit: cover; cursor: zoom-in; }
.thumb-x { position: absolute; top: -3px; right: -3px; width: 15px; height: 15px; border-radius: 50%; background: var(--ink); color: var(--paper); display: flex; align-items: center; justify-content: center; }
.file-chip { display: inline-flex; align-items: center; gap: 4px; border: 1px solid var(--line-2); border-radius: 13px; padding: 3px 8px; font-size: 11px; color: var(--ink-2); max-width: 180px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.chip-x { width: 14px; height: 14px; border-radius: 50%; color: var(--ink-3); display: inline-flex; align-items: center; justify-content: center; flex: none; }
.comp-chips { display: flex; flex-wrap: wrap; gap: 5px; padding: 7px 10px 0; }
.comp-chip { display: inline-flex; align-items: center; gap: 5px; padding: 2px 7px; border-radius: 5px; font-size: 11px; background: var(--accent-soft); color: var(--accent); }
.comp-chip button { font-size: 12px; line-height: 1; opacity: .7; }
.chip-sub { color: var(--ink-3); font-size: 10px; }
.comp-input-row { display: flex; align-items: flex-start; gap: 6px; padding: 8px 10px 4px; }
.shell-badge { display: none; padding: 2px 6px; border-radius: 4px; font-family: var(--mono); font-size: 10.5px; background: var(--warn-ink); color: #fff; flex: none; margin-top: 2px; white-space: nowrap; }
.shell-badge.show { display: inline-block; }
.comp-textarea { flex: 1; min-width: 0; border: 0; outline: 0; resize: none; background: transparent; font-size: 13px; line-height: 1.5; min-height: 36px; max-height: 140px; color: var(--ink); }
.comp-textarea::placeholder { color: var(--ink-3); }
.comp-foot { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; padding: 4px 8px 6px; border-top: 1px solid var(--line); }
.hidden-file { display: none; }
.attach-btn { width: 24px; height: 24px; border-radius: 5px; color: var(--ink-3); display: flex; align-items: center; justify-content: center; flex: none; }
.attach-btn:hover { background: var(--surface); color: var(--ink); }
.ctrl-select { height: 23px; padding: 0 6px; border-radius: 5px; font-size: 11px; border: 1px solid var(--line); background: var(--surface); color: var(--ink-2); outline: 0; max-width: 150px; }
.ctrl-select:hover, .ctrl-select:focus { border-color: var(--accent); color: var(--ink); }
.ctrl-select.perm-full { border-color: rgba(179,55,44,.38); color: var(--danger); background: var(--danger-soft); }
.ctrl-select.perm-edit { border-color: var(--warn-line); color: var(--warn-ink); background: var(--warn-soft); }
.sendkey { font-size: 10.5px; color: var(--ink-3); padding: 2px 4px; border-radius: 4px; white-space: nowrap; }
.sendkey:hover { color: var(--ink-2); background: var(--surface); }
.send-btn { height: 25px; width: 30px; padding: 0; border-radius: 6px; background: var(--accent); color: var(--on-accent); display: inline-flex; align-items: center; justify-content: center; flex: none; }
.send-btn:hover:not(:disabled) { background: var(--accent-strong); }
.send-btn:disabled { background: var(--surface-2); color: var(--ink-3); cursor: default; }
.send-btn.stop { background: var(--danger); color: var(--paper); }
.approval-bar { margin: 0 0 6px; padding: 8px 10px; border-radius: 8px; border: 1px solid rgba(179,55,44,.45); background: var(--danger-soft); display: flex; align-items: center; gap: 10px; flex-wrap: wrap; font-size: 11.5px; }
.ap-text { flex: 1; min-width: 200px; color: var(--ink); line-height: 1.5; }
.ap-text strong { color: var(--danger); font-weight: 500; }
.ap-timer { font-family: var(--mono); font-size: 10.5px; color: var(--danger); font-variant-numeric: tabular-nums; }
.ap-btns { display: inline-flex; gap: 5px; flex-wrap: wrap; }
.btn-xs { padding: 3px 9px; border-radius: 5px; font-size: 11px; border: 1px solid var(--line-2); background: var(--paper); color: var(--ink); }
.btn-xs:hover { border-color: var(--accent); color: var(--accent); }
.btn-xs.primary { background: var(--accent); color: var(--on-accent); border-color: var(--accent); }
.btn-xs.danger { color: var(--danger); border-color: rgba(179,55,44,.4); }
.risk-bar { margin: 0 0 6px; padding: 7px 10px; border-radius: 8px; border: 1px solid var(--warn-line); background: var(--warn-soft); color: var(--warn-ink); display: flex; align-items: center; gap: 10px; flex-wrap: wrap; font-size: 11.5px; }
.risk-text { flex: 1; min-width: 200px; line-height: 1.45; }
.risk-text code { font-size: 11px; color: var(--ink); word-break: break-all; }
.edit-bar { margin: 0 0 6px; padding: 6px 10px; border-radius: 8px; border: 1px solid var(--accent); background: var(--accent-soft); color: var(--ink-2); display: flex; align-items: center; justify-content: space-between; gap: 10px; font-size: 11.5px; }
.token-menu { position: absolute; left: 14px; right: 14px; bottom: calc(100% - 2px); max-width: 460px; background: var(--raised); border: 1px solid var(--line-2); border-radius: 8px; box-shadow: 0 8px 24px rgba(0,0,0,.12); padding: 4px; z-index: 20; }
.tm-head { font-size: 10px; color: var(--ink-3); padding: 3px 8px; }
.tm-item { width: 100%; display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 5px 8px; border-radius: 5px; font-size: 11.5px; text-align: left; }
.tm-item:hover, .tm-item.active { background: var(--accent-soft); color: var(--accent); }
.tm-label { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.tm-sub { font-size: 10.5px; color: var(--ink-3); font-family: var(--mono); flex: none; }
@media (max-width: 760px) {
  .composer-area { padding: 6px 10px 8px; }
  .ctrl-select { max-width: 112px; }
}
</style>

<script setup>
// 单条消息渲染单元：隔离历史消息与流式末尾消息的响应式更新
import { ref, computed, watch, onUnmounted } from 'vue'
import { formatText } from '../format.js'
import { extractSubagents } from '../utils.js'
import {
  stripAnsi, toolInputPreview, extractScalarFields, extractWrittenFiles,
  formatUsageLine, toolState, shouldCollapseProcess,
} from '../tool-format.js'
import Icon from './Icon.vue'
import SubagentCard from './SubagentCard.vue'
import DiffView from './DiffView.vue'
import ToolClock from './ToolClock.vue'

const props = defineProps({
  msg: { type: Object, required: true },
  variant: { type: String, default: 'console' },
  running: { type: Boolean, default: false },
  isLast: { type: Boolean, default: false },
  runPhase: { type: String, default: '' },
  canEdit: { type: Boolean, default: false },
})

const emit = defineEmits([
  'copy', 'link', 'preview', 'regenerate', 'copyImage', 'saveImage',
  'edit', 'fork', 'openFile', 'cancelSubagent', 'analyze',
])

const thinkManualOpen = ref(null)
const processOpen = ref(null)
const gitOpen = ref(null)
const toolExpandedMap = ref({})
const brokenImageMap = ref({})
const brokenGenMap = ref({})
const resolvedImages = ref({})
const pendingImages = ref({})

// 本地图片经主进程异步读取为 data URL：避免 file:// 在 uTools 渲染层被拦截，同时不阻塞主线程
let imgReadSeq = 0
async function resolveLocalImages() {
  const bridge = (typeof window !== 'undefined' && window.piBridge) ? window.piBridge : null
  const readAsync = bridge && (bridge.quickReadImageAsync || (bridge.quickReadImage ? p => Promise.resolve(bridge.quickReadImage(p)) : null))
  if (!readAsync) return
  const paths = []
  const msg = props.msg || {}
  if (Array.isArray(msg.imagePaths)) paths.push(...msg.imagePaths)
  if (Array.isArray(msg.images)) {
    for (const img of msg.images) if (img && img.path) paths.push(img.path)
  }
  const missing = [...new Set(paths.filter(p => p && !resolvedImages.value[p]))]
  const seq = ++imgReadSeq
  if (!missing.length) return
  const nextPending = { ...pendingImages.value }
  for (const p of missing) nextPending[p] = true
  pendingImages.value = nextPending
  const entries = await Promise.all(missing.map(async p => {
    try { return [p, await readAsync(p)] } catch (_) { return [p, ''] }
  }))
  if (seq !== imgReadSeq) return
  const clearedPending = { ...pendingImages.value }
  for (const p of missing) delete clearedPending[p]
  pendingImages.value = clearedPending
  const next = { ...resolvedImages.value }
  let changed = false
  const resolvedSet = new Set()
  for (const [p, url] of entries) {
    if (url) {
      resolvedSet.add(p)
      if (next[p] !== url) { next[p] = url; changed = true }
    }
  }
  if (changed) resolvedImages.value = next
  if (resolvedSet.size && Array.isArray(msg.imagePaths)) {
    const nextBroken = { ...brokenImageMap.value }
    let brokenChanged = false
    msg.imagePaths.forEach((p, idx) => {
      if (resolvedSet.has(p) && nextBroken[idx]) {
        delete nextBroken[idx]
        brokenChanged = true
      }
    })
    if (brokenChanged) brokenImageMap.value = nextBroken
  }
}

function resetFoldState() {
  thinkManualOpen.value = null
  processOpen.value = null
  gitOpen.value = null
  toolExpandedMap.value = {}
  brokenImageMap.value = {}
  brokenGenMap.value = {}
  resolvedImages.value = {}
  pendingImages.value = {}
  resolveLocalImages()
}

// 关键：仅监听稳定 msg.id，流式更新 chunck 时不重置用户已展开的 Diff 与工具卡片
watch(() => props.msg && props.msg.id, resetFoldState, { immediate: true })

onUnmounted(() => { ++imgReadSeq })

const renderedHtml = computed(() => formatText((props.msg && props.msg.text) || ''))

const subagents = computed(() => extractSubagents(props.msg.tools, props.running && props.isLast))

const thinkOpen = computed(() => {
  if (thinkManualOpen.value !== null) return thinkManualOpen.value
  return props.running && props.isLast
})

// 过程折叠：有正文时默认收起思考与工具；报错/中止且无正文时保持展开，避免隐藏排查线索
const processFoldable = computed(() => !!(props.msg && ((props.msg.tools && props.msg.tools.length) || props.msg.thinking)))
const processCollapsed = computed(() => {
  if (processOpen.value !== null) return !processOpen.value
  return shouldCollapseProcess(props.msg, props.running && props.isLast)
})
function toggleProcess() {
  processOpen.value = processCollapsed.value
}

const writtenFiles = computed(() => extractWrittenFiles(props.msg.tools))

const changeFiles = computed(() => {
  const g = props.msg && props.msg.gitChanges
  return (g && Array.isArray(g.files)) ? g.files : []
})

const showChangeBlock = computed(() => !!changeFiles.value.length)

const changeOpen = computed(() => {
  if (gitOpen.value !== null) return gitOpen.value
  return changeFiles.value.length <= 2
})

function toggleThink() {
  thinkManualOpen.value = !thinkOpen.value
}
function toggleChange() {
  gitOpen.value = !changeOpen.value
}
function toggleTool(t, k) {
  const key = t.id || k
  toolExpandedMap.value = { ...toolExpandedMap.value, [key]: !toolExpandedMap.value[key] }
}
function toolExpanded(t, k) {
  return !!toolExpandedMap.value[t.id || k]
}

function formatResult(result) {
  if (result === undefined || result === null) return ''
  if (typeof result === 'string') return stripAnsi(result)
  try { return stripAnsi(JSON.stringify(result, null, 2)) } catch (_) { return stripAnsi(String(result)) }
}
function scalarFields(t) {
  return extractScalarFields(t && t.args)
}
function prettyArgs(t) {
  try { return JSON.stringify(t && t.args, null, 2) } catch (_) { return String(t && t.args) }
}
function toolTitle(t) {
  return toolInputPreview(t) || ''
}
function dotClass(t) {
  const s = toolState(t)
  return s === 'running' ? 'run' : s === 'error' ? 'err' : 'ok'
}

function imageSrc(p) {
  if (!p) return ''
  if (resolvedImages.value[p]) return resolvedImages.value[p]
  if (/^(data:|https?:|file:)/.test(p)) return p
  if (pendingImages.value[p]) return ''
  const clean = String(p).replace(/\\/g, '/').replace(/^\/+/, '')
  return 'file:///' + encodeURI(clean).replace(/#/g, '%23').replace(/\?/g, '%3F')
}
function genImageSrc(img) {
  if (!img) return ''
  return img.dataUrl || imageSrc(img.path)
}
function isImageBroken(pi) { return !!brokenImageMap.value[pi] }
function markImageBroken(pi) { brokenImageMap.value = { ...brokenImageMap.value, [pi]: true } }
function isGenBroken(i) { return !!brokenGenMap.value[i] }
function markGenBroken(i) { brokenGenMap.value = { ...brokenGenMap.value, [i]: true } }

const usageText = computed(() => formatUsageLine(props.msg && props.msg.usage, {
  durationMs: props.msg && props.msg.durationMs,
  aborted: props.msg && props.msg.aborted,
}))

function onTextClick(e) {
  const copyBtn = e.target && e.target.closest && e.target.closest('.code-copy-btn')
  if (copyBtn) {
    const codeEl = copyBtn.parentElement && copyBtn.parentElement.querySelector('pre code')
    if (codeEl) emit('copy', codeEl.innerText)
    return
  }
  const a = e.target && e.target.closest && e.target.closest('a.md-link')
  if (!a) return
  e.preventDefault()
  emit('link', a.getAttribute('href'))
}
const typingText = () => props.runPhase === 'spawning' ? '正在启动引擎…'
  : props.runPhase === 'connecting' ? '正在连接模型…'
  : props.runPhase === 'compacting' ? '正在压缩上下文…'
  : props.runPhase === 'queued' ? '排队中…'
  : props.runPhase === 'awaiting_approval' ? '等待审批…'
  : props.runPhase === 'image' ? '正在生成图片…'
  : '正在思考…'
</script>

<template>
  <div class="turn" :id="msg.id ? 'turn-' + msg.id : undefined" :class="msg.role">
    <template v-if="msg.role === 'user'">
      <div class="turn-gutter">›</div>
      <div class="turn-body">
        <div v-if="msg.imageCount" class="image-tag">{{ msg.imageCount }} 张图片</div>
        <div v-if="msg.imagePaths && msg.imagePaths.length" class="msg-images">
          <template v-for="(p, pi) in msg.imagePaths" :key="pi">
            <div v-if="isImageBroken(pi)" class="img-missing" title="原图已清理或仅保存在发送设备">
              <span>图片不可用</span>
            </div>
            <img v-else-if="imageSrc(p)" :src="imageSrc(p)" alt="图片" title="点击放大" @click="emit('preview', imageSrc(p))" @error="markImageBroken(pi)" />
          </template>
        </div>
        <div v-if="msg.fileNames && msg.fileNames.length" class="msg-files">
          <span v-for="(fn, fi) in msg.fileNames" :key="fi" class="file-chip">{{ fn }}</span>
        </div>
        <div class="turn-text" v-html="renderedHtml" @click="onTextClick"></div>
        <div v-if="!running && msg.text && msg.text !== '(图片)' && msg.text !== '(附件)'" class="turn-actions user-actions">
          <button v-if="canEdit" class="action-btn" @click="emit('edit', msg)"><Icon name="edit" :size="11" />编辑</button>
          <button class="action-btn" @click="emit('fork', msg)"><Icon name="branch" :size="11" />从此处分叉</button>
        </div>
      </div>
    </template>
    <template v-else>
      <div class="turn-gutter gutter-ai"><Icon name="pi" :size="variant === 'classic' ? 13 : 11" :stroke="variant === 'classic' ? 1.8 : 1.9" /></div>
      <div class="turn-body">
        <button v-if="processFoldable" class="pill process-pill" :class="{ open: !processCollapsed }" @click="toggleProcess">
          <Icon name="chevronDown" :size="10" class="pill-chev" />
          <span>过程</span>
          <span v-if="running && isLast" class="pill-live">进行中</span>
        </button>
        <div v-if="!processCollapsed" class="process-body">
        <button v-if="msg.thinking" class="pill" :class="{ open: thinkOpen }" @click="toggleThink">
          <Icon name="chevronDown" :size="10" class="pill-chev" />
          <span>思考</span>
          <span v-if="running && isLast" class="pill-live">进行中</span>
        </button>
        <div v-if="msg.thinking && thinkOpen" class="fold-body think-body">{{ msg.thinking }}</div>

        <div v-if="msg.tools && msg.tools.length" class="tool-group">
          <div v-for="(t, k) in msg.tools" :key="t.id || k" class="tool-card" :class="toolState(t)">
            <button class="tool-head" @click="toggleTool(t, k)">
              <span class="t-dot" :class="dotClass(t)"></span>
              <span class="t-name">{{ t.name }}</span>
              <span class="t-target" :title="toolTitle(t)">{{ toolTitle(t) }}</span>
              <ToolClock :started-at="t.startedAt || 0" :duration-ms="t.durationMs || 0" :running="t.result === undefined" />
              <Icon name="chevron" :size="10" class="tool-chev" :class="{ open: toolExpanded(t, k) }" />
            </button>
            <div v-if="toolExpanded(t, k)" class="tool-detail">
              <div v-if="scalarFields(t)" class="kv-table">
                <template v-for="[key, value] in scalarFields(t)" :key="key">
                  <span class="kv-k">{{ key }}</span><span class="kv-v">{{ value }}</span>
                </template>
              </div>
              <pre v-else class="tool-args">{{ prettyArgs(t) }}</pre>
              <pre v-if="t.result !== undefined && t.result !== null" class="tool-out">{{ formatResult(t.result) }}</pre>
              <button v-if="t.name === 'bash' && t.result !== undefined" class="btn-xs analyze-btn" @click="emit('analyze', t)">发给 pi 分析</button>
            </div>
          </div>
        </div>
        </div>

        <SubagentCard
          v-for="a in subagents" :key="a.id" :agent="a"
          :session-running="running && isLast"
          @cancel="emit('cancelSubagent', $event)"
        />

        <div v-if="showChangeBlock" class="git-card">
          <div class="git-head">
            <button class="pill" :class="{ open: changeOpen }" @click="toggleChange">
              <Icon name="chevronDown" :size="10" class="pill-chev" />
              <span>{{ msg.gitChanges.changedCount }} 个文件变更</span>
              <span class="git-stat">+{{ msg.gitChanges.additions }} −{{ msg.gitChanges.deletions }}</span>
            </button>
          </div>
          <div v-if="changeOpen" class="diff-stack">
            <DiffView
              v-for="f in changeFiles" :key="f.path"
              :patch="f.patch" :file-path="f.path" :untracked="!!f.untracked"
              @open-file="emit('openFile', $event)"
            />
          </div>
        </div>

        <div v-if="msg.text" class="turn-text assistant-selectable" v-html="renderedHtml" @click="onTextClick"></div>
        <div v-if="msg.images && msg.images.length" class="gen-grid">
          <div v-for="(img, i) in msg.images" :key="i" class="gen-item">
            <div v-if="isGenBroken(i)" class="img-missing gen-missing" title="原图已清理或仅保存在生成设备">
              <span>图片已失效</span>
            </div>
            <img
              v-else-if="genImageSrc(img)"
              :src="genImageSrc(img)" alt="生成图片" title="点击放大"
              @click="emit('preview', genImageSrc(img))"
              @error="markGenBroken(i)"
            />
            <div v-if="!isGenBroken(i)" class="gen-actions">
              <button class="action-btn" @click="emit('copyImage', img)"><Icon name="copy" :size="11" />复制</button>
              <button class="action-btn" @click="emit('saveImage', img)"><Icon name="download" :size="11" />另存为</button>
            </div>
          </div>
        </div>
        <div v-if="msg.revisedPrompt" class="revised-prompt">提示词：{{ msg.revisedPrompt }}</div>

        <div v-if="writtenFiles.length" class="written-files">
          <button v-for="p in writtenFiles" :key="p" class="wf-chip" :title="p" @click="emit('openFile', p)">
            <Icon name="file" :size="10" />{{ p }}
          </button>
        </div>

        <div v-if="running && isLast && !msg.text" class="typing"><span class="typing-dot"></span><span>{{ typingText() }}</span></div>
        <div v-if="msg.aborted" class="aborted">已停止</div>
        <div v-if="msg.interrupted" class="aborted">已中断（进程异常退出，可重试）</div>
        <div v-if="msg.error" class="turn-error">{{ msg.error }}</div>
        <div v-if="!running && (msg.text || msg.error || msg.aborted || (msg.images && msg.images.length) || usageText)" class="turn-actions">
          <span v-if="usageText" class="usage-line">{{ usageText }}</span>
          <button v-if="msg.text" class="action-btn" @click="emit('copy', msg.text)"><Icon name="copy" :size="11" />复制</button>
          <button v-if="isLast" class="action-btn" @click="emit('regenerate')"><Icon name="retry" :size="11" />重新生成</button>
        </div>
      </div>
    </template>
  </div>
</template>

<style scoped>
.gen-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 8px; margin-top: 8px; }
.gen-item { border: 1px solid var(--line-2); border-radius: 8px; overflow: hidden; background: var(--surface); }
.gen-item img { display: block; width: 100%; height: auto; cursor: zoom-in; }
.gen-missing { width: 100%; min-height: 96px; }
.gen-actions { display: flex; gap: 4px; padding: 4px 6px; border-top: 1px solid var(--line); }
.gen-actions .action-btn { display: inline-flex; align-items: center; gap: 4px; font-size: 10.5px; color: var(--ink-3); padding: 2px 6px; border-radius: 4px; }
.gen-actions .action-btn:hover { color: var(--accent); background: var(--surface-2); }
.revised-prompt { margin-top: 6px; font-size: 10.5px; color: var(--ink-3); line-height: 1.5; }

/* 结构化工具卡片 */
.tool-group { display: flex; flex-direction: column; gap: 4px; margin: 0 0 8px; }
.process-body { display: contents; }
.process-pill { margin-bottom: 6px; }
.tool-card { border: 1px solid var(--line); border-radius: 7px; background: var(--surface); overflow: hidden; }
.tool-card.ok { border-color: var(--ok-line); }
.tool-card.running { border-color: var(--line-2); }
.tool-card.error { border-color: var(--danger); }
.tool-head { width: 100%; display: flex; align-items: center; gap: 7px; padding: 5px 9px; font-size: 11.5px; text-align: left; }
.tool-head:hover { background: var(--surface-2); }
.t-dot { width: 7px; height: 7px; border-radius: 50%; flex: none; }
.t-dot.ok { background: var(--ok); }
.t-dot.err { background: var(--danger); }
.t-dot.run { background: var(--ink-3); animation: t-pulse 1.2s infinite; }
@keyframes t-pulse { 0%, 100% { opacity: .35 } 50% { opacity: 1 } }
.t-name { font-family: var(--mono); font-weight: 600; color: var(--ink); flex: none; }
.t-target { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: var(--mono); font-size: 11px; color: var(--ink-2); }
.tool-chev { flex: none; color: var(--ink-3); transition: transform .16s var(--ease); }
.tool-chev.open { transform: rotate(90deg); }
.tool-detail { border-top: 1px solid var(--line); background: var(--paper); padding: 7px 9px; display: flex; flex-direction: column; gap: 6px; font-size: 11px; }
.kv-table { display: grid; grid-template-columns: minmax(60px, 90px) 1fr; gap: 3px 8px; }
.kv-k { color: var(--ink-3); font-family: var(--mono); }
.kv-v { color: var(--ink); font-family: var(--mono); word-break: break-all; }
.tool-args { margin: 0; font-size: 10.5px; line-height: 1.5; color: var(--ink-2); white-space: pre-wrap; word-break: break-word; max-height: 120px; overflow: auto; }
.tool-out { margin: 0; padding: 6px 8px; border-radius: 5px; background: var(--surface); font-size: 10.5px; line-height: 1.5; color: var(--ink-2); max-height: 160px; overflow: auto; white-space: pre-wrap; word-break: break-word; }
.tool-card.error .tool-out { color: var(--danger); }
.analyze-btn { align-self: flex-start; padding: 2px 8px; border-radius: 5px; border: 1px solid var(--line-2); background: var(--paper); color: var(--ink-2); font-size: 10.5px; }
.analyze-btn:hover { border-color: var(--accent); color: var(--accent); }

.git-card { margin: 6px 0 8px; }
.git-head { display: flex; align-items: center; gap: 6px; }
.git-stat { font-size: 10.5px; color: var(--ink-3); font-family: var(--mono); }
.diff-stack { display: flex; flex-direction: column; gap: 6px; margin-top: 6px; }

.written-files { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 6px; }
.wf-chip { display: inline-flex; align-items: center; gap: 5px; padding: 2px 8px; border-radius: 6px; font-family: var(--mono); font-size: 11px; background: var(--surface); border: 1px solid var(--line); color: var(--ink); max-width: 260px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.wf-chip:hover { border-color: var(--accent); color: var(--accent); background: var(--accent-soft); }

.usage-line { font-family: var(--mono); font-size: 10.5px; color: var(--ink-3); font-variant-numeric: tabular-nums; margin-right: auto; }
</style>

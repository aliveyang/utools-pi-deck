<script setup>
// 单条消息渲染单元：隔离历史消息与流式末尾消息的响应式更新
import { ref, computed, watch, onUnmounted } from 'vue'
import { formatText } from '../format.js'
import { extractSubagents } from '../utils.js'
import Icon from './Icon.vue'
import SubagentCard from './SubagentCard.vue'

const props = defineProps({
  msg: { type: Object, required: true },
  variant: { type: String, default: 'console' },
  running: { type: Boolean, default: false },
  isLast: { type: Boolean, default: false },
  runPhase: { type: String, default: '' },
  canEdit: { type: Boolean, default: false },
})

const emit = defineEmits(['copy', 'link', 'preview', 'regenerate', 'copyImage', 'saveImage', 'edit', 'cancelSubagent'])

const thinkManualOpen = ref(null)
const toolsOpen = ref(false)
const gitOpen = ref(false)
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

watch(() => props.msg, () => {
  thinkManualOpen.value = null
  toolsOpen.value = false
  gitOpen.value = false
  toolExpandedMap.value = {}
  brokenImageMap.value = {}
  brokenGenMap.value = {}
  resolvedImages.value = {}
  pendingImages.value = {}
  resolveLocalImages()
}, { immediate: true })

onUnmounted(() => { ++imgReadSeq })

const renderedHtml = computed(() => formatText((props.msg && props.msg.text) || ''))

const subagents = computed(() => extractSubagents(props.msg.tools, props.running && props.isLast))

const thinkOpen = computed(() => {
  if (thinkManualOpen.value !== null) return thinkManualOpen.value
  return props.running && props.isLast
})

function toggleThink() {
  thinkManualOpen.value = !thinkOpen.value
}
function toggleTools() {
  toolsOpen.value = !toolsOpen.value
}
function toolExpanded(t, k) {
  return !!toolExpandedMap.value[t.id || k]
}
function toggleTool(t, k) {
  const key = t.id || k
  toolExpandedMap.value[key] = !toolExpandedMap.value[key]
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
function markImageBroken(pi) { brokenImageMap.value[pi] = true }
function isGenBroken(i) { return !!brokenGenMap.value[i] }
function markGenBroken(i) { brokenGenMap.value[i] = true }

function toolPillText(m) {
  const list = m.tools || []
  if (!list.length) return ''
  const uniq = [...new Set(list.map(t => t.name))]
  if (uniq.length === 1) return `${uniq[0]} ×${list.length}`
  return `${list.length} 个操作`
}
function fmtArgs(v) {
  try { return JSON.stringify(v, null, 2) } catch (_) { return String(v) }
}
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
  <div class="turn" :class="msg.role">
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
        <div v-if="canEdit && !running && msg.role === 'user' && msg.text && msg.text !== '(图片)' && msg.text !== '(附件)'" class="turn-actions user-actions">
          <button class="action-btn" @click="emit('edit', msg)"><Icon name="edit" :size="11" />编辑</button>
        </div>
      </div>
    </template>
    <template v-else>
      <div class="turn-gutter gutter-ai"><Icon name="pi" :size="variant === 'classic' ? 13 : 11" :stroke="variant === 'classic' ? 1.8 : 1.9" /></div>
      <div class="turn-body">
        <div v-if="msg.thinking || (msg.tools && msg.tools.length)" class="pills">
          <button v-if="msg.thinking" class="pill" :class="{ open: thinkOpen }" @click="toggleThink">
            <Icon name="chevronDown" :size="10" class="pill-chev" />
            <span>思考</span>
            <span v-if="running && isLast" class="pill-live">进行中</span>
          </button>
          <button v-if="msg.tools && msg.tools.length" class="pill" :class="{ open: toolsOpen }" @click="toggleTools">
            <Icon name="chevronDown" :size="10" class="pill-chev" />
            <span>{{ toolPillText(msg) }}</span>
          </button>
        </div>
        <div v-if="msg.thinking && thinkOpen" class="fold-body think-body">{{ msg.thinking }}</div>
        <div v-if="msg.tools && msg.tools.length && toolsOpen" class="fold-body">
          <div v-for="(t, k) in msg.tools" :key="t.id || k" class="tool-item">
            <button class="tool-line" @click="toggleTool(t, k)">
              <span class="tool-name">{{ t.name }}</span>
              <Icon name="chevron" :size="11" class="tool-chev" :class="{ open: toolExpanded(t, k) }" />
            </button>
            <pre v-if="toolExpanded(t, k)" class="tool-detail">{{ t.result ? fmtArgs(t.args) + '\n→ ' + fmtArgs(t.result) : fmtArgs(t.args) }}</pre>
          </div>
        </div>
        <SubagentCard
          v-for="a in subagents" :key="a.id" :agent="a"
          :session-running="running && isLast"
          @cancel="emit('cancelSubagent', $event)"
        />

        <div v-if="msg.gitChanges && msg.gitChanges.files && msg.gitChanges.files.length" class="git-card">
          <div class="git-head">
            <button class="pill" :class="{ open: gitOpen }" @click="gitOpen = !gitOpen">
              <Icon name="chevronDown" :size="10" class="pill-chev" />
              <span>{{ msg.gitChanges.changedCount }} 个文件变更</span>
              <span class="git-stat">+{{ msg.gitChanges.additions }} −{{ msg.gitChanges.deletions }}</span>
            </button>
          </div>
          <div v-if="gitOpen" class="fold-body">
            <div v-for="f in msg.gitChanges.files" :key="f.path" class="git-file">
              <div class="git-file-head">
                <code class="git-path">{{ f.path }}</code>
                <span class="git-stat">+{{ f.additions }} −{{ f.deletions }}</span>
              </div>
              <pre v-if="f.patch" class="tool-detail git-patch">{{ f.patch }}</pre>
              <div v-else-if="f.tooLarge" class="git-note">文件过大，未展示 diff</div>
              <div v-else-if="f.binary" class="git-note">二进制文件，未展示 diff</div>
            </div>
          </div>
        </div>

        <div v-if="msg.text" class="turn-text" v-html="renderedHtml" @click="onTextClick"></div>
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
        <div v-if="running && isLast && !msg.text" class="typing"><span class="typing-dot"></span><span>{{ typingText() }}</span></div>
        <div v-if="msg.aborted" class="aborted">已停止</div>
        <div v-if="msg.interrupted" class="aborted">已中断（进程异常退出，可重试）</div>
        <div v-if="msg.error" class="turn-error">{{ msg.error }}</div>
        <div v-if="!running && (msg.text || msg.error || msg.aborted || (msg.images && msg.images.length))" class="turn-actions">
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
.git-card { margin: 6px 0 8px; }
.git-head { display: flex; align-items: center; gap: 6px; }
.git-stat { font-size: 10.5px; color: var(--ink-3); font-family: var(--mono); }
.git-file { border: 1px solid var(--line); border-radius: 6px; margin: 6px 0; overflow: hidden; }
.git-file-head { display: flex; align-items: center; gap: 8px; padding: 4px 8px; background: var(--surface); }
.git-path { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 10.5px; color: var(--ink-2); }
.git-patch { margin: 0; max-height: 240px; }
.git-note { padding: 6px 8px; font-size: 10.5px; color: var(--ink-3); }
</style>

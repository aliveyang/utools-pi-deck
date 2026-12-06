<script setup>
// 工作台右侧抽屉：上下文 / 变更 / 子代理 / 待审批
import { computed, ref } from 'vue'
import Icon from './Icon.vue'
import SubagentCard from './SubagentCard.vue'
import { THINKING_LABELS, fmtSize } from '../constants.js'

const props = defineProps({
  open: { type: Boolean, default: false },
  tab: { type: String, default: 'context' },
  context: { type: Object, default: null },
  session: { type: Object, default: null },
  changeMsg: { type: Object, default: null },
  files: { type: Array, default: () => [] },
  filesLoading: { type: Boolean, default: false },
  filePreview: { type: Object, default: null },
  subagents: { type: Array, default: () => [] },
  approvals: { type: Array, default: () => [] },
  compacting: { type: Boolean, default: false },
  sessionRunning: { type: Boolean, default: false },
  caps: { type: Object, default: () => ({ ok: true, reason: '' }) },
})
const emit = defineEmits([
  'close', 'switchTab', 'compact', 'resolveApproval', 'cancelSubagent',
  'previewFile', 'closePreview', 'revealPath', 'refreshFiles',
])

const tabs = computed(() => [
  { id: 'context', label: '上下文' },
  { id: 'changes', label: '变更' + (props.changeMsg && props.changeMsg.gitChanges ? ' ' + props.changeMsg.gitChanges.changedCount : '') },
  { id: 'files', label: '文件' },
  { id: 'subagents', label: '子代理' + (runningCount.value ? ' ' + runningCount.value : '') },
  { id: 'approvals', label: '待审批' + (props.approvals.length ? ' ' + props.approvals.length : '') },
])
const runningCount = computed(() => props.subagents.filter(a => a.status === 'running').length)
const fileQuery = ref('')
const filteredFiles = computed(() => {
  const q = fileQuery.value.trim().toLowerCase()
  const list = q ? props.files.filter(f => f && String(f.path || '').toLowerCase().includes(q)) : props.files
  return list.slice().sort((a, b) => {
    if (!!a.dir !== !!b.dir) return a.dir ? -1 : 1
    return String(a.path || '').localeCompare(String(b.path || ''))
  })
})
const pct = computed(() => {
  const c = props.context
  if (!c) return 0
  const p = Number(c.percent)
  if (Number.isFinite(p)) return Math.max(0, Math.min(100, Math.round(p)))
  if (c.tokens && c.contextWindow) return Math.max(0, Math.min(100, Math.round(c.tokens / c.contextWindow * 100)))
  return 0
})
const overrides = computed(() => (props.session && props.session.overrides) || {})
const changeFiles = computed(() => (props.changeMsg && props.changeMsg.gitChanges && props.changeMsg.gitChanges.files) || [])
function fmtTokens(n) {
  const v = Number(n) || 0
  if (v >= 1000000) return (v / 1000000).toFixed(1) + 'M'
  if (v >= 1000) return Math.round(v / 1000) + 'k'
  return String(v)
}
</script>

<template>
  <div v-if="open" class="wb-drawer-mask" @click.self="emit('close')">
    <aside class="wb-drawer">
      <div class="wd-head">
        <strong>运行详情</strong>
        <span class="spacer"></span>
        <button class="icon-btn" title="关闭" @click="emit('close')"><Icon name="close" :size="12" /></button>
      </div>
      <div class="wd-tabs">
        <button
          v-for="t in tabs" :key="t.id" class="wd-tab" :class="{ active: tab === t.id }"
          @click="emit('switchTab', t.id)"
        >{{ t.label }}</button>
      </div>

      <div v-if="!caps.ok" class="wd-warn">{{ caps.reason }}</div>

      <div class="wd-body">
        <template v-if="tab === 'context'">
          <div v-if="context" class="wd-block">
            <div class="wd-line">
              <span>上下文占用</span>
              <span class="wd-strong">{{ pct }}%</span>
            </div>
            <div class="wd-bar"><span :class="{ hot: pct >= 80 }" :style="{ width: pct + '%' }"></span></div>
            <div class="wd-sub">{{ fmtTokens(context.tokens) }} / {{ fmtTokens(context.contextWindow) }} tokens</div>
            <button class="mini-btn" :disabled="sessionRunning || compacting || !caps.ok" @click="emit('compact')">
              {{ compacting ? '压缩中…' : '压缩上下文' }}
            </button>
          </div>
          <div v-else class="wd-empty">暂无上下文数据（发送一条消息后显示）</div>

          <div v-if="session" class="wd-block">
            <div class="wd-line"><span>本会话覆盖</span></div>
            <div class="wd-sub">模型：{{ overrides.model || '跟随分组' }}</div>
            <div class="wd-sub">思考：{{ overrides.thinking ? (THINKING_LABELS[overrides.thinking] || overrides.thinking) : '跟随分组' }}</div>
            <div class="wd-sub">技能：{{ overrides.skills === 'off' ? '关闭' : overrides.skills === 'all' ? '全部' : '跟随分组' }}</div>
            <div class="wd-sub">MCP：{{ overrides.mcp === 'off' ? '关闭' : overrides.mcp === 'all' ? '全部' : '跟随分组' }}</div>
          </div>
        </template>

        <template v-else-if="tab === 'changes'">
          <div v-if="changeFiles.length" class="wd-block">
            <div class="wd-line">
              <span>{{ changeFiles.length }} 个文件变更</span>
              <span class="wd-strong">+{{ changeMsg.gitChanges.additions }} −{{ changeMsg.gitChanges.deletions }}</span>
            </div>
            <div v-for="f in changeFiles" :key="f.path" class="wd-file">
              <div class="wd-file-head">
                <code>{{ f.path }}</code>
                <span class="wd-sub">+{{ f.additions }} −{{ f.deletions }}</span>
              </div>
              <pre v-if="f.patch" class="wd-patch">{{ f.patch }}</pre>
              <div v-else-if="f.tooLarge" class="wd-sub">文件过大，未展示 diff</div>
              <div v-else-if="f.binary" class="wd-sub">二进制文件，未展示 diff</div>
            </div>
          </div>
          <div v-else class="wd-empty">本轮暂无文件变更</div>
        </template>

        <template v-else-if="tab === 'files'">
          <template v-if="filePreview">
            <div class="wd-block">
              <div class="wd-file-head">
                <button class="mini-btn" @click="emit('closePreview')"><Icon name="back" :size="10" />返回</button>
                <code class="wd-preview-path">{{ filePreview.path }}</code>
                <button class="mini-btn" @click="emit('revealPath', filePreview.path)">定位</button>
              </div>
              <div v-if="filePreview.loading" class="wd-empty">读取中…</div>
              <div v-else-if="filePreview.error" class="wd-empty">{{ filePreview.error }}</div>
              <pre v-else class="wd-file-preview">{{ filePreview.text }}</pre>
              <div v-if="!filePreview.loading && !filePreview.error" class="wd-sub">{{ fmtSize(filePreview.size) }}</div>
            </div>
          </template>
          <template v-else>
            <div class="wd-file-tools">
              <input v-model="fileQuery" class="wd-search" placeholder="搜索工作区文件…" />
              <button class="mini-btn" title="刷新" @click="emit('refreshFiles')"><Icon name="refresh" :size="11" /></button>
              <button class="mini-btn" title="打开工作区文件夹" @click="emit('revealPath', '')"><Icon name="folder" :size="11" /></button>
            </div>
            <div v-if="filesLoading" class="wd-empty">加载中…</div>
            <div v-else-if="!filteredFiles.length" class="wd-empty">工作区暂无文件</div>
            <div v-else class="wd-file-list">
              <div v-for="f in filteredFiles" :key="f.path" class="wd-ws-file">
                <button class="wd-ws-main" :title="f.path" @click="f.dir ? emit('revealPath', f.path) : emit('previewFile', f.path)">
                  <Icon :name="f.dir ? 'folder' : 'file'" :size="11" />
                  <span class="wd-ws-path">{{ f.path }}</span>
                </button>
                <button class="wd-ws-locate" title="在文件夹中显示" @click="emit('revealPath', f.path)">
                  <Icon name="external" :size="10" />
                </button>
              </div>
            </div>
          </template>
        </template>

        <template v-else-if="tab === 'subagents'">
          <SubagentCard
            v-for="a in subagents" :key="a.id" :agent="a" :session-running="sessionRunning"
            @cancel="emit('cancelSubagent', $event)"
          />
          <div v-if="!subagents.length" class="wd-empty">暂无子代理调用</div>
        </template>

        <template v-else>
          <div v-for="a in approvals" :key="a.id" class="wd-approval">
            <div class="wd-approval-title">{{ a.title }}</div>
            <div v-if="a.sessionTitle || a.cwd" class="wd-approval-meta">
              {{ a.sessionTitle || '会话' }}<span v-if="a.cwd"> · {{ a.cwd }}</span>
            </div>
            <div class="wd-approval-actions">
              <button
                v-for="opt in a.options" :key="opt" class="mini-btn"
                :class="{ danger: opt === '拒绝' }" @click="emit('resolveApproval', opt, a)"
              >{{ opt }}</button>
            </div>
          </div>
          <div v-if="!approvals.length" class="wd-empty">暂无待审批操作</div>
        </template>
      </div>
    </aside>
  </div>
</template>

<style scoped>
.wb-drawer-mask { position: absolute; inset: 0; z-index: 8; background: transparent; }
.wb-drawer {
  position: absolute; top: 0; right: 0; bottom: 0; width: 340px; max-width: 86vw;
  background: var(--paper); border-left: 1px solid var(--line);
  display: flex; flex-direction: column; animation: wd-in .16s var(--ease);
}
@keyframes wd-in { from { transform: translateX(12px); opacity: 0 } to { transform: none; opacity: 1 } }
.wd-head { display: flex; align-items: center; gap: 8px; padding: 9px 10px 9px 12px; border-bottom: 1px solid var(--line); }
.wd-head strong { font-size: 12.5px; font-weight: 500; }
.spacer { flex: 1; }
.wd-tabs { display: flex; gap: 2px; padding: 5px 8px 0; border-bottom: 1px solid var(--line); }
.wd-tab {
  font-size: 11px; color: var(--ink-3); padding: 5px 8px; border-radius: 5px 5px 0 0; border-bottom: 2px solid transparent;
}
.wd-tab:hover { color: var(--ink-2); }
.wd-tab.active { color: var(--accent); border-bottom-color: var(--accent); }
.wd-warn { margin: 8px 10px 0; padding: 6px 8px; border: 1px solid var(--warn-line); background: var(--warn-soft); color: var(--warn-ink); border-radius: 6px; font-size: 10.5px; }
.wd-body { flex: 1; min-height: 0; overflow-y: auto; padding: 10px; display: flex; flex-direction: column; gap: 10px; }
.wd-block { display: flex; flex-direction: column; gap: 6px; }
.wd-line { display: flex; align-items: center; justify-content: space-between; font-size: 11.5px; color: var(--ink-2); }
.wd-strong { color: var(--ink); font-weight: 500; }
.wd-bar { height: 5px; border-radius: 3px; background: var(--surface-2); overflow: hidden; }
.wd-bar span { display: block; height: 100%; background: var(--accent); }
.wd-bar span.hot { background: var(--danger); }
.wd-sub { font-size: 10.5px; color: var(--ink-3); }
.wd-empty { font-size: 11px; color: var(--ink-3); padding: 14px 4px; text-align: center; }
.wd-file { border: 1px solid var(--line); border-radius: 6px; padding: 6px 8px; }
.wd-file-head { display: flex; align-items: center; gap: 8px; }
.wd-file-head code { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 10.5px; color: var(--ink-2); }
.wd-patch { margin: 6px 0 0; max-height: 220px; overflow: auto; font-size: 10px; line-height: 1.5; white-space: pre; color: var(--ink-2); background: var(--surface); padding: 6px; border-radius: 5px; }
.wd-file-tools { display: flex; align-items: center; gap: 5px; }
.wd-search { flex: 1; min-width: 0; font-size: 11px; padding: 4px 7px; border: 1px solid var(--line); border-radius: 5px; background: var(--surface); color: var(--ink); }
.wd-file-list { display: flex; flex-direction: column; gap: 1px; }
.wd-ws-file { display: flex; align-items: center; border-radius: 5px; }
.wd-ws-file:hover { background: var(--surface-2); }
.wd-ws-main { flex: 1; min-width: 0; display: flex; align-items: center; gap: 6px; padding: 4px 6px; color: var(--ink-2); font-size: 10.5px; text-align: left; }
.wd-ws-main .ico { flex: none; color: var(--ink-3); }
.wd-ws-path { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.wd-ws-locate { padding: 3px 5px; color: var(--ink-3); }
.wd-ws-locate:hover { color: var(--accent); }
.wd-preview-path { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 10.5px; color: var(--ink-2); }
.wd-file-preview {
  margin: 0; max-height: 60vh; overflow: auto; font-size: 10px; line-height: 1.55;
  white-space: pre-wrap; word-break: break-word; color: var(--ink-2);
  background: var(--surface); padding: 8px; border-radius: 6px; border: 1px solid var(--line);
}
.wd-approval { border: 1px solid var(--danger); background: var(--danger-soft); border-radius: 7px; padding: 8px; }
.wd-approval-title { font-size: 11px; color: var(--ink); line-height: 1.5; word-break: break-word; }
.wd-approval-meta { font-size: 10px; color: var(--ink-3); margin-top: 2px; word-break: break-all; }
.wd-approval-actions { display: flex; gap: 5px; margin-top: 6px; flex-wrap: wrap; }
.mini-btn.danger { color: var(--ink-2); border-color: var(--line-2); }
@media (max-width: 760px) {
  .wb-drawer-mask { position: fixed; background: rgba(20,22,26,.22); z-index: 11; }
  .wb-drawer { position: fixed; top: 0; bottom: 0; }
}
</style>

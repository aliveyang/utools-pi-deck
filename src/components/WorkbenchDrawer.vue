<script setup>
// 工作台右侧工作区面板：变更 / 文件 / 上下文 / 子代理 / 待审批
import { computed, ref, onBeforeUnmount, watch } from 'vue'
import Icon from './Icon.vue'
import DiffView from './DiffView.vue'
import SubagentCard from './SubagentCard.vue'
import WorkbenchFilePanel from './WorkbenchFilePanel.vue'
import { THINKING_LABELS } from '../constants.js'

const props = defineProps({
  open: { type: Boolean, default: false },
  tab: { type: String, default: 'changes' },
  docked: { type: Boolean, default: false },
  dockable: { type: Boolean, default: false },
  width: { type: Number, default: 460 },
  context: { type: Object, default: null },
  session: { type: Object, default: null },
  changeMsg: { type: Object, default: null },
  files: { type: Object, required: true },
  subagents: { type: Array, default: () => [] },
  approvals: { type: Array, default: () => [] },
  compacting: { type: Boolean, default: false },
  sessionRunning: { type: Boolean, default: false },
  caps: { type: Object, default: () => ({ ok: true, reason: '' }) },
  cwdLabel: { type: String, default: '~' },
})

const emit = defineEmits([
  'close', 'switch-tab', 'compact', 'resolve-approval', 'cancel-subagent',
  'open-file', 'insert-at', 'notify', 'resize-start', 'toggle-dock',
])

const now = ref(Date.now())
let timer = null
watch(() => props.approvals && props.approvals.length, n => {
  if (timer) { clearInterval(timer); timer = null }
  if (n) { now.value = Date.now(); timer = setInterval(() => { now.value = Date.now() }, 1000) }
}, { immediate: true })
onBeforeUnmount(() => { if (timer) clearInterval(timer) })

const tabs = computed(() => {
  const g = props.changeMsg && props.changeMsg.gitChanges
  return [
    { id: 'changes', label: '变更' + (g ? ' ' + g.changedCount : '') },
    { id: 'files', label: '文件' },
    { id: 'context', label: '上下文' },
    { id: 'subagents', label: '子代理' + (props.subagents.filter(a => a.status === 'running').length || '') },
    { id: 'approvals', label: '待审批' + (props.approvals.length || '') },
  ]
})
const changeFiles = computed(() => (props.changeMsg && props.changeMsg.gitChanges && props.changeMsg.gitChanges.files) || [])
const pct = computed(() => {
  const c = props.context
  if (!c) return 0
  const p = Number(c.percent)
  if (Number.isFinite(p)) return Math.max(0, Math.min(100, Math.round(p)))
  if (c.tokens && c.contextWindow) return Math.max(0, Math.min(100, Math.round(c.tokens / c.contextWindow * 100)))
  return 0
})
const overrides = computed(() => (props.session && props.session.overrides) || {})
const usage = computed(() => (props.session && props.session.usage) || {})

function fmtTokens(n) {
  const v = Number(n) || 0
  if (v >= 1000000) return (v / 1000000).toFixed(1) + 'M'
  if (v >= 1000) return Math.round(v / 1000) + 'k'
  return String(v)
}
function approvalLeft(a) {
  if (!a || !a.expiresAt) return ''
  const left = Math.max(0, Math.ceil((a.expiresAt - now.value) / 1000))
  return String(Math.floor(left / 60)).padStart(2, '0') + ':' + String(left % 60).padStart(2, '0')
}
function approvalOptions(a) {
  return (a && Array.isArray(a.options) && a.options.length) ? a.options : ['允许本次', '本会话允许同类', '本会话完全放行', '拒绝']
}
</script>

<template>
  <aside
    v-if="open" class="wb-drawer" :class="{ docked, overlay: !docked }"
    :style="docked ? { width: width + 'px' } : null"
  >
    <div class="drawer-resizer" title="拖动调整分栏宽度" @pointerdown.prevent="emit('resize-start', $event)"></div>
    <div class="wd-head">
      <strong>工作区面板</strong>
      <span v-if="docked" class="wd-width">{{ width }}px</span>
      <span class="spacer"></span>
      <button v-if="dockable" class="wd-dock" :title="docked ? '切换为浮层显示' : '固定为右侧分栏'" @click="emit('toggle-dock')">{{ docked ? '浮层' : '停靠' }}</button>
      <button class="icon-btn" title="关闭面板" @click="emit('close')"><Icon name="close" :size="12" /></button>
    </div>
    <div class="wd-tabs">
      <button v-for="t in tabs" :key="t.id" class="wd-tab" :class="{ active: tab === t.id }" @click="emit('switch-tab', t.id)">{{ t.label }}</button>
    </div>

    <div class="wd-body">
      <div v-if="!caps.ok" class="wd-warn">{{ caps.reason }}</div>

      <template v-if="tab === 'changes'">
        <div v-if="changeFiles.length" class="wd-block">
          <div class="wd-line">
            <span>本轮 {{ changeFiles.length }} 个文件变更</span>
            <span class="wd-strong">+{{ changeMsg.gitChanges.additions }} −{{ changeMsg.gitChanges.deletions }}</span>
          </div>
          <DiffView
            v-for="f in changeFiles" :key="f.path"
            :patch="f.patch" :file-path="f.path" :untracked="!!f.untracked"
            @open-file="emit('open-file', $event)"
          />
        </div>
        <div v-else class="wd-empty">本轮暂无文件变更</div>
      </template>

      <template v-else-if="tab === 'files'">
        <WorkbenchFilePanel
          :files="files" :session-running="sessionRunning" :cwd-label="cwdLabel" :change-msg="changeMsg"
          @insert-at="emit('insert-at', $event)" @notify="emit('notify', $event)"
        />
      </template>

      <template v-else-if="tab === 'context'">
        <div v-if="context" class="stat-card">
          <div class="stat-line"><span>上下文窗口占用</span><strong>{{ pct }}%</strong></div>
          <div class="ctx-track"><span class="ctx-fill" :class="{ hot: pct >= 80 }" :style="{ width: pct + '%' }"></span></div>
          <div class="wd-sub">{{ fmtTokens(context.tokens) }} / {{ fmtTokens(context.contextWindow) }} tokens</div>
          <button class="btn-xs" :disabled="sessionRunning || compacting || !caps.ok" @click="emit('compact')">{{ compacting ? '压缩中…' : '立即压缩上下文' }}</button>
        </div>
        <div v-else class="wd-empty">暂无上下文数据（发送一条消息后显示）</div>

        <div class="stat-card">
          <div class="stat-title">{{ usage.scope === 'session' ? '本会话累计用量（get_session_stats）' : '最近一轮用量' }}</div>
          <div class="stat-grid">
            <div class="stat-kv"><span>输入</span><b>{{ fmtTokens(usage.input) || '0' }}</b></div>
            <div class="stat-kv"><span>输出</span><b>{{ fmtTokens(usage.output) || '0' }}</b></div>
            <div class="stat-kv"><span>缓存读取</span><b>{{ fmtTokens(usage.cacheRead) || '0' }}</b></div>
            <div class="stat-kv"><span>预估费用</span><b :title="'按 pi 模型本地定价（$/百万 token）估算，不是供应商账单'">{{ usage.cost && usage.cost.total != null ? '$' + Number(usage.cost.total).toFixed(4) : '—' }}</b></div>
          </div>
          <div class="wd-sub">费用按模型本地定价估算，可能与供应商实际账单不一致。</div>
        </div>

        <div v-if="session" class="stat-card">
          <div class="stat-title">本会话覆盖</div>
          <div class="wd-sub">模型：{{ overrides.model || '跟随项目预设' }}</div>
          <div class="wd-sub">思考：{{ overrides.thinking ? (THINKING_LABELS[overrides.thinking] || overrides.thinking) : '跟随项目预设' }}</div>
          <div class="wd-sub">权限：{{ overrides.toolPreset || '跟随项目预设' }}</div>
          <div class="wd-sub">审批策略：{{ overrides.approvalMode || '标准审批' }}</div>
        </div>
      </template>

      <template v-else-if="tab === 'subagents'">
        <SubagentCard v-for="a in subagents" :key="a.id" :agent="a" :session-running="sessionRunning" @cancel="emit('cancel-subagent', $event)" />
        <div v-if="!subagents.length" class="wd-empty">暂无子代理调用</div>
      </template>

      <template v-else>
        <div v-for="a in approvals" :key="a.id" class="stat-card danger">
          <div class="stat-line">
            <strong class="ap-title">{{ a.title }}</strong>
            <span v-if="approvalLeft(a)" class="ap-timer">{{ approvalLeft(a) }}</span>
          </div>
          <div class="wd-sub">{{ a.sessionTitle || '会话' }}<span v-if="a.cwd"> · {{ a.cwd }}</span></div>
          <div class="ap-btns">
            <button
              v-for="opt in approvalOptions(a)" :key="opt" class="btn-xs"
              :class="{ primary: opt === '允许本次', danger: opt === '拒绝' }"
              @click="emit('resolve-approval', opt, a)"
            >{{ opt }}</button>
          </div>
        </div>
        <div v-if="!approvals.length" class="wd-empty">暂无待审批操作</div>
      </template>
    </div>
  </aside>
</template>

<style scoped>
.wb-drawer { flex: none; background: var(--paper); border-left: 1px solid var(--line); display: flex; flex-direction: column; position: relative; min-width: 300px; }
.wb-drawer.overlay { position: absolute; top: 0; right: 0; bottom: 0; width: 350px !important; z-index: 15; box-shadow: -8px 0 28px rgba(0,0,0,.14); }
.drawer-resizer { position: absolute; left: -3px; top: 0; bottom: 0; width: 6px; cursor: col-resize; z-index: 5; }
.drawer-resizer:hover { background: rgba(27,106,93,.28); }
.wb-drawer.overlay .drawer-resizer { display: none; }
.wd-head { height: 40px; padding: 0 10px 0 12px; border-bottom: 1px solid var(--line); display: flex; align-items: center; gap: 6px; }
.wd-head strong { font-size: 12.5px; }
.wd-width { font-family: var(--mono); font-size: 10.5px; color: var(--ink-3); }
.wd-dock { font-size: 10.5px; color: var(--ink-2); padding: 1px 6px; border-radius: 4px; border: 1px solid var(--line); }
.wd-dock:hover { border-color: var(--accent); color: var(--accent); }
.icon-btn { width: 26px; height: 26px; border-radius: 6px; color: var(--ink-2); display: inline-flex; align-items: center; justify-content: center; }
.icon-btn:hover { background: var(--surface-2); color: var(--ink); }
.wd-tabs { display: flex; gap: 2px; padding: 0 8px; border-bottom: 1px solid var(--line); overflow-x: auto; scrollbar-gutter: stable; }
.wd-tab { padding: 7px 8px; font-size: 11.5px; color: var(--ink-3); border-bottom: 2px solid transparent; margin-bottom: -1px; white-space: nowrap; }
.wd-tab:hover { color: var(--ink); }
.wd-tab.active { color: var(--accent); border-bottom-color: var(--accent); font-weight: 500; }
.wd-body { flex: 1; min-height: 0; overflow-y: auto; padding: 10px 12px; display: flex; flex-direction: column; gap: 10px; }
.wd-warn { padding: 6px 8px; border: 1px solid var(--warn-line); background: var(--warn-soft); color: var(--warn-ink); border-radius: 6px; font-size: 10.5px; }
.wd-block { display: flex; flex-direction: column; gap: 8px; }
.wd-line { display: flex; align-items: center; justify-content: space-between; font-size: 11.5px; color: var(--ink-2); }
.wd-strong { color: var(--ink); font-weight: 500; font-family: var(--mono); }
.wd-sub { font-size: 10.5px; color: var(--ink-3); }
.wd-empty { font-size: 11px; color: var(--ink-3); padding: 14px 4px; text-align: center; }
.stat-card { border: 1px solid var(--line); border-radius: 8px; padding: 10px 12px; background: var(--surface); display: flex; flex-direction: column; gap: 7px; }
.stat-card.danger { border-color: rgba(179,55,44,.4); background: var(--danger-soft); }
.stat-line { display: flex; align-items: center; justify-content: space-between; font-size: 12px; gap: 6px; }
.stat-line strong { font-weight: 500; }
.stat-title { font-size: 11.5px; font-weight: 500; color: var(--ink); }
.stat-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; font-size: 11px; }
.stat-kv { display: flex; justify-content: space-between; padding: 4px 7px; border-radius: 5px; background: var(--paper); border: 1px solid var(--line); }
.stat-kv b { font-family: var(--mono); font-weight: 600; color: var(--ink); }
.ctx-track { width: 100%; height: 6px; border-radius: 3px; background: var(--surface-2); overflow: hidden; }
.ctx-fill { display: block; height: 100%; background: var(--accent); }
.ctx-fill.hot { background: var(--danger); }
.btn-xs { padding: 3px 8px; border-radius: 5px; font-size: 10.5px; border: 1px solid var(--line-2); background: var(--paper); color: var(--ink); white-space: nowrap; align-self: flex-start; }
.btn-xs:hover:not(:disabled) { border-color: var(--accent); color: var(--accent); }
.btn-xs.primary { background: var(--accent); color: var(--on-accent); border-color: var(--accent); }
.btn-xs.danger { color: var(--danger); border-color: rgba(179,55,44,.4); }
.btn-xs:disabled { opacity: .5; }
.ap-title { font-size: 11px; line-height: 1.5; word-break: break-word; }
.ap-timer { font-family: var(--mono); font-size: 10.5px; color: var(--danger); font-variant-numeric: tabular-nums; flex: none; }
.ap-btns { display: flex; gap: 5px; flex-wrap: wrap; align-self: auto; }
.ap-btns .btn-xs { align-self: auto; }
</style>

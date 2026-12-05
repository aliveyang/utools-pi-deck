<script setup>
// 设置 -> 对话默认（界面布局、默认工作目录、发送快捷键、清空对话）
import { computed, ref, onMounted } from 'vue'
import { useConfirm } from '../composables/useConfirm.js'
import { fmtSize, sendKeyLabel } from '../constants.js'
import Icon from './Icon.vue'

const props = defineProps({
  layout: { type: String, default: 'classic' },
  defaultCwd: { type: String, default: '' },
  sendKeyMode: { type: String, default: 'ctrl' },
  isMac: { type: Boolean, default: false },
  displayCwd: { type: Function, required: true },
  workspaceAuthRev: { type: Number, default: 0 },
  notifyEnabled: { type: Boolean, default: true },
})

const emit = defineEmits([
  'setLayout', 'setDefaultCwd',
  'pickDefaultCwd', 'setSendKeyMode', 'clearAllSessions',
  'clearQuickSessions', 'clearWorkbenchSessions', 'clearImages', 'setNotify',
])

const { isConfirming, confirm } = useConfirm()

const defaultCwdApproved = computed(() => {
  void props.workspaceAuthRev
  if (!props.defaultCwd) return true
  if (!window.piBridge || typeof window.piBridge.isWorkspaceApproved !== 'function') return true
  return window.piBridge.isWorkspaceApproved(props.defaultCwd)
})

// 存储用量（本机插件数据目录）
const usage = ref(null)
const usageLoading = ref(false)
async function loadUsage() {
  if (!window.piBridge || !window.piBridge.storageUsageAsync) return
  usageLoading.value = true
  try { usage.value = await window.piBridge.storageUsageAsync() } catch (_) { usage.value = null } finally {
    usageLoading.value = false
  }
}
onMounted(loadUsage)
const usageItems = computed(() => {
  const items = (usage.value && usage.value.items) || []
  return items.filter(x => x && x.bytes > 0).sort((a, b) => b.bytes - a.bytes)
})
const usageRoot = computed(() => (usage.value && usage.value.root) || '')
</script>

<template>
  <div class="pane">
    <div class="field-label">界面布局</div>
    <div class="engine-row">
      <button class="layout-opt" :class="{ on: layout === 'classic' }" @click="emit('setLayout', 'classic')">
        <span>经典<small>左侧栏 + 对话气泡</small></span>
      </button>
      <button class="layout-opt" :class="{ on: layout === 'console' }" @click="emit('setLayout', 'console')">
        <span>控制台<small>顶栏分组 + 转录式对话</small></span>
      </button>
    </div>

    <div class="field-label">默认工作目录</div>
    <div class="cwd-row">
      <input :value="defaultCwd" type="text" readonly placeholder="留空 = MyPiDeck（用户主目录下）" />
      <button class="mini-btn" @click="emit('pickDefaultCwd')">选择</button>
      <button v-if="defaultCwd" class="mini-btn" @click="emit('setDefaultCwd', '')">清除</button>
    </div>
    <span v-if="!defaultCwdApproved" class="hint warn">该目录尚未在本机授权（可能来自云同步或旧配置），请点击「选择」重新授权后再发送。</span>
    <span v-else class="hint accent">分组未单独设置时使用：{{ displayCwd('') }}</span>

    <div class="field-label">发送快捷键</div>
    <div class="engine-row">
      <button class="choice" :class="{ on: sendKeyMode === 'enter' }" @click="emit('setSendKeyMode', 'enter')">Enter 发送</button>
      <button class="choice" :class="{ on: sendKeyMode === 'ctrl' }" @click="emit('setSendKeyMode', 'ctrl')">{{ sendKeyLabel('ctrl', isMac) }} 发送</button>
    </div>

    <div class="field-label">通知</div>
    <label class="notify-row">
      <input type="checkbox" :checked="notifyEnabled" @change="emit('setNotify', $event.target.checked)" />
      <span>后台任务完成或等待审批时发送系统通知</span>
    </label>

    <div class="field-label">存储用量</div>
    <div class="usage-row">
      <span class="usage-total">{{ usage && usage.ok ? fmtSize(usage.total) : (usageLoading ? '统计中…' : '未知') }}</span>
      <span v-if="usageRoot" class="usage-root" :title="usageRoot">{{ usageRoot }}</span>
      <span class="spacer"></span>
      <button class="mini-btn" :disabled="usageLoading" @click="loadUsage">刷新</button>
    </div>
    <div v-if="usageItems.length" class="usage-list">
      <div v-for="it in usageItems" :key="it.key" class="usage-item">
        <span>{{ it.key }}</span><span>{{ fmtSize(it.bytes) }}</span>
      </div>
    </div>
    <span v-if="usage && usage.truncated" class="hint">文件数量过多，统计已截断。</span>

    <div class="field-label">数据与清除</div>
    <div class="data-actions">
      <button class="mini-btn" @click="confirm('clearQuick', () => emit('clearQuickSessions'))">
        {{ isConfirming('clearQuick') ? '再点一次确认：清空快速历史' : '清空快速历史' }}
      </button>
      <button class="mini-btn" @click="confirm('clearWb', () => emit('clearWorkbenchSessions'))">
        {{ isConfirming('clearWb') ? '再点一次确认：清空工作台转录' : '清空工作台转录' }}
      </button>
      <button class="mini-btn" @click="confirm('clearImages', () => emit('clearImages'))">
        {{ isConfirming('clearImages') ? '再点一次确认：清空图片缓存' : '清空图片缓存' }}
      </button>
      <button class="mini-btn danger" @click="confirm('clearAll', () => emit('clearAllSessions'))">
        <Icon name="trash" :size="12" />{{ isConfirming('clearAll') ? '再点一次确认：清空所有对话' : '清空所有对话' }}
      </button>
    </div>
    <span class="hint">工作台转录同时删除本机 Pi 会话文件；所有清除均不可撤销。</span>
  </div>
</template>

<style scoped>
.pane { display: flex; flex-direction: column; gap: 9px; }
.field-label { font-size: 11px; color: var(--ink-3); margin-top: 6px; }
.field-label:first-child { margin-top: 0; }
.engine-row { display: flex; gap: 8px; }
.layout-opt {
  flex: 1; text-align: left; padding: 8px 9px; border-radius: var(--r-sm); background: var(--surface);
  transition: background .14s var(--ease), box-shadow .14s var(--ease);
}
.layout-opt span { font-size: 12px; color: var(--ink); }
.layout-opt small { display: block; font-size: 10.5px; color: var(--ink-3); margin-top: 2px; }
.layout-opt:hover { background: var(--surface-2); }
.layout-opt.on { background: var(--accent-soft); box-shadow: inset 0 0 0 1px var(--accent); }
.data-actions { display: flex; flex-wrap: wrap; gap: 6px; }
.notify-row { display: flex; align-items: center; gap: 7px; font-size: 12px; color: var(--ink-2); }
.notify-row input { accent-color: var(--accent); }
.usage-row { display: flex; align-items: baseline; gap: 8px; font-size: 12px; color: var(--ink); }
.usage-total { font-weight: 500; }
.usage-root { font-family: var(--mono); font-size: 10px; color: var(--ink-3); max-width: 260px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.usage-list { display: flex; flex-wrap: wrap; gap: 4px 12px; }
.usage-item { display: inline-flex; gap: 6px; font-size: 10.5px; color: var(--ink-3); }
.spacer { flex: 1; }
</style>

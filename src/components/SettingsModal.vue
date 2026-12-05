<script setup>
// 设置模态框：三类（通用 / 快速 / 工作台），工作台下设环境与模型、分组
import { ref, computed, nextTick } from 'vue'
import Icon from './Icon.vue'
import SettingsGeneralTab from './SettingsGeneralTab.vue'
import SettingsQuickTab from './SettingsQuickTab.vue'
import SettingsGroupsTab from './SettingsGroupsTab.vue'
import SettingsModelTab from './SettingsModelTab.vue'
import SettingsMcpTab from './SettingsMcpTab.vue'
import SettingsSkillsTab from './SettingsSkillsTab.vue'
import SettingsAuditTab from './SettingsAuditTab.vue'
import { useConfirm } from '../composables/useConfirm.js'

defineProps({
  groups: { type: Array, default: () => [] },
  models: { type: Array, default: () => [] },
  skills: { type: Array, default: () => [] },
  defaults: { type: Object, default: () => ({}) },
  envInfo: { type: Object, default: null },
  layout: { type: String, default: 'classic' },
  defaultCwd: { type: String, default: '' },
  sendKeyMode: { type: String, default: 'ctrl' },
  isMac: { type: Boolean, default: false },
  displayCwd: { type: Function, required: true },
  workspaceAuthRev: { type: Number, default: 0 },
  quickState: { type: Object, default: () => ({ providers: [], activeId: '', presets: [] }) },
  quickGroups: { type: Array, default: () => [] },
  notifyEnabled: { type: Boolean, default: true },
})

const emit = defineEmits([
  'close', 'setLayout', 'setDefaultCwd', 'pickDefaultCwd', 'setSendKeyMode',
  'saveGroup', 'deleteGroup', 'refreshModels', 'openPath', 'recheckEnv', 'installPi',
  'clearAllSessions', 'configSaved', 'notify', 'copyCmd', 'openLink', 'workspaceAuthorized',
  'quickUpdated', 'quickGroups', 'deleteQuickGroup', 'clearQuickSessions', 'clearWorkbenchSessions', 'clearImages', 'setNotify',
])

const SETTINGS_TABS = [
  { id: 'general', label: '通用' },
  { id: 'quick', label: '快速' },
  { id: 'workbench', label: '工作台' },
]
const WORKBENCH_TABS = [
  { id: 'diag', label: '环境与模型' },
  { id: 'groups', label: '分组' },
  { id: 'skills', label: '技能' },
  { id: 'mcp', label: 'MCP' },
]

const settingsTab = ref('general')
const workbenchTab = ref('diag')
const editingGroup = ref(null)
const quickEditing = ref(null)
const groupsTabEl = ref(null)
const quickTabEl = ref(null)
const modelTabEl = ref(null)
const mcpTabEl = ref(null)
const { confirm: confirmDiscard, reset: resetDiscard } = useConfirm(4000)

function isAnyDirty() {
  if (editingWorkbench.value || editingQuick.value) return true
  const checks = [quickTabEl, groupsTabEl, modelTabEl, mcpTabEl]
  return checks.some(r => r.value && typeof r.value.isDirty === 'function' && r.value.isDirty())
}
function requestClose() {
  if (isAnyDirty()) {
    if (!confirmDiscard('discard')) { emit('notify', '有未保存修改，再按一次关闭'); return }
    emit('notify', '已放弃未保存修改')
  }
  resetDiscard()
  emit('close')
}
function requestBack() {
  if (isAnyDirty()) {
    if (!confirmDiscard('discard')) { emit('notify', '有未保存修改，再按一次返回'); return }
    resetDiscard()
  }
  backFromEditing()
}

const editingWorkbench = computed(() =>
  settingsTab.value === 'workbench' && workbenchTab.value === 'groups' && !!editingGroup.value)
const editingQuick = computed(() => settingsTab.value === 'quick' && !!quickEditing.value)
const editingAny = computed(() => editingWorkbench.value || editingQuick.value)
const headerTitle = computed(() => {
  if (editingWorkbench.value) return '编辑分组 · ' + ((editingGroup.value && editingGroup.value.name) || '未命名')
  if (editingQuick.value) return '编辑快速分组 · ' + ((quickEditing.value && quickEditing.value.name) || '未命名')
  return '设置'
})

function switchTab(id) {
  if (isAnyDirty()) {
    if (!confirmDiscard('discard')) { emit('notify', '有未保存修改，再点一次切换'); return }
    resetDiscard()
  }
  settingsTab.value = id
  editingGroup.value = null
  quickEditing.value = null
}

function switchWorkbenchTab(id) {
  if (isAnyDirty()) {
    if (!confirmDiscard('discard')) { emit('notify', '有未保存修改，再点一次切换'); return }
    resetDiscard()
  }
  workbenchTab.value = id
}

function backFromEditing() {
  if (editingWorkbench.value && groupsTabEl.value) groupsTabEl.value.clearEditing()
  else if (editingQuick.value && quickTabEl.value) quickTabEl.value.clearEditing()
}

function openTab(id, opts) {
  resetDiscard()
  // 若当前正好停在某个编辑页，先让子组件退回列表，避免标题/标签页与主体不一致
  if (groupsTabEl.value) groupsTabEl.value.clearEditing()
  if (quickTabEl.value) quickTabEl.value.clearEditing()
  editingGroup.value = null
  quickEditing.value = null
  if (id === 'diag') {
    settingsTab.value = 'workbench'
    workbenchTab.value = 'diag'
    return
  }
  if (id === 'groups') {
    settingsTab.value = 'workbench'
    workbenchTab.value = 'groups'
    if (opts && opts.editGroupId) {
      nextTick(() => { groupsTabEl.value && groupsTabEl.value.openGroupById(opts.editGroupId) })
    }
    return
  }
  if (id === 'quick') {
    settingsTab.value = 'quick'
    if (opts && opts.editQuickGroupId) {
      nextTick(() => { quickTabEl.value && quickTabEl.value.openGroupById(opts.editQuickGroupId) })
    }
    return
  }
  if (id === 'general' || id === 'workbench') { settingsTab.value = id; return }
  settingsTab.value = 'general'
}

function handleEsc() {
  if (isAnyDirty()) {
    if (!confirmDiscard('discard')) { emit('notify', '有未保存修改，再按一次 Esc'); return true }
    resetDiscard()
    if (editingWorkbench.value || editingQuick.value) { backFromEditing(); return true }
    emit('close')
    return true
  }
  if (editingWorkbench.value || editingQuick.value) {
    backFromEditing()
    return true
  }
  return false
}

defineExpose({ handleEsc, openTab })
</script>

<template>
  <div class="modal-mask" @click.self="requestClose">
    <div class="modal" :class="{ wide: settingsTab === 'workbench' && workbenchTab === 'groups' && !editingGroup }">
      <div class="modal-head">
        <button
          v-if="editingAny"
          class="back-btn" title="返回设置列表"
          @click="requestBack"
        ><Icon name="back" :size="13" /></button>
        <strong>{{ headerTitle }}</strong>
        <span class="spacer"></span>
        <button class="icon-btn" @click="requestClose" title="关闭"><Icon name="close" :size="13" /></button>
      </div>

      <div v-if="!editingAny" class="tabs">
        <button
          v-for="t in SETTINGS_TABS" :key="t.id" class="tab sub"
          :class="{ active: settingsTab === t.id }" @click="switchTab(t.id)"
        >{{ t.label }}</button>
      </div>

      <div v-if="settingsTab === 'workbench' && !editingWorkbench" class="subtabs">
        <button
          v-for="t in WORKBENCH_TABS" :key="t.id" class="subtab"
          :class="{ active: workbenchTab === t.id }" @click="switchWorkbenchTab(t.id)"
        >{{ t.label }}</button>
      </div>

      <template v-if="settingsTab === 'general'">
        <SettingsGeneralTab
          :layout="layout"
          :default-cwd="defaultCwd"
          :send-key-mode="sendKeyMode"
          :is-mac="isMac"
          :display-cwd="displayCwd"
          :workspace-auth-rev="workspaceAuthRev"
          :notify-enabled="notifyEnabled"
          @set-layout="emit('setLayout', $event)"
          @set-default-cwd="emit('setDefaultCwd', $event)"
          @pick-default-cwd="emit('pickDefaultCwd')"
          @set-send-key-mode="emit('setSendKeyMode', $event)"
          @clear-all-sessions="emit('clearAllSessions')"
          @clear-quick-sessions="emit('clearQuickSessions')"
          @clear-workbench-sessions="emit('clearWorkbenchSessions')"
          @clear-images="emit('clearImages')"
          @set-notify="emit('setNotify', $event)"
        />
        <div class="section-divider"></div>
        <SettingsAuditTab
          @notify="emit('notify', $event)"
          @open-path="emit('openPath', $event)"
        />
      </template>

      <SettingsQuickTab
        v-else-if="settingsTab === 'quick'"
        ref="quickTabEl"
        :quick-state="quickState"
        :quick-groups="quickGroups"
        @updated="emit('quickUpdated', $event)"
        @quick-groups="emit('quickGroups', $event)"
        @delete-quick-group="emit('deleteQuickGroup', $event)"
        @editing-change="quickEditing = $event"
        @notify="emit('notify', $event)"
      />

      <SettingsGroupsTab
        v-else-if="settingsTab === 'workbench' && workbenchTab === 'groups'"
        ref="groupsTabEl"
        :groups="groups"
        :models="models"
        :skills="skills"
        :defaults="defaults"
        :default-cwd="defaultCwd"
        :display-cwd="displayCwd"
        :workspace-auth-rev="workspaceAuthRev"
        @editing-change="editingGroup = $event"
        @save-group="emit('saveGroup', $event)"
        @delete-group="emit('deleteGroup', $event)"
        @refresh-models="emit('refreshModels')"
        @workspace-authorized="emit('workspaceAuthorized')"
      />

      <SettingsSkillsTab
        v-else-if="settingsTab === 'workbench' && workbenchTab === 'skills'"
        :default-cwd="defaultCwd"
        @notify="emit('notify', $event)"
      />

      <SettingsMcpTab
        v-else-if="settingsTab === 'workbench' && workbenchTab === 'mcp'"
        ref="mcpTabEl"
        :default-cwd="defaultCwd"
        @notify="emit('notify', $event)"
      />

      <SettingsModelTab
        v-else
        ref="modelTabEl"
        :env-info="envInfo"
        @config-saved="emit('configSaved')"
        @notify="emit('notify', $event)"
        @copy-cmd="emit('copyCmd', $event)"
        @open-link="emit('openLink', $event)"
        @open-path="emit('openPath', $event)"
        @recheck-env="emit('recheckEnv')"
        @install-pi="emit('installPi')"
      />
    </div>
  </div>
</template>

<style scoped>
.modal-mask {
  position: fixed; inset: 0; z-index: 10; background: rgba(20, 22, 26, .28);
  display: flex; align-items: center; justify-content: center;
}
.modal {
  width: min(520px, 94vw); max-height: 88vh; overflow-y: auto;
  background: var(--paper); border: 1px solid var(--line); border-radius: 10px;
  padding: 0 18px 16px;
}
.modal.wide { width: min(560px, 94vw); }
.modal-head {
  position: sticky; top: 0; z-index: 1; background: var(--paper);
  display: flex; align-items: center; gap: 8px; padding: 12px 0 10px;
  border-bottom: 1px solid var(--line); margin-bottom: 14px;
}
.modal-head strong { font-size: 13px; font-weight: 500; }
.back-btn {
  width: 24px; height: 24px; border-radius: 5px; color: var(--ink-2);
  display: flex; align-items: center; justify-content: center; flex: none;
}
.back-btn:hover { background: var(--surface-2); color: var(--ink); }
.tabs { display: flex; gap: 2px; border-bottom: 1px solid var(--line); margin: 0 -6px 14px; padding: 0 6px; }
.tab.sub { height: 32px; padding: 0 10px; font-size: 12px; }
.tab.sub.active::after { left: 10px; right: 10px; bottom: -1px; }
.subtabs { display: flex; gap: 4px; margin-bottom: 12px; }
.subtab { font-size: 11.5px; color: var(--ink-3); padding: 4px 9px; border-radius: 5px; border: 1px solid var(--line); }
.subtab:hover { color: var(--ink-2); }
.subtab.active { color: var(--accent); border-color: var(--accent); background: var(--accent-soft); }
.section-divider { height: 1px; background: var(--line); margin: 14px 0; }
.spacer { flex: 1; }
</style>

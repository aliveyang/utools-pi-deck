<script setup>
// 快速模式视图：完整保留原有 classic / console 轻量布局，不受工作台三栏改造影响
import { inject, computed } from 'vue'
import Sidebar from '../components/Sidebar.vue'
import TopRail from '../components/TopRail.vue'
import QuickStatus from '../components/QuickStatus.vue'
import TurnList from '../components/TurnList.vue'
import Composer from '../components/Composer.vue'
import QuickImageComposer from '../components/QuickImageComposer.vue'

const { state, actions } = inject('pideck')

const activeQuickGroup = computed(() => state.activeQuickGroup)
const isEmptyImage = computed(() => activeQuickGroup.value && activeQuickGroup.value.kind === 'image')
function setChat(el) { actions.setChatEl(el) }
function setComposer(el) { actions.setComposerEl(el) }
</script>

<template>
  <div class="shell">
    <Sidebar
      v-if="state.layout === 'classic'"
      :groups="state.quickGroups"
      :active-id="state.activeQuickId"
      :sessions="state.sessions"
      :current-session-id="state.currentSession ? state.currentSession.id : ''"
      :confirm-delete-id="state.deleteConfirmId"
      mode="quick"
      :running-group-ids="state.runningGroupIds"
      :running-session-ids="state.runningSessionIds"
      @new-chat="actions.newChat"
      @select-group="actions.selectGroup"
      @load-session="actions.loadSession"
      @request-delete-session="actions.requestDeleteSession"
      @export-current="actions.exportCurrent"
      @open-history="actions.openHistory"
      @open-settings="state.showSettings = true"
      @switch-layout="actions.setLayout('console')"
      @switch-mode="actions.switchMode('workbench')"
    />

    <div class="shell-main">
      <TopRail
        v-if="state.layout === 'console'"
        :groups="state.quickGroups"
        :active-id="state.activeQuickId"
        mode="quick"
        :running-group-ids="state.runningGroupIds"
        @select-group="actions.selectGroup"
        @new-chat="actions.newChat"
        @open-history="actions.openHistory"
        @export-current="actions.exportCurrent"
        @switch-layout="actions.setLayout('classic')"
        @open-settings="state.showSettings = true"
        @switch-mode="actions.switchMode('workbench')"
      />

      <header v-else class="panel-head">
        <span class="panel-title">{{ activeQuickGroup && activeQuickGroup.name }}</span>
        <QuickStatus
          :provider-name="state.quickProviderName"
          :model-name="state.quickModelName"
          :invalid="state.quickInvalid"
          :configured="state.quickConfigured"
          @open="actions.openQuickGroupSettings"
        />
      </header>

      <div class="chat" :ref="setChat">
        <TurnList
          :variant="state.layout"
          :session-id="state.currentSession ? state.currentSession.id : ''"
          :visible="state.visibleMessages"
          :total="state.messages.length"
          :hidden-count="state.hiddenCount"
          :page-size="state.PAGE_SIZE"
          :running="state.running"
          :run-phase="state.runPhase"
          :usage="state.usageLine"
          :error="state.errorMsg"
          :empty-desc="state.emptyCopy.desc"
          :chips="state.emptyCopy.chips"
          :send-key-chip="state.sendKeyChip"
          onboarding-state=""
          :quick-mode="true"
          :can-edit="!(activeQuickGroup && activeQuickGroup.kind === 'image')"
          @earlier="actions.showEarlier"
          @chip="actions.fillChip"
          @copy="actions.copyText"
          @link="actions.openExternal"
          @preview="state.previewImage = $event"
          @regenerate="actions.regenerate()"
          @copy-image="actions.copyGeneratedImage"
          @save-image="actions.saveGeneratedImage"
          @edit="actions.editUserMessage"
          @cancel-subagent="actions.cancelSubagent"
        />
      </div>

      <div v-if="state.quickRunCount" class="quick-run-bar">
        <span>{{ state.quickRunCount }} 个任务运行中</span>
        <button class="mini-btn" @click="actions.cancelAllRuns">全部停止</button>
      </div>

      <Composer
        v-if="!isEmptyImage"
        :ref="setComposer"
        v-model="state.inputText"
        :variant="state.layout"
        :images="state.images"
        :attached-files="state.attachedFiles"
        :skills="[]"
        :templates="[]"
        :files="[]"
        :files-loading="false"
        :active-group="activeQuickGroup"
        :models="state.models"
        :defaults="state.defaults"
        :cwd-label="state.activeCwdLabel"
        :rpc-status="state.rpcStatus"
        :running="state.running"
        :send-key-mode="state.sendKeyMode"
        :is-mac="state.isMac"
        :pending-risk-confirm="false"
        :active-risk-summary="''"
        :quick-mode="true"
        :quick-kind="activeQuickGroup ? activeQuickGroup.kind : 'chat'"
        :quick-provider-name="state.quickProviderName"
        :quick-model-name="state.quickModelName"
        :quick-invalid="state.quickInvalid"
        :quick-configured="state.quickConfigured"
        :target-lang="activeQuickGroup ? (activeQuickGroup.targetLang || '') : '中英互译'"
        :pending-approval="null"
        :can-steer="false"
        :editing-message="state.editingMessage"
        @send="actions.send()"
        @cancel="actions.cancel"
        @read-image-file="actions.readImageFile"
        @remove-image="state.images.splice($event, 1)"
        @add-file="actions.addAttachedFile"
        @remove-file="state.attachedFiles.splice($event, 1)"
        @preview="state.previewImage = $event"
        @toggle-send-key="actions.toggleSendKey"
        @update-group="actions.onQuickUpdateGroup"
        @pick-cwd="actions.pickGroupCwd"
        @open-group-settings="actions.openQuickGroupSettings"
        @open-quick-settings="actions.openQuickGroupSettings"
        @set-target-lang="actions.setQuickLang"
        @cancel-edit="actions.cancelEditing"
        @notify="actions.showToast"
      />

      <QuickImageComposer
        v-if="isEmptyImage"
        v-model="state.inputText"
        :variant="state.layout"
        :size="activeQuickGroup.size || '1024x1024'"
        :n="activeQuickGroup.n || 1"
        :running="state.running"
        :configured="state.quickConfigured && !!state.quickModelName"
        :provider-name="state.quickProviderName"
        :model-name="state.quickModelName"
        :send-key-mode="state.sendKeyMode"
        :is-mac="state.isMac"
        @update:size="actions.updateQuickImageOption('size', $event)"
        @update:n="actions.updateQuickImageOption('n', $event)"
        @send="actions.send()"
        @cancel="actions.cancel"
        @open-settings="actions.openQuickGroupSettings"
      />
    </div>
  </div>
</template>

<style scoped>
.quick-run-bar {
  flex: none; display: flex; align-items: center; justify-content: space-between;
  padding: 4px 18px; border-top: 1px solid var(--line); font-size: 10.5px; color: var(--ink-3);
}
.mini-btn { padding: 2px 8px; border-radius: 5px; border: 1px solid var(--line-2); background: var(--paper); color: var(--ink); font-size: 10.5px; }
</style>

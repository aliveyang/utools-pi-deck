<script>
import Icon from './components/Icon.vue'
import ForkPicker from './components/ForkPicker.vue'
import ConfirmModal from './components/ConfirmModal.vue'
import HistoryDrawer from './components/HistoryDrawer.vue'
import SettingsModal from './components/SettingsModal.vue'
import QuickWorkspace from './views/QuickWorkspace.vue'
import WorkbenchView from './views/WorkbenchView.vue'
import { usePideckApp } from './composables/usePideckApp.js'

export default {
  components: { Icon, ForkPicker, ConfirmModal, HistoryDrawer, SettingsModal, QuickWorkspace, WorkbenchView },
  setup() { return usePideckApp() },
}
</script>

<template>
  <div class="app" :class="'layout-' + layout">
    <QuickWorkspace v-if="mode === 'quick'" />
    <WorkbenchView v-else />

    <HistoryDrawer
      v-if="showHistory"
      :sessions="historySessions"
      :current-session-id="currentSession ? currentSession.id : ''"
      :confirm-delete-id="deleteConfirmId"
      :mode="mode"
      :running-session-ids="runningSessionIds"
      @close="showHistory = false"
      @select="loadSession"
      @request-remove="requestDeleteSession"
      @switch-mode="switchHistoryMode"
      @rename="renameSession"
    />

    <SettingsModal
      v-if="showSettings"
      ref="settingsModalEl"
      :workbench-defaults="workbenchDefaults"
      :models="models"
      :skills="skills"
      :defaults="defaults"
      :env-info="envInfo"
      :layout="layout"
      :default-cwd="defaultCwd"
      :send-key-mode="sendKeyMode"
      :is-mac="isMac"
      :display-cwd="displayCwd"
      :workspace-auth-rev="workspaceAuthRev"
      :quick-state="quickState"
      :quick-groups="quickGroups"
      :notify-enabled="notifyEnabled"
      @close="showSettings = false"
      @set-layout="setLayout"
      @set-default-cwd="setDefaultCwd"
      @pick-default-cwd="pickDefaultCwd"
      @set-send-key-mode="setSendKeyMode"
      @workbench-defaults-saved="onWorkbenchDefaultsSaved"
      @workspace-authorized="bumpWorkspaceAuth"
      @refresh-models="refreshModels"
      @open-path="openPath"
      @recheck-env="recheckEnv"
      @install-pi="requestInstallPi"
      @clear-all-sessions="clearAllConversations"
      @clear-quick-sessions="clearQuickHistory"
      @clear-workbench-sessions="clearWorkbenchHistory"
      @clear-images="clearImagesOnly"
      @config-saved="onConfigSaved"
      @quick-updated="onQuickStateUpdated"
      @quick-groups="onQuickGroupsSaved"
      @delete-quick-group="onDeleteQuickGroup"
      @set-notify="setNotifyEnabled"
      @notify="showToast"
      @copy-cmd="copyText"
      @open-link="openExternal"
    />

    <div v-if="previewImage" class="lightbox" @click.self="previewImage = ''">
      <button class="lightbox-close" @click="previewImage = ''" title="关闭（Esc）"><Icon name="close" :size="16" /></button>
      <img :src="previewImage" alt="图片预览" @click.stop />
    </div>

    <ForkPicker
      v-if="showForkPicker"
      :messages="forkMessages"
      :loading="forkLoading"
      :forking="forking"
      @close="showForkPicker = false"
      @pick="doFork"
    />

    <ConfirmModal
      :open="!!sessionConfirm"
      :title="sessionConfirm ? sessionConfirm.title : ''"
      :message="sessionConfirm ? sessionConfirm.message : ''"
      :detail="sessionConfirm ? sessionConfirm.detail : []"
      :confirm-text="sessionConfirm && sessionConfirm.confirmText ? sessionConfirm.confirmText : '确认启用'"
      danger
      @confirm="confirmSessionOverride"
      @cancel="sessionConfirm = null"
    />

    <div v-if="toast" class="toast">{{ toast }}</div>
  </div>
</template>

<style src="./main.css"></style>

<script setup>
// 工作台技能目录管理：列出来源与可用技能，支持添加/移除自定义技能目录
import { ref, onMounted, computed } from 'vue'
import Icon from './Icon.vue'
import { useConfirm } from '../composables/useConfirm.js'

const props = defineProps({
  defaultCwd: { type: String, default: '' },
})
const emit = defineEmits(['notify'])

const loading = ref(false)
const error = ref('')
const approved = ref([])
const roots = ref([])
const skills = ref([])
const { isConfirming, confirm } = useConfirm()

const cwd = computed(() => props.defaultCwd || '')

async function load() {
  if (!window.piBridge || !window.piBridge.skillStateAsync) {
    error.value = '当前环境不支持技能目录管理'
    return
  }
  loading.value = true
  error.value = ''
  try {
    const r = await window.piBridge.skillStateAsync(cwd.value)
    if (!r || !r.ok) {
      error.value = (r && r.error) || '读取技能失败'
      approved.value = (r && r.approved) || []
      roots.value = (r && r.roots) || []
      skills.value = (r && r.skills) || []
      return
    }
    approved.value = r.approved || []
    roots.value = r.roots || []
    skills.value = r.skills || []
  } catch (e) {
    error.value = String((e && e.message) || e)
  } finally {
    loading.value = false
  }
}

function addDir() {
  if (!window.piBridge || !window.piBridge.pickSkillDir) return emit('notify', '当前环境不支持选择目录')
  const r = window.piBridge.pickSkillDir()
  if (!r || r.canceled) return
  if (!r.ok) return emit('notify', r.error || '添加技能目录失败')
  emit('notify', '已添加技能目录')
  load()
}
function removeDir(dir) {
  confirm(dir, () => {
    const r = window.piBridge.removeSkillDir(dir)
    if (!r || !r.ok) return emit('notify', (r && r.error) || '移除失败')
    emit('notify', '已移除技能目录（不会删除磁盘文件）')
    load()
  })
}
function shortPath(p) {
  const s = String(p || '')
  return s.length > 52 ? '…' + s.slice(-49) : s
}

onMounted(load)
</script>

<template>
  <div class="skills-pane">
    <div class="sk-head">
      <span class="sk-title">技能目录</span>
      <span class="sk-sub">自定义目录只在本机登记；移除不会删除磁盘文件</span>
      <span class="spacer"></span>
      <button class="mini-btn" :disabled="loading" @click="load">{{ loading ? '读取中…' : '刷新' }}</button>
      <button class="mini-btn accent-btn" @click="addDir">+ 添加目录</button>
    </div>

    <div v-if="error" class="sk-error">{{ error }}</div>

    <div class="sk-block">
      <div class="sk-label">内置来源</div>
      <div v-for="r in roots" :key="r" class="sk-path">{{ shortPath(r) }}</div>
      <div v-if="!roots.length" class="sk-empty">无</div>
    </div>

    <div class="sk-block">
      <div class="sk-label">自定义目录</div>
      <div v-for="d in approved" :key="d" class="sk-row">
        <span class="sk-path" :title="d">{{ shortPath(d) }}</span>
        <button class="mini-btn" :class="{ danger: isConfirming(d) }" @click="removeDir(d)">
          {{ isConfirming(d) ? '再点一次确认' : '移除' }}
        </button>
      </div>
      <div v-if="!approved.length" class="sk-empty">还没有自定义技能目录</div>
    </div>

    <div class="sk-block">
      <div class="sk-label">可用技能（{{ skills.length }}）</div>
      <div v-for="s in skills" :key="s.dir || s.name" class="sk-skill">
        <span class="sk-name">{{ s.name }}</span>
        <span class="sk-desc">{{ s.description }}</span>
        <span class="sk-path" :title="s.dir">{{ shortPath(s.dir) }}</span>
      </div>
      <div v-if="!skills.length && !loading" class="sk-empty">未发现技能（目录需包含 SKILL.md）</div>
    </div>
    <div class="sk-hint">启用方式：在工作台分组里勾选技能，或在会话工具条按会话开关。</div>
  </div>
</template>

<style scoped>
.skills-pane { display: flex; flex-direction: column; gap: 10px; padding-bottom: 6px; }
.sk-head { display: flex; align-items: baseline; gap: 8px; }
.sk-title { font-size: 12.5px; font-weight: 500; color: var(--ink); }
.sk-sub { font-size: 10.5px; color: var(--ink-3); }
.spacer { flex: 1; }
.sk-block { display: flex; flex-direction: column; gap: 5px; }
.sk-label { font-size: 11px; color: var(--ink-3); }
.sk-row { display: flex; align-items: center; gap: 8px; border: 1px solid var(--line); border-radius: 6px; padding: 5px 8px; }
.sk-path { flex: 1; min-width: 0; font-family: var(--mono); font-size: 10px; color: var(--ink-3); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sk-skill { display: flex; align-items: baseline; gap: 8px; padding: 4px 8px; border-radius: 6px; background: var(--surface); }
.sk-name { font-size: 11.5px; color: var(--ink); font-family: var(--mono); flex: none; }
.sk-desc { font-size: 10.5px; color: var(--ink-2); flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sk-skill .sk-path { flex: none; max-width: 45%; }
.sk-empty { font-size: 11px; color: var(--ink-3); padding: 2px 4px; }
.sk-error { font-size: 11px; color: var(--danger); background: var(--danger-soft); border-radius: 6px; padding: 6px 9px; }
.sk-hint { font-size: 10.5px; color: var(--ink-3); }
.mini-btn.danger { color: var(--danger); border-color: var(--danger); }
.accent-btn { background: var(--accent); color: var(--on-accent); border-color: var(--accent); }
.accent-btn:hover { background: var(--accent-strong); }
</style>

<script setup>
// 长会话轮次导航条：右侧 10px 刻度假定，绿=含变更，红=报错；顶部虚线=未加载更早轮次
defineProps({
  turns: { type: Array, default: () => [] },
  earlierCount: { type: Number, default: 0 },
  activeIndex: { type: Number, default: -1 },
})
const emit = defineEmits(['jump', 'earlier'])
</script>

<template>
  <div v-if="turns.length >= 6" class="minimap" aria-label="轮次导航">
    <button v-if="earlierCount" class="mm-node earlier" title="加载更早消息" @click="emit('earlier')">
      <span class="mm-tip">更早 {{ earlierCount }} 条消息（点击加载）</span>
    </button>
    <button
      v-for="(t, i) in turns" :key="t.id || i"
      class="mm-node" :class="{ 'has-diff': t.hasDiff, error: t.error, active: i === activeIndex }"
      @click="emit('jump', i)"
    >
      <span class="mm-tip">#{{ i + 1 }} {{ t.title || '用户消息' }}</span>
    </button>
  </div>
</template>

<style scoped>
.minimap { width: 10px; flex: none; display: flex; flex-direction: column; align-items: center; padding: 16px 2px; gap: 8px; user-select: none; overflow: hidden; }
.mm-node {
  width: 6px; height: 14px; border-radius: 3px; background: var(--line-2);
  cursor: pointer; position: relative; transition: background .15s, transform .15s, height .15s;
}
.mm-node:hover { background: var(--ink-2); transform: scaleX(1.3); }
.mm-node.has-diff { background: var(--ok); }
.mm-node.error { background: var(--danger); }
.mm-node.active { background: var(--accent); height: 20px; }
.mm-node.earlier { height: 8px; background: transparent; border: 1px dashed var(--ink-3); }
.mm-tip {
  display: none; position: absolute; right: 14px; top: 50%; transform: translateY(-50%);
  white-space: nowrap; max-width: 220px; overflow: hidden; text-overflow: ellipsis;
  background: var(--ink); color: var(--paper); font-size: 10.5px; padding: 3px 7px; border-radius: 5px;
  pointer-events: none; z-index: 10;
}
.mm-node:hover .mm-tip { display: block; }
</style>

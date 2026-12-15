<script setup lang="ts">
/**
 * 大纲侧边栏（需求 4.8.3）
 * 只看当前活动 .codingdoc 的 h1~h6；层级折叠；点击跳转；代码标签显示空状态。
 */
import { computed } from 'vue'
import { flattenOutline } from '@shared/doc/outline'
import { pathKey, useWorkspace } from '@renderer/stores/workspace'

const ws = useWorkspace()

const docPath = computed(() => ws.activeDoc.value?.state.path ?? '')
const collapsed = computed(() => {
  const set = new Set<number>()
  for (const [key, value] of Object.entries(ws.state.outlineCollapsed)) {
    if (value) set.add(Number(key))
  }
  return set
})

const items = computed(() => flattenOutline(ws.outline.value, collapsed.value))
const activeStart = computed(() => (docPath.value ? ws.state.activeHeading[pathKey(docPath.value)] : undefined))
</script>

<template>
  <section class="sidebar-panel">
    <header class="sidebar-head">
      <span class="sidebar-title">大纲</span>
    </header>

    <div class="sidebar-body">
      <div v-if="!ws.activeTab.value" class="sidebar-empty">未打开文档。</div>
      <div v-else-if="!docPath" class="sidebar-empty">
        当前标签是代码文件，大纲只跟随 .codingdoc 文档。
      </div>
      <div v-else-if="items.length === 0" class="sidebar-empty">
        这份文档里还没有 h1~h6 标题。
      </div>

      <button
        v-for="entry in items"
        :key="entry.item.start"
        class="outline-row"
        :class="{ active: entry.item.start === activeStart }"
        :style="{ paddingLeft: `${8 + entry.depth * 12}px` }"
        :data-outline-start="entry.item.start"
        :title="entry.item.text"
        @click="ws.jumpTo(entry.item)"
      >
        <span
          class="twisty"
          @click.stop="entry.hasChildren && ws.toggleOutlineCollapse(entry.item.start)"
        >
          {{ entry.hasChildren ? (entry.collapsed ? '▸' : '▾') : '' }}
        </span>
        <span class="outline-label">{{ entry.item.text || '（空标题）' }}</span>
      </button>
    </div>
  </section>
</template>

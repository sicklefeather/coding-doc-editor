<script setup lang="ts">
/** 活动栏（需求 4.8.1）：资源管理器 / 大纲，点当前项再点一次 = 折叠侧边栏 */
import { useWorkspace } from '@renderer/stores/workspace'

const ws = useWorkspace()

const views = [
  { id: 'explorer', label: '资源管理器' },
  { id: 'outline', label: '大纲' }
] as const

function isActive(view: string): boolean {
  return ws.state.sidebar.view === view && !ws.state.sidebar.collapsed
}

function onClick(view: 'explorer' | 'outline') {
  ws.setSidebarView(view)
}
</script>

<template>
  <aside class="activity-bar">
    <button
      v-for="view in views"
      :key="view.id"
      class="activity-btn"
      :class="{ active: isActive(view.id) }"
      :title="view.label"
      :data-activity="view.id"
      @click="onClick(view.id)"
    >
      <svg v-if="view.id === 'explorer'" viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
        <path
          d="M3.5 6.5A1.5 1.5 0 0 1 5 5h4l1.6 2H19a1.5 1.5 0 0 1 1.5 1.5v9A1.5 1.5 0 0 1 19 19H5a1.5 1.5 0 0 1-1.5-1.5z"
          fill="none"
          stroke="currentColor"
          stroke-width="1.6"
          stroke-linejoin="round"
        />
      </svg>
      <svg v-else viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
        <path
          d="M5 6.5h3M5 12h9M5 17.5h6M17 5.5v13"
          fill="none"
          stroke="currentColor"
          stroke-width="1.7"
          stroke-linecap="round"
        />
      </svg>
    </button>
  </aside>
</template>

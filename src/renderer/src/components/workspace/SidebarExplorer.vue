<script setup lang="ts">
/**
 * 资源管理器侧边栏（需求 4.8.2）
 * 树由主进程扫描返回；这里只渲染 + 处理点击。设置已移到左下角齿轮打开的独立窗口（DECISIONS #112）。
 */
import { computed } from 'vue'
import { useWorkspace } from '@renderer/stores/workspace'
import ExplorerTreeNode from './ExplorerTreeNode.vue'
import ExplorerContextMenu from './ExplorerContextMenu.vue'

const ws = useWorkspace()

const tree = computed(() => ws.state.tree)
const hasTabs = computed(() => Object.keys(ws.state.docs).length > 0 || Object.keys(ws.state.code).length > 0)
/** 只打开文件夹、没打开任何文档时也要渲染目录树（需求 4.8.2） */
const hasRoots = computed(() => hasTabs.value || ws.state.openedFolders.length > 0)
</script>

<template>
  <section class="sidebar-panel">
    <header class="sidebar-head">
      <span class="sidebar-title">资源管理器</span>
      <button class="icon-btn" title="刷新" data-action="refresh-tree" @click="ws.refreshTree()">
        <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true">
          <path
            d="M19 12a7 7 0 1 1-2.1-5M19 4v5h-5"
            fill="none"
            stroke="currentColor"
            stroke-width="1.8"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
        </svg>
      </button>
    </header>

    <div class="sidebar-body">
      <div v-if="!hasRoots" class="sidebar-empty">还没有打开文档或文件夹。打开 / 新建文档，或用顶部「打开文件夹」添加目录。</div>
      <div v-else-if="ws.state.treeLoading && tree.length === 0" class="sidebar-empty">读取目录…</div>
      <div v-else-if="ws.state.treeError" class="sidebar-empty error">{{ ws.state.treeError }}</div>
      <div v-else-if="tree.length === 0" class="sidebar-empty">目录里没有可显示的文件（.codingdoc 或白名单文件），可在左下角「设置」里添加类型。</div>

      <template v-else>
        <ExplorerTreeNode v-for="root in tree" :key="root.path" :node="root" :depth="0" />
        <div v-if="ws.state.treeTruncated" class="sidebar-hint">
          目录文件太多，已截断显示；可在左下角「设置」里收紧白名单或排除目录。
        </div>
      </template>
    </div>

    <ExplorerContextMenu v-if="ws.state.treeMenu" v-bind="ws.state.treeMenu" />
  </section>
</template>

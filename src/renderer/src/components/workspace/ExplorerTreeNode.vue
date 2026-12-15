<script setup lang="ts">
/** 资源管理器树节点（递归）：目录可展开，.codingdoc 走打开流程，其他白名单文件只读打开 */
import { computed } from 'vue'
import type { ExplorerTreeNode } from '@shared/workspace/types'
import { samePath } from '@shared/workspace/paths'
import { useWorkspace } from '@renderer/stores/workspace'

const props = defineProps<{ node: ExplorerTreeNode; depth: number }>()
const ws = useWorkspace()

const isDir = computed(() => props.node.type === 'dir')
const expanded = computed(() => isDir.value && ws.isDirExpanded(props.node.path))
const isDoc = computed(() => /\.codingdoc$/i.test(props.node.name))
/** 只有用户通过「打开文件夹」加入的目录才显示关闭按钮 */
const closable = computed(
  () => isDir.value && ws.state.openedFolders.some((folder) => samePath(folder.path, props.node.path))
)

const fileKind = computed(() => {
  if (isDir.value) return 'dir'
  const name = props.node.name.toLowerCase()
  if (name.endsWith('.codingdoc')) return 'doc'
  if (name.endsWith('.js')) return 'js'
  if (name.endsWith('.cs')) return 'cs'
  if (name.endsWith('.json')) return 'json'
  return 'file'
})

function onClick() {
  if (isDir.value) {
    ws.toggleDir(props.node.path)
    return
  }
  void ws.openPath(props.node.path, isDoc.value ? 'doc' : 'code')
}

function closeFolder() {
  void ws.closeFolder(props.node.path)
}
</script>

<template>
  <div class="tree-node">
    <div
      class="tree-row"
      :class="{ 'is-project-root': node.isProjectRoot }"
      :style="{ paddingLeft: `${8 + depth * 12}px` }"
      :title="node.isProjectRoot ? `项目根：${node.path}` : node.path"
      :data-tree-path="node.path"
      @click="onClick"
    >
      <span class="twisty">{{ isDir ? (expanded ? '▾' : '▸') : '' }}</span>
      <span class="file-mark" :class="fileKind" />
      <span class="label">{{ node.name }}</span>
      <span v-if="node.isProjectRoot" class="root-badge">项目根</span>
      <button
        v-if="closable"
        class="tree-close"
        title="关闭文件夹"
        data-action="close-folder"
        :data-close-path="node.path"
        @click.stop="closeFolder"
      >
        ×
      </button>
    </div>

    <div v-if="isDir && expanded" class="tree-children">
      <ExplorerTreeNode
        v-for="child in node.children"
        :key="child.path"
        :node="child"
        :depth="depth + 1"
      />
    </div>
  </div>
</template>

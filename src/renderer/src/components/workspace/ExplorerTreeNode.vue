<script setup lang="ts">
/** 资源管理器树节点（递归）：目录可展开，.codingdoc 走打开流程，其他白名单文件只读打开；
 * 支持 F2 / 右键重命名、右键「移动到…」、拖拽到目录移动（DECISIONS #123）。 */
import { computed, nextTick, ref, watch } from 'vue'
import type { ExplorerTreeNode } from '@shared/workspace/types'
import { isSubPathOrEqual, samePath } from '@shared/workspace/paths'
import { useWorkspace } from '@renderer/stores/workspace'

const props = defineProps<{ node: ExplorerTreeNode; depth: number }>()
const ws = useWorkspace()

const isDir = computed(() => props.node.type === 'dir')
const expanded = computed(() => isDir.value && ws.isDirExpanded(props.node.path))
const isDoc = computed(() => /\.codingdoc$/i.test(props.node.name))
/** 顶层节点：由打开文件夹 / 项目根推导，不允许移动 */
const isRoot = computed(() => ws.state.tree.some((item) => samePath(item.path, props.node.path)))
/** 只有用户通过「打开文件夹」加入的目录才显示关闭按钮 */
const closable = computed(
  () => isDir.value && ws.state.openedFolders.some((folder) => samePath(folder.path, props.node.path))
)
const editing = computed(() => ws.state.treeEditing === props.node.path)
const renameInput = ref<HTMLInputElement | null>(null)

watch(editing, async (value) => {
  if (!value) return
  await nextTick()
  renameInput.value?.focus()
  renameInput.value?.select()
})

const fileKind = computed(() => {
  if (isDir.value) return 'dir'
  const name = props.node.name.toLowerCase()
  if (name.endsWith('.codingdoc')) return 'doc'
  if (name.endsWith('.js')) return 'js'
  if (name.endsWith('.ts')) return 'ts'
  if (name.endsWith('.cs')) return 'cs'
  if (name.endsWith('.json')) return 'json'
  return 'file'
})

function onClick() {
  if (editing.value) return
  if (isDir.value) {
    ws.toggleDir(props.node.path)
    return
  }
  void ws.openPath(props.node.path, isDoc.value ? 'doc' : 'code')
}

function closeFolder() {
  void ws.closeFolder(props.node.path)
}

function onContextMenu(event: MouseEvent) {
  event.preventDefault()
  event.stopPropagation()
  ws.openTreeMenu({
    x: event.clientX,
    y: event.clientY,
    path: props.node.path,
    name: props.node.name,
    isRoot: isRoot.value
  })
}

function onF2() {
  ws.beginTreeRename(props.node.path, props.node.name)
}

function onDragStart(event: DragEvent) {
  if (isRoot.value || editing.value) {
    event.preventDefault()
    return
  }
  // 拖放不自动转移焦点：主动聚焦树行，让拖完后的 Ctrl+Z 撤销文件操作而非文档编辑（DECISIONS #126）
  ;(event.currentTarget as HTMLElement | null)?.focus()
  ws.beginTreeDrag(props.node.path)
  if (event.dataTransfer) {
    event.dataTransfer.setData('text/plain', props.node.path)
    event.dataTransfer.effectAllowed = 'move'
  }
}

function canDrop(source: string | null): boolean {
  if (!source || !isDir.value || samePath(source, props.node.path)) return false
  // 不允许把目录拖进自身或其子目录
  return !isSubPathOrEqual(props.node.path, source)
}

function dragSource(event: DragEvent): string | null {
  return ws.state.treeDrag ?? event.dataTransfer?.getData('text/plain') ?? null
}

function onDragOver(event: DragEvent) {
  if (!canDrop(dragSource(event))) return
  event.preventDefault()
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
  ws.setTreeDropTarget(props.node.path)
}

function onDragLeave() {
  if (ws.state.treeDropTarget === props.node.path) ws.setTreeDropTarget(null)
}

async function onDrop(event: DragEvent) {
  // 拖放不转移焦点：聚焦树行，让拖完后的 Ctrl+Z 撤销文件操作（DECISIONS #126）
  ;(event.currentTarget as HTMLElement | null)?.focus()
  const source = dragSource(event)
  if (!canDrop(source)) {
    ws.endTreeDrag()
    return
  }
  await ws.moveTreePath(source!, props.node.path)
}
</script>

<template>
  <div class="tree-node">
    <div
      class="tree-row"
      :class="{ 'is-project-root': node.isProjectRoot, 'tree-drop-target': ws.state.treeDropTarget === node.path }"
      :style="{ paddingLeft: `${8 + depth * 12}px` }"
      :title="node.isProjectRoot ? `项目根：${node.path}` : node.path"
      :data-tree-path="node.path"
      :draggable="!isRoot && !editing"
      tabindex="0"
      @click="onClick"
      @contextmenu="onContextMenu"
      @keydown.f2.prevent="onF2"
      @dragstart="onDragStart"
      @dragover="onDragOver"
      @dragleave="onDragLeave"
      @drop.prevent="onDrop"
    >
      <span class="twisty">{{ isDir ? (expanded ? '▾' : '▸') : '' }}</span>
      <span class="file-mark" :class="fileKind" />
      <template v-if="editing">
        <input
          ref="renameInput"
          v-model="ws.state.treeEditValue"
          class="tree-rename-input"
          data-action="tree-rename-input"
          @click.stop
          @keydown.enter.prevent="ws.commitTreeRename()"
          @keydown.esc.prevent="ws.cancelTreeRename()"
          @blur="ws.commitTreeRename()"
        />
      </template>
      <template v-else>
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
      </template>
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

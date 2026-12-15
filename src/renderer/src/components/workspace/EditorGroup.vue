<script setup lang="ts">
/**
 * 一个编辑器组（需求 4.8.4）：标签栏 + 内容区 + 拖拽落点。
 * - 标签条内拖拽 = 同组排序；拖到别的组标签上 = 移动 / 合并；
 * - 拖到组内容区的四向边缘 = 拆成新组（上限 2 组）。
 */
import { computed } from 'vue'
import type { LayoutGroup, TabRef } from '@shared/workspace/types'
import { tabId, type SplitSide } from '@shared/workspace/layout'
import { pathKey, useWorkspace } from '@renderer/stores/workspace'
import { baseName } from '@renderer/stores/doc'
import DocumentView from '../DocumentView.vue'
import SourceEditor from '../SourceEditor.vue'
import CodeFileView from '../CodeFileView.vue'

const props = defineProps<{ group: LayoutGroup; index: number }>()
const ws = useWorkspace()

const tabs = computed(() =>
  props.group.tabs.map((tab, index) => {
    const id = tabId(tab)
    const doc = tab.kind === 'doc' ? ws.state.docs[pathKey(tab.path)] : null
    const code = tab.kind === 'code' ? ws.state.code[pathKey(tab.path)] : null
    return {
      tab,
      index,
      id,
      name: doc?.state.name ?? code?.name ?? baseName(tab.path),
      dirty: doc?.dirty.value ?? false,
      error: doc?.state.status === 'error' || code?.status === 'error',
      active: id === props.group.activeTabId
    }
  })
)

const activeTab = computed<TabRef | null>(
  () => props.group.tabs.find((tab) => tabId(tab) === props.group.activeTabId) ?? null
)

const activeDocSession = computed(() => {
  const tab = activeTab.value
  if (!tab || tab.kind !== 'doc') return null
  return ws.state.docs[pathKey(tab.path)] ?? null
})

const activeCode = computed(() => {
  const tab = activeTab.value
  if (!tab || tab.kind !== 'code') return null
  return ws.state.code[pathKey(tab.path)] ?? null
})

const drop = computed(() =>
  ws.state.dropTarget && ws.state.dropTarget.groupId === props.group.id ? ws.state.dropTarget : null
)

function onDragStart(event: DragEvent, tab: TabRef, index: number) {
  ws.beginDrag(tabId(tab), props.group.id, index)
  event.dataTransfer?.setData('text/plain', tabId(tab))
  if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move'
}

function onDragOverTab(event: DragEvent, index: number) {
  event.preventDefault()
  const target = event.currentTarget as HTMLElement
  const rect = target.getBoundingClientRect()
  const after = event.clientX > rect.left + rect.width / 2
  ws.setDropTarget({ kind: 'index', groupId: props.group.id, index: index + (after ? 1 : 0) })
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
}

function onDragOverStrip(event: DragEvent) {
  event.preventDefault()
  ws.setDropTarget({ kind: 'index', groupId: props.group.id, index: tabs.value.length })
}

function hoverSide(side: SplitSide) {
  ws.setDropTarget({ kind: 'split', groupId: props.group.id, side })
}

function hoverCenter() {
  ws.setDropTarget({ kind: 'index', groupId: props.group.id, index: tabs.value.length })
}

function onDrop(event: DragEvent) {
  event.preventDefault()
  ws.performDrop()
}

function activate(tab: TabRef) {
  void ws.activateTabById(tabId(tab))
}

function close(event: Event, tab: TabRef) {
  event.stopPropagation()
  void ws.closeTab(tabId(tab))
}
</script>

<template>
  <div
    class="editor-group"
    :class="{ 'is-active': group.id === ws.state.layout.activeGroupId }"
    :data-group-id="group.id"
  >
    <div
      class="tab-bar"
      @dragover.prevent="onDragOverStrip"
      @drop.prevent="onDrop"
    >
      <div
        v-for="item in tabs"
        :key="item.id"
        class="tab"
        :class="{
          active: item.active,
          dirty: item.dirty,
          error: item.error,
          'insert-before': drop?.kind === 'index' && drop.index === item.index,
          'insert-after':
            drop?.kind === 'index' && drop.index === tabs.length && item.index === tabs.length - 1
        }"
        :data-tab-id="item.id"
        draggable="true"
        :title="item.tab.path"
        @click="activate(item.tab)"
        @dragstart="onDragStart($event, item.tab, item.index)"
        @dragover.prevent.stop="onDragOverTab($event, item.index)"
        @drop.prevent.stop="onDrop"
        @dragend="ws.endDrag()"
      >
        <span class="tab-name">{{ item.name }}</span>
        <span v-if="item.dirty" class="tab-dirty" title="未保存" />
        <button class="tab-close" title="关闭" @click.stop="close($event, item.tab)">×</button>
      </div>

      <div
        class="tab-bar-tail"
        :class="{ 'insert-before': drop?.kind === 'index' && drop.index === tabs.length }"
      />
    </div>

    <div class="editor-body" @mousedown="activeTab && activate(activeTab)">
      <DocumentView
        v-if="activeDocSession && activeDocSession.state.mode !== 'source'"
        :key="activeDocSession.state.path"
        :session="activeDocSession"
      />
      <SourceEditor v-else-if="activeDocSession" :session="activeDocSession" />
      <CodeFileView v-else-if="activeCode" :file="activeCode" />
      <div v-else class="editor-empty">
        <p>没有打开的标签。</p>
        <p class="docs-note">从左侧资源管理器点开一个文件，或用「文件 ▸ 打开文档…」。</p>
      </div>

      <div v-if="ws.state.drag" class="drop-overlay">
        <div
          class="drop-zone edge-left"
          :class="{ hot: drop?.kind === 'split' && drop.side === 'left' }"
          data-drop-side="left"
          @dragover.prevent.stop="hoverSide('left')"
          @drop.prevent.stop="onDrop"
        />
        <div
          class="drop-zone edge-right"
          :class="{ hot: drop?.kind === 'split' && drop.side === 'right' }"
          data-drop-side="right"
          @dragover.prevent.stop="hoverSide('right')"
          @drop.prevent.stop="onDrop"
        />
        <div
          class="drop-zone edge-top"
          :class="{ hot: drop?.kind === 'split' && drop.side === 'top' }"
          data-drop-side="top"
          @dragover.prevent.stop="hoverSide('top')"
          @drop.prevent.stop="onDrop"
        />
        <div
          class="drop-zone edge-bottom"
          :class="{ hot: drop?.kind === 'split' && drop.side === 'bottom' }"
          data-drop-side="bottom"
          @dragover.prevent.stop="hoverSide('bottom')"
          @drop.prevent.stop="onDrop"
        />
        <div
          class="drop-zone center"
          :class="{ hot: drop?.kind === 'index' }"
          data-drop-side="center"
          @dragover.prevent.stop="hoverCenter"
          @drop.prevent.stop="onDrop"
        />
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
/** 资源管理器右键菜单：Windows 风格一列文字项（重命名 / 移动到…，DECISIONS #123） */
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { clampMenuPos } from '@renderer/dom/menuPosition'
import { useWorkspace } from '@renderer/stores/workspace'

const props = defineProps<{
  x: number
  y: number
  path: string
  name: string
  isRoot: boolean
}>()
const ws = useWorkspace()

const menuEl = ref<HTMLElement | null>(null)
const pos = ref({ left: props.x, top: props.y, ready: false })

function rename(): void {
  ws.beginTreeRename(props.path, props.name)
}

async function moveTo(): Promise<void> {
  ws.closeTreeMenu()
  const targetDir = await window.codingdoc.pickMoveTarget(props.path)
  if (!targetDir) return
  await ws.moveTreePath(props.path, targetDir)
}

async function undo(): Promise<void> {
  ws.closeTreeMenu()
  await ws.undoFileOp()
}

function onOutside(event: MouseEvent): void {
  if (!(event.target as HTMLElement).closest('.resource-menu')) ws.closeTreeMenu()
}

function onKey(event: KeyboardEvent): void {
  if (event.key === 'Escape') ws.closeTreeMenu()
}

async function place(): Promise<void> {
  await nextTick()
  const el = menuEl.value
  if (!el) return
  const next = clampMenuPos(
    props.x, props.y, el.offsetWidth, el.offsetHeight, window.innerWidth, window.innerHeight
  )
  pos.value = { ...next, ready: true }
}

onMounted(() => {
  void place()
  document.addEventListener('mousedown', onOutside)
  document.addEventListener('keydown', onKey)
})

onBeforeUnmount(() => {
  document.removeEventListener('mousedown', onOutside)
  document.removeEventListener('keydown', onKey)
})
</script>

<template>
  <div
    ref="menuEl"
    class="resource-menu"
    :style="{ left: `${pos.left}px`, top: `${pos.top}px`, visibility: pos.ready ? 'visible' : 'hidden' }"
    data-explorer-menu="1"
  >
    <button type="button" data-action="explorer-rename" @click="rename">重命名</button>
    <button
      type="button"
      data-action="explorer-move"
      :disabled="isRoot"
      :title="isRoot ? '顶层文件夹不能移动' : ''"
      @click="moveTo"
    >移动到…</button>
    <div class="resource-menu-sep" />
    <button
      type="button"
      data-action="explorer-undo"
      :disabled="ws.state.fileOpHistory.length === 0"
      @click="undo"
    >撤销重命名 / 移动</button>
  </div>
</template>

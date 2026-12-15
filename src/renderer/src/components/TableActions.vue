<script setup lang="ts">
/**
 * 富文本表格的信息条 + 右键菜单 + 全屏（DECISIONS #92 / #94 / #95 / #99）
 * 编辑模式包裹 <table>，信息条显示标签、行列数与全屏按钮，行列操作统一走右键菜单；
 * 阅读模式也有全屏按钮（只读全屏看大表），但无右键菜单。
 */
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import type { DocElement } from '@shared/types'
import { useDocSession } from '@renderer/stores/docContext'
import TableContextMenu from './TableContextMenu.vue'

const props = defineProps<{ node: DocElement }>()
const session = useDocSession()
const editable = computed(() => session.editing.value)

const rows = computed(() => {
  for (const node of session.parsed.value.nodes) {
    if (node.type === 'element' && node.tag === 'table' && node.start === props.node.start) {
      return node.children.filter((c) => c.type === 'element' && (c as DocElement).tag === 'tr') as DocElement[]
    }
  }
  return []
})
const colCount = computed(() =>
  rows.value.length ? rows.value[0].children.filter((c) => c.type === 'element').length : 0
)

const menu = ref<{ x: number; y: number; cellStart: number; rowIndex: number; colIndex: number } | null>(null)

/** 全屏看大表：纯展示，不写文档；Esc 或再次点击退出（DECISIONS #99） */
const fullscreen = ref(false)
function onKey(event: KeyboardEvent): void {
  // 右键菜单开着时，Esc 先交给菜单关闭，不连带退出全屏（DECISIONS #101）
  if (event.key === 'Escape' && fullscreen.value && !menu.value) {
    fullscreen.value = false
    event.stopPropagation()
  }
}
watch(fullscreen, (on) => {
  if (on) document.addEventListener('keydown', onKey)
  else document.removeEventListener('keydown', onKey)
})
onBeforeUnmount(() => document.removeEventListener('keydown', onKey))

/** 右键单元格：从 DOM 反查 cellStart 与行列索引（td/th 带 data-node-start/data-tag） */
function onContextMenu(event: MouseEvent): void {
  if (!editable.value) return
  const cell = (event.target as HTMLElement).closest('td[data-tag], th[data-tag]') as HTMLElement | null
  if (!cell) return
  const cellStart = Number(cell.dataset.nodeStart)
  if (Number.isNaN(cellStart)) return
  const tr = cell.closest('tr')
  const table = cell.closest('table')
  if (!tr || !table) return
  const rowIndex = Array.from(table.querySelectorAll('tr')).indexOf(tr)
  const colIndex = Array.from(tr.children).filter((c) => c.tagName === 'TD' || c.tagName === 'TH').indexOf(cell)
  event.preventDefault()
  menu.value = { x: event.clientX, y: event.clientY, cellStart, rowIndex, colIndex }
}
</script>

<template>
  <div class="rich-table-wrap" :class="{ 'table-fullscreen': fullscreen }" @contextmenu="onContextMenu">
    <div class="rich-table-tools">
      <span class="tag">table</span>
      <span class="row-count">{{ rows.length }} 行 · {{ colCount }} 列</span>
      <span class="spacer" />
      <button
        class="table-fullscreen-btn"
        data-action="table-fullscreen"
        :title="fullscreen ? '退出全屏 (Esc)' : '全屏查看'"
        @click="fullscreen = !fullscreen"
      >{{ fullscreen ? '退出全屏' : '全屏' }}</button>
    </div>
    <slot />
    <TableContextMenu
      v-if="menu"
      :x="menu.x" :y="menu.y" :cell-start="menu.cellStart"
      :row-index="menu.rowIndex" :col-index="menu.colIndex"
      @close="menu = null"
    />
  </div>
</template>

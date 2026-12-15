<script setup lang="ts">
/**
 * 富文本表格的信息条 + 右键菜单（DECISIONS #92 / #94 / #95）
 * 编辑模式包裹 <table>，信息条只显示标签与行列数，行列操作统一走右键菜单；
 * 阅读模式只渲染 slot。
 */
import { computed, ref } from 'vue'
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
  <div class="rich-table-wrap" @contextmenu="onContextMenu">
    <div v-if="editable" class="rich-table-tools">
      <span class="tag">table</span>
      <span class="row-count">{{ rows.length }} 行 · {{ colCount }} 列</span>
      <span class="table-tools-hint">右键单元格可插入 / 移动 / 删除行列</span>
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

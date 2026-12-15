<script setup lang="ts">
/**
 * 普通表格右键菜单（DECISIONS #94）
 * 11 项：上/下插入行、左/右插入列、上/下移行、左/右移列、删行、删列、删表格。
 * 所有操作经 session.tableAction(cellStart, action) 落到 AST 区间改写。
 */
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { clampMenuPos } from '@renderer/dom/menuPosition'
import type { TableAction } from '@renderer/stores/doc'
import { useDocSession } from '@renderer/stores/docContext'

const props = defineProps<{ x: number; y: number; cellStart: number; rowIndex: number; colIndex: number }>()
const emit = defineEmits<{ (event: 'close'): void }>()
const session = useDocSession()

const menuEl = ref<HTMLElement | null>(null)
const pos = ref({ left: props.x, top: props.y, ready: false })

/** 挂载后按实际尺寸定位（尺寸 measurement 只有真实浏览器可测） */
async function place(): Promise<void> {
  await nextTick()
  const el = menuEl.value
  if (!el) return
  const { left, top } = clampMenuPos(
    props.x, props.y, el.offsetWidth, el.offsetHeight, window.innerWidth, window.innerHeight
  )
  pos.value = { left, top, ready: true }
}

interface MenuItem { label: string; action: TableAction; disabled?: boolean; danger?: boolean;sep?: boolean }
const items: MenuItem[] = [
  { label: '上方插入行', action: 'insertRowAbove' },
  { label: '下方插入行', action: 'insertRowBelow' },
  { label: '左侧插入列', action: 'insertColLeft' },
  { label: '右侧插入列', action: 'insertColRight' },
  { label: '上移该行', action: 'moveRowUp', disabled: props.rowIndex <= 0, sep: true },
  { label: '下移该行', action: 'moveRowDown' },
  { label: '左移该列', action: 'moveColLeft', disabled: props.colIndex <= 0 },
  { label: '右移该列', action: 'moveColRight' },
  { label: '删除该行', action: 'removeRow', danger: true, sep: true },
  { label: '删除该列', action: 'removeCol', danger: true },
  { label: '删除该表格', action: 'removeTable', danger: true }
]

function run(action: TableAction): void {
  session.tableAction(props.cellStart, action)
  emit('close')
}

function onOutside(event: MouseEvent): void {
  if (!(event.target as HTMLElement).closest('.table-context-menu')) emit('close')
}
function onKey(event: KeyboardEvent): void {
  if (event.key === 'Escape') emit('close')
}

onMounted(() => {
  void place()
  document.addEventListener('mousedown', onOutside, true)
  document.addEventListener('contextmenu', onOutside, true)
  document.addEventListener('keydown', onKey)
})
onBeforeUnmount(() => {
  document.removeEventListener('mousedown', onOutside, true)
  document.removeEventListener('contextmenu', onOutside, true)
  document.removeEventListener('keydown', onKey)
})
</script>

<template>
  <div
    ref="menuEl"
    class="table-context-menu"
    :style="{ left: `${pos.left}px`, top: `${pos.top}px`, visibility: pos.ready ? 'visible' : 'hidden' }"
    :data-cell-start="cellStart"
    :data-row-index="rowIndex"
    :data-col-index="colIndex"
  >
    <template v-for="(item, index) in items" :key="index">
      <div v-if="item.sep" class="table-context-sep" />
      <button
        type="button"
        :data-action="item.action"
        :disabled="item.disabled"
        :class="{ danger: item.danger }"
        @click="run(item.action)"
      >{{ item.label }}</button>
    </template>
  </div>
</template>

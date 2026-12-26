<script setup lang="ts">
/** `<datatable>` 行 / 单元格右键菜单（DECISIONS #142） */
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { clampMenuPos } from '@renderer/dom/menuPosition'

export type DataTableAction =
  | 'insertRowAbove' | 'insertRowBelow' | 'moveRowUp' | 'moveRowDown'
  | 'removeRow' | 'removeTable' | 'setNull' | 'clearNull'

const props = defineProps<{
  x: number
  y: number
  rowIndex: number
  colIndex: number
  rowCount: number
  isNull: boolean
}>()
const emit = defineEmits<{
  (event: 'action', action: DataTableAction): void
  (event: 'close'): void
}>()

const menuEl = ref<HTMLElement | null>(null)
const pos = ref({ left: props.x, top: props.y, ready: false })

async function place(): Promise<void> {
  await nextTick()
  const el = menuEl.value
  if (!el) return
  const { left, top } = clampMenuPos(
    props.x, props.y, el.offsetWidth, el.offsetHeight, window.innerWidth, window.innerHeight
  )
  pos.value = { left, top, ready: true }
}

interface MenuItem { label: string; action: DataTableAction; disabled?: boolean; danger?: boolean; sep?: boolean }
const items: MenuItem[] = [
  { label: '上方插入行', action: 'insertRowAbove' },
  { label: '下方插入行', action: 'insertRowBelow' },
  { label: '上移该行', action: 'moveRowUp', disabled: props.rowIndex <= 0, sep: true },
  { label: '下移该行', action: 'moveRowDown', disabled: props.rowIndex >= props.rowCount - 1 },
  { label: '删除该行', action: 'removeRow', danger: true },
  { label: '删除该表格', action: 'removeTable', danger: true, sep: true },
  { label: props.isNull ? '取消 null（变为空串）' : '设为 null', action: props.isNull ? 'clearNull' : 'setNull' }
]

function run(action: DataTableAction): void {
  emit('action', action)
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
    class="table-context-menu datatable-context-menu"
    :style="{ left: `${pos.left}px`, top: `${pos.top}px`, visibility: pos.ready ? 'visible' : 'hidden' }"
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

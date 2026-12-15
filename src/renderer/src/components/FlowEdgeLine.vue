<script setup lang="ts">
/** Vue Flow 自定义连线：标签取 shownode=true 的字段，线上带 + / 删除入口（需求 8.2.4） */
import { computed } from 'vue'
import { BaseEdge, EdgeLabelRenderer, getBezierPath, Position } from '@vue-flow/core'

const props = defineProps<{
  id: string
  sourceX: number
  sourceY: number
  targetX: number
  targetY: number
  sourcePosition?: Position
  targetPosition?: Position
  label?: string
  data?: { add?: () => void; remove?: (id: string) => void }
}>()

const path = computed(
  () =>
    getBezierPath({
      sourceX: props.sourceX,
      sourceY: props.sourceY,
      sourcePosition: props.sourcePosition ?? Position.Right,
      targetX: props.targetX,
      targetY: props.targetY,
      targetPosition: props.targetPosition ?? Position.Left
    })[0]
)
const labelX = computed(() => (props.sourceX + props.targetX) / 2)
const labelY = computed(() => (props.sourceY + props.targetY) / 2)
</script>

<template>
  <BaseEdge :id="props.id" :path="path" />
  <EdgeLabelRenderer>
    <div
      class="flow-edge-label nodrag nopan"
      :style="{ transform: `translate(-50%, -50%) translate(${labelX}px,${labelY}px)` }"
      :data-edge-id="props.id"
    >
      <span>{{ props.label || '连线' }}</span>
      <button type="button" data-action="edge-add" title="新增连线" @click="props.data?.add?.()">+</button>
      <button type="button" data-action="edge-delete" title="删除连线" @click="props.data?.remove?.(props.id)">×</button>
    </div>
  </EdgeLabelRenderer>
</template>

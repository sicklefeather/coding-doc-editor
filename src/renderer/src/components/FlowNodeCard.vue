<script setup lang="ts">
/** Vue Flow 自定义节点：shownode=true 的字段做标签，节点上带 + / 删除入口（需求 8.2.4） */
import { Handle, Position } from '@vue-flow/core'

const props = defineProps<{
  id: string
  data: { text: string; fields: string[]; add?: () => void; remove?: (id: string) => void }
}>()
</script>

<template>
  <div class="flow-node-card" :data-node-id="props.id">
    <Handle type="target" :position="Position.Left" />
    <div class="flow-node-label">{{ props.data.text || props.id }}</div>
    <div class="flow-node-actions nodrag nopan">
      <button type="button" data-action="node-add" title="新增节点" @click="props.data.add?.()">+</button>
      <button type="button" data-action="node-delete" title="删除节点" @click="props.data.remove?.(props.id)">×</button>
    </div>
    <Handle type="source" :position="Position.Right" />
  </div>
</template>

<script setup lang="ts">
/** 源代码模式：像编辑 txt 一样直接编辑 .codingdoc；支持大纲跳转到指定行 */
import { computed } from 'vue'
import { useWorkspace } from '@renderer/stores/workspace'
import type { DocSession } from '@renderer/stores/doc'
import MonacoEditor from './MonacoEditor.vue'

const props = defineProps<{ session: DocSession }>()
const ws = useWorkspace()

const value = computed(() => props.session.state.source)

const revealLine = computed(() => {
  const jump = ws.state.jump
  if (!jump || jump.docPath !== props.session.state.path) return null
  return jump.line
})

const revealToken = computed(() => {
  const jump = ws.state.jump
  if (!jump || jump.docPath !== props.session.state.path) return null
  return jump.token
})

function onChange(next: string) {
  props.session.setSource(next)
}
</script>

<template>
  <div class="source-area">
    <MonacoEditor
      :model-value="value"
      language="xml"
      height="100%"
      word-wrap
      :reveal-line="revealLine"
      :reveal-token="revealToken"
      @update:model-value="onChange"
    />
  </div>
</template>

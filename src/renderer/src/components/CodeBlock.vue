<script setup lang="ts">
/** 普通代码块（需求 5.4）：只按原文展示 + 语法高亮，不参与同步 */
import { ref, watch } from 'vue'
import { escapeHtml, highlightCode } from '@renderer/monaco'

const props = defineProps<{ code: string; lang: string }>()

const html = ref(escapeHtml(props.code))

watch(
  () => [props.code, props.lang] as const,
  async ([code, lang]) => {
    html.value = escapeHtml(code)
    html.value = await highlightCode(code, lang)
  },
  { immediate: true }
)
</script>

<template>
  <pre class="code-block"><code v-html="html" /></pre>
</template>

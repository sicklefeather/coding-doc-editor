<script setup lang="ts">
/** 白名单代码 / 数据文件：Monaco 只读查看（需求 4.8.2，改动仍走 .codingdoc 的关联标签） */
import { computed } from 'vue'
import { extensionOf } from '@shared/workspace/paths'
import type { CodeFileState } from '@renderer/stores/workspace'
import MonacoEditor from './MonacoEditor.vue'

const props = defineProps<{ file: CodeFileState }>()

const language = computed(() => {
  const ext = extensionOf(props.file.path).replace('.', '')
  if (ext === 'cs') return 'csharp'
  if (ext === 'js') return 'javascript'
  if (ext === 'json') return 'json'
  return 'plaintext'
})
</script>

<template>
  <div class="code-view">
    <header class="code-view-head">
      <span class="code-view-name">{{ file.name }}</span>
      <span class="badge ro">只读</span>
      <span class="spacer" />
      <span class="docs-note">{{ file.path }}</span>
    </header>

    <div v-if="file.status === 'error'" class="sidebar-empty error">{{ file.error }}</div>
    <div v-else-if="file.status === 'loading'" class="sidebar-empty">读取中…</div>
    <div v-else class="code-view-body">
      <MonacoEditor :model-value="file.content" :language="language" read-only height="100%" word-wrap />
    </div>
  </div>
</template>

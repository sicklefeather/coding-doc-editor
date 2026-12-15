<script setup lang="ts">
/**
 * linkclass / linkstruct / linkenum 的代码块（需求 5.6~5.8 / 7.3 / 4.6.4）
 *
 * - 已就绪：显示符号定义区间的源码；编辑模式下 rw 可改，保存时只替换该符号区间；
 * - 未就绪（C# 符号表扫描中）：显示声明里的全限定名 +「解析中」，只读、不参与写回；
 * - 已就绪未命中：显示「符号找不到」错误（需求 7.5）。
 */
import { computed } from 'vue'
import type { DocElement } from '@shared/types'
import { useDocSession } from '@renderer/stores/docContext'
import MonacoEditor from './MonacoEditor.vue'

const props = defineProps<{ node: DocElement }>()
const session = useDocSession()
const { state } = session

const linkKey = computed(() => String(props.node.start))
const request = computed(() => session.requestMap.value[linkKey.value])
const readwrite = computed(() =>
  String(props.node.attrs.find((attr) => attr.name === 'readwrite')?.value ?? '').trim() === 'rw'
    ? 'rw'
    : 'r'
)

const result = computed(() => state.links[linkKey.value])
const scanPending = computed(() => result.value?.ok === true && result.value.kind === 'pending')
const error = computed(() => (result.value && !result.value.ok ? result.value : null))
const codeResult = computed(() => {
  const value = result.value
  return value && value.ok && value.kind === 'code' ? value : null
})

const edit = computed(() => state.codeEdits[linkKey.value])
const content = computed(() => edit.value?.content ?? codeResult.value?.code ?? '')
const canEdit = computed(
  () => session.editing.value && readwrite.value === 'rw' && Boolean(codeResult.value)
)

const declaredName = computed(
  () => request.value?.name?.trim() || getAttrName() || '（未填写 name）'
)

function getAttrName(): string {
  return String(props.node.attrs.find((attr) => attr.name === 'name')?.value ?? '').trim()
}

const tag = computed(() => props.node.tag)
const symbolLabel = computed(() => {
  const kind = codeResult.value?.symbolKind
  if (!kind) return ''
  return kind === 'struct' ? '结构体' : kind === 'enum' ? '枚举' : '类'
})

const fileName = computed(() => {
  const path = codeResult.value?.resolvedPath
  if (!path) return ''
  const parts = path.split(/[\\/]/)
  return parts[parts.length - 1]
})

const height = computed(() => {
  const lines = content.value.split('\n').length
  return `${Math.min(520, Math.max(120, lines * 18 + 26))}px`
})

function onUpdate(value: string): void {
  session.setCodeContent(linkKey.value, value)
}
</script>

<template>
  <div class="link-block code-link" :class="{ error: Boolean(error), pending: scanPending }">
    <div class="link-block-head">
      <span class="tag">{{ tag }}</span>
      <span class="target">{{ codeResult?.resolvedName ?? declaredName }}</span>
      <span v-if="symbolLabel" class="docs-note">{{ symbolLabel }}</span>
      <span class="spacer" />
      <span v-if="scanPending" class="badge pending">解析中</span>
      <span v-else class="badge" :class="readwrite === 'rw' ? 'rw' : 'ro'">
        {{ readwrite === 'rw' ? '读写' : '只读' }}
      </span>
      <span v-if="edit" class="pending-mark" title="有未保存的修改" />
      <span v-if="fileName" class="docs-note">{{ fileName }}</span>
    </div>

    <div class="link-block-body">
      <!-- 未就绪：全限定名占位 + 解析中，只读、不写回（需求 4.6.4） -->
      <div v-if="scanPending" class="code-pending">
        <code class="code-pending-name">{{ declaredName }}</code>
        <span class="code-pending-note">C# 符号表后台扫描中，暂不可编辑；扫描完成后自动刷新。</span>
      </div>

      <template v-else-if="error">
        <div class="error-title">{{ error.message }}</div>
        <div v-if="error.detail" class="error-detail">{{ error.detail }}</div>
      </template>

      <div v-else-if="!result" class="field-hint">读取中…</div>

      <MonacoEditor
        v-else
        :model-value="content"
        :language="codeResult?.lang ?? request?.lang ?? 'plaintext'"
        :read-only="!canEdit"
        :height="height"
        @update:model-value="onUpdate"
      />
    </div>
  </div>
</template>

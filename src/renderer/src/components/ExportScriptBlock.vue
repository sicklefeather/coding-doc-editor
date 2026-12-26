<script setup lang="ts">
/**
 * exportscript 的内联脚本编辑器（需求 4.5.3 / 6.7.5）
 * 纯 Monaco JS 代码：高亮 / 自动缩进 / 括号匹配由 Monaco 提供；额外提供
 * input.<表名> / 字段名 / 少量工具函数补全，以及语法错误标红与跳行。
 */
import { computed, ref, watch } from 'vue'
import type { DocElement } from '@shared/types'
import { getAttr } from '@shared/doc/parser'
import { parseDsl } from '@shared/doc/dsl'
import { checkScriptSemantics, collectScriptTables } from '@shared/export/scriptCheck'
import { findDataDefElement, parseTable } from '@shared/doc/table'
import { useDocSession } from '@renderer/stores/docContext'
import MonacoEditor from './MonacoEditor.vue'

const props = defineProps<{ node: DocElement }>()
const session = useDocSession()

const name = computed(() => getAttr(props.node, 'name') ?? 'exportscript')
const path = computed(() => getAttr(props.node, 'path') ?? '')
const inputNames = computed(() =>
  (getAttr(props.node, 'input') ?? '').split(',').map((item) => item.trim()).filter(Boolean)
)
const readOnly = computed(() => !session.editing.value)
const raw = ref(props.node.raw ?? '')
const revealLine = ref<number | null>(null)
const revealToken = ref(0)

watch(() => props.node.raw, (value) => {
  if (value !== raw.value) raw.value = value ?? ''
})

/** 用 Function 构造仅做语法检查，不执行脚本 */
const syntaxError = computed(() => {
  try {
    // eslint-disable-next-line no-new-func
    new Function('input', raw.value)
    return null
  } catch (error) {
    const message = (error as Error).message
    const match = /<anonymous>:(\d+)/.exec(message)
    return { message, line: match ? Number(match[1]) : 1 }
  }
})

const semanticDiagnostics = computed(() =>
  checkScriptSemantics(raw.value, inputNames.value, collectScriptTables(session.parsed.value, inputNames.value))
)

const markers = computed(() => {
  const items: Array<{ line: number; message: string; severity: 'error' | 'warning' }> = []
  if (syntaxError.value) {
    items.push({ line: syntaxError.value.line, message: syntaxError.value.message, severity: 'error' })
  }
  for (const item of semanticDiagnostics.value) {
    items.push({ line: item.line, message: item.message, severity: 'error' })
  }
  return items
})

const completions = computed(() => {
  const out: Array<{ label: string; insertText: string; detail: string }> = [
    { label: 'transform', insertText: 'function transform(input) {\n  \n}', detail: '导出入口函数' },
    { label: 'BigInt', insertText: 'BigInt(', detail: '精确整数工具' }
  ]
  for (const tableName of inputNames.value) {
    out.push({ label: `input.${tableName}`, insertText: `input.${tableName}`, detail: '导出输入表' })
    const data = session.parsed.value.nodes.find(
      (node) => node.type === 'element' && node.tag === 'datatable' && getAttr(node, 'name') === tableName
    )
    if (!data || data.type !== 'element' || data.raw === undefined) continue
    const table = parseTable(data.raw, tableName, getAttr(data, 'class') ?? '')
    const classNode = findDataDefElement(session.parsed.value, getAttr(data, 'class') ?? '')
    const fields = classNode
      ? parseDsl(classNode.raw ?? '', getAttr(data, 'lang') === 'js' ? 'js' : 'c#', '').fields
      : []
    for (const header of table.headers) {
      const type = fields.find((field) => field.name === header)?.type ?? ''
      out.push({ label: header, insertText: header, detail: `${tableName} 字段 ${type}` })
    }
  }
  return out
})

const height = computed(() => `${Math.min(520, Math.max(220, raw.value.split('\n').length * 21 + 56))}px`)

function onInput(value: string): void {
  if (readOnly.value) return
  raw.value = value
  session.setElementRaw(props.node.start, value)
}

function onAttr(name: string, event: Event): void {
  if (!session.editing.value) return
  const value = (event.target as HTMLInputElement).value.trim()
  void session.updateElementAttrs(props.node.start, { [name]: value || null })
}

function jumpTo(line: number): void {
  revealLine.value = line
  revealToken.value += 1
}
</script>

<template>
  <div class="script-block" :class="{ readonly: readOnly, error: markers.length > 0 }" :data-reveal-line="revealLine ?? undefined">
    <div class="script-head">
      <span class="tag">exportscript</span>
      <strong>{{ name }}</strong>
      <span class="spacer" />
      <label v-if="session.editing.value">input
        <input class="script-attr" :value="inputNames.join(',')" @change="onAttr('input', $event)" />
      </label>
      <label v-if="session.editing.value">path
        <input class="script-attr" :value="path" @change="onAttr('path', $event)" />
      </label>
      <span v-else class="docs-note">{{ path }}</span>
    </div>
    <MonacoEditor
      :model-value="raw"
      language="javascript"
      :height="height"
      :read-only="readOnly"
      :completions="completions"
      :markers="markers"
      :reveal-line="revealLine"
      :reveal-token="revealToken"
      @update:model-value="onInput"
    />
    <div v-if="markers.length" class="script-error">
      <button v-for="(item, index) in markers" :key="index" @click="jumpTo(item.line)">
        第 {{ item.line }} 行：{{ item.message }}
      </button>
    </div>
  </div>
</template>

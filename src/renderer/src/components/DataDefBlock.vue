<script setup lang="ts">
/**
 * datadef 的 DSL 编辑器（需求 4.5.3 / 6.2 / 6.4 / 6.8）
 * 纯 Monaco 代码文本：高亮 / 补全 / 实时校验与跳行；不做属性面板 / 可视化表单。
 * 编辑内容先写 AST，再由会话序列化回 .codingdoc 的目标节点区间。
 */
import { computed, ref, watch } from 'vue'
import type { DocElement } from '@shared/types'
import { getAttr } from '@shared/doc/parser'
import {
  dslLang,
  langSwitchIssues,
  OPTION_NAMES,
  parseDsl,
  typesForLang
} from '@shared/doc/dsl'
import { parseTable } from '@shared/doc/table'
import { useDocSession } from '@renderer/stores/docContext'
import MonacoEditor from './MonacoEditor.vue'

const props = defineProps<{ node: DocElement }>()
const session = useDocSession()

const name = computed(() => getAttr(props.node, 'name') ?? '未命名结构')
const lang = computed(() => dslLang(getAttr(props.node, 'lang')))
const locked = computed(() => getAttr(props.node, 'locked') === '1')
const unlocked = ref(false)
const readOnly = computed(() => !session.editing.value || (locked.value && !unlocked.value))
const raw = ref(props.node.raw ?? '')
const revealLine = ref<number | null>(null)
const revealToken = ref(0)

watch(() => props.node.raw, (value) => {
  if (value !== raw.value) raw.value = value ?? ''
})

const parsed = computed(() => parseDsl(raw.value, lang.value, name.value))
const markers = computed(() =>
  parsed.value.diagnostics.map((item) => ({
    line: item.line,
    message: item.message,
    severity: item.severity
  }))
)

const dataSources = computed(() => {
  const out: string[] = []
  for (const node of session.parsed.value.nodes) {
    if (node.type !== 'element' || node.tag !== 'datatable') continue
    const dataName = getAttr(node, 'name')
    if (!dataName || node.raw === undefined) continue
    const table = parseTable(node.raw, dataName, getAttr(node, 'class') ?? '')
    for (const header of table.headers) out.push(`data:${dataName}.${header}`)
  }
  return out
})

const completions = computed(() => [
  ...typesForLang(lang.value).map((type) => ({
    label: type,
    insertText: type,
    detail: '类型（按 lang 裁剪）'
  })),
  ...OPTION_NAMES.map((option) => ({
    label: option,
    insertText: `${option}="", `,
    detail: '字段选项'
  })),
  ...parsed.value.fields.map((field) => ({
    label: field.name,
    insertText: field.name,
    detail: `已声明字段：${field.type}`
  })),
  ...dataSources.value.map((source) => ({ label: source, insertText: source, detail: '文档数据表列' }))
])

const height = computed(() => `${Math.min(520, Math.max(200, raw.value.split('\n').length * 21 + 56))}px`)

const switchIssues = computed(() => langSwitchIssues(parsed.value.fields, lang.value))

function onInput(value: string): void {
  if (readOnly.value) return
  raw.value = value
  session.setElementRaw(props.node.start, value)
}

function jumpTo(line: number): void {
  revealLine.value = line
  revealToken.value += 1
}

async function onLang(event: Event): Promise<void> {
  if (!session.editing.value) return
  const next = dslLang((event.target as HTMLSelectElement).value)
  await session.updateElementAttrs(props.node.start, { lang: next })
}

/** 按建议把字段类型转换为目标 lang 支持的写法，只改 DSL 正文 */
function convertLang(): void {
  if (readOnly.value) return
  const lines = raw.value.split('\n')
  for (const issue of switchIssues.value) {
    const index = issue.line - 1
    if (!lines[index]) continue
    lines[index] = lines[index].replace(issue.from, issue.to)
  }
  onInput(lines.join('\n'))
}
</script>

<template>
  <div class="dsl-block" :class="{ readonly: readOnly, error: parsed.diagnostics.some((item) => item.severity === 'error') }">
    <div class="dsl-head">
      <span class="tag">datadef</span>
      <strong>{{ name }}</strong>
      <span class="spacer" />
      <label v-if="session.editing.value" class="dsl-lang">
        lang
        <select :value="lang" @change="onLang">
          <option value="c#">c#</option>
          <option value="js">js</option>
          <option value="ts">ts</option>
        </select>
      </label>
      <span v-else class="docs-note">{{ lang }}</span>
      <button v-if="locked && session.editing.value" class="unlock-btn" @click="unlocked = !unlocked">
        {{ unlocked ? '重新锁定' : '临时解锁' }}
      </button>
      <span v-if="locked" class="badge ro">已锁定</span>
    </div>

    <div v-if="switchIssues.length" class="dsl-convert">
      <div v-for="issue in switchIssues" :key="issue.field">
        {{ issue.field }}：{{ issue.from }} 在 {{ lang }} 中不支持，可转换为 {{ issue.to }}
        <button @click="jumpTo(issue.line)">跳到该行</button>
      </div>
      <button class="convert-btn" :disabled="readOnly" @click="convertLang">一键转换</button>
    </div>

    <MonacoEditor
      :model-value="raw"
      language="codingdoc-dsl"
      :height="height"
      :read-only="readOnly"
      :completions="completions"
      :markers="markers"
      :reveal-line="revealLine"
      :reveal-token="revealToken"
      @update:model-value="onInput"
    />

    <div v-if="parsed.diagnostics.length" class="dsl-errors">
      <button
        v-for="(item, index) in parsed.diagnostics"
        :key="index"
        :class="item.severity"
        @click="jumpTo(item.line)"
      >
        第 {{ item.line }} 行：{{ item.message }}
      </button>
    </div>
  </div>
</template>

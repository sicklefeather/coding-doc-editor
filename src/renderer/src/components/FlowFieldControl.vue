<script setup lang="ts">
/**
 * 流程图 inspector 的字段控件：复用 6.3 的控件与 combo 候选（数据列 / 代码来源 / options）。
 * 不修改 DataTableBlock，只复用共享解析与同一组 IPC。
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { DslField } from '@shared/doc/dsl'
import { allCandidates, parseInlineOptions, parseSources } from '@shared/doc/candidates'
import { tableColumnValues } from '@shared/doc/table'
import type { CodeLang } from '@shared/types'
import { useDocSession } from '@renderer/stores/docContext'

const props = defineProps<{
  field: DslField
  value: unknown
  lang: CodeLang
}>()
const emit = defineEmits<{ (event: 'update:value', value: unknown): void }>()
const session = useDocSession()

const text = computed(() => {
  const value = props.value
  if (Array.isArray(value)) return value.join(',')
  if (value === undefined || value === null) return ''
  return String(value)
})
const control = computed(() => props.field.options['control'] ?? ({
  bool: 'checkbox',
  int: 'number', long: 'number', float: 'number', double: 'number', decimal: 'number', number: 'number',
  image: 'image', video: 'image', audio: 'image', file: 'image'
} as Record<string, string>)[props.field.baseType] ?? (props.field.baseType.startsWith('enum:') ? 'select' : 'text'))

const candidates = ref<string[]>([])
const messages = ref<string[]>([])
const loaded = ref(false)
let stopIndexReady: (() => void) | undefined

async function loadCandidates(): Promise<void> {
  const groups: Array<{ values: string[]; failed?: boolean; message?: string }> = []
  const inline = parseInlineOptions(props.field.options['options'])
  if (inline.length) groups.push({ values: inline })
  if (props.field.baseType.startsWith('enum:') && !props.field.options['source']) {
    groups.push({ values: [], message: '枚举候选需代码索引' })
  }
  const sources = parseSources(props.field.options['source'])
  const codeRequests: Array<{ name: string; lang: CodeLang; path?: string }> = []
  if (props.field.baseType.startsWith('enum:') && !props.field.options['source']) {
    codeRequests.push({ name: props.field.baseType.slice(5), lang: props.lang })
  }
  for (const source of sources) {
    if (source.kind === 'invalid') {
      groups.push({ values: [], failed: true, message: source.message })
      continue
    }
    if (source.kind === 'data') {
      const [, table, column] = /^data:(.+)\.(.+)$/.exec(source.value) ?? []
      if (table && column) {
        groups.push({ values: tableColumnValues(session.parsed.value, table, column) })
      }
      continue
    }
    codeRequests.push({
      name: source.value,
      lang: props.field.options['sourcepath'] ? 'js' : props.lang,
      path: props.field.options['sourcepath']
    })
  }
  if (codeRequests.length) {
    try {
      const results = await window.codingdoc.loadCandidates({
        projectRoot: session.state.rootPath,
        sources: codeRequests
      })
      for (const result of results) {
        groups.push({
          values: result.values,
          failed: !result.ok,
          message: result.ok ? undefined : `来源 ${result.name}：${result.message ?? '失效'}`
        })
      }
    } catch (error) {
      groups.push({ values: [], failed: true, message: (error as Error).message })
    }
  }
  candidates.value = allCandidates(groups.map((group) => ({ label: '', values: group.values })))
  messages.value = groups.filter((group) => group.failed || group.message).map((group) => group.message ?? '来源失效')
  loaded.value = true
}

function update(value: unknown): void {
  emit('update:value', value)
}

function onInput(event: Event): void {
  const value = (event.target as HTMLInputElement | HTMLTextAreaElement).value
  if (props.field.array) update(value.split(',').map((item) => item.trim()).filter(Boolean))
  else update(value)
}

async function pickResource(): Promise<void> {
  const result = await window.codingdoc.pickResource({
    projectRoot: session.state.rootPath ?? '',
    base: props.field.options['base'] ?? '',
    keepExt: (props.field.options['keepExt'] ?? 'true') !== 'false'
  })
  if (result.warning) session.state.toast = result.warning
  if (result.ok && result.value) update(result.value)
}

onMounted(() => {
  void loadCandidates()
  stopIndexReady = window.codingdoc.onIndexReady?.(() => void loadCandidates())
})
watch(() => session.parsed.value, () => void loadCandidates())
watch(() => props.field.options['source'], () => void loadCandidates())
onBeforeUnmount(() => stopIndexReady?.())
</script>

<template>
  <div class="flow-field" :data-field="props.field.name">
    <label class="flow-field-label">
      {{ props.field.name }}
      <small v-if="props.field.comment">{{ props.field.comment }}</small>
    </label>
    <input
      v-if="control === 'checkbox'"
      type="checkbox"
      :checked="props.value === true || props.value === 'true'"
      @change="update(($event.target as HTMLInputElement).checked)"
    />
    <input
      v-else-if="control === 'number'"
      type="number"
      :value="text"
      @change="onInput"
    />
    <textarea
      v-else-if="props.field.array || control === 'textarea'"
      rows="2"
      :value="text"
      @change="onInput"
    />
    <template v-else-if="control === 'image'">
      <input type="text" :value="text" @change="onInput" />
      <button type="button" class="flow-pick" @click="pickResource">选择</button>
    </template>
    <select
      v-else-if="(control === 'select' || control === 'combo') && props.field.options['allowCustom'] === 'false'"
      :value="text"
      @change="onInput"
    >
      <option value=""></option>
      <option v-for="value in candidates" :key="value" :value="value">{{ value }}</option>
    </select>
    <template v-else-if="control === 'combo' && (candidates.length || !loaded)">
      <input type="text" :list="`flow-candidates-${props.field.name}`" :value="text" @change="onInput" />
      <datalist :id="`flow-candidates-${props.field.name}`">
        <option v-for="value in candidates" :key="value" :value="value" />
      </datalist>
    </template>
    <select v-else-if="control === 'select'" :value="text" @change="onInput">
      <option value=""></option>
      <option v-for="value in candidates" :key="value" :value="value">{{ value }}</option>
    </select>
    <input v-else type="text" :value="text" @change="onInput" />
    <small v-if="messages.length" class="flow-field-warn">{{ messages.join('；') }}</small>
  </div>
</template>

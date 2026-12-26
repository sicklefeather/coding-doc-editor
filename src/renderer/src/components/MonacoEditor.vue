<script setup lang="ts">
/**
 * Monaco 编辑器封装：源代码模式与关联文件块共用。
 * 只做「值同步 + 只读切换」，不引入任何语言服务（校验由核心引擎负责）。
 */
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import * as monaco from 'monaco-editor'
import { ensureDslLanguage, monacoLanguage } from '@renderer/monaco'
import { useTheme } from '@renderer/stores/theme'

const theme = useTheme()

const props = withDefaults(
  defineProps<{
    modelValue: string
    language?: string
    readOnly?: boolean
    height?: string
    wordWrap?: boolean
    /** 滚动到指定行（大纲跳转用）；revealToken 变化即重新定位，便于连点同一标题 */
    revealLine?: number | null
    revealToken?: number | null
    /** 智能补全项（DSL 编辑用），仅提供 label / 插入文本 */
    completions?: Array<{ label: string; insertText: string; detail?: string }>
    /** 实时校验标记（DSL 编辑用），行号从 1 开始 */
    markers?: Array<{ line: number; message: string; severity: 'error' | 'warning' }>
  }>(),
  {
    language: 'plaintext',
    readOnly: false,
    height: '320px',
    wordWrap: false,
    revealLine: null,
    revealToken: null,
    completions: () => [],
    markers: () => []
  }
)

const emit = defineEmits<{ (e: 'update:modelValue', value: string): void }>()

const host = ref<HTMLDivElement | null>(null)
let editor: monaco.editor.IStandaloneCodeEditor | null = null
let applying = false

onMounted(() => {
  if (!host.value) return
  if (props.language === 'codingdoc-dsl') ensureDslLanguage()
  editor = monaco.editor.create(host.value, {
    value: props.modelValue,
    language: monacoLanguage(props.language),
    readOnly: props.readOnly,
    theme: theme.state.mode === 'dark' ? 'vs-dark' : 'vs',
    automaticLayout: true,
    minimap: { enabled: false },
    lineNumbers: 'on',
    scrollBeyondLastLine: false,
    fontSize: 13,
    tabSize: 2,
    insertSpaces: true,
    renderLineHighlight: props.readOnly ? 'none' : 'line',
    wordWrap: props.wordWrap ? 'on' : 'off',
    scrollbar: { verticalScrollbarSize: 10, horizontalScrollbarSize: 10 },
    padding: { top: 10, bottom: 10 },
    contextmenu: false
  })

  editor.onDidChangeModelContent(() => {
    if (applying || !editor) return
    emit('update:modelValue', editor.getValue())
  })
  registerCompletions()
  applyMarkers()
})

function registerCompletions(): void {
  const languages = (monaco as unknown as {
    languages?: {
      registerCompletionItemProvider?: (lang: string, provider: unknown) => unknown
      CompletionItemKind?: Record<string, number>
    }
  }).languages
  if (!languages?.registerCompletionItemProvider || props.completions.length === 0) return
  try {
    languages.registerCompletionItemProvider(monacoLanguage(props.language), {
      provideCompletionItems: () => ({
        suggestions: props.completions.map((item) => ({
          label: item.label,
          insertText: item.insertText,
          detail: item.detail,
          kind: languages.CompletionItemKind?.Field ?? 5
        }))
      })
    })
  } catch {
    /* 测试桩 / 不支持补全时忽略 */
  }
}

function applyMarkers(): void {
  const api = monaco.editor as unknown as {
    setModelMarkers?: (model: unknown, owner: string, markers: unknown[]) => void
  }
  const model = editor?.getModel()
  if (!api.setModelMarkers || !model) return
  api.setModelMarkers(model, 'codingdoc', props.markers.map((marker) => ({
    severity: marker.severity === 'error' ? 8 : 4,
    message: marker.message,
    startLineNumber: marker.line,
    startColumn: 1,
    endLineNumber: marker.line,
    endColumn: 200
  })))
}

watch(
  () => props.modelValue,
  (value) => {
    if (!editor) return
    if (editor.getValue() === value) return
    applying = true
    // setValue 会把光标复位到 (1,1)，保存 / 关联刷新同步值时打断输入；用整段替换保留光标与选区（DECISIONS #137）
    const model = editor.getModel()
    if (model && typeof editor.executeEdits === 'function') {
      const selection = editor.getSelection()
      const edit = { range: model.getFullModelRange(), text: value, forceMoveMarkers: true }
      // readOnly 编辑器（CodeFileView）里 executeEdits 直接返回 false，改走 model 层
      if (!editor.executeEdits('value-sync', [edit]) && typeof model.applyEdits === 'function') {
        model.applyEdits([edit])
      }
      if (selection) editor.setSelection(selection)
    } else {
      editor.setValue(value)
    }
    applying = false
  }
)

watch(
  () => props.language,
  (language) => {
    if (language === 'codingdoc-dsl') ensureDslLanguage()
    const model = editor?.getModel()
    if (model) monaco.editor.setModelLanguage(model, monacoLanguage(language))
  }
)

watch(() => props.markers, applyMarkers, { deep: true })

// 主题切换：Monaco 有自己的主题系统，跟随应用浅 / 深（DECISIONS #121）
watch(
  () => theme.state.mode,
  (mode) => monaco.editor.setTheme(mode === 'dark' ? 'vs-dark' : 'vs')
)

watch(
  () => props.readOnly,
  (value) => editor?.updateOptions({ readOnly: value })
)

// 大纲跳转：滚动到指定行并聚焦
watch(
  () => [props.revealLine, props.revealToken] as const,
  ([line]) => {
    if (!editor || typeof line !== 'number' || line <= 0) return
    editor.revealLineInCenter(line)
    editor.setPosition({ lineNumber: line, column: 1 })
    editor.focus()
  }
)

onBeforeUnmount(() => {
  editor?.dispose()
  editor = null
})
</script>

<template>
  <div ref="host" class="monaco-host" :style="{ height }" />
</template>

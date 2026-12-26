<script setup lang="ts">
/**
 * 文档视图（需求 4.1 / 4.8.3 / 4.9）
 * - 阅读模式：只读渲染；
 * - 编辑模式：同一套渲染组件 + 顶部工具栏 + 插入菜单，可编辑块换成 contenteditable；
 * - 负责大纲跳转、当前标题高亮、选区换算与结构操作后的光标恢复。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { provideDocSession } from '@renderer/stores/docContext'
import { useWorkspace } from '@renderer/stores/workspace'
import type { DocSession } from '@renderer/stores/doc'
import type { TxtStyle } from '@shared/doc/edit'
import { parentDir } from '@shared/workspace/paths'
import {
  snippetFor, dataDefNames, datatableSnippetForDoc, mediaSnippetFor, MEDIA_PICK,
  type SnippetKind, type MediaKind
} from '@shared/doc/snippets'
import {
  readBlockSelection,
  setCaretInBlock,
  type BlockSelection
} from '@renderer/dom/caret'
import NodeView from './NodeView.vue'
import EditToolbar from './EditToolbar.vue'

const props = defineProps<{ session: DocSession }>()
provideDocSession(props.session)
const ws = useWorkspace()

const scrollEl = ref<HTMLDivElement | null>(null)
const docPath = computed(() => props.session.state.path)
const editing = props.session.editing
const selection = ref<BlockSelection | null>(null)

const errors = computed(() =>
  props.session.parsed.value.diagnostics.filter((item) => item.severity === 'error')
)
const warnings = computed(() =>
  props.session.parsed.value.diagnostics.filter((item) => item.severity === 'warning')
)

let frame = 0

function updateActiveHeading(): void {
  const container = scrollEl.value
  if (!container) return
  const headings = Array.from(container.querySelectorAll<HTMLElement>('[data-node-start]'))
  if (headings.length === 0) return
  const top = container.getBoundingClientRect().top + 16
  let current = headings[0]
  for (const heading of headings) {
    if (heading.getBoundingClientRect().top <= top) current = heading
    else break
  }
  const start = Number(current.dataset.nodeStart)
  if (!Number.isNaN(start)) ws.setActiveHeading(docPath.value, start)
}

function onScroll(): void {
  if (frame) return
  frame = window.requestAnimationFrame(() => {
    frame = 0
    updateActiveHeading()
  })
}

// 大纲点击 → 滚动到对应标题（需求 4.8.3）
watch(
  () => ws.state.jump,
  async (jump) => {
    if (!jump || jump.docPath !== docPath.value) return
    await nextTick()
    const container = scrollEl.value
    if (!container) return
    const target = container.querySelector<HTMLElement>(`[data-node-start="${jump.start}"]`)
    if (target) target.scrollIntoView({ block: 'start' })
    updateActiveHeading()
  }
)

/* ----------------------------- 编辑模式 ----------------------------- */

function note(message: string): void {
  props.session.state.toast = message
}

function onSelectionChange(): void {
  if (!editing.value) return
  const next = readBlockSelection()
  if (next) selection.value = next
}

function requireSelection(): BlockSelection | null {
  const current = selection.value
  if (!current) {
    note('先把光标放进正文段落，再使用工具栏')
    return null
  }
  return current
}

function applyInline(patch: TxtStyle): void {
  const current = requireSelection()
  if (!current) return
  if (current.from === current.to) {
    note('先选中要加样式的文字')
    return
  }
  const outcome = props.session.styleSelection(current.nodeStart, current.from, current.to, patch)
  if (!outcome) {
    note('只有编辑模式能改样式（需求 4.9）')
    return
  }
  if (!outcome.changed) {
    note('选区没有可编辑的文本')
    return
  }
  if (current.cross) note('选区跨块，只处理了第一段（需求 4.9.1）')
  const next = outcome.selection
  void nextTick(() => {
    props.session.requestCaret(current.nodeStart, next?.from ?? current.from, next?.to ?? current.to)
  })
}

function applyBlockTag(tag: string): void {
  const current = requireSelection()
  if (!current) return
  const outcome = props.session.setBlockTag(current.nodeStart, tag)
  if (!outcome?.changed) {
    note('当前块不能改成该标签（含关联标签的段落保持结构只读）')
    return
  }
  props.session.requestCaret(outcome.focusStart ?? current.nodeStart, 0)
}

function applyList(kind: 'ul' | 'ol'): void {
  const current = requireSelection()
  if (!current) return
  const outcome = props.session.toggleList(current.nodeStart, kind)
  if (!outcome?.changed) {
    note('当前块不能切换列表（只有段落 / 标题 / 列表项可以）')
    return
  }
  props.session.requestCaret(outcome.focusStart ?? current.nodeStart, 0)
}

function applyInlineCode(): void {
  const current = requireSelection()
  if (!current) return
  if (current.from === current.to) {
    note('先选中要变成行内代码的文字')
    return
  }
  const outcome = props.session.setInlineCode(current.nodeStart, current.from, current.to)
  if (!outcome) {
    note('只有编辑模式能插入行内代码（需求 5.4.1）')
    return
  }
  if (!outcome.changed) {
    note('选区没有可处理的文本')
    return
  }
  const next = outcome.selection
  void nextTick(() => {
    props.session.requestCaret(current.nodeStart, next?.from ?? current.from, next?.to ?? current.to)
  })
}

function applyCode(): void {
  const current = requireSelection()
  if (!current) return
  const outcome = props.session.setBlockCode(current.nodeStart)
  if (!outcome?.changed) {
    note('当前块不能转成代码块')
    return
  }
  props.session.requestCaret(outcome.focusStart ?? current.nodeStart, 0)
}

const pickerDefNames = ref<string[]>([])
const pickerSelected = ref('')

async function insert(kind: SnippetKind): Promise<void> {
  const current = selection.value
  // linkfield / 行内代码是行内元素：插在当前块的光标处，前后文字留在同一行
  const inline = kind === 'linkfield' || kind === 'inlinecode'

  let snippet: string
  if (kind === 'img' || kind === 'audio' || kind === 'video') {
    // 媒体先弹文件选择框，用选中的相对路径当 path；取消则不插入（DECISIONS #103）
    const mediaKind = kind as MediaKind
    // 项目根未确定时用文档所在目录兜底，避免因根未确定而「点了没反应」
    const root = props.session.state.rootPath || parentDir(props.session.state.path)
    const pick = MEDIA_PICK[mediaKind]
    const result = await window.codingdoc.pickMedia({
      projectRoot: root, title: pick.title, extensions: pick.extensions
    })
    if (!result.ok || !result.fullPath) {
      if (result.message) note(`选择媒体失败：${result.message}`)
      return // 用户取消：静默返回
    }
    snippet = mediaSnippetFor(mediaKind, result.fullPath)
    if (result.copied) note(`图片在项目外，已复制到 ${result.fullPath}`)
  } else if (kind === 'datatable') {
    // 插入数据表先选 datadef，按它的可填写字段生成表头（DECISIONS #142）
    pickerDefNames.value = dataDefNames(props.session.parsed.value)
    if (pickerDefNames.value.length === 0) {
      note('请先插入 datadef 结构定义')
      return
    }
    pickerSelected.value = pickerDefNames.value[0]
    return
  } else {
    snippet = snippetFor(kind)
  }
  applySnippet(snippet, inline, current)
}

function applySnippet(
  snippet: string,
  inline: boolean,
  current: BlockSelection | null
): void {
  const outcome = props.session.insertSnippet(
    snippet,
    current ? { nodeStart: current.nodeStart, offset: current.from } : null,
    inline
  )
  if (!outcome) {
    note('只有编辑模式能插入标签')
    return
  }
  if (!outcome.changed) {
    note('插入失败：当前位置不支持插入')
    return
  }
  if (outcome.focusStart !== undefined) {
    props.session.requestCaret(outcome.focusStart, outcome.focusOffset ?? 0)
  }
}

function confirmDatadef(): void {
  const name = pickerSelected.value
  pickerDefNames.value = []
  const snippet = datatableSnippetForDoc(props.session.parsed.value, name) ?? snippetFor('datatable')
  applySnippet(snippet, false, selection.value)
}

function undo(): void {
  if (!props.session.undo()) note('没有可撤销的编辑')
}

function redo(): void {
  if (!props.session.redo()) note('没有可重做的编辑')
}

function save(): void {
  void ws.saveActive()
}

/** 撤销 / 重做快捷键：与工具栏按钮共用同一栈（需求 4.9.1） */
function onGlobalKeydown(event: KeyboardEvent): void {
  if (!editing.value) return
  const target = event.target as HTMLElement | null
  const tagName = target?.tagName?.toLowerCase()
  // 数值 / 属性输入框里让浏览器处理自己的文本撤销
  if (tagName === 'input' || tagName === 'textarea' || tagName === 'select') return
  const mod = event.ctrlKey || event.metaKey
  if (!mod || event.altKey) return
  const key = event.key.toLowerCase()
  if (key === 'z') {
    event.preventDefault()
    if (event.shiftKey) redo()
    else undo()
    return
  }
  if (key === 'y' && !event.shiftKey) {
    event.preventDefault()
    redo()
  }
}

// 结构变化（分段 / 插入 / 换块级标签）后把光标放回去
watch(
  () => props.session.caret.value,
  async (request) => {
    if (!request || !scrollEl.value) return
    await nextTick()
    const block = scrollEl.value.querySelector<HTMLElement>(
      `[data-node-start="${request.nodeStart}"]`
    )
    if (!block) return
    block.focus()
    setCaretInBlock(block, request.from, request.to)
  }
)

watch(editing, (value) => {
  if (!value) selection.value = null
})

onMounted(() => {
  document.addEventListener('selectionchange', onSelectionChange)
  window.addEventListener('keydown', onGlobalKeydown)
})

onBeforeUnmount(() => {
  document.removeEventListener('selectionchange', onSelectionChange)
  window.removeEventListener('keydown', onGlobalKeydown)
  if (frame) window.cancelAnimationFrame(frame)
})
</script>

<template>
  <div class="doc-area">
    <EditToolbar
      v-if="editing"
      :selection="selection"
      :can-undo="session.canUndo.value"
      :can-redo="session.canRedo.value"
      :busy="ws.state.busy"
      @inline="applyInline"
      @block="applyBlockTag"
      @list="applyList"
      @inlinecode="applyInlineCode"
      @code="applyCode"
      @insert="insert"
      @undo="undo"
      @redo="redo"
      @save="save"
    />

    <div class="read-scroll" ref="scrollEl" :data-doc-path="docPath" @scroll.passive="onScroll">
      <div class="doc-paper" :class="{ 'is-editing': editing }">
        <div v-if="errors.length || warnings.length" class="unsupported">
          <strong>文档语法提示</strong>
          <ul class="problems-inline">
            <li v-for="(item, index) in [...errors, ...warnings]" :key="index">
              [{{ item.severity === 'error' ? '错误' : '警告' }}] 第 {{ item.start }} 字符起：{{ item.message }}
            </li>
          </ul>
        </div>

        <p v-if="session.parsed.value.nodes.length === 0" class="docs-note">
          文档是空的。{{ editing ? '在编辑模式里直接输入，或用工具栏插入标签。' : '切到「源代码模式」或「编辑模式」写点内容。' }}
        </p>

        <NodeView v-for="(node, index) in session.parsed.value.nodes" :key="index" :node="node" />
      </div>
    </div>

    <div v-if="pickerDefNames.length" class="modal-backdrop" @click.self="pickerDefNames = []">
      <div class="settings-window datadef-picker" data-action="datadef-picker">
        <div class="settings-window-head">
          <span class="settings-window-title">选择 datadef</span>
          <button class="settings-window-close" @click="pickerDefNames = []">×</button>
        </div>
        <div class="settings-window-body">
          <label class="settings-field">
            数据表结构（决定 class 与初始列）
            <select v-model="pickerSelected" data-action="datadef-picker-select">
              <option v-for="defName in pickerDefNames" :key="defName" :value="defName">{{ defName }}</option>
            </select>
          </label>
        </div>
        <footer class="settings-window-foot">
          <span class="grow" />
          <button class="btn" @click="pickerDefNames = []">取消</button>
          <button class="btn primary" data-action="datadef-picker-confirm" @click="confirmDatadef">插入</button>
        </footer>
      </div>
    </div>
  </div>
</template>

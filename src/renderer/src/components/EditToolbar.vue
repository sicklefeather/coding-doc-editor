<script setup lang="ts">
/**
 * 编辑模式工具栏（需求 4.9.1）：
 * 行内样式（<txt> 属性）/ 块级（标题、列表、段落、代码块）/ 撤销重做保存 / 插入菜单。
 * 组件本身不碰文档状态，只把意图交给 DocumentView（它才知道当前选区）。
 */
import { onBeforeUnmount, onMounted, ref } from 'vue'
import type { BlockSelection } from '@renderer/dom/caret'
import type { TxtStyle } from '@shared/doc/edit'
import { SNIPPET_GROUPS, type SnippetKind } from '@shared/doc/snippets'

defineProps<{
  selection: BlockSelection | null
  canUndo: boolean
  canRedo: boolean
  busy?: boolean
}>()

const emit = defineEmits<{
  (event: 'inline', patch: TxtStyle): void
  (event: 'block', tag: string): void
  (event: 'list', kind: 'ul' | 'ol'): void
  (event: 'inlinecode'): void
  (event: 'code'): void
  (event: 'insert', kind: SnippetKind): void
  (event: 'undo'): void
  (event: 'redo'): void
  (event: 'save'): void
}>()

const SIZES = ['12', '14', '16', '18', '20', '24', '32']
const FONTS = ['微软雅黑', '宋体', '黑体', 'Arial']

/** 预设色板：点击即应用一次（一次撤销）；自定义色仍保留在面板里 */
const PRESET_COLORS = [
  '#1f2329', '#6b7280', '#ffffff', '#e5484d', '#f76808', '#f5a623',
  '#ffd43b', '#2f9e44', '#12b886', '#1098ad', '#4263eb', '#7048e8',
  '#d946a8', '#f06595', '#ffc9c9', '#d3f9d8'
]

const openPalette = ref<'color' | 'bg' | null>(null)
const toolbarRef = ref<HTMLElement | null>(null)

function togglePalette(which: 'color' | 'bg') {
  openPalette.value = openPalette.value === which ? null : which
}

function pickPreset(which: 'color' | 'bg', value: string) {
  emit('inline', which === 'color' ? { color: value } : { bg: value })
  openPalette.value = null
}

/**
 * 自定义取色盘：只用 change 提交，不用 input。
 * 原生取色盘拖动时每帧都会触发 input，若据此改文档，撤销栈会记下几十步；
 * 用户在取色盘里的一次拖选应算一次改动，因此等确认（change）后再提交一次。
 */
function onColor(event: Event, which: 'color' | 'bg') {
  emit('inline', which === 'color' ? { color: (event.target as HTMLInputElement).value } : { bg: (event.target as HTMLInputElement).value })
  openPalette.value = null
}

function onDocumentPointerDown(event: PointerEvent) {
  if (openPalette.value && toolbarRef.value && !toolbarRef.value.contains(event.target as Node)) {
    openPalette.value = null
  }
}

onMounted(() => document.addEventListener('pointerdown', onDocumentPointerDown, true))
onBeforeUnmount(() => document.removeEventListener('pointerdown', onDocumentPointerDown, true))

function onSize(event: Event) {
  const value = (event.target as HTMLSelectElement).value
  emit('inline', { size: value })
}

function onFont(event: Event) {
  const value = (event.target as HTMLSelectElement).value
  emit('inline', { font: value })
}

function onInsert(event: Event) {
  const select = event.target as HTMLSelectElement
  const kind = select.value as SnippetKind
  if (kind) emit('insert', kind)
  select.value = ''
}
</script>

<template>
  <div class="edit-toolbar" data-edit-toolbar ref="toolbarRef">
    <div class="tb-group">
      <button
        class="tb-btn tb-bold"
        data-action="inline-bold"
        title="加粗"
        @click="emit('inline', { bold: true })"
      >
        B
      </button>
      <button
        class="tb-btn tb-italic"
        data-action="inline-italic"
        title="斜体"
        @click="emit('inline', { italic: true })"
      >
        I
      </button>
      <button
        class="tb-btn tb-underline"
        data-action="inline-underline"
        title="下划线"
        @click="emit('inline', { underline: true })"
      >
        U
      </button>
      <button
        class="tb-btn tb-strike"
        data-action="inline-strike"
        title="删除线"
        @click="emit('inline', { strike: true })"
      >
        S
      </button>
      <div class="tb-color-wrap">
        <button class="tb-color" title="文字颜色" data-action="inline-color" @click="togglePalette('color')">
          <span class="tb-color-mark">A</span>
        </button>
        <div v-if="openPalette === 'color'" class="tb-palette" data-action="palette-color">
          <div class="tb-palette-title">文字颜色</div>
          <div class="tb-palette-grid">
            <button
              v-for="c in PRESET_COLORS"
              :key="c"
              class="tb-swatch"
              :style="{ background: c }"
              :title="c"
              :data-color="c"
              @click="pickPreset('color', c)"
            />
          </div>
          <label class="tb-palette-custom">
            自定义
            <input type="color" value="#e5484d" data-action="inline-color-custom" @change="onColor($event, 'color')" />
          </label>
        </div>
      </div>
      <div class="tb-color-wrap">
        <button class="tb-color" title="背景色" data-action="inline-bg" @click="togglePalette('bg')">
          <span class="tb-color-mark tb-bg-mark">A</span>
        </button>
        <div v-if="openPalette === 'bg'" class="tb-palette" data-action="palette-bg">
          <div class="tb-palette-title">文字背景色</div>
          <div class="tb-palette-grid">
            <button
              v-for="c in PRESET_COLORS"
              :key="c"
              class="tb-swatch"
              :style="{ background: c }"
              :title="c"
              :data-color="c"
              @click="pickPreset('bg', c)"
            />
          </div>
          <label class="tb-palette-custom">
            自定义
            <input type="color" value="#fff3bf" data-action="inline-bg-custom" @change="onColor($event, 'bg')" />
          </label>
        </div>
      </div>
      <select class="tb-select" data-action="inline-size" title="字号" @change="onSize">
        <option value="">字号</option>
        <option v-for="size in SIZES" :key="size" :value="size">{{ size }}px</option>
      </select>
      <select class="tb-select" data-action="inline-font" title="字体" @change="onFont">
        <option value="">字体</option>
        <option v-for="font in FONTS" :key="font" :value="font">{{ font }}</option>
      </select>
    </div>

    <span class="tb-divider" />

    <div class="tb-group">
      <button class="tb-btn" data-action="block-p" @click="emit('block', 'p')">正文</button>
      <button class="tb-btn" data-action="block-h1" @click="emit('block', 'h1')">H1</button>
      <button class="tb-btn" data-action="block-h2" @click="emit('block', 'h2')">H2</button>
      <button class="tb-btn" data-action="block-h3" @click="emit('block', 'h3')">H3</button>
      <button class="tb-btn" data-action="block-h4" @click="emit('block', 'h4')">H4</button>
      <button class="tb-btn" data-action="block-h5" @click="emit('block', 'h5')">H5</button>
      <button class="tb-btn" data-action="block-h6" @click="emit('block', 'h6')">H6</button>
      <button class="tb-btn" data-action="list-ul" @click="emit('list', 'ul')">• 列表</button>
      <button class="tb-btn" data-action="list-ol" @click="emit('list', 'ol')">1. 列表</button>
      <button class="tb-btn tb-inline-code" data-action="inline-code" title="行内代码" @click="emit('inlinecode')">
        &lt;/&gt;
      </button>
      <button class="tb-btn" data-action="block-code" @click="emit('code')">代码块</button>
    </div>

    <span class="tb-divider" />

    <div class="tb-group">
      <select class="tb-select tb-insert" data-action="insert" title="插入" @change="onInsert">
        <option value="">插入…</option>
        <optgroup v-for="group in SNIPPET_GROUPS" :key="group.label" :label="group.label">
          <option v-for="item in group.items" :key="item.kind" :value="item.kind">
            {{ item.label }}
          </option>
        </optgroup>
      </select>
    </div>

    <span class="tb-spacer" />

    <div class="tb-group">
      <button class="tb-btn" data-action="undo" :disabled="!canUndo" @click="emit('undo')">撤销</button>
      <button class="tb-btn" data-action="redo" :disabled="!canRedo" @click="emit('redo')">重做</button>
      <button class="tb-btn tb-save" data-action="save" :disabled="busy" @click="emit('save')">
        保存
      </button>
    </div>
  </div>
</template>

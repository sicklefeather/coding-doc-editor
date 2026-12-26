<script setup lang="ts">
/**
 * 阅读模式的单节点渲染（需求 5.0 / 5.1 / 5.2 / 5.3 / 5.4 / 8）
 * 排版标签按 HTML 语义渲染；关联标签渲染成「块」；未知标签按原文保留展示。
 */
import { computed } from 'vue'
import type { DocElement, DocNode } from '@shared/types'
import { getAttr } from '@shared/doc/parser'
import { decodeText } from '@shared/doc/text'
import { INLINE_BLOCK_TAGS, isInlineContent } from '@shared/doc/edit'
import { useDocSession } from '@renderer/stores/docContext'
import { useTheme } from '@renderer/stores/theme'
import CodeBlock from './CodeBlock.vue'
import LinkFileBlock from './LinkFileBlock.vue'
import LinkFieldChip from './LinkFieldChip.vue'
import LinkCodeBlock from './LinkCodeBlock.vue'
import DataDefBlock from './DataDefBlock.vue'
import DataTableBlock from './DataTableBlock.vue'
import TableActions from './TableActions.vue'
import ExportScriptBlock from './ExportScriptBlock.vue'
import FlowBlock from './FlowBlock.vue'
import MediaBlock from './MediaBlock.vue'
import EditableBlock from './EditableBlock.vue'

const props = withDefaults(defineProps<{ node: DocNode; inline?: boolean }>(), { inline: false })
const session = useDocSession()
const theme = useTheme()

const element = computed<DocElement | null>(() => (props.node.type === 'element' ? props.node : null))
const textValue = computed(() => (props.node.type === 'text' ? decodeText(props.node.text) : ''))
const blank = computed(() => props.node.type === 'text' && props.node.text.trim() === '')
const tag = computed(() => element.value?.tag ?? '')

const BLOCK_CHILD_TAGS = new Set([
  'p',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'ul',
  'ol',
  'linkfile',
  'linkclass',
  'linkstruct',
  'linkenum',
  'datadef',
  'datatable',
  'flow',
  'img',
  'audio',
  'video'
])

const hasBlockChild = computed(
  () =>
    element.value?.children.some((child) => child.type === 'element' && BLOCK_CHILD_TAGS.has(child.tag)) ??
    false
)

/** 含子列表的列表项：文字部分单独可编辑，子列表递归渲染（Typora 式嵌套，DECISIONS #119） */
const LIST_TAGS = new Set(['ul', 'ol'])
const hasNestedList = computed(
  () =>
    element.value?.tag === 'li' &&
    element.value.children.some((child) => child.type === 'element' && LIST_TAGS.has(child.tag))
)

const HEADINGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6'])

/** 行内代码：段落里的 <code> 或显式写了 inline="1" 的 <code>（需求 5.4.1） */
const inlineCode = computed(() => {
  if (tag.value !== 'code' || !element.value) return false
  return props.inline || getAttr(element.value, 'inline') === '1'
})

/** 编辑模式下，只有「纯行内内容的段落 / 标题 / 列表项 / 表格单元格」换成可编辑块（需求 4.9.3 / #92） */
const editable = computed(() => {
  if (!session.editing.value || element.value === null) return false
  if (!INLINE_BLOCK_TAGS.has(element.value.tag) || !isInlineContent(element.value)) return false
  // 表格单元格里的 img/linkfield 是行内原子，不算「块级子元素」，仍走可编辑块（DECISIONS #92）
  const isCell = element.value.tag === 'td' || element.value.tag === 'th'
  return isCell || !hasBlockChild.value
})

const CODE_LINK_TAGS = new Set(['linkclass', 'linkstruct', 'linkenum'])

function isOn(value: string | undefined): boolean {
  if (value === undefined) return false
  return value === '' || value === '1' || value.toLowerCase() === 'true'
}

const styleWarnings = computed<string[]>(() => {
  const element = props.node.type === 'element' ? props.node : null
  if (!element) return []
  const warnings: string[] = []
  for (const name of ['color', 'bg']) {
    const result = theme.color(getAttr(element, name))
    if (result?.warning) warnings.push(result.warning)
  }
  return warnings
})

const inlineStyle = computed<Record<string, string>>(() => {
  const el = element.value
  if (!el) return {}
  const style: Record<string, string> = {}
  if (isOn(getAttr(el, 'bold'))) style.fontWeight = '700'
  if (isOn(getAttr(el, 'italic'))) style.fontStyle = 'italic'
  const decorations: string[] = []
  if (isOn(getAttr(el, 'underline'))) decorations.push('underline')
  if (isOn(getAttr(el, 'strike'))) decorations.push('line-through')
  if (decorations.length > 0) style.textDecoration = decorations.join(' ')
  const color = theme.color(getAttr(el, 'color'))
  if (color) style.color = color.color
  const background = theme.color(getAttr(el, 'bg'))
  if (background) style.background = background.color
  const size = getAttr(el, 'size')
  if (size && /^\d+$/.test(size)) style.fontSize = `${size}px`
  const font = getAttr(el, 'font')
  if (font) style.fontFamily = font
  return style
})
</script>

<template>
  <template v-if="node.type === 'text'">
    <template v-if="!blank">{{ textValue }}</template>
  </template>

  <template v-else-if="element">
    <!-- 编辑模式：段落 / 标题 / 列表项直接可编辑（内容先回读成 AST 再序列化） -->
    <EditableBlock v-if="editable" :node="element" :tag="tag" />

    <!-- 标题 -->
    <component :is="tag" v-else-if="HEADINGS.has(tag)" :data-node-start="element.start">
      <NodeView v-for="(child, index) in element.children" :key="index" :node="child" inline />
    </component>

    <!-- 段落：含块级子元素时退化为 div，避免非法嵌套 -->
    <template v-else-if="tag === 'p'">
      <!-- 空段落要有行高，否则阅读模式下空 <p> 高度塌陷、空行看起来消失（DECISIONS #100） -->
      <p v-if="!hasBlockChild" :class="{ 'doc-empty-p': element.children.length === 0 }">
        <NodeView v-for="(child, index) in element.children" :key="index" :node="child" inline />
      </p>
      <div v-else class="doc-p">
        <NodeView v-for="(child, index) in element.children" :key="index" :node="child" inline />
      </div>
    </template>

    <!-- 列表 -->
    <ul v-else-if="tag === 'ul'">
      <NodeView v-for="(child, index) in element.children" :key="index" :node="child" />
    </ul>
    <ol v-else-if="tag === 'ol'">
      <NodeView v-for="(child, index) in element.children" :key="index" :node="child" />
    </ol>
    <!-- 含子列表的列表项（Typora 式）：文字部分单独可编辑，子列表递归渲染（DECISIONS #119） -->
    <li v-else-if="tag === 'li' && session.editing.value && hasNestedList">
      <EditableBlock
        :node="element!"
        :tag="tag"
        render-as="span"
        text-only
      /><template
        v-for="(child, index) in element!.children"
        :key="index"
      ><NodeView
        v-if="child.type === 'element' && LIST_TAGS.has(child.tag)" :node="child" /></template>
    </li>
    <li v-else-if="tag === 'li'">
      <NodeView v-for="(child, index) in element.children" :key="index" :node="child" inline />
    </li>

    <!-- Markdown 输入转换产生的链接 / 引用（需求 5.0.4） -->
    <a
      v-else-if="tag === 'a'"
      :href="getAttr(element, 'href') ?? '#'"
      target="_blank"
      rel="noopener noreferrer"
    >
      <NodeView v-for="(child, index) in element.children" :key="index" :node="child" inline />
    </a>
    <blockquote v-else-if="tag === 'quote'" class="doc-quote">
      <NodeView v-for="(child, index) in element.children" :key="index" :node="child" inline />
    </blockquote>

    <!-- 行内样式 -->
    <span
      v-else-if="tag === 'txt'"
      :style="inlineStyle"
      :title="styleWarnings.length ? styleWarnings.join('；') : undefined"
      :data-theme-warning="styleWarnings.length ? '1' : undefined"
    >
      <NodeView v-for="(child, index) in element.children" :key="index" :node="child" inline />
    </span>

    <!-- 代码：段落 / 列表项里的 <code> 或 inline="1" 当行内代码，其余按代码块（需求 5.4 / 5.4.1） -->
    <code v-else-if="inlineCode" class="inline-code">{{ element.raw ?? '' }}</code>
    <CodeBlock
      v-else-if="tag === 'code'"
      :code="element.raw ?? ''"
      :lang="getAttr(element, 'lang') ?? 'text'"
    />

    <!-- 关联文件 / 字段 / 类 / 结构体 / 枚举（需求 5.5~5.9） -->
    <LinkFileBlock v-else-if="tag === 'linkfile'" :node="element" />
    <LinkFieldChip v-else-if="tag === 'linkfield'" :node="element" />
    <LinkCodeBlock v-else-if="CODE_LINK_TAGS.has(tag)" :node="element" />
    <DataDefBlock v-else-if="tag === 'datadef'" :node="element" />
    <DataTableBlock v-else-if="tag === 'datatable'" :node="element" />

    <!-- 普通表格：结构化单元格，td/th 内可放 txt/code/linkfield/img 等行内标签（DECISIONS #92） -->
    <TableActions v-else-if="tag === 'table'" :node="element">
      <table class="doc-table-rich">
        <NodeView v-for="(child, index) in element.children" :key="index" :node="child" />
      </table>
    </TableActions>
    <tr v-else-if="tag === 'tr'">
      <NodeView v-for="(child, index) in element.children" :key="index" :node="child" />
    </tr>
    <th v-else-if="tag === 'th'">
      <NodeView v-for="(child, index) in element.children" :key="index" :node="child" inline />
    </th>
    <td v-else-if="tag === 'td'">
      <NodeView v-for="(child, index) in element.children" :key="index" :node="child" inline />
    </td>
    <ExportScriptBlock v-else-if="tag === 'exportscript'" :node="element" />
    <FlowBlock v-else-if="tag === 'flow'" :node="element" />
    <MediaBlock v-else-if="['img', 'audio', 'video'].includes(tag)" :node="element" />

    <!-- 未知标签：原样展示，不静默丢弃 -->
    <div v-else class="unsupported">
      未知标签 <strong>&lt;{{ tag }}&gt;</strong>，已按原文保留：
      <code>{{ element.raw ?? '' }}</code>
    </div>
  </template>
</template>

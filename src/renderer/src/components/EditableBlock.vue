<script setup lang="ts">
/**
 * 编辑模式里的可编辑块（需求 4.9.3）
 *
 * - 渲染：把 AST 节点摊平成 runs → span[data-style]（带样式的文本）→ contenteditable；
 * - 输入：每次 input 立刻把 DOM 回读成 runs 并写回 AST（源码），但**不重建 DOM**，避免光标跳动；
 * - 回车：拦截默认行为，按 AST 分段（光标左侧 / 右侧各成一块）；
 * - Backspace：空块删掉这一行并把光标送回上一块末尾；非空块块首并入紧邻上一块（DECISIONS #89）；
 * - 方向键：光标到达块边界时送到相邻可编辑块（浏览器不会跨 contenteditable 宿主移动光标）；
 * - 粘贴：只取纯文本插入（本期不做富文本 / Markdown 自动转换，见需求 4.9.4）。
 */
import { computed, ref, watch } from 'vue'
import type { DocElement } from '@shared/types'
import { walkNodes } from '@shared/doc/parser'
import {
  runsFromElement,
  runsToEditorHtml,
  sameStyle,
  styleToCss,
  type InlineRun,
  type TxtStyle
} from '@shared/doc/edit'
import { useDocSession } from '@renderer/stores/docContext'
import { useTheme } from '@renderer/stores/theme'
import { looksLikeMarkdown, markdownToTags } from '@shared/doc/markdown'
import LinkFieldChip from './LinkFieldChip.vue'
import MediaBlock from './MediaBlock.vue'
import {
  findCaretAcrossBlocks,
  textLengthOfElement,
  textOffsetOfPoint,
  type ArrowKey,
  type CaretProbe
} from '@renderer/dom/caret'

// renderAs/textOnly：嵌套列表的父项只编辑自己的文字，子列表由外层单独渲染（DECISIONS #119）
const props = withDefaults(
  defineProps<{ node: DocElement; tag: string; renderAs?: string; textOnly?: boolean }>(),
  { renderAs: undefined, textOnly: false }
)
const session = useDocSession()
const theme = useTheme()
const root = ref<HTMLElement | null>(null)
/** 结构操作（回车分段 / 删行 / 跨块）后组件会重渲染，此时旧节点的 blur 不能回写，否则覆盖分段结果 */
let skipBlurWrite = false

// 渲染用的 runs：linkfield / img 作为行内原子，其余按 text / code / <txt> 样式渲染。
// 用「结构签名」而非引用比较，避免本次输入引起的重渲染打断光标（DECISIONS #86）。
const EMPTY_WIDTH = /[\u200b\u200c\u200d\ufeff]/g

/** 结构签名：包含 run 的类型 / 文本 / 样式 / linkfield 标签；不含源码偏移 */
function runsSignature(runs: InlineRun[]): string {
  return runs
    .map((run) =>
      run.kind === 'linkfield' || run.kind === 'img'
        ? `${run.kind}:${run.linkMarkup ?? ''}`
        : `${run.kind}:${JSON.stringify(run.style)}:${run.text}`
    )
    .join('\u0001')
}

const modelRuns = computed(() => runsFromElement(props.node, {}, props.textOnly))
/** 当前真正渲染到 DOM 的 runs；只在结构变化时替换，普通输入不动 */
const displayRuns = ref<InlineRun[]>(modelRuns.value)
let lastSignature = runsSignature(displayRuns.value)

const displayHtml = ref('')
displayHtml.value = runsToEditorHtml(modelRuns.value, theme.state)

watch(modelRuns, (value) => {
  const sig = runsSignature(value)
  if (sig === lastSignature) return
  displayRuns.value = value
  displayHtml.value = runsToEditorHtml(value, theme.state)
  lastSignature = sig
})

// 主题变化只改 CSS 映射、不改结构签名。用当前 DOM 回读的 runs 重新序列化，
// 避免 displayRuns 落后于输入时把用户刚打的字冲掉。
watch(
  () => [theme.state.mode, JSON.stringify(theme.state.custom)].join('|'),
  () => {
    const runs = root.value ? readDom() : displayRuns.value
    displayHtml.value = runsToEditorHtml(runs, theme.state)
  }
)


/**
 * 按「第几个 linkfield」把 run 映射到当前解析树的节点（DECISIONS #86）。
 * 不能用 nodeStart：displayRuns 缓存期间源码偏移可能因别的块增删改而漂移，
 * 但 linkfield 的相对顺序与 markup 不变，按序号取才稳定。
 */
const atomNodes = computed(() => {
  const linkfields: DocElement[] = []
  const imgs: DocElement[] = []
  walkNodes(props.node.children, (node) => {
    if (node.type !== 'element') return
    if (node.tag === 'linkfield') linkfields.push(node)
    else if (node.tag === 'img') imgs.push(node)
  })
  return { linkfields, imgs }
})

/** 按「第几个同类原子」把 run 映射到当前解析树的节点（偏移会漂移，序号才稳定，DECISIONS #86/#92） */
function atomNode(run: InlineRun): DocElement | null {
  if (run.kind !== 'linkfield' && run.kind !== 'img') return null
  const list = run.kind === 'linkfield' ? atomNodes.value.linkfields : atomNodes.value.imgs
  const index = displayRuns.value.filter((item) => item.kind === run.kind).indexOf(run)
  return list[index] ?? null
}

const hasAtom = computed(() =>
  displayRuns.value.some((run) => run.kind === 'linkfield' || run.kind === 'img')
)

const styleMap = computed(() => {
  void theme.version
  const map = new Map<InlineRun, string>()
  for (const run of displayRuns.value) {
    if (run.kind === 'text') map.set(run, styleToCss(run.style, theme.state).css)
  }
  return map
})

function hasStyle(run: InlineRun): boolean {
  return run.kind === 'text' && Boolean(styleMap.value.get(run))
}


function pushRun(runs: InlineRun[], kind: 'text' | 'code', text: string, style: TxtStyle): void {
  if (text === '') return
  const last = runs[runs.length - 1]
  if (last && last.kind === kind && sameStyle(last.style, style)) {
    last.text += text
    return
  }
  runs.push({ kind, text, style: { ...style } })
}

/** DOM → runs：只认我们自己生成的 span[data-style] / code / 文本 */
function readDom(): InlineRun[] {
  const runs: InlineRun[] = []
  const element = root.value
  if (!element) return runs

  const walk = (nodes: ArrayLike<ChildNode>, style: TxtStyle): void => {
    for (const node of Array.from(nodes)) {
      if (node.nodeType === Node.TEXT_NODE) {
        const text = (node.textContent ?? '').replace(EMPTY_WIDTH, '').replace(/\u00a0/g, ' ')
        pushRun(runs, 'text', text, style)
        continue
      }
      if (node.nodeType !== Node.ELEMENT_NODE) continue
      const child = node as HTMLElement
      if (child.tagName === 'BR') {
        pushRun(runs, 'text', '\n', style)
        continue
      }
      // 行内原子（linkfield / img）：还原成带 markup 的 run，不读显示文本，写回时不丢标签
      const atomKind = child.dataset?.linkfieldAtom === '1' ? 'linkfield'
        : child.dataset?.imgAtom === '1' ? 'img' : null
      if (atomKind) {
        runs.push({
          kind: atomKind,
          text: '',
          style: { ...style },
          linkMarkup: child.dataset.markup ?? '',
          nodeStart: Number(child.dataset.nodeStart) || 0
        })
        continue
      }
      if (child.tagName === 'CODE') {
        pushRun(runs, 'code', child.textContent ?? '', style)
        continue
      }
      let nextStyle = style
      const data = child.dataset.style
      if (data) {
        try {
          nextStyle = { ...style, ...(JSON.parse(data) as TxtStyle) }
        } catch {
          nextStyle = style
        }
      }
      walk(child.childNodes, nextStyle)
    }
  }

  walk(element.childNodes, {})
  return runs
}

function caretOffset(): number {
  const element = root.value
  const selection = window.getSelection()
  if (!element || !selection || selection.rangeCount === 0) return 0
  const range = selection.getRangeAt(0)
  if (!element.contains(range.startContainer)) return 0
  return textOffsetOfPoint(element, range.startContainer, range.startOffset)
}

const ARROW_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'])

/** 探测光标是否处在块的首行 / 末行 / 首尾；几何不可测时（如 jsdom）退化为文本偏移 */
function caretProbe(): CaretProbe | null {
  const element = root.value
  const selection = window.getSelection()
  if (!element || !selection || selection.rangeCount === 0) return null
  const range = selection.getRangeAt(0)
  if (!element.contains(range.startContainer)) return null

  const offset = textOffsetOfPoint(element, range.startContainer, range.startOffset)
  const length = textLengthOfElement(element)
  let caret: DOMRect | null = null
  let box: DOMRect | null = null
  // 某些 DOM 实现（如 jsdom）没有可用的几何 API，此时退化为纯文本偏移判断
  try {
    caret = range.cloneRange().getBoundingClientRect()
    box = element.getBoundingClientRect()
  } catch {
    caret = null
  }
  const line = caret?.height || 18
  const measurable = Boolean(caret && box && caret.height > 0 && box.height > 0)
  return {
    offset,
    length,
    collapsed: selection.isCollapsed !== false,
    atFirstLine:
      offset === 0 || !measurable || Boolean(caret && box && caret.top <= box.top + line * 0.75),
    atLastLine:
      offset === length ||
      !measurable ||
      Boolean(caret && box && caret.bottom >= box.bottom - line * 0.75),
    caretX: measurable && caret ? caret.left : undefined,
    caretHeight: measurable ? line : undefined
  }
}

function onInput(): void {
  if (!session.editing.value) return
  const runs = readDom()
  // 本次输入产生的 runs 就是新的结构基线，避免 watch 立刻重建 DOM 打断光标。
  // 关键：这里**不能**写 displayHtml——v-html 重新赋值会重建整个 innerHTML，
  // 光标会被浏览器重置到块首（用户输入一个字符后光标跳到最前，DECISIONS #93）。
  // DOM 此刻已是用户输入后的正确内容，源码写回即可；结构归一化放到 blur 处理。
  lastSignature = runsSignature(runs)
  session.setBlockRuns(props.node.start, runs)
}

function onFocus(): void {
  displayRuns.value = modelRuns.value
  displayHtml.value = runsToEditorHtml(modelRuns.value, theme.state)
  lastSignature = runsSignature(displayRuns.value)
}

function onBlur(): void {
  if (skipBlurWrite) {
    skipBlurWrite = false
    return
  }
  const runs = readDom()
  session.setBlockRuns(props.node.start, runs)
  // 归一化结构（例如合并同样式的相邻 span），文本不变，不影响源码
  const sig = runsSignature(modelRuns.value)
  if (sig !== lastSignature) {
    displayRuns.value = modelRuns.value
    displayHtml.value = runsToEditorHtml(modelRuns.value, theme.state)
    lastSignature = sig
  }
}

/**
 * 空列表项退出列表（变成跟在列表后的空段落）——Enter 与 Backspace 共用（DECISIONS #117/#120）。
 * 返回是否消费了这次按键。
 */
function exitEmptyListItem(): boolean {
  const element = root.value
  if (!element || props.tag !== 'li' || modelRuns.value.length !== 0) return false
  const parentTag = element.closest('ul, ol')?.tagName.toLowerCase() as 'ul' | 'ol' | undefined
  if (!parentTag) return false
  const outcome = session.toggleList(props.node.start, parentTag)
  if (!outcome?.changed) return false
  skipBlurWrite = true
  if (outcome.focusStart !== undefined) {
    session.requestCaret(outcome.focusStart, outcome.focusOffset ?? 0)
  }
  return true
}

function onKeydown(event: KeyboardEvent): void {
  if (event.isComposing) return

  // 到达块边界的方向键：自己把光标送到相邻可编辑块（浏览器不会跨 contenteditable 宿主移动）
  if (
    session.editing.value &&
    ARROW_KEYS.has(event.key) &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.altKey &&
    !event.shiftKey
  ) {
    const probe = caretProbe()
    const move = probe && root.value
      ? findCaretAcrossBlocks(root.value, event.key as ArrowKey, probe)
      : null
    if (move) {
      event.preventDefault()
      skipBlurWrite = true
      session.requestCaret(move.nodeStart, move.offset)
    }
    return
  }

  if (event.key === 'Enter') {
    event.preventDefault()
    if (event.shiftKey) return
    // 空列表项回车 = 退出列表，与 Backspace 一致（DECISIONS #120）
    if (exitEmptyListItem()) return
    const offset = caretOffset()
    const outcome = session.splitBlock(props.node.start, offset)
    if (outcome?.changed) skipBlurWrite = true
    if (outcome?.changed && outcome.focusStart !== undefined) {
      session.requestCaret(outcome.focusStart, outcome.focusOffset ?? 0)
    }
    return
  }

  if (event.key === 'Backspace') {
    const selection = window.getSelection()
    if (!selection?.isCollapsed) return
    // 空行：Backspace 处理。是否为空以源码 runs 为准——contenteditable 的空块
    // 浏览器可能塞 <br>，用 DOM 的 children.length 判断会漏掉（DECISIONS #116）。
    // 空列表项先退出列表变成空段落（像 Word/Notion），再按一次才删整行（DECISIONS #117）。
    const element = root.value
    if (element && modelRuns.value.length === 0) {
      event.preventDefault()
      // 空列表项先退出列表（Enter / Backspace 共用），再按一次才删整行（DECISIONS #117/#120）
      if (exitEmptyListItem()) return
      const outcome = session.removeEmptyBlock(props.node.start)
      if (outcome?.changed) skipBlurWrite = true
      if (outcome?.changed && outcome.focusStart !== undefined) {
        session.requestCaret(outcome.focusStart, outcome.focusOffset ?? 0)
      }
      return
    }
    // 块首（包括只有胶囊、没有可见文字的块）Backspace：并入紧邻的上一块（光标落在接缝处）
    if (caretOffset() === 0) {
      event.preventDefault()
      const outcome = session.mergeWithPrevBlock(props.node.start)
      if (outcome?.changed) skipBlurWrite = true
      if (outcome?.changed && outcome.focusStart !== undefined) {
        session.requestCaret(outcome.focusStart, outcome.focusOffset ?? 0)
      }
    }
    return
  }

  if (event.key === 'Tab') {
    event.preventDefault()
    // 列表项 Tab：缩进成上一个兄弟项的子列表（DECISIONS #118）；
    // 非列表项仍拦住 Tab，避免插入不可见的制表符
    if (props.tag !== 'li' || event.shiftKey) return
    const outcome = session.indentListItem(props.node.start)
    if (outcome?.changed) skipBlurWrite = true
    if (outcome?.changed && outcome.focusStart !== undefined) {
      session.requestCaret(outcome.focusStart, outcome.focusOffset ?? 0)
    }
  }
}

/**
 * 点击胶囊（行内原子）时把光标放到它左侧或右侧（DECISIONS #90）。
 * 行首的胶囊左侧没有正文文本节点，浏览器无法自然落光标；胶囊内的输入框点击要照常聚焦改值。
 */
function onAtomClick(event: MouseEvent): void {
  const target = event.target as HTMLElement | null
  const atom = target?.closest?.('.linkfield-atom') as HTMLElement | null
  if (!atom || !root.value?.contains(atom)) return
  // 胶囊内的输入框 / 下拉是改值控件，交还浏览器正常处理
  if ((target as HTMLElement)?.closest('input, select, button, .link-chip-card')) return

  const rect = atom.getBoundingClientRect()
  const onLeft = event.clientX < rect.left + rect.width / 2
  const range = document.createRange()
  if (onLeft) range.setStartBefore(atom)
  else range.setStartAfter(atom)
  range.collapse(true)
  const selection = window.getSelection()
  if (!selection) return
  selection.removeAllRanges()
  selection.addRange(range)
}

function onPaste(event: ClipboardEvent): void {
  event.preventDefault()
  const plain = event.clipboardData?.getData('text/plain') ?? ''
  if (!plain) return
  const offset = caretOffset()
  const asMarkdown = looksLikeMarkdown(plain)
  const text = asMarkdown ? markdownToTags(plain) : plain.replace(/\r\n/g, '\n')
  const outcome = asMarkdown
    ? session.insertSnippet(text, { nodeStart: props.node.start, offset })
    : session.insertText(props.node.start, offset, text)
  if (outcome?.changed && outcome.focusStart !== undefined) {
    session.requestCaret(outcome.focusStart, outcome.focusOffset ?? offset)
  }
}
</script>

<template>
  <!-- 无 linkfield：沿用 v-html，保持纯文本块的 DOM 契约不变 -->
  <component
    v-if="!hasAtom"
    :is="renderAs ?? tag"
    ref="root"
    class="doc-editable"
    :contenteditable="true"
    :data-node-start="node.start"
    :data-tag="tag"
    spellcheck="false"
    v-html="displayHtml"
    @input="onInput"
    @keydown="onKeydown"
    @paste="onPaste"
    @focus="onFocus"
    @blur="onBlur"
  />
  <!-- 含 linkfield：逐 run 渲染，胶囊作为不可编辑行内原子，光标可停两侧（DECISIONS #86） -->
  <component
    v-else
    :is="renderAs ?? tag"
    ref="root"
    class="doc-editable"
    :contenteditable="true"
    :data-node-start="node.start"
    :data-tag="tag"
    spellcheck="false"
    @input="onInput"
    @keydown="onKeydown"
    @paste="onPaste"
    @focus="onFocus"
    @blur="onBlur"
    @click="onAtomClick"
  >
    <template v-for="(run, index) in displayRuns" :key="index">
      <span
        v-if="run.kind === 'linkfield'"
        class="linkfield-atom"
        contenteditable="false"
        data-linkfield-atom="1"
        :data-node-start="run.nodeStart ?? 0"
        :data-markup="run.linkMarkup ?? ''"
      ><LinkFieldChip v-if="atomNode(run)" :node="atomNode(run)!" /></span>
      <span
        v-else-if="run.kind === 'img'"
        class="img-atom"
        contenteditable="false"
        data-img-atom="1"
        :data-node-start="run.nodeStart ?? 0"
        :data-markup="run.linkMarkup ?? ''"
      ><MediaBlock v-if="atomNode(run)" :node="atomNode(run)!" /></span>
      <code v-else-if="run.kind === 'code'" class="inline-code">{{ run.text }}</code>
      <span
        v-else-if="hasStyle(run)"
        :data-txt="1"
        :data-style="JSON.stringify(run.style)"
        :style="styleMap.get(run)"
        >{{ run.text }}</span
      >
      <template v-else>{{ run.text }}</template>
    </template>
  </component>
</template>

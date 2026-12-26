/**
 * 编辑模式的核心引擎（需求 4.9 / 任务书 4.9 / 6.3）
 *
 * 设计原则：
 * - 文档源码仍是唯一真相；所有操作都产出「新源码 + 新解析树」，不碰 DOM；
 * - 每个操作只替换目标节点自己的区间，其余字节原样保留（不做整篇重排）；
 * - 行内样式统一走 `<txt>` 的「样式即属性」模型（需求 5.3.1）；
 * - 渲染层需要的信息（run 列表）也由这里提供，避免两套模型。
 */
import type { DocAttr, DocElement, DocNode, ParsedDoc } from '../types'
import { parseDocument, textContent, walkNodes } from './parser'
import { escapeAttrValue, escapeText } from './text'
import { DEFAULT_THEME, resolveThemeColor, type ThemeConfig } from '../theme'

/* ------------------------------------------------------------------ *
 * 行内内容模型
 * ------------------------------------------------------------------ */

export interface TxtStyle {
  bold?: boolean
  italic?: boolean
  underline?: boolean
  strike?: boolean
  color?: string
  bg?: string
  size?: string
  font?: string
}

export const BOOLEAN_STYLE_KEYS = ['bold', 'italic', 'underline', 'strike'] as const
export const VALUE_STYLE_KEYS = ['color', 'bg', 'size', 'font'] as const
const STYLE_ORDER = ['bold', 'italic', 'underline', 'strike', 'color', 'bg', 'size', 'font'] as const

export type InlineKind = 'text' | 'code' | 'linkfield' | 'img'

export interface InlineRun {
  kind: InlineKind
  text: string
  style: TxtStyle
  /** kind==='linkfield'|'img'：写回源码时使用的原始标签 markup（含全部属性） */
  linkMarkup?: string
  /** kind==='linkfield'|'img'：源节点偏移，渲染时用于定位对应的 DocElement */
  nodeStart?: number
}

/** 行内原子：整体占 1 个偏移单位、不可分割、不与相邻 run 合并（linkfield / img） */
export function isAtomicRun(run: InlineRun): boolean {
  return run.kind === 'linkfield' || run.kind === 'img'
}

/** 可以整体作为「一段文本」编辑的块级标签（含表格单元格 td/th，DECISIONS #92） */
export const INLINE_BLOCK_TAGS = new Set([
  'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li', 'td', 'th'
])
export const HEADING_TAGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6'])
export const LIST_TAGS = new Set(['ul', 'ol'])

function boolAttr(value: string | undefined): boolean | undefined {
  if (value === undefined) return undefined
  if (value === '' || value === '1' || value.toLowerCase() === 'true') return true
  if (value === '0' || value.toLowerCase() === 'false') return false
  return undefined
}

function styleFromAttrs(attrs: DocAttr[]): TxtStyle {
  const style: TxtStyle = {}
  for (const attr of attrs) {
    switch (attr.name) {
      case 'bold':
      case 'italic':
      case 'underline':
      case 'strike': {
        // 显式写 0 表示内层关闭外层同名样式（需求 5.3.1 内层覆盖外层）
        const on = boolAttr(attr.value)
        if (on === true) style[attr.name] = true
        else if (on === false) style[attr.name] = false
        break
      }
      case 'color':
        if (attr.value) style.color = attr.value
        break
      case 'bg':
        if (attr.value) style.bg = attr.value
        break
      case 'size':
        if (attr.value) style.size = attr.value
        break
      case 'font':
        if (attr.value) style.font = attr.value
        break
    }
  }
  return style
}

export function mergeStyle(base: TxtStyle, own: TxtStyle): TxtStyle {
  return { ...base, ...own }
}

export function sameStyle(a: TxtStyle, b: TxtStyle): boolean {
  return STYLE_ORDER.every((key) => {
    if (BOOLEAN_STYLE_KEYS.includes(key as (typeof BOOLEAN_STYLE_KEYS)[number])) {
      return Boolean(a[key as keyof TxtStyle]) === Boolean(b[key as keyof TxtStyle])
    }
    return (a[key as keyof TxtStyle] ?? '') === (b[key as keyof TxtStyle] ?? '')
  })
}

function hasStyle(style: TxtStyle): boolean {
  return STYLE_ORDER.some((key) => Boolean(style[key as keyof TxtStyle]))
}

/* ------------------------------------------------------------------ *
 * 文档树 → runs
 * ------------------------------------------------------------------ */

/**
 * 段落内容是否只由文本 / `<txt>` / 行内 `<code>` / `linkfield` / `img` 行内原子组成（否则不做可视化编辑）。
 * 原子作为不可编辑的整体参与混排：文字仍可编辑，光标可落在原子左右（DECISIONS #86/#92）。
 */
export function isInlineContent(element: DocElement): boolean {
  for (const child of element.children) {
    if (child.type === 'text') continue
    if (child.tag === 'code') continue
    if (child.tag === 'txt' && isInlineContent(child)) continue
    // linkfield / img 只在直接子节点且为自闭合的行内标签时当原子，避免吞掉畸形结构
    if ((child.tag === 'linkfield' || child.tag === 'img') && child.type === 'element' && child.selfClosing) continue
    return false
  }
  return true
}

/**
 * 列表项里第一个块级子元素（ul/ol）的起始偏移；没有则返回 null。
 * Typora 式嵌套列表：li 的文字编辑区止于子列表之前（DECISIONS #119）。
 */
export function listItemChildStart(element: DocElement): number | null {
  if (element.tag !== 'li') return null
  let start: number | null = null
  for (const child of element.children) {
    if (child.type === 'element' && LIST_TAGS.has(child.tag)) {
      if (start === null || child.start < start) start = child.start
    }
  }
  return start
}

/** 把块的子节点摊平成 runs；`<txt>` 属性按「内层覆盖外层」合并（需求 5.3.1）
 *  textOnly=true 时跳过 ul/ol 块级子元素（列表项只编辑自己的文字，DECISIONS #119）
 */
export function runsFromElement(element: DocElement, inherited: TxtStyle = {}, textOnly = false): InlineRun[] {
  const runs: InlineRun[] = []

  function push(run: InlineRun): void {
    if (run.kind === 'text' && run.text === '') return
    const last = runs[runs.length - 1]
    // 原子各带自己的 markup，永不与相邻 run 合并
    if (
      last &&
      last.kind === run.kind &&
      !isAtomicRun(run) &&
      sameStyle(last.style, run.style)
    ) {
      last.text += run.text
      return
    }
    runs.push({
      kind: run.kind,
      text: run.text,
      style: { ...run.style },
      ...(isAtomicRun(run)
        ? { linkMarkup: run.linkMarkup, nodeStart: run.nodeStart }
        : {})
    })
  }

  function walk(nodes: DocNode[], style: TxtStyle): void {
    for (const node of nodes) {
      if (node.type === 'text') {
        push({ kind: 'text', text: node.text, style })
        continue
      }
      // 嵌套列表不并入父项文字：父项编辑区止于子列表之前（DECISIONS #119）
      if (textOnly && node.type === 'element' && LIST_TAGS.has(node.tag)) continue
      if (node.tag === 'txt') {
        walk(node.children, mergeStyle(style, styleFromAttrs(node.attrs)))
        continue
      }
      if (node.tag === 'code') {
        push({ kind: 'code', text: node.raw ?? '', style })
        continue
      }
      if ((node.tag === 'linkfield' || node.tag === 'img') && node.selfClosing) {
        // 行内原子：保留完整开标签源码，显示内容不参与 runs 的文本偏移
        push({
          kind: node.tag,
          text: '',
          style,
          linkMarkup: `<${node.tag}${attrsToMarkup(node.attrs)} />`,
          nodeStart: node.start
        })
        continue
      }
      // 其他标签视为不可结构化编辑的内容：保守地只保留其纯文本
      push({ kind: 'text', text: textContent(node), style })
    }
  }

  walk(element.children, inherited)
  return runs
}

/**
 * 块内可编辑文本长度。行内原子虽无可见文本，但占 **1 个偏移单位**（像一个不可编辑字符），
 * 这样光标在它左侧 / 右侧才是两个不同偏移，回车分段的落点才准确（DECISIONS #87）。
 */
export function runsTextLength(runs: InlineRun[]): number {
  return runs.reduce((sum, run) => sum + (isAtomicRun(run) ? 1 : run.text.length), 0)
}

export function runsPlainText(runs: InlineRun[]): string {
  return runs.map((run) => (isAtomicRun(run) ? '' : run.text)).join('')
}

/* ------------------------------------------------------------------ *
 * runs → 文档源码 / 编辑器 HTML
 * ------------------------------------------------------------------ */

function styleAttrs(style: TxtStyle): string {
  let out = ''
  for (const key of STYLE_ORDER) {
    const value = style[key as keyof TxtStyle]
    if (value === undefined || value === false || value === '') continue
    if (BOOLEAN_STYLE_KEYS.includes(key as (typeof BOOLEAN_STYLE_KEYS)[number])) {
      out += ` ${key}="1"`
    } else {
      out += ` ${key}="${escapeAttrValue(String(value))}"`
    }
  }
  return out
}

/** runs → `.codingdoc` 里的标签文本（只替换块内部区间用） */
export function runsToMarkup(runs: InlineRun[]): string {
  return runs
    .map((run) => {
      // 行内原子（linkfield / img）：原样写回完整标签，不转义、不包 <txt>（DECISIONS #86/#92）
      if (isAtomicRun(run)) return run.linkMarkup ?? ''
      // 行内代码复用 <code>，用 inline="1" 表示（需求 5.4.1）
      const body = run.kind === 'code' ? `<code inline="1">${run.text}</code>` : escapeText(run.text)
      const attrs = styleAttrs(run.style)
      return attrs ? `<txt${attrs}>${body}</txt>` : body
    })
    .join('')
}

export interface StyleRenderResult {
  css: string
  warnings: string[]
}

/** `<txt>` 属性 → CSS：阅读 / 编辑两模式共用同一映射（需求 5.3.1 / 5.3.2） */
export function styleToCss(style: TxtStyle, theme: ThemeConfig = DEFAULT_THEME): StyleRenderResult {
  const decls: string[] = []
  const warnings: string[] = []
  if (style.bold) decls.push('font-weight:700')
  if (style.italic) decls.push('font-style:italic')
  const decorations: string[] = []
  if (style.underline) decorations.push('underline')
  if (style.strike) decorations.push('line-through')
  if (decorations.length > 0) decls.push(`text-decoration:${decorations.join(' ')}`)
  const color = resolveThemeColor(style.color, theme)
  if (color) {
    decls.push(`color:${color.color}`)
    if (color.warning) warnings.push(color.warning)
  }
  const background = resolveThemeColor(style.bg, theme)
  if (background) {
    decls.push(`background:${background.color}`)
    if (background.warning) warnings.push(background.warning)
  }
  if (style.size && /^\d+$/.test(style.size.trim())) decls.push(`font-size:${style.size.trim()}px`)
  if (style.font && /^[\w\u4e00-\u9fa5 ,'-]{1,40}$/.test(style.font.trim())) {
    decls.push(`font-family:${style.font.trim()}`)
  }
  return { css: decls.join(';'), warnings }
}

/** runs → 编辑模式里可编辑块的 HTML（span 携带 data-style，供 DOM → AST 回读） */
export function runsToEditorHtml(runs: InlineRun[], theme: ThemeConfig = DEFAULT_THEME): string {
  return runs
    .map((run) => {
      // linkfield 行内原子：不可编辑的 span，光标可停在它左右两侧（DECISIONS #86）。
      // 显示文本从 label / name 取短名；真实的值编辑与悬浮卡由 LinkFieldChip 挂载。
      if (run.kind === 'linkfield') {
        // 显示文本走 CSS ::before(content:attr(data-label))，DOM 里不放文本节点，
        // 这样 range.toString() 不会把它算进块内偏移，光标在原子左右落点才准确。
        return `<span class="linkfield-atom" contenteditable="false" data-linkfield-atom="1" data-node-start="${
          run.nodeStart ?? 0
        }" data-label="${escapeAttrValue(linkAtomLabel(run.linkMarkup))}" data-markup="${escapeAttrValue(
          run.linkMarkup ?? ''
        )}"></span>`
      }
      // img 行内原子：编辑模式显示成 contenteditable=false 的占位，真实预览由 EditableBlock 挂载
      if (run.kind === 'img') {
        const pathMatch = /path="([^"]*)"/.exec(run.linkMarkup ?? '')
        const path = pathMatch?.[1] ?? ''
        return `<span class="img-atom" contenteditable="false" data-img-atom="1" data-node-start="${
          run.nodeStart ?? 0
        }" data-label="${escapeAttrValue(path.split('/').pop() || '图片')}" data-markup="${escapeAttrValue(
          run.linkMarkup ?? ''
        )}"></span>`
      }
      const body =
        run.kind === 'code'
          ? `<code class="inline-code">${escapeText(run.text)}</code>`
          : escapeText(run.text)
      if (run.kind === 'code' || !hasStyle(run.style)) return body
      const rendered = styleToCss(run.style, theme)
      const data = escapeAttrValue(JSON.stringify(run.style))
      const warning = rendered.warnings.length
        ? ` title="${escapeAttrValue(rendered.warnings.join('；'))}" data-theme-warning="1"`
        : ''
      return `<span data-txt="1" data-style="${data}"${warning} style="${rendered.css}">${body}</span>`
    })
    .join('')
}

/** 从 linkfield 开标签 markup 里取一个短名做原子占位显示（label → name 短名 → 关联字段） */
function linkAtomLabel(markup: string | undefined): string {
  if (!markup) return '关联字段'
  const attr = (name: string): string => {
    const match = new RegExp(`${name}="([^"]*)"`).exec(markup)
    return match?.[1] ?? ''
  }
  const label = attr('label').trim()
  if (label) return label
  const name = attr('name').trim()
  if (!name) return '关联字段'
  const parts = name.split('.')
  return parts[parts.length - 1] || '关联字段'
}

/** 行内代码按钮：把块内 [from, to) 的文本包成 `<code inline="1">`；已是行内代码则还原 */
export function setInlineCode(
  source: string,
  parsed: ParsedDoc,
  nodeStart: number,
  from: number,
  to: number
): EditOutcome {
  const found = locateOrNull(source, parsed, nodeStart)
  if (!found) return unchanged(source)
  const element = found.element
  if (!INLINE_BLOCK_TAGS.has(element.tag) || !isInlineContent(element)) return unchanged(source)

  const runs = runsFromElement(element)
  const total = runsTextLength(runs)
  const start = clamp(from, 0, total)
  const end = clamp(to, 0, total)
  if (start === end) return unchanged(source)

  const [head, tail] = splitRunsAt(runs, start)
  const [middle, rest] = splitRunsAt(tail, end - start)
  const stylable = middle.filter((run) => !isAtomicRun(run))
  const allCode = stylable.length > 0 && stylable.every((run) => run.kind === 'code')
  const converted: InlineRun[] = middle.map((run) =>
    isAtomicRun(run)
      ? { ...run, style: { ...run.style } }
      : {
          kind: allCode ? 'text' : 'code',
          text: run.text,
          style: allCode ? { ...run.style } : {}
        }
  )
  const next = coalesceRuns([...head, ...converted, ...rest])

  const outcome = setBlockRuns(source, parsed, nodeStart, next)
  if (!outcome.changed) return outcome
  return { ...outcome, selection: { from: start, to: end } }
}

/* ------------------------------------------------------------------ *
 * 源码区间工具
 * ------------------------------------------------------------------ */

export interface Located {
  element: DocElement
  parent: DocElement | null
  index: number
}

/** 按节点起始偏移定位（offset 必须来自同一份 parsed） */
export function locateElement(
  nodes: DocNode[],
  start: number,
  parent: DocElement | null = null
): Located | null {
  for (let index = 0; index < nodes.length; index++) {
    const node = nodes[index]
    if (node.type !== 'element') continue
    if (node.start === start) return { element: node, parent, index }
    if (start > node.start && start < node.end) {
      const nested = locateElement(node.children, start, node)
      if (nested) return nested
    }
  }
  return null
}

/** 成对标签的「内部区间」；raw-text / 自闭合返回 null */
export function innerRange(element: DocElement, source: string): { start: number; end: number } | null {
  if (element.selfClosing || element.raw !== undefined) return null
  const close = `</${element.tag}>`
  const end = element.end - close.length
  if (end < element.openEnd) return null
  if (source.slice(end, element.end) !== close) return null
  return { start: element.openEnd, end }
}

export function attrsToMarkup(attrs: DocAttr[]): string {
  let out = ''
  for (const attr of attrs) {
    if (attr.valueStart === attr.valueEnd && !attr.quoted) {
      out += ` ${attr.name}`
    } else {
      out += ` ${attr.name}="${escapeAttrValue(attr.value)}"`
    }
  }
  return out
}

function openTag(element: DocElement, tag: string): string {
  return `<${tag}${attrsToMarkup(element.attrs)}>`
}

/**
 * 只改某个标签的属性列表（悬浮卡里改 linkfield 的 name / path / lang / readwrite，需求 5.9.1）。
 * `value === null` 表示删除该属性；只替换这一个标签的开标签区间，其余字节不动。
 */
export function setElementAttrs(
  source: string,
  parsed: ParsedDoc,
  nodeStart: number,
  patch: Record<string, string | null>
): EditOutcome {
  const found = locateOrNull(source, parsed, nodeStart)
  if (!found) return unchanged(source)
  const element = found.element

  const next: Array<{ name: string; value: string; shorthand: boolean }> = []
  for (const attr of element.attrs) {
    if (!(attr.name in patch)) {
      next.push({ name: attr.name, value: attr.value, shorthand: attr.valueStart === attr.valueEnd && !attr.quoted })
      continue
    }
    const value = patch[attr.name]
    if (value !== null) next.push({ name: attr.name, value, shorthand: false })
  }
  for (const [name, value] of Object.entries(patch)) {
    if (value === null) continue
    if (element.attrs.some((attr) => attr.name === name)) continue
    next.push({ name, value, shorthand: false })
  }

  const same =
    next.length === element.attrs.length &&
    next.every((attr, index) => {
      const old = element.attrs[index]
      return attr.name === old.name && attr.value === old.value
    })
  if (same) return unchanged(source)

  let markup = ''
  for (const attr of next) {
    markup += attr.shorthand ? ` ${attr.name}` : ` ${attr.name}="${escapeAttrValue(attr.value)}"`
  }
  const open = element.selfClosing ? `<${element.tag}${markup} />` : `<${element.tag}${markup}>`
  return {
    source: replaceRange(source, element.start, element.openEnd, open),
    changed: true,
    focusStart: element.start,
    focusOffset: 0
  }
}

/**
 * 替换 raw-text 元素（datadef / datatable / code）的正文区间，开标签与其它节点字节不动。
 * 对 CDATA 元素保留 <![CDATA[ ]]> 包裹（需求 6.4 / 4.9.3）。
 */
export function setElementRaw(
  source: string,
  parsed: ParsedDoc,
  nodeStart: number,
  raw: string
): EditOutcome {
  const found = locateOrNull(source, parsed, nodeStart)
  if (!found) return unchanged(source)
  const element = found.element
  if (element.rawStart === undefined || element.rawEnd === undefined) return unchanged(source)
  // rawStart / rawEnd 对 CDATA 元素已经是 <![CDATA[ ]]> 内部区间，保留包裹、只替换内部
  if (source.slice(element.rawStart, element.rawEnd) === raw) return unchanged(source)
  return {
    source: replaceRange(source, element.rawStart, element.rawEnd, raw),
    changed: true,
    focusStart: element.start,
    focusOffset: 0
  }
}

/** 删除整个元素（含紧随其后的一个换行），用于 datatable 右键「删除该表格」（DECISIONS #142） */
export function removeElement(
  source: string,
  parsed: ParsedDoc,
  nodeStart: number
): EditOutcome {
  const found = locateOrNull(source, parsed, nodeStart)
  if (!found) return unchanged(source)
  const { element } = found
  let end = element.end
  if (source[end] === '\r' && source[end + 1] === '\n') end += 2
  else if (source[end] === '\n') end += 1
  return {
    source: source.slice(0, element.start) + source.slice(end),
    changed: true,
    focusStart: element.start,
    focusOffset: 0
  }
}

function replaceRange(source: string, start: number, end: number, text: string): string {
  return source.slice(0, start) + text + source.slice(end)
}

export interface EditOutcome {
  source: string
  changed: boolean
  /** 操作后建议的光标绝对偏移（源文本） */
  caret?: number
  /** 操作后建议聚焦的块起始偏移 */
  focusStart?: number
  focusOffset?: number
  /** 操作后建议保持的块内选区（不影响文本长度时使用） */
  selection?: { from: number; to: number }
}

function unchanged(source: string): EditOutcome {
  return { source, changed: false }
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}

function locateOrNull(_source: string, parsed: ParsedDoc, nodeStart: number): Located | null {
  return locateElement(parsed.nodes, nodeStart)
}

/* ------------------------------------------------------------------ *
 * 操作：整块文本替换
 * ------------------------------------------------------------------ */

export function setBlockRuns(
  source: string,
  parsed: ParsedDoc,
  nodeStart: number,
  runs: InlineRun[]
): EditOutcome {
  const found = locateOrNull(source, parsed, nodeStart)
  if (!found) return unchanged(source)
  const inner = innerRange(found.element, source)
  if (!inner) return unchanged(source)
  // 嵌套列表的列表项：只替换文字部分，保留子列表（DECISIONS #119）
  const childStart = listItemChildStart(found.element)
  const end = childStart !== null ? childStart : inner.end
  const markup = runsToMarkup(runs)
  if (source.slice(inner.start, end) === markup) return unchanged(source)
  return {
    source: replaceRange(source, inner.start, end, markup),
    changed: true,
    focusStart: nodeStart,
    focusOffset: runsTextLength(runs)
  }
}

/* ------------------------------------------------------------------ *
 * 操作：行内样式
 * ------------------------------------------------------------------ */

function splitRunsAt(runs: InlineRun[], offset: number): [InlineRun[], InlineRun[]] {
  const total = runsTextLength(runs)
  const at = clamp(offset, 0, total)
  const left: InlineRun[] = []
  const right: InlineRun[] = []
  let cursor = 0
  for (const run of runs) {
    const width = isAtomicRun(run) ? 1 : run.text.length
    const runEnd = cursor + width
    if (isAtomicRun(run)) {
      // 原子不可分割：整体落到左侧（切分点在它右边）或右侧（切分点在它左边）
      const target = at >= runEnd ? left : right
      target.push({ ...run, style: { ...run.style } })
    } else if (runEnd <= at) {
      left.push({ ...run, style: { ...run.style } })
    } else if (cursor >= at) {
      right.push({ ...run, style: { ...run.style } })
    } else {
      const cut = at - cursor
      left.push({ kind: run.kind, text: run.text.slice(0, cut), style: { ...run.style } })
      right.push({ kind: run.kind, text: run.text.slice(cut), style: { ...run.style } })
    }
    cursor = runEnd
  }
  return [left, right]
}

function coalesceRuns(runs: InlineRun[]): InlineRun[] {
  const out: InlineRun[] = []
  for (const run of runs) {
    if (run.kind === 'text' && run.text === '') continue
    const last = out[out.length - 1]
    if (
      last &&
      last.kind === run.kind &&
      !isAtomicRun(run) &&
      sameStyle(last.style, run.style)
    ) {
      last.text += run.text
    } else {
      out.push({ ...run, style: { ...run.style } })
    }
  }
  return out
}

function setStyle(style: TxtStyle, patch: TxtStyle): TxtStyle {
  const next: TxtStyle = { ...style }
  for (const key of BOOLEAN_STYLE_KEYS) {
    const value = patch[key]
    if (value === true) next[key] = true
    else if (value === false) delete next[key]
  }
  for (const key of VALUE_STYLE_KEYS) {
    const value = patch[key]
    if (value === undefined) continue
    if (value === '') delete next[key]
    else next[key] = value
  }
  return next
}

/** 布尔样式做开关：选区已全部带该样式时改为移除 */
function resolvePatch(
  runs: InlineRun[],
  from: number,
  to: number,
  patch: TxtStyle
): TxtStyle {
  const resolved: TxtStyle = { ...patch }
  for (const key of BOOLEAN_STYLE_KEYS) {
    if (patch[key] !== true) continue
    const covered = runsInRange(runs, from, to)
    if (covered.length > 0 && covered.every((run) => run.style[key] === true)) {
      resolved[key] = false
    }
  }
  return resolved
}

function runsInRange(runs: InlineRun[], from: number, to: number): InlineRun[] {
  const covered: InlineRun[] = []
  let cursor = 0
  for (const run of runs) {
    const start = cursor
    const end = cursor + (isAtomicRun(run) ? 1 : run.text.length)
    if (!isAtomicRun(run) && end > from && start < to) covered.push(run)
    cursor = end
  }
  return covered
}

/** 给块内 [from, to) 的文本加 / 去样式（需求 4.9.1） */
export function applyInlineStyle(
  source: string,
  parsed: ParsedDoc,
  nodeStart: number,
  from: number,
  to: number,
  patch: TxtStyle
): EditOutcome {
  const found = locateOrNull(source, parsed, nodeStart)
  if (!found) return unchanged(source)
  const element = found.element
  if (!INLINE_BLOCK_TAGS.has(element.tag) || !isInlineContent(element)) return unchanged(source)

  const runs = runsFromElement(element)
  const total = runsTextLength(runs)
  const start = clamp(from, 0, total)
  const end = clamp(to, 0, total)
  if (start === end) return unchanged(source)

  const resolved = resolvePatch(runs, start, end, patch)
  const [head, tail] = splitRunsAt(runs, start)
  const [middle, rest] = splitRunsAt(tail, end - start)
  const next = coalesceRuns([
    ...head,
    ...middle.map((run) =>
      isAtomicRun(run) ? { ...run } : { ...run, style: setStyle(run.style, resolved) }
    ),
    ...rest
  ])

  const outcome = setBlockRuns(source, parsed, nodeStart, next)
  if (!outcome.changed) return outcome
  return { ...outcome, selection: { from: start, to: end } }
}

/** 在块内指定位置插入纯文本（粘贴 / 输入用，继承相邻 run 的样式） */
export function insertText(
  source: string,
  parsed: ParsedDoc,
  nodeStart: number,
  offset: number,
  text: string
): EditOutcome {
  const found = locateOrNull(source, parsed, nodeStart)
  if (!found) return unchanged(source)
  const runs = runsFromElement(found.element)
  const total = runsTextLength(runs)
  const at = clamp(offset, 0, total)
  const [head, tail] = splitRunsAt(runs, at)
  const inherited: TxtStyle = head.length > 0 ? { ...head[head.length - 1].style } : tail.length > 0 ? { ...tail[0].style } : {}
  const next = coalesceRuns([...head, { kind: 'text', text, style: inherited }, ...tail])
  const outcome = setBlockRuns(source, parsed, nodeStart, next)
  if (!outcome.changed) return outcome
  return { ...outcome, focusStart: nodeStart, focusOffset: at + text.length }
}

/* ------------------------------------------------------------------ *
 * 操作：块级（标题 / 段落 / 列表 / 代码块）
 * ------------------------------------------------------------------ */

/** 换块级标签（h1~h6 / p），只替换开闭标签 */
export function setBlockTag(
  source: string,
  parsed: ParsedDoc,
  nodeStart: number,
  tag: string
): EditOutcome {
  const found = locateOrNull(source, parsed, nodeStart)
  if (!found) return unchanged(source)
  const element = found.element
  if (element.tag === tag) return unchanged(source)
  if (!INLINE_BLOCK_TAGS.has(element.tag) || !INLINE_BLOCK_TAGS.has(tag)) return unchanged(source)
  if (!isInlineContent(element)) return unchanged(source)
  const inner = innerRange(element, source)
  if (!inner) return unchanged(source)

  let next = replaceRange(source, inner.end, element.end, `</${tag}>`)
  next = replaceRange(next, element.start, element.openEnd, openTag(element, tag))
  return { source: next, changed: true, focusStart: element.start, focusOffset: 0 }
}

/** 段落 / 标题 → 代码块（内容转成纯文本，样式不再保留） */
export function setBlockAsCode(
  source: string,
  parsed: ParsedDoc,
  nodeStart: number,
  lang: string
): EditOutcome {
  const found = locateOrNull(source, parsed, nodeStart)
  if (!found) return unchanged(source)
  const element = found.element
  if (element.tag === 'code') return unchanged(source)
  if (!INLINE_BLOCK_TAGS.has(element.tag) || !isInlineContent(element)) return unchanged(source)
  const text = runsPlainText(runsFromElement(element))
  const replacement = `<code lang="${escapeAttrValue(lang || 'text')}"><![CDATA[${text}]]></code>`
  return {
    source: replaceRange(source, element.start, element.end, replacement),
    changed: true,
    focusStart: element.start,
    focusOffset: 0
  }
}

/**
 * 列表开关（需求 4.9.1 块级「无序 / 有序列表」）：
 * - 段落 / 标题 → 包成一个列表（单项）；
 * - 列表项 → 转回段落；多列表项时把列表拆成「前段列表 + 段落 + 后段列表」；
 * - 另一种列表的子项 → 只切换父列表标签（ul ↔ ol）。
 */
export function toggleList(
  source: string,
  parsed: ParsedDoc,
  nodeStart: number,
  kind: 'ul' | 'ol'
): EditOutcome {
  const found = locateOrNull(source, parsed, nodeStart)
  if (!found) return unchanged(source)
  const element = found.element

  if (INLINE_BLOCK_TAGS.has(element.tag) && element.tag !== 'li') {
    const inner = innerRange(element, source)
    if (!inner || !isInlineContent(element)) return unchanged(source)
    const body = source.slice(inner.start, inner.end)
    const replacement = `<${kind}>\n<li>${body}</li>\n</${kind}>`
    return {
      source: replaceRange(source, element.start, element.end, replacement),
      changed: true,
      focusStart: element.start + `<${kind}>\n<li>`.length,
      focusOffset: 0
    }
  }

  if (element.tag !== 'li') return unchanged(source)
  const parent = found.parent
  if (!parent || !LIST_TAGS.has(parent.tag)) return unchanged(source)

  const inner = innerRange(element, source)
  if (!inner || !isInlineContent(element)) return unchanged(source)
  const body = source.slice(inner.start, inner.end)

  // 同一种列表 → 退出列表
  if (parent.tag === kind) {
    const items = parent.children.filter(
      (child): child is DocElement => child.type === 'element' && child.tag === 'li'
    )
    const index = items.findIndex((item) => item.start === element.start)
    if (index === -1) return unchanged(source)

    if (items.length === 1) {
      return {
        source: replaceRange(source, parent.start, parent.end, `<p>${body}</p>`),
        changed: true,
        focusStart: parent.start,
        focusOffset: 0
      }
    }

    const before = items.slice(0, index).map((item) => source.slice(item.start, item.end)).join('\n')
    const after = items.slice(index + 1).map((item) => source.slice(item.start, item.end)).join('\n')
    let replacement = ''
    if (before) replacement += `<${parent.tag}>\n${before}\n</${parent.tag}>\n`
    const paragraphAt = parent.start + replacement.length
    replacement += `<p>${body}</p>`
    if (after) replacement += `\n<${parent.tag}>\n${after}\n</${parent.tag}>`
    return {
      source: replaceRange(source, parent.start, parent.end, replacement),
      changed: true,
      focusStart: paragraphAt,
      focusOffset: 0
    }
  }

  // 另一种列表 → 切换父列表标签
  const parentInner = innerRange(parent, source)
  if (!parentInner) return unchanged(source)
  let next = replaceRange(source, parentInner.end, parent.end, `</${kind}>`)
  next = replaceRange(next, parent.start, parent.openEnd, openTag(parent, kind))
  return { source: next, changed: true, focusStart: element.start, focusOffset: 0 }
}

/* ------------------------------------------------------------------ *
 * 操作：回车分段 / 插入骨架
 * ------------------------------------------------------------------ */

/**
 * 在块内 offset 处回车分段（需求 4.9.3）。
 * `between` 不为空时，会在两段之间插入一段骨架（插入菜单用）。
 */
export function splitBlock(
  source: string,
  parsed: ParsedDoc,
  nodeStart: number,
  offset: number,
  between = ''
): EditOutcome {
  const found = locateOrNull(source, parsed, nodeStart)
  if (!found) return unchanged(source)
  const element = found.element
  if (!INLINE_BLOCK_TAGS.has(element.tag) || !isInlineContent(element)) return unchanged(source)
  const inner = innerRange(element, source)
  if (!inner) return unchanged(source)

  const runs = runsFromElement(element)
  const total = runsTextLength(runs)
  const at = clamp(offset, 0, total)
  const [head, tail] = splitRunsAt(runs, at)
  const left = runsToMarkup(head)
  const right = runsToMarkup(tail)
  const close = `</${element.tag}>`
  const open = openTag(element, element.tag)
  const gap = between ? `\n${between}\n` : '\n'

  const replacement = left + close + gap + open + right
  const newBlockStart = inner.start + left.length + close.length + gap.length
  return {
    source: replaceRange(source, inner.start, inner.end, replacement),
    changed: true,
    caret: newBlockStart,
    focusStart: newBlockStart,
    focusOffset: 0
  }
}

/**
 * 删掉一个**空的可编辑块**（回车分段后按 Backspace 删掉这一行）。
 * 只移除该块与紧邻的一个分隔换行，其余字节不动；光标建议回上一块末尾。
 * 非空块 / 含子标签的块不动，避免误删关联标签或把两段文字连在一起。
 */
/* ------------------------------------------------------------------ *
 * 富文本表格结构操作（DECISIONS #92）：按 tr/th/td 区间改源码
 * ------------------------------------------------------------------ */

/** 找到 nodeStart 所在的 table 元素 */
function findTable(parsed: ParsedDoc, nodeStart: number): DocElement | null {
  for (const node of parsed.nodes) {
    if (node.type !== 'element' || node.tag !== 'table') continue
    if (node.start <= nodeStart && nodeStart <= node.end) return node
  }
  return null
}

/** table 的直接 tr 子元素（按源码顺序） */
function tableRows(table: DocElement): DocElement[] {
  return table.children.filter(
    (node): node is DocElement => node.type === 'element' && node.tag === 'tr'
  )
}

/** tr 的直接 th/td 单元格 */
function rowCells(row: DocElement): DocElement[] {
  return row.children.filter(
    (node): node is DocElement =>
      node.type === 'element' && (node.tag === 'th' || node.tag === 'td')
  )
}

/** 单元格 nodeStart → 所在 table / 行索引 / 列索引（右键菜单定位，DECISIONS #94） */
function locateCell(parsed: ParsedDoc, cellStart: number): {
  table: DocElement
  rows: DocElement[]
  rowIndex: number
  colIndex: number
} | null {
  for (const node of parsed.nodes) {
    if (node.type !== 'element' || node.tag !== 'table') continue
    if (cellStart < node.start || cellStart > node.end) continue
    const rows = tableRows(node)
    const rowIndex = rows.findIndex((row) => cellStart >= row.start && cellStart <= row.end)
    if (rowIndex < 0) return null
    const cells = rowCells(rows[rowIndex])
    const colIndex = cells.findIndex((cell) => cell.start === cellStart)
    if (colIndex < 0) return null
    return { table: node, rows, rowIndex, colIndex }
  }
  return null
}

/** 构造一行空行标记（列数取自现有行，单元格标签随参考行） */
function emptyRowMarkup(rows: DocElement[], rowIndex: number, indent: string): string {
  const colCount = rows.length ? rowCells(rows[rowIndex] ?? rows[0]).length : 2
  const refCells = rows.length ? rowCells(rows[rowIndex] ?? rows[0]) : []
  const tag = refCells.some((c) => c.tag === 'th') ? 'th' : 'td'
  return `${indent}<tr>${Array.from({ length: colCount }, () => `<${tag}>内容</${tag}>`).join('')}</tr>`
}

/** 取某行行首的缩进 */
function rowIndent(source: string, row: DocElement | undefined): string {
  if (!row) return '  '
  return /^[ \t]*/.exec(source.slice(row.start))?.[0] ?? ''
}

/** 给 table 追加一行（复制现有列数，表头行追加 th、数据行追加 td） */
export function insertTableRow(
  source: string,
  parsed: ParsedDoc,
  nodeStart: number
): EditOutcome {
  const table = findTable(parsed, nodeStart)
  if (!table) return unchanged(source)
  const rows = tableRows(table)
  const colCount = rows.length ? rowCells(rows[0]).length : 2
  const indent = /^[ \t]*/.exec(source.slice(rows[0]?.start ?? table.start))?.[0] ?? '  '
  const isHeaderRow = rows.length > 0 && rowCells(rows[0]).some((c) => c.tag === 'th')
  const cellTag = isHeaderRow && rows.length === 1 ? 'th' : 'td'
  const rowMarkup = `${indent}<tr>${Array.from({ length: colCount }, () => `<${cellTag}>内容</${cellTag}>`).join('')}</tr>`
  // 插在最后一个 tr 之后（保留其后换行）
  const last = rows[rows.length - 1]
  const at = last ? last.end : table.openEnd
  return {
    source: replaceRange(source, at, at, `\n${rowMarkup}`),
    changed: true,
    focusStart: table.start
  }
}

/** 给 table 追加一列（每个 tr 追加一个单元格） */
export function insertTableColumn(
  source: string,
  parsed: ParsedDoc,
  nodeStart: number
): EditOutcome {
  const table = findTable(parsed, nodeStart)
  if (!table) return unchanged(source)
  const rows = tableRows(table)
  if (rows.length === 0) return unchanged(source)
  // 倒序替换，避免偏移漂移
  const edits = rows.map((row) => {
    const cells = rowCells(row)
    const tag = cells.length && cells[0].tag === 'th' ? 'th' : 'td'
    return { at: row.end, text: `<${tag}>内容</${tag}>` }
  })
  let next = source
  for (const edit of edits.sort((a, b) => b.at - a.at)) {
    next = replaceRange(next, edit.at, edit.at, edit.text)
  }
  return { source: next, changed: true, focusStart: table.start }
}

/** 删除 table 的第 rowIndex 行 */
export function removeTableRow(
  source: string,
  parsed: ParsedDoc,
  nodeStart: number,
  rowIndex: number
): EditOutcome {
  const table = findTable(parsed, nodeStart)
  if (!table) return unchanged(source)
  const rows = tableRows(table)
  const row = rows[rowIndex]
  if (!row || rows.length <= 1) return unchanged(source)
  let from = row.start
  // 吞掉行首缩进
  const lineStart = source.lastIndexOf('\n', from - 1) + 1
  if (/^[ \t]*$/.test(source.slice(lineStart, from))) from = lineStart
  let to = row.end
  const after = /^[ \t]*\r?\n/.exec(source.slice(to))
  if (after) to += after[0].length
  return { source: replaceRange(source, from, to, ''), changed: true, focusStart: table.start }
}

/** 删除 table 的第 colIndex 列 */
export function removeTableColumn(
  source: string,
  parsed: ParsedDoc,
  nodeStart: number,
  colIndex: number
): EditOutcome {
  const table = findTable(parsed, nodeStart)
  if (!table) return unchanged(source)
  const rows = tableRows(table)
  if (rows.length === 0) return unchanged(source)
  const edits: Array<{ from: number; to: number }> = []
  for (const row of rows) {
    const cells = rowCells(row)
    if (cells.length <= 1) continue
    const cell = cells[colIndex]
    if (cell) edits.push({ from: cell.start, to: cell.end })
  }
  if (edits.length === 0) return unchanged(source)
  let next = source
  for (const edit of edits.sort((a, b) => b.from - a.from)) {
    next = replaceRange(next, edit.from, edit.to, '')
  }
  return { source: next, changed: true, focusStart: table.start }
}

/* ------------------------------------------------------------------ *
 * 表格右键菜单操作（DECISIONS #94）：全部按「右键单元格」定位行 / 列
 * ------------------------------------------------------------------ */

/** 在右键行的上方 / 下方插入一行 */
export function insertTableRowAt(
  source: string,
  parsed: ParsedDoc,
  cellStart: number,
  where: 'above' | 'below'
): EditOutcome {
  const loc = locateCell(parsed, cellStart)
  if (!loc) return unchanged(source)
  const row = loc.rows[loc.rowIndex]
  const indent = rowIndent(source, row)
  const rowTag = emptyRowMarkup(loc.rows, loc.rowIndex, '').replace(/^<tr>|<\/tr>$/g, '')
  const trMarkup = `${indent}<tr>${rowTag}</tr>`
  if (where === 'above') {
    // 插到该行行首（含缩进）之前，自带换行
    const lineStart = source.lastIndexOf('\n', row.start - 1) + 1
    return {
      source: replaceRange(source, lineStart, lineStart, `${trMarkup}\n`),
      changed: true,
      focusStart: loc.table.start
    }
  }
  // 插到该行结束之后（连同其后换行一起跳过，插在下一行之前）
  const after = /^[ \t]*\r?\n/.exec(source.slice(row.end))
  const at = row.end + (after ? after[0].length : 0)
  return {
    source: replaceRange(source, at, at, `${trMarkup}\n`),
    changed: true,
    focusStart: loc.table.start
  }
}

/** 在右键列的左侧 / 右侧插入一列 */
export function insertTableColumnAt(
  source: string,
  parsed: ParsedDoc,
  cellStart: number,
  where: 'left' | 'right'
): EditOutcome {
  const loc = locateCell(parsed, cellStart)
  if (!loc) return unchanged(source)
  const edits = loc.rows.map((row) => {
    const cells = rowCells(row)
    const tag = cells.length && cells[0].tag === 'th' ? 'th' : 'td'
    const anchor = cells[loc.colIndex] ?? cells[cells.length - 1]
    if (!anchor) return null
    const at = where === 'left' ? anchor.start : anchor.end
    return { at, text: `<${tag}>内容</${tag}>` }
  }).filter((e): e is { at: number; text: string } => e !== null)
  if (edits.length === 0) return unchanged(source)
  let next = source
  for (const edit of edits.sort((a, b) => b.at - a.at)) {
    next = replaceRange(next, edit.at, edit.at, edit.text)
  }
  return { source: next, changed: true, focusStart: loc.table.start }
}

/** 上移 / 下移右键所在行（交换两个 tr 的整段源码） */
export function moveTableRow(
  source: string,
  parsed: ParsedDoc,
  cellStart: number,
  dir: 'up' | 'down'
): EditOutcome {
  const loc = locateCell(parsed, cellStart)
  if (!loc) return unchanged(source)
  const from = loc.rowIndex
  const to = dir === 'up' ? from - 1 : from + 1
  if (to < 0 || to >= loc.rows.length) return unchanged(source)
  const a = loc.rows[from]
  const b = loc.rows[to]
  const textA = source.slice(a.start, a.end)
  const textB = source.slice(b.start, b.end)
  // 两段区间倒序替换，避免漂移
  const edits = [
    { from: a.start, to: a.end, text: textB },
    { from: b.start, to: b.end, text: textA }
  ].sort((x, y) => y.from - x.from)
  let next = source
  for (const edit of edits) next = replaceRange(next, edit.from, edit.to, edit.text)
  return { source: next, changed: true, focusStart: loc.table.start }
}

/** 左移 / 右移右键所在列（逐行交换两个单元格的整段源码） */
export function moveTableColumn(
  source: string,
  parsed: ParsedDoc,
  cellStart: number,
  dir: 'left' | 'right'
): EditOutcome {
  const loc = locateCell(parsed, cellStart)
  if (!loc) return unchanged(source)
  const from = loc.colIndex
  const to = dir === 'left' ? from - 1 : from + 1
  if (to < 0) return unchanged(source)
  const edits: Array<{ from: number; to: number; text: string }> = []
  for (const row of loc.rows) {
    const cells = rowCells(row)
    const a = cells[from]
    const b = cells[to]
    if (!a || !b) continue
    edits.push({ from: a.start, to: a.end, text: source.slice(b.start, b.end) })
    edits.push({ from: b.start, to: b.end, text: source.slice(a.start, a.end) })
  }
  if (edits.length === 0) return unchanged(source)
  let next = source
  for (const edit of edits.sort((x, y) => y.from - x.from)) {
    next = replaceRange(next, edit.from, edit.to, edit.text)
  }
  return { source: next, changed: true, focusStart: loc.table.start }
}

/** 删除右键所在行 */
export function removeTableRowAt(
  source: string,
  parsed: ParsedDoc,
  cellStart: number
): EditOutcome {
  const loc = locateCell(parsed, cellStart)
  if (!loc) return unchanged(source)
  return removeTableRow(source, parsed, loc.table.start, loc.rowIndex)
}

/** 删除右键所在列 */
export function removeTableColumnAt(
  source: string,
  parsed: ParsedDoc,
  cellStart: number
): EditOutcome {
  const loc = locateCell(parsed, cellStart)
  if (!loc) return unchanged(source)
  return removeTableColumn(source, parsed, loc.table.start, loc.colIndex)
}

/** 删除整个 table（连同其后换行） */
export function removeTable(
  source: string,
  parsed: ParsedDoc,
  cellStart: number
): EditOutcome {
  const loc = locateCell(parsed, cellStart)
  if (!loc) return unchanged(source)
  const table = loc.table
  let to = table.end
  const after = /^[ \t]*\r?\n/.exec(source.slice(to))
  if (after) to += after[0].length
  return { source: replaceRange(source, table.start, to, ''), changed: true }
}

/**
 * 块首 Backspace：把当前可编辑块并入**紧邻的上一块**（DECISIONS #89）。
 * 只在光标位于块首、且上一块是相邻的可编辑块时生效；内容按 runs 拼接，linkfield 原子原样保留。
 * 合并后光标落在「上一块原文末尾」，即两段内容的接缝处。
 */
export function mergeWithPrevBlock(
  source: string,
  parsed: ParsedDoc,
  nodeStart: number
): EditOutcome {
  const found = locateOrNull(source, parsed, nodeStart)
  if (!found) return unchanged(source)
  const element = found.element
  if (!INLINE_BLOCK_TAGS.has(element.tag) || !isInlineContent(element)) return unchanged(source)

  // 找紧邻的前一个可编辑块（中间只允许空白 / 换行，不能有别的块或注释）
  const prevRef: { node: DocElement | null } = { node: null }
  walkNodes(parsed.nodes, (node) => {
    if (node.type !== 'element' || node.start >= element.start) return
    if (!INLINE_BLOCK_TAGS.has(node.tag) || !isInlineContent(node)) return
    if (!prevRef.node || node.start > prevRef.node.start) prevRef.node = node
  })
  const prev = prevRef.node
  if (!prev) return unchanged(source)
  const gap = source.slice(prev.end, element.start)
  if (!/^[ \t\r\n]*$/.test(gap)) return unchanged(source)

  const prevInner = innerRange(prev, source)
  const curInner = innerRange(element, source)
  if (!prevInner || !curInner) return unchanged(source)

  const mergedRuns = [
    ...runsFromElement(prev),
    ...runsFromElement(element)
  ]
  const mergedMarkup = runsToMarkup(coalesceRuns(mergedRuns))
  const open = openTag(prev, prev.tag)
  const close = `</${prev.tag}>`
  const replacement = open + mergedMarkup + close

  return {
    source: replaceRange(source, prev.start, element.end, replacement),
    changed: true,
    focusStart: prev.start,
    focusOffset: runsTextLength(runsFromElement(prev))
  }
}

/**
 * 列表项 Tab 缩进（DECISIONS #118）：把当前 li 移进前一个兄弟 li，形成子列表。
 * - 前一个 li 已有 ul/ol 子列表：把当前 li 追加到该子列表末尾；
 * - 否则新建一个与父列表同标签的子列表包住当前 li。
 * 当前 li 是首项 / 不在列表里 / 父级不是列表 → 原样返回。
 * 用倒序替换（先删靠后的当前 li，再改靠前的前一项）避免偏移漂移。
 */
export function indentListItem(
  source: string,
  parsed: ParsedDoc,
  nodeStart: number
): EditOutcome {
  const found = locateOrNull(source, parsed, nodeStart)
  if (!found) return unchanged(source)
  const element = found.element
  if (element.tag !== 'li') return unchanged(source)
  const parent = found.parent
  if (!parent || !LIST_TAGS.has(parent.tag)) return unchanged(source)
  if (!isInlineContent(element)) return unchanged(source)

  // 前一个兄弟 li（parent.children 里按源码顺序，跳过空白文本节点）
  let prev: DocElement | null = null
  for (const child of parent.children) {
    if (child.type !== 'element' || child.tag !== 'li') continue
    if (child.start >= element.start) break
    prev = child
  }
  if (!prev) return unchanged(source) // 首项无法缩进

  const currentMarkup = source.slice(element.start, element.end) // <li>...</li>

  // 删除当前 li 整行：吞前导缩进 + 块后换行（块在末尾则吃块前换行），沿用 removeEmptyBlock 规则
  let from = element.start
  let to = element.end
  const lineStart = source.lastIndexOf('\n', from - 1) + 1
  if (/^[ \t]*$/.test(source.slice(lineStart, from))) from = lineStart
  const after = /^[ \t]*\r?\n/.exec(source.slice(to))
  if (after) to += after[0].length
  else {
    const before = /\r?\n[ \t]*$/.exec(source.slice(0, from))
    if (before) from -= before[0].length
  }

  // 前一个 li 里已有的子列表（ul/ol）
  const subList = prev.children.find(
    (child): child is DocElement => child.type === 'element' && LIST_TAGS.has(child.tag)
  )
  // 先删当前 li（位置靠后）
  let next = replaceRange(source, from, to, '')

  let focusStart: number
  if (subList) {
    // 追加到已有子列表末尾（在 </ul> 前）
    const closeTag = `</${subList.tag}>`
    const insertAt = subList.end - closeTag.length
    next = replaceRange(next, insertAt, insertAt, currentMarkup)
    focusStart = insertAt
  } else {
    // 新建子列表插入前一个 li 的 </li> 前
    const closeTag = `</${prev.tag}>`
    const insertAt = prev.end - closeTag.length
    const subTag = parent.tag
    next = replaceRange(next, insertAt, insertAt, `<${subTag}>${currentMarkup}</${subTag}>`)
    focusStart = insertAt + subTag.length + 2 // `<${subTag}>`.length
  }

  return {
    source: next,
    changed: true,
    focusStart,
    focusOffset: 0
  }
}

export function removeEmptyBlock(
  source: string,
  parsed: ParsedDoc,
  nodeStart: number
): EditOutcome {
  const found = locateOrNull(source, parsed, nodeStart)
  if (!found) return unchanged(source)
  const element = found.element
  if (!INLINE_BLOCK_TAGS.has(element.tag)) return unchanged(source)
  if (element.children.length > 0) return unchanged(source)
  const inner = innerRange(element, source)
  if (!inner) return unchanged(source)
  const body = source.slice(inner.start, inner.end).replace(/&nbsp;/g, ' ')
  if (body.trim() !== '' || /[\u200b\u200c\u200d\ufeff]/.test(body)) return unchanged(source)

  let from = element.start
  let to = element.end
  // 整行删除：先吞掉块所在行的前导缩进（列表项有缩进）
  const lineStart = source.lastIndexOf('\n', from - 1) + 1
  if (/^[ \t]*$/.test(source.slice(lineStart, from))) from = lineStart
  // 再吃掉块后的换行；块在文末时改吃块前的换行，避免留下空行
  const after = /^[ \t]*\r?\n/.exec(source.slice(to))
  if (after) to += after[0].length
  else {
    const before = /\r?\n[ \t]*$/.exec(source.slice(0, from))
    if (before) from -= before[0].length
  }

  const previous: { node: DocElement | null } = { node: null }
  walkNodes(parsed.nodes, (node) => {
    if (node.type !== 'element' || node.start >= element.start) return
    if (!INLINE_BLOCK_TAGS.has(node.tag) || !isInlineContent(node)) return
    if (!previous.node || node.start > previous.node.start) previous.node = node
  })

  return {
    source: replaceRange(source, from, to, ''),
    changed: true,
    focusStart: previous.node ? previous.node.start : 0,
    focusOffset: previous.node ? textContent(previous.node).length : 0
  }
}

/**
 * 行内骨架插入：把标签直接塞进当前块的光标位置，前后文字留在同一段。
 * 用于 linkfield / `<code inline="1">`——它们本身就是行内元素，拆段会变成独占一行（DECISIONS #85）。
 * 含 linkfield 的段现在是可编辑块（DECISIONS #86），插入后仍是行内原子混排。
 */
function insertInlineSnippet(
  source: string,
  parsed: ParsedDoc,
  target: { nodeStart: number; offset: number },
  snippet: string
): EditOutcome | null {
  const found = locateOrNull(source, parsed, target.nodeStart)
  if (!found) return null
  const element = found.element
  if (!INLINE_BLOCK_TAGS.has(element.tag) || !isInlineContent(element)) return null
  const inner = innerRange(element, source)
  if (!inner) return null

  const runs = runsFromElement(element)
  const at = clamp(target.offset, 0, runsTextLength(runs))
  const [head, tail] = splitRunsAt(runs, at)
  const left = runsToMarkup(head)
  const right = runsToMarkup(tail)
  return {
    source: replaceRange(source, inner.start, inner.end, `${left}${snippet}${right}`),
    changed: true,
    caret: inner.start + left.length + snippet.length
  }
}

/** 在光标处（或文末）插入一段标签骨架；inline=true 时不拆段，直接混排进当前行 */
export function insertSkeleton(
  source: string,
  parsed: ParsedDoc,
  snippet: string,
  target: { nodeStart: number; offset: number } | null,
  inline = false
): EditOutcome {
  if (target) {
    if (inline) {
      const outcome = insertInlineSnippet(source, parsed, target, snippet)
      if (outcome) return outcome
    } else {
      const found = locateOrNull(source, parsed, target.nodeStart)
      if (found && INLINE_BLOCK_TAGS.has(found.element.tag) && isInlineContent(found.element)) {
        const outcome = splitBlock(source, parsed, target.nodeStart, target.offset, snippet)
        if (outcome.changed) return outcome
      }
    }
  }
  const prefix = source.length === 0 || source.endsWith('\n') ? '' : '\n'
  const suffix = source.length === 0 && snippet.endsWith('\n') ? '' : '\n'
  const next = source + prefix + snippet + suffix
  return { source: next, changed: true, caret: next.length }
}

/* ------------------------------------------------------------------ *
 * 便捷：源码 + 新解析树
 * ------------------------------------------------------------------ */

export function applyAndParse(
  source: string,
  mutate: (parsed: ParsedDoc) => EditOutcome
): EditOutcome {
  const outcome = mutate(parseDocument(source))
  if (!outcome.changed) return outcome
  return outcome
}

/** 编辑器当前文本相对块的位置（供 UI 计算选区） */
export function textOffsetOf(element: DocElement, child: DocNode): number {
  return element.children.slice(0, element.children.indexOf(child)).reduce((sum, node) => {
    return sum + (node.type === 'text' ? node.text.length : (node.raw ?? textContent(node)).length)
  }, 0)
}

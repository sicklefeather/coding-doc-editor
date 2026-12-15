/**
 * 大纲提取（需求 4.8.3）
 *
 * 只取当前活动 `.codingdoc` 的 `<h1>`~`<h6>`，按出现顺序构建层级；
 * 标题文本取标签内纯文本，重复标题不去重。
 */
import { parseDocument, textContent, walkNodes } from '../doc/parser'
import type { DocNode } from '../types'

export interface OutlineItem {
  level: number
  text: string
  /** 标签在源码中的起始偏移（用于阅读模式跳转） */
  start: number
  /** 源码行号（从 1 开始，用于源代码模式跳转） */
  line: number
  children: OutlineItem[]
}

const HEADING_RE = /^h([1-6])$/

function lineOf(source: string, offset: number): number {
  let line = 1
  for (let i = 0; i < offset && i < source.length; i++) {
    if (source[i] === '\n') line++
  }
  return line
}

export function extractOutline(source: string): OutlineItem[] {
  const flat: OutlineItem[] = []

  walkNodes(parseDocument(source).nodes, (node: DocNode) => {
    if (node.type !== 'element') return
    const match = HEADING_RE.exec(node.tag)
    if (!match) return
    flat.push({
      level: Number(match[1]),
      text: textContent(node).replace(/\s+/g, ' ').trim(),
      start: node.start,
      line: lineOf(source, node.start),
      children: []
    })
  })

  // 按层级挂树：h3 挂到最近的 h1/h2 下
  const roots: OutlineItem[] = []
  const stack: OutlineItem[] = []
  for (const item of flat) {
    while (stack.length > 0 && stack[stack.length - 1].level >= item.level) stack.pop()
    if (stack.length > 0) stack[stack.length - 1].children.push(item)
    else roots.push(item)
    stack.push(item)
  }
  return roots
}

export interface FlatOutlineItem {
  item: OutlineItem
  depth: number
  hasChildren: boolean
  collapsed: boolean
}

/** 按折叠状态压平，供大纲列表渲染（折叠的节点不展开子项） */
export function flattenOutline(items: OutlineItem[], collapsed: Set<number>, depth = 0): FlatOutlineItem[] {
  const output: FlatOutlineItem[] = []
  for (const item of items) {
    const isCollapsed = collapsed.has(item.start)
    output.push({
      item,
      depth,
      hasChildren: item.children.length > 0,
      collapsed: isCollapsed
    })
    if (item.children.length > 0 && !isCollapsed) {
      output.push(...flattenOutline(item.children, collapsed, depth + 1))
    }
  }
  return output
}

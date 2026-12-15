/**
 * 编辑模式的 DOM 光标 / 选区工具（需求 4.9.1 / 4.9.3）
 *
 * 渲染层用 contenteditable 承载输入，这里负责把浏览器选区换算成「块内纯文本偏移」，
 * 以及结构变化后把光标放回指定偏移。DOM 只是输入缓冲，AST 才是真相。
 */

/** 一个块内的选区：偏移按块内纯文本字符数计 */
export interface BlockSelection {
  nodeStart: number
  from: number
  to: number
  /** 浏览器选区跨了多个块（调用方只处理第一块并提示） */
  cross: boolean
}

function parentElementOf(node: Node | null): HTMLElement | null {
  if (!node) return null
  if (node.nodeType === Node.ELEMENT_NODE) return node as HTMLElement
  return node.parentElement
}

/** 最近的「可编辑块」元素（带 data-node-start 的可编辑节点） */
export function closestEditableBlock(node: Node | null): HTMLElement | null {
  const element = parentElementOf(node)
  return element?.closest<HTMLElement>('[data-node-start][contenteditable]') ?? null
}

/** 节点是否位于不可编辑原子（linkfield 胶囊等内容）内部：这类文本不计入块内偏移 */
function inAtomic(node: Node, root: HTMLElement): boolean {
  let current: Node | null = node.nodeType === Node.ELEMENT_NODE ? node : node.parentNode
  while (current && current !== root) {
    if (
      current.nodeType === Node.ELEMENT_NODE &&
      (current as HTMLElement).getAttribute('contenteditable') === 'false'
    ) {
      return true
    }
    current = current.parentNode
  }
  return false
}

/** 是否行内原子（linkfield / img，占 1 个偏移单位，像一个不可编辑字符） */
function isAtom(node: Node): boolean {
  if (node.nodeType !== Node.ELEMENT_NODE) return false
  const el = node as HTMLElement
  return el.getAttribute('data-linkfield-atom') === '1' || el.getAttribute('data-img-atom') === '1'
}

/** 只统计可编辑文本的字符数；linkfield 原子记 1，其余 contenteditable=false 子树跳过 */
function editableTextLength(node: Node, root: HTMLElement): number {
  if (isAtom(node)) return 1
  if (node.nodeType === Node.TEXT_NODE) {
    if (inAtomic(node, root)) return 0
    return (node.textContent ?? '').replace(/\u00a0/g, ' ').length
  }
  if (node.nodeType === Node.ELEMENT_NODE) {
    const el = node as HTMLElement
    if (el !== root && el.getAttribute('contenteditable') === 'false') return 0
    let total = 0
    for (const child of Array.from(el.childNodes)) total += editableTextLength(child, root)
    return total
  }
  return 0
}

/** 从块开头到 (container, offset) 的纯文本长度（linkfield 原子记 1，忽略其内部结构） */
export function textOffsetOfPoint(root: HTMLElement, container: Node, offset: number): number {
  // container 落在原子内部时不应发生；退回 0，避免把胶囊文本算进偏移
  if (inAtomic(container, root)) return 0

  // 手动按 DOM 顺序累加：文本节点计字符数，linkfield 原子计 1，原子内部文本跳过。
  // 元素 container 时按 childNodes[offset] 为界——Vue 插的空文本 / 注释锚点长度为 0，不影响。
  let total = 0
  const walk = (node: Node): boolean => {
    if (isAtom(node)) {
      total += 1
      return false
    }
    if (node === container) {
      if (node.nodeType === Node.TEXT_NODE) {
        total += offset
      } else {
        for (let i = 0; i < offset && i < node.childNodes.length; i++) {
          total += editableTextLength(node.childNodes[i], root)
        }
      }
      return true
    }
    if (node.nodeType === Node.TEXT_NODE) {
      total += editableTextLength(node, root)
      return false
    }
    for (const child of Array.from(node.childNodes)) {
      if (walk(child)) return true
    }
    return false
  }
  walk(root)
  return total
}

export function textLengthOfElement(root: HTMLElement): number {
  return editableTextLength(root, root)
}

/** 读取当前选区；不在可编辑块内时返回 null */
export function readBlockSelection(): BlockSelection | null {
  const selection = window.getSelection()
  if (!selection || selection.rangeCount === 0) return null
  const range = selection.getRangeAt(0)
  const startBlock = closestEditableBlock(range.startContainer)
  if (!startBlock) return null
  const nodeStart = Number(startBlock.dataset.nodeStart)
  if (Number.isNaN(nodeStart)) return null

  const start = textOffsetOfPoint(startBlock, range.startContainer, range.startOffset)
  const endBlock = closestEditableBlock(range.endContainer)
  if (!endBlock || endBlock !== startBlock) {
    return {
      nodeStart,
      from: Math.min(start, textLengthOfElement(startBlock)),
      to: textLengthOfElement(startBlock),
      cross: Boolean(endBlock && endBlock !== startBlock)
    }
  }

  const end = textOffsetOfPoint(endBlock, range.endContainer, range.endOffset)
  return { nodeStart, from: Math.min(start, end), to: Math.max(start, end), cross: false }
}

/** 把光标 / 选区放回块内的文本偏移处（linkfield 原子占 1，光标可落在它左右） */
export function setCaretInBlock(root: HTMLElement, from: number, to = from): void {
  // 收集「落点单元」：正文文本节点（按字符）+ linkfield 原子（整体记 1）。
  // 原子内部属于 contenteditable=false，不能作为文本落点，只能落在它之前或之后。
  interface Unit {
    node: Node
    length: number
    atom: boolean
  }
  const units: Unit[] = []
  const walker = document.createTreeWalker(
    root,
    NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT
  )
  while (walker.nextNode()) {
    const node = walker.currentNode
    if (isAtom(node)) {
      units.push({ node, length: 1, atom: true })
      continue
    }
    if (node.nodeType === Node.TEXT_NODE && !inAtomic(node, root) && node.textContent) {
      units.push({ node, length: (node as Text).data.length, atom: false })
    }
  }

  /** 把块内偏移转成 Range 边界；落在原子左 / 右侧分别用 setStartBefore / setStartAfter */
  const pointAt = (target: number): { node: Node; offset: number; before?: Node; after?: Node } => {
    let cursor = 0
    for (const unit of units) {
      if (unit.atom) {
        if (target <= cursor) return { node: unit.node, offset: 0, before: unit.node }
        if (target === cursor + 1) return { node: unit.node, offset: 0, after: unit.node }
        cursor += 1
        continue
      }
      const end = cursor + unit.length
      if (target <= end) {
        return { node: unit.node, offset: clamp(target - cursor, unit.length) }
      }
      cursor = end
    }
    const last = units[units.length - 1]
    if (last) return { node: last.node, offset: last.atom ? 0 : last.length }
    return { node: root, offset: 0 }
  }

  const applyPoint = (range: Range, p: ReturnType<typeof pointAt>, start: boolean): void => {
    if (p.before) {
      if (start) range.setStartBefore(p.before)
      else range.setEndBefore(p.before)
    } else if (p.after) {
      if (start) range.setStartAfter(p.after)
      else range.setEndAfter(p.after)
    } else if (start) {
      range.setStart(p.node, p.offset)
    } else {
      range.setEnd(p.node, p.offset)
    }
  }

  const range = document.createRange()
  try {
    applyPoint(range, pointAt(from), true)
    applyPoint(range, pointAt(to), false)
  } catch {
    range.selectNodeContents(root)
    range.collapse(false)
  }

  const selection = window.getSelection()
  if (!selection) return
  selection.removeAllRanges()
  selection.addRange(range)
}

function clamp(value: number, length: number): number {
  if (Number.isNaN(value)) return 0
  return Math.max(0, Math.min(value, length))
}

/* ------------------------- 跨块方向键导航（编辑模式） ------------------------- *
 * 每个可编辑块都是独立的 contenteditable 编辑宿主，浏览器不会把光标从一个宿主
 * 移到另一个宿主 —— 块内上下左右正常，一跨块就停在原地。这里在光标到达块边界时
 * 算出相邻可编辑块和落点偏移；返回 null 表示继续交给浏览器原生处理。
 * -------------------------------------------------------------------------- */

export type ArrowKey = 'ArrowLeft' | 'ArrowRight' | 'ArrowUp' | 'ArrowDown'

/** 光标在块内的状态；几何信息由组件探测，本模块只消费结果，便于单测 */
export interface CaretProbe {
  offset: number
  length: number
  collapsed: boolean
  atFirstLine: boolean
  atLastLine: boolean
  /** 光标水平位置：上下跨块时尽量保留同一列 */
  caretX?: number
  caretHeight?: number
}

export interface CaretAcrossBlock {
  element: HTMLElement
  nodeStart: number
  offset: number
}

export function findCaretAcrossBlocks(
  current: HTMLElement,
  key: ArrowKey,
  probe: CaretProbe
): CaretAcrossBlock | null {
  // 有选区时让浏览器先收缩选区；跨块拖选本期不做（需求 4.9.1 只处理第一块）
  if (!probe.collapsed) return null
  const backward = key === 'ArrowLeft' || key === 'ArrowUp'
  const atBoundary = backward
    ? key === 'ArrowLeft'
      ? probe.offset === 0
      : probe.atFirstLine || probe.offset === 0
    : key === 'ArrowRight'
      ? probe.offset === probe.length
      : probe.atLastLine || probe.offset === probe.length
  if (!atBoundary) return null

  // 限定在当前文档内，避免跨编辑器组 / 跨文档跳光标
  const scope: ParentNode = current.closest('.doc-paper') ?? current.ownerDocument
  const blocks = Array.from(
    scope.querySelectorAll<HTMLElement>('.doc-editable[contenteditable="true"]')
  )
  const index = blocks.indexOf(current)
  if (index < 0) return null
  const target = blocks[index + (backward ? -1 : 1)]
  if (!target) return null
  const nodeStart = Number(target.dataset.nodeStart)
  if (Number.isNaN(nodeStart)) return null

  // 默认落点：往回跳到上一块末尾，往前跳到下一块开头
  let offset = backward ? textLengthOfElement(target) : 0

  // 上下跨块时按水平位置落到目标块对应行，尽量保持「同一列」
  const fromPoint = (
    document as unknown as { caretRangeFromPoint?: (x: number, y: number) => Range | null }
  ).caretRangeFromPoint
  if (
    (key === 'ArrowUp' || key === 'ArrowDown') &&
    probe.caretX !== undefined &&
    typeof fromPoint === 'function'
  ) {
    const rect = target.getBoundingClientRect()
    if (rect.height > 0) {
      const line = Math.min(probe.caretHeight || 18, rect.height) / 2
      const y = backward ? rect.bottom - line : rect.top + line
      const hit = fromPoint.call(document, probe.caretX, y)
      if (hit && target.contains(hit.startContainer)) {
        offset = textOffsetOfPoint(target, hit.startContainer, hit.startOffset)
      }
    }
  }
  return { element: target, nodeStart, offset }
}

// @vitest-environment jsdom
/**
 * 编辑模式跨块方向键导航（用户复核 2026-12-13）
 *
 * 每个可编辑块都是独立的 contenteditable 编辑宿主，浏览器不会把光标移出当前宿主，
 * 所以回车分段之后方向键会「卡」在新段里。这里验证：到达块边界时算出相邻块与落点，
 * 块中间仍然交给浏览器原生处理。
 */
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import DocumentView from '@renderer/components/DocumentView.vue'
import { createDocSession } from '@renderer/stores/doc'
import {
  findCaretAcrossBlocks,
  textLengthOfElement,
  textOffsetOfPoint,
  type CaretProbe
} from '@renderer/dom/caret'
import { installFakeBridge } from './helpers/fakeBridge'

function block(start: string, text: string): HTMLElement {
  const element = document.createElement('p')
  element.className = 'doc-editable'
  element.setAttribute('contenteditable', 'true')
  element.dataset.nodeStart = start
  element.textContent = text
  return element
}

function setup(): { paper: HTMLElement; first: HTMLElement; second: HTMLElement } {
  document.body.innerHTML = ''
  const paper = document.createElement('div')
  paper.className = 'doc-paper'
  const first = block('10', '上一段文本')
  const second = block('20', '新段文本')
  paper.append(first, second)
  document.body.append(paper)
  return { paper, first, second }
}

function probe(over: Partial<CaretProbe> = {}): CaretProbe {
  return {
    offset: 0,
    length: 4,
    collapsed: true,
    atFirstLine: false,
    atLastLine: false,
    ...over
  }
}

describe('跨块方向键：边界判定与目标块', () => {
  it('ArrowLeft 在块首 → 跳到上一块末尾', () => {
    const { first, second } = setup()
    const move = findCaretAcrossBlocks(second, 'ArrowLeft', probe())
    expect(move?.element).toBe(first)
    expect(move?.nodeStart).toBe(10)
    expect(move?.offset).toBe('上一段文本'.length)
  })

  it('ArrowRight 在块尾 → 跳到下一块开头', () => {
    const { first, second } = setup()
    const move = findCaretAcrossBlocks(first, 'ArrowRight', probe({ offset: 5, length: 5 }))
    expect(move?.element).toBe(second)
    expect(move?.nodeStart).toBe(20)
    expect(move?.offset).toBe(0)
  })

  it('ArrowUp 在首行 → 跳到上一块（块中间不必是 offset 0）', () => {
    const { second } = setup()
    const move = findCaretAcrossBlocks(
      second,
      'ArrowUp',
      probe({ offset: 2, length: 4, atFirstLine: true })
    )
    expect(move?.nodeStart).toBe(10)
    expect(move?.offset).toBe('上一段文本'.length)
  })

  it('ArrowDown 在末行 → 跳到下一块', () => {
    const { first, second } = setup()
    const move = findCaretAcrossBlocks(
      first,
      'ArrowDown',
      probe({ offset: 3, length: 5, atLastLine: true })
    )
    expect(move?.element).toBe(second)
    expect(move?.nodeStart).toBe(20)
    expect(move?.offset).toBe(0)
  })

  it('不在边界时不跨块，交给浏览器原生处理', () => {
    const { first, second } = setup()
    expect(
      findCaretAcrossBlocks(second, 'ArrowLeft', probe({ offset: 2, length: 4 }))
    ).toBeNull()
    expect(
      findCaretAcrossBlocks(first, 'ArrowRight', probe({ offset: 2, length: 5 }))
    ).toBeNull()
    expect(
      findCaretAcrossBlocks(second, 'ArrowUp', probe({ offset: 2, length: 4, atFirstLine: false }))
    ).toBeNull()
    expect(
      findCaretAcrossBlocks(first, 'ArrowDown', probe({ offset: 2, length: 5, atLastLine: false }))
    ).toBeNull()
  })

  it('有选区时不跨块（本期不做跨块拖选）', () => {
    const { second } = setup()
    expect(findCaretAcrossBlocks(second, 'ArrowLeft', probe({ collapsed: false }))).toBeNull()
  })

  it('linkfield 原子占 1 个偏移单位，光标左右落点不同（DECISIONS #87）', () => {
    const el = document.createElement('p')
    el.className = 'doc-editable'
    el.setAttribute('contenteditable', 'true')
    // AAA[atom]BBB —— 胶囊内 textContent 有 3 个字但不计入，原子本身记 1
    const left = document.createTextNode('AAA')
    const atom = document.createElement('span')
    atom.className = 'linkfield-atom'
    atom.setAttribute('contenteditable', 'false')
    atom.setAttribute('data-linkfield-atom', '1')
    atom.textContent = '未找到'
    const right = document.createTextNode('BBB')
    el.append(left, atom, right)

    expect(textLengthOfElement(el)).toBe(7) // AAA + 原子(1) + BBB
    // 胶囊左侧（left 的第 3 位）→ 偏移 3
    expect(textOffsetOfPoint(el, left, 3)).toBe(3)
    // 胶囊右侧（right 的 0 位）→ 偏移 4（原子占 1，左右落点可分）
    expect(textOffsetOfPoint(el, right, 0)).toBe(4)
    // 胶囊右侧末尾 → 偏移 7
    expect(textOffsetOfPoint(el, right, 3)).toBe(7)
  })

  it('中间夹着只读块时跳过它，落到相邻的可编辑块', () => {
    const { paper, first, second } = setup()
    const readonly = document.createElement('p')
    readonly.className = 'doc-p'
    readonly.textContent = '含 linkfield 的只读段落'
    paper.insertBefore(readonly, second)
    const move = findCaretAcrossBlocks(first, 'ArrowDown', probe({ offset: 5, length: 5, atLastLine: true }))
    expect(move?.element).toBe(second)
  })

  it('没有相邻块时不处理；也不会跳到另一份文档的块', () => {
    const { first, second } = setup()
    expect(findCaretAcrossBlocks(first, 'ArrowUp', probe({ atFirstLine: true }))).toBeNull()
    expect(
      findCaretAcrossBlocks(second, 'ArrowDown', probe({ offset: 4, length: 4, atLastLine: true }))
    ).toBeNull()

    const otherPaper = document.createElement('div')
    otherPaper.className = 'doc-paper'
    otherPaper.append(block('30', '别的文档'))
    document.body.append(otherPaper)
    expect(
      findCaretAcrossBlocks(second, 'ArrowDown', probe({ offset: 4, length: 4, atLastLine: true }))
    ).toBeNull()
  })
})

/* ------------------------- 组件接线：按键 → 光标请求 ------------------------- */

const DOC = '<p>上一段文本</p>\n<p>下一段文本</p>'

function prepare() {
  installFakeBridge()
  const session = createDocSession('/proj/docs/demo.codingdoc')
  Object.assign(session.state, {
    source: DOC,
    savedSource: DOC,
    mode: 'edit',
    status: 'ready',
    rootResolved: true,
    rootPath: '/proj',
    links: {},
    fieldEdits: {},
    fileEdits: {},
    codeEdits: {},
    problems: []
  })
  return session
}

/** jsdom 的 Selection.addRange 是空实现，装一个桩（Range 本身是真的） */
function selectAt(element: HTMLElement, offset: number): void {
  const node = element.firstChild as Text
  const range = document.createRange()
  range.setStart(node, offset)
  range.collapse(true)
  const stub = {
    rangeCount: 1,
    getRangeAt: () => range,
    isCollapsed: true,
    removeAllRanges: () => undefined,
    addRange: () => undefined
  }
  window.getSelection = (() => stub) as unknown as typeof window.getSelection
  document.dispatchEvent(new Event('selectionchange'))
}

describe('EditableBlock：方向键真的把光标送到相邻块', () => {
  it('新段块首按 ArrowUp → 光标请求指向上一段末尾', async () => {
    const session = prepare()
    const wrapper = mount(DocumentView, { props: { session } })
    await nextTick()
    const blocks = wrapper.findAll('.doc-editable')
    expect(blocks).toHaveLength(2)

    selectAt(blocks[1].element as HTMLElement, 0)
    await blocks[1].trigger('keydown', { key: 'ArrowUp' })

    const firstStart = DOC.indexOf('<p>上一段')
    expect(session.caret.value?.nodeStart).toBe(firstStart)
    expect(session.caret.value?.from).toBe('上一段文本'.length)
  })

  it('上一段块尾按 ArrowDown → 光标请求指向下一段开头', async () => {
    const session = prepare()
    const wrapper = mount(DocumentView, { props: { session } })
    await nextTick()
    const blocks = wrapper.findAll('.doc-editable')

    selectAt(blocks[0].element as HTMLElement, '上一段文本'.length)
    await blocks[0].trigger('keydown', { key: 'ArrowDown' })

    expect(session.caret.value?.nodeStart).toBe(DOC.indexOf('<p>下一段'))
    expect(session.caret.value?.from).toBe(0)
  })

  it('带 Shift / Ctrl 的方向键不抢浏览器（不做跨块选区）', async () => {
    const session = prepare()
    const wrapper = mount(DocumentView, { props: { session } })
    await nextTick()
    const blocks = wrapper.findAll('.doc-editable')

    selectAt(blocks[1].element as HTMLElement, 0)
    await blocks[1].trigger('keydown', { key: 'ArrowUp', shiftKey: true })
    expect(session.caret.value).toBeNull()

    await blocks[1].trigger('keydown', { key: 'ArrowUp', ctrlKey: true })
    expect(session.caret.value).toBeNull()
  })
})

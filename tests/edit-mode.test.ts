// @vitest-environment jsdom
/**
 * 编辑模式 UI（需求 4.9）：工具栏 / 可编辑块 / 选区换算 / 只读门禁
 * 这里走真实 DOM（jsdom），验证「DOM → AST → 源码」这条链路与组件门禁。
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import DocumentView from '@renderer/components/DocumentView.vue'
import { textOffsetOfPoint } from '@renderer/dom/caret'
import { createDocSession, type DocSession, type EditorMode } from '@renderer/stores/doc'
import { parseDocument } from '@shared/doc/parser'
import type { FieldLinkResult } from '@shared/types'
import { installFakeBridge, type FakeBridge } from './helpers/fakeBridge'

const DOC =
  '<h1>标题</h1>\n<p>说明文字</p>\n<ul>\n<li>第一项</li>\n</ul>\n' +
  '<p>链接：<linkfield readwrite="rw" name="MyProject.GameConfig.MaxHp" lang="c#" /></p>\n'

let lastBridge: FakeBridge

function prepare(mode: EditorMode = 'edit'): DocSession {
  lastBridge = installFakeBridge()
  const session = createDocSession('/proj/docs/demo.codingdoc')
  session.state.source = DOC
  session.state.savedSource = DOC
  session.state.status = 'ready'
  session.state.mode = mode
  session.state.rootResolved = true
  session.state.rootPath = '/proj'
  session.state.links = {}
  return session
}

function fieldResult(key: string, overrides: Partial<FieldLinkResult> = {}): FieldLinkResult {
  return {
    key,
    kind: 'field',
    ok: true,
    value: '100',
    literalKind: 'number',
    declaredType: 'int',
    mtimeMs: 1,
    resolvedPath: '/proj/Scripts/GameConfig.cs',
    resolvedName: 'MyProject.GameConfig.MaxHp',
    editable: true,
    ...overrides
  }
}

function pointAt(element: HTMLElement, offset: number): { node: Node; offset: number } {
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
  let cursor = 0
  let last: Text | null = null
  while (walker.nextNode()) {
    const text = walker.currentNode as Text
    last = text
    if (cursor + text.data.length >= offset) return { node: text, offset: offset - cursor }
    cursor += text.data.length
  }
  if (last) return { node: last, offset: last.data.length }
  return { node: element, offset: 0 }
}

/**
 * jsdom 的 Selection.addRange 是空实现，这里直接给 window.getSelection 装一个桩：
 * Range 本身是真的，所以「DOM → 块内偏移」这段换算仍然按真实代码走。
 */
function installSelection(from: number, to: number, element: HTMLElement): void {
  const start = pointAt(element, from)
  const end = pointAt(element, to)
  const range = document.createRange()
  range.setStart(start.node, start.offset)
  range.setEnd(end.node, end.offset)
  const stub = {
    rangeCount: 1,
    getRangeAt: () => range,
    isCollapsed: from === to,
    removeAllRanges: () => undefined,
    addRange: () => undefined
  }
  window.getSelection = (() => stub) as unknown as typeof window.getSelection
  document.dispatchEvent(new Event('selectionchange'))
}

function selectText(element: HTMLElement, from: number, to: number): void {
  installSelection(from, to, element)
}

function clearSelection(): void {
  const stub = {
    rangeCount: 0,
    getRangeAt: () => {
      throw new Error('no range')
    },
    isCollapsed: true,
    removeAllRanges: () => undefined,
    addRange: () => undefined
  }
  window.getSelection = (() => stub) as unknown as typeof window.getSelection
  document.dispatchEvent(new Event('selectionchange'))
}

beforeEach(() => {
  installFakeBridge()
  clearSelection()
})

describe('编辑模式：可编辑块与工具栏', () => {
  it('段落 / 标题 / 列表项变成 contenteditable，含 linkfield 的段落也可编辑且胶囊是行内原子', async () => {
    const session = prepare()
    const wrapper = mount(DocumentView, { props: { session } })
    await nextTick()

    const editable = wrapper.findAll('.doc-editable')
    expect(editable.map((node) => node.attributes('data-tag'))).toEqual(['h1', 'p', 'li', 'p'])
    expect(editable.every((node) => node.attributes('contenteditable') === 'true')).toBe(true)

    // 含 linkfield 的段落现在也可编辑：胶囊作为不可编辑原子嵌在同一块里（DECISIONS #86）
    const linkParagraph = editable.find((node) => node.text().includes('链接'))
    expect(linkParagraph).toBeTruthy()
    const atom = linkParagraph!.find('.linkfield-atom')
    expect(atom.exists()).toBe(true)
    expect(atom.attributes('contenteditable')).toBe('false')
    expect(linkParagraph!.find('.link-chip').exists()).toBe(true)
    expect(wrapper.find('[data-edit-toolbar]').exists()).toBe(true)
  })

  it('阅读模式不渲染工具栏与可编辑块', async () => {
    const session = prepare('read')
    const wrapper = mount(DocumentView, { props: { session } })
    await nextTick()
    expect(wrapper.find('[data-edit-toolbar]').exists()).toBe(false)
    expect(wrapper.findAll('.doc-editable')).toHaveLength(0)
  })

  it('选中文字点「加粗」→ 源码出现 <txt bold="1">，其它块不受影响', async () => {
    const session = prepare()
    const wrapper = mount(DocumentView, { props: { session } })
    await nextTick()

    const paragraph = wrapper.find('.doc-editable[data-tag="p"]').element as HTMLElement
    selectText(paragraph, 0, 2)
    await wrapper.find('[data-action="inline-bold"]').trigger('click')
    await nextTick()

    expect(session.state.source).toContain('<p><txt bold="1">说明</txt>文字</p>')
    expect(session.state.source.startsWith('<h1>标题</h1>\n')).toBe(true)
    expect(session.dirty.value).toBe(true)
  })

  it('没有选区时点样式按钮给出提示，不改文档', async () => {
    const session = prepare()
    const wrapper = mount(DocumentView, { props: { session } })
    await nextTick()
    clearSelection()

    await wrapper.find('[data-action="inline-italic"]').trigger('click')
    expect(session.state.source).toBe(DOC)
    expect(session.state.toast).toContain('光标')
  })

  it('块级「H2」把当前段落换标签；「列表」把它变成无序列表', async () => {
    const session = prepare()
    const wrapper = mount(DocumentView, { props: { session } })
    await nextTick()

    const paragraph = wrapper.find('.doc-editable[data-tag="p"]').element as HTMLElement
    selectText(paragraph, 1, 1)
    await nextTick()
    await wrapper.find('[data-action="block-h2"]').trigger('click')
    await nextTick()
    expect(session.state.source).toContain('<h2>说明文字</h2>')

    const heading = wrapper.find('.doc-editable[data-tag="h2"]').element as HTMLElement
    selectText(heading, 1, 1)
    await nextTick()
    await wrapper.find('[data-action="list-ul"]').trigger('click')
    await nextTick()
    expect(session.state.source).toContain('<ul>\n<li>说明文字</li>\n</ul>')
  })

  it('插入菜单插入 linkfield 骨架，语法合法且带占位属性', async () => {
    const session = prepare()
    const wrapper = mount(DocumentView, { props: { session } })
    await nextTick()

    const paragraph = wrapper.find('.doc-editable[data-tag="p"]').element as HTMLElement
    selectText(paragraph, 2, 2)
    await nextTick()

    const select = wrapper.find('[data-action="insert"]')
    await select.setValue('linkfield')
    await nextTick()

    expect(session.state.source).toContain(
      '<p>说明<linkfield lang="c#" readwrite="rw" />文字</p>'
    )
    expect(session.parsed.value.diagnostics.filter((item) => item.severity === 'error')).toHaveLength(0)
    // 行内混排：胶囊与两侧文字在同一个可编辑块里，不独占一行（DECISIONS #85 / #86）
    const block = wrapper.findAll('.doc-editable').find((node) => node.text().includes('说明'))
    expect(block).toBeTruthy()
    expect(block!.find('.linkfield-atom').exists()).toBe(true)
    expect(block!.find('.link-chip').exists()).toBe(true)
    expect(block!.text()).toContain('说明')
    expect(block!.text()).toContain('文字')
  })

  it('撤销 / 重做把源码恢复回来', async () => {
    const session = prepare()
    const wrapper = mount(DocumentView, { props: { session } })
    await nextTick()

    const paragraph = wrapper.find('.doc-editable[data-tag="p"]').element as HTMLElement
    selectText(paragraph, 0, 2)
    await wrapper.find('[data-action="inline-bold"]').trigger('click')
    await nextTick()
    expect(session.state.source).not.toBe(DOC)

    await wrapper.find('[data-action="undo"]').trigger('click')
    await nextTick()
    expect(session.state.source).toBe(DOC)

    await wrapper.find('[data-action="redo"]').trigger('click')
    await nextTick()
    expect(session.state.source).toContain('<txt bold="1">说明</txt>')
  })

  it('编辑块里回车 → 分成两段（内容来自 AST 分段）', async () => {
    const session = prepare()
    const wrapper = mount(DocumentView, { props: { session } })
    await nextTick()

    const paragraph = wrapper.find('.doc-editable[data-tag="p"]').element as HTMLElement
    selectText(paragraph, 2, 2)
    paragraph.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    )
    await nextTick()

    expect(session.state.source).toContain('<p>说明</p>\n<p>文字</p>')
  })

  it('ABClinkfieldDEF 光标在 C 右回车：源码两段正确且界面都显示（DECISIONS #87 回归）', async () => {
    const session = prepare()
    const doc = '<p>ABC<linkfield name="A.B" lang="c#" />DEF</p>'
    session.state.source = doc
    session.state.savedSource = doc
    const wrapper = mount(DocumentView, { props: { session } })
    await nextTick()
    const block = wrapper.find('.doc-editable[data-tag="p"]').element as HTMLElement
    selectText(block, 3, 3)
    block.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    await nextTick()

    // 源码必须是两段，ABC 不能丢
    expect(session.state.source).toBe('<p>ABC</p>\n<p><linkfield name="A.B" lang="c#" />DEF</p>')
    // 界面上两段都要渲染出来（ABC 可见、胶囊与 DEF 可见）
    const blocks = wrapper.findAll('.doc-editable')
    expect(blocks).toHaveLength(2)
    expect(blocks[0].text()).toContain('ABC')
    expect(blocks[1].text()).toContain('DEF')
    expect(blocks[1].find('.linkfield-atom').exists()).toBe(true)
  })

  it('回车分段后旧块 blur 不覆盖分段结果（真实浏览器焦点转移，DECISIONS #88）', async () => {
    const session = prepare()
    const doc = '<p>ABC<linkfield name="A.B" lang="c#" />DEF</p>'
    session.state.source = doc
    session.state.savedSource = doc
    const wrapper = mount(DocumentView, { props: { session } })
    await nextTick()
    const block = wrapper.find('.doc-editable[data-tag="p"]').element as HTMLElement
    selectText(block, 3, 3)
    block.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    await nextTick()
    // 模拟焦点从旧块转移到新块：旧块 blur 曾用旧 nodeStart 回读新 DOM 覆盖分段结果
    block.dispatchEvent(new FocusEvent('blur', { bubbles: false }))
    await nextTick()
    expect(session.state.source).toBe('<p>ABC</p>\n<p><linkfield name="A.B" lang="c#" />DEF</p>')
  })

  it('光标 container 是段落元素（浏览器在胶囊边界常见）时回车仍正确分段', async () => {
    const session = prepare()
    const doc = '<p>ABC<linkfield name="A.B" lang="c#" />DEF</p>'
    session.state.source = doc
    session.state.savedSource = doc
    const wrapper = mount(DocumentView, { props: { session } })
    await nextTick()
    const block = wrapper.find('.doc-editable[data-tag="p"]').element as HTMLElement

    // 真实浏览器点击「ABC 与胶囊之间」时，selection 常落在 <p> 元素上，offset 是子节点索引
    // Vue 插了空文本锚点；找到原子 span 的子节点索引，光标在其之前 = C 的右边
    const atomIndex = Array.from(block.childNodes).findIndex((n) => (n as HTMLElement).dataset?.linkfieldAtom === '1')
    const range = document.createRange()
    range.setStart(block, atomIndex) // 原子之前 = ABC 之后
    range.collapse(true)
    const stub = {
      rangeCount: 1,
      getRangeAt: () => range,
      isCollapsed: true,
      removeAllRanges: () => undefined,
      addRange: () => undefined
    }
    window.getSelection = (() => stub) as unknown as typeof window.getSelection

    block.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    await nextTick()
    expect(session.state.source).toBe('<p>ABC</p>\n<p><linkfield name="A.B" lang="c#" />DEF</p>')
  })

  it('光标在 linkfield 独占块块首按 Backspace → 合并到上一段（DECISIONS #89）', async () => {
    const session = prepare()
    const doc = '<p>ABC</p>\n<p><linkfield name="A.B" lang="c#" /></p>'
    session.state.source = doc
    session.state.savedSource = doc
    const wrapper = mount(DocumentView, { props: { session } })
    await nextTick()

    const blocks = wrapper.findAll('.doc-editable')
    expect(blocks).toHaveLength(2)
    const lfBlock = blocks[1].element as HTMLElement
    // 光标在胶囊块块首（胶囊之前）
    const range = document.createRange()
    range.setStart(lfBlock, 0)
    range.collapse(true)
    const stub = {
      rangeCount: 1,
      getRangeAt: () => range,
      isCollapsed: true,
      removeAllRanges: () => undefined,
      addRange: () => undefined
    }
    window.getSelection = (() => stub) as unknown as typeof window.getSelection

    lfBlock.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true }))
    await nextTick()
    expect(session.state.source).toBe('<p>ABC<linkfield name="A.B" lang="c#" /></p>')
  })

  it('空列表项按 Backspace 先退出列表成空段落，再按一次删掉该行（DECISIONS #117）', async () => {
    const session = prepare()
    const doc = '<ul>\n  <li>abcde</li>\n  <li></li>\n</ul>'
    session.state.source = doc
    session.state.savedSource = doc
    const wrapper = mount(DocumentView, { props: { session } })
    await nextTick()

    const blocks = wrapper.findAll('.doc-editable[data-tag="li"]')
    expect(blocks).toHaveLength(2)
    const emptyLi = blocks[1].element as HTMLElement
    // 模拟真实 contenteditable：空块里被浏览器塞入 <br>，光标停在它后面
    emptyLi.appendChild(document.createElement('br'))
    const range = document.createRange()
    range.setStart(emptyLi, emptyLi.childNodes.length)
    range.collapse(true)
    const stub = {
      rangeCount: 1,
      getRangeAt: () => range,
      isCollapsed: true,
      removeAllRanges: () => undefined,
      addRange: () => undefined
    }
    window.getSelection = (() => stub) as unknown as typeof window.getSelection

    emptyLi.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true }))
    await flushPromises()

    // 第一次：空 li 退出列表，变成跟在列表后的空段落（光标落进去可继续输入）
    expect(session.state.source).toBe('<ul>\n<li>abcde</li>\n</ul>\n<p></p>')
    // 第二次：空段落再按 Backspace 才真正删掉这一行
    const emptyP = wrapper.find('.doc-editable[data-tag="p"]')
    expect(emptyP.exists()).toBe(true)
    await flushPromises()
    const pStub = { ...stub, getRangeAt: () => {
      const r = document.createRange()
      r.setStart(emptyP.element, 0)
      r.collapse(true)
      return r
    } }
    window.getSelection = (() => pStub) as unknown as typeof window.getSelection
    emptyP.element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true }))
    await flushPromises()
    expect(session.state.source).toBe('<ul>\n<li>abcde</li>\n</ul>')
    wrapper.unmount()
  })

  it('空列表项按 Enter 与 Backspace 一样退出列表（DECISIONS #120）', async () => {
    const session = prepare()
    const doc = '<ul>\n  <li>abcde</li>\n  <li></li>\n</ul>'
    session.state.source = doc
    session.state.savedSource = doc
    const wrapper = mount(DocumentView, { props: { session } })
    await nextTick()

    const blocks = wrapper.findAll('.doc-editable[data-tag="li"]')
    expect(blocks).toHaveLength(2)
    const emptyLi = blocks[1].element as HTMLElement
    const range = document.createRange()
    range.setStart(emptyLi, 0)
    range.collapse(true)
    window.getSelection = (() => ({
      rangeCount: 1,
      getRangeAt: () => range,
      isCollapsed: true,
      removeAllRanges: () => undefined,
      addRange: () => undefined
    })) as unknown as typeof window.getSelection

    emptyLi.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    await flushPromises()
    // 与 Backspace 结果一致：退出列表成空段落，而不是再拆出一个空 li
    expect(session.state.source).toBe('<ul>\n<li>abcde</li>\n</ul>\n<p></p>')
    wrapper.unmount()
  })

  it('非空列表项按 Enter 仍是拆出新列表项（DECISIONS #120）', async () => {
    const session = prepare()
    const doc = '<ul>\n  <li>abcde</li>\n</ul>'
    session.state.source = doc
    session.state.savedSource = doc
    const wrapper = mount(DocumentView, { props: { session } })
    await nextTick()
    const li = wrapper.find('.doc-editable[data-tag="li"]').element as HTMLElement
    selectText(li, 5, 5) // 光标在文字末尾
    li.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    await flushPromises()
    // 非空项仍拆成两个 li
    expect((session.state.source.match(/<li>/g) ?? []).length).toBe(2)
    wrapper.unmount()
  })

  it('编辑模式空列表项按 Tab 缩进成子列表（DECISIONS #118）', async () => {
    const session = prepare()
    const doc = '<ul>\n  <li>父</li>\n  <li></li>\n</ul>'
    session.state.source = doc
    session.state.savedSource = doc
    const wrapper = mount(DocumentView, { props: { session } })
    await nextTick()

    const blocks = wrapper.findAll('.doc-editable[data-tag="li"]')
    expect(blocks).toHaveLength(2)
    const emptyLi = blocks[1].element as HTMLElement
    emptyLi.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }))
    await flushPromises()

    expect(session.state.source).toBe('<ul>\n  <li>父<ul><li></li></ul></li>\n</ul>')
    expect(session.dirty.value).toBe(true)
    wrapper.unmount()
  })

  it('列表首项按 Tab 不缩进（DECISIONS #118）', async () => {
    const session = prepare()
    const doc = '<ul>\n  <li>首</li>\n  <li>次</li>\n</ul>'
    session.state.source = doc
    session.state.savedSource = doc
    const wrapper = mount(DocumentView, { props: { session } })
    await nextTick()
    const firstLi = wrapper.findAll('.doc-editable[data-tag="li"]')[0].element as HTMLElement
    firstLi.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }))
    await flushPromises()
    expect(session.state.source).toBe(doc)
    wrapper.unmount()
  })

  it('嵌套列表各级文字都可编辑，改父项不破坏子列表（DECISIONS #119）', async () => {
    const session = prepare()
    const doc = '<ul>\n  <li>A<ul>\n    <li>B</li>\n  </ul></li>\n</ul>'
    session.state.source = doc
    session.state.savedSource = doc
    const wrapper = mount(DocumentView, { props: { session } })
    await nextTick()

    // 两级文字都是可编辑宿主（span renderAs），且各自 node-start 对应一个 li
    const editableTexts = wrapper.findAll('.doc-editable')
    expect(editableTexts.length).toBeGreaterThanOrEqual(2)
    const texts = editableTexts.map((n) => n.text())
    expect(texts.some((t) => t.includes('A'))).toBe(true)
    expect(texts.some((t) => t.includes('B'))).toBe(true)

    // 改外层文字（模拟输入）
    const aBlock = editableTexts.find((n) => n.text().trim() === 'A')!
    ;(aBlock.element as HTMLElement).textContent = 'A改'
    aBlock.element.dispatchEvent(new Event('input', { bubbles: true }))
    await flushPromises()

    expect(session.state.source).toContain('<li>A改<ul>')
    expect(session.state.source).toContain('<li>B</li>')
    expect(parseDocument(session.state.source).diagnostics).toHaveLength(0)
    wrapper.unmount()
  })

  it('点击行首胶囊左半区 → 光标落到胶囊左侧（DECISIONS #90）', async () => {
    const session = prepare()
    const doc = '<p><linkfield name="A.B" lang="c#" />DEF</p>'
    session.state.source = doc
    session.state.savedSource = doc
    const wrapper = mount(DocumentView, { props: { session } })
    await nextTick()

    const block = wrapper.find('.doc-editable[data-tag="p"]').element as HTMLElement
    const atom = block.querySelector('.linkfield-atom') as HTMLElement
    expect(atom).toBeTruthy()
    // jsdom 无几何，mock 胶囊矩形 0~100，点 x=20（左半）
    atom.getBoundingClientRect = () =>
      ({ left: 0, right: 100, width: 100, top: 0, bottom: 20, height: 20, x: 0, y: 0,
         toJSON: () => ({}) }) as DOMRect
    // 装一个真正保存 range 的 selection 桩（beforeEach 的桩 addRange 是空实现）
    let saved: Range | null = null
    window.getSelection = (() => ({
      rangeCount: 0,
      getRangeAt: () => saved!,
      isCollapsed: true,
      removeAllRanges: () => { saved = null },
      addRange: (r: Range) => { saved = r }
    })) as unknown as typeof window.getSelection
    atom.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 20 }))

    const range = (window.getSelection() as unknown as { getRangeAt(i: number): Range }).getRangeAt(0)
    // setStartBefore(atom) → startContainer 是 block，offset 指向原子之前
    expect(block.contains(range.startContainer)).toBe(true)
    const offset = textOffsetOfPoint(block, range.startContainer, range.startOffset)
    expect(offset).toBe(0) // 胶囊在行首，左侧偏移 0
  })

  it('输入事件把 DOM 文本回写成 AST（不是改完 DOM 就算保存）', async () => {
    const session = prepare()
    const wrapper = mount(DocumentView, { props: { session } })
    await nextTick()

    const paragraph = wrapper.find('.doc-editable[data-tag="p"]').element as HTMLElement
    paragraph.innerHTML = '改过的内容'
    paragraph.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()

    expect(session.state.source).toContain('<p>改过的内容</p>')
    expect(session.dirty.value).toBe(true)
  })

  it('含 linkfield 的段落可放光标，编辑两侧文字不丢胶囊（DECISIONS #86）', async () => {
    const session = prepare()
    const wrapper = mount(DocumentView, { props: { session } })
    await nextTick()

    const block = wrapper.findAll('.doc-editable').find((n) => n.text().includes('链接'))!.element as HTMLElement
    const atom = block.querySelector('.linkfield-atom') as HTMLElement
    expect(atom).not.toBeNull()
    expect(atom.getAttribute('contenteditable')).toBe('false')
    // 胶囊左右都是可编辑文本节点（不是被只读 div 包裹），光标可落在两侧
    const childKinds = Array.from(block.childNodes).map((n) =>
      n.nodeType === Node.TEXT_NODE ? 'text' : (n as HTMLElement).dataset?.linkfieldAtom === '1' ? 'atom' : 'el'
    )
    expect(childKinds).toContain('text')
    expect(childKinds).toContain('atom')
    expect(childKinds.indexOf('text')).toBeLessThan(childKinds.indexOf('atom'))

    // 在胶囊右侧补字：DOM 里换掉末尾文本节点后再触发 input
    const lastText = Array.from(block.childNodes).reverse().find((n) => n.nodeType === Node.TEXT_NODE && n.textContent) as Text
    expect(lastText).toBeTruthy()
    lastText.textContent = '链接：后'
    block.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()

    // linkfield 标签原样保留，只有文字变化
    expect(session.state.source).toContain('<linkfield readwrite="rw" name="MyProject.GameConfig.MaxHp" lang="c#" />')
    expect(session.state.source).not.toContain('&lt;linkfield')
  })
})

describe('编辑模式：会话门禁', () => {
  it('阅读 / 源代码模式下编辑方法一律不生效', () => {
    const session = prepare('read')
    expect(session.styleSelection(0, 0, 2, { bold: true })).toBeNull()
    expect(session.setBlockTag(0, 'h3')).toBeNull()
    expect(session.splitBlock(0, 1)).toBeNull()
    expect(session.insertSnippet('<p>x</p>', null)).toBeNull()
    expect(session.state.source).toBe(DOC)
  })

  it('编辑模式下的修改立即变成未保存状态', () => {
    const session = prepare('edit')
    const outcome = session.styleSelection(
      DOC.indexOf('<p>说明文字</p>'),
      0,
      2,
      { underline: true }
    )
    expect(outcome?.changed).toBe(true)
    expect(session.state.source).toContain('<txt underline="1">说明</txt>')
    expect(session.dirty.value).toBe(true)
  })
})


describe('修正一：linkfield 行内胶囊 + 悬浮信息卡（需求 5.9.1）', () => {
  it('胶囊是行内元素、可与正文混排；编辑模式 rw 是输入框，r 是只读文本', async () => {
    const session = prepare('edit')
    session.state.links = { [String(DOC.indexOf('<linkfield'))]: fieldResult(String(DOC.indexOf('<linkfield'))) }
    const wrapper = mount(DocumentView, { props: { session } })
    await nextTick()

    const chip = wrapper.find('.link-chip')
    expect(chip.exists()).toBe(true)
    expect((chip.element as HTMLElement).tagName.toLowerCase()).toBe('span')
    expect(wrapper.find('input.chip-input').exists()).toBe(true)

    // r → 只读
    const readDoc = '<p>只读：<linkfield readwrite="r" name="MyProject.GameConfig.MaxHp" lang="c#" /></p>'
    const readSession = prepare('edit')
    readSession.state.source = readDoc
    readSession.state.savedSource = readDoc
    readSession.state.links = { '0': fieldResult('0') }
    const readWrapper = mount(DocumentView, { props: { session: readSession } })
    await nextTick()
    expect(readWrapper.find('input.chip-input').exists()).toBe(false)
    expect(readWrapper.find('.link-chip.ro').exists()).toBe(true)
  })

  it('阅读模式胶囊只读：没有输入框、没有输入光标', async () => {
    const session = prepare('read')
    session.state.links = { [String(DOC.indexOf('<linkfield'))]: fieldResult(String(DOC.indexOf('<linkfield'))) }
    const wrapper = mount(DocumentView, { props: { session } })
    await nextTick()
    expect(wrapper.find('input.chip-input').exists()).toBe(false)
    expect(wrapper.find('.chip-text').text()).toBe('100')
  })

  it('悬浮卡显示标签属性、解析结果、当前值与读写状态', async () => {
    const session = prepare('edit')
    const key = String(DOC.indexOf('<linkfield'))
    session.state.links = { [key]: fieldResult(key) }
    const wrapper = mount(DocumentView, { props: { session } })
    await nextTick()

    await wrapper.find('.link-chip-wrap').trigger('mouseenter')
    await nextTick()
    const card = wrapper.find('.link-chip-card')
    expect(card.exists()).toBe(true)
    expect(card.text()).toContain('linkfield')
    expect(card.text()).toContain('MyProject.GameConfig.MaxHp')
    expect(card.text()).toContain('c#')
    expect(card.text()).toContain('/proj/Scripts/GameConfig.cs')
    expect(card.findAll('.card-input').length).toBeGreaterThan(0)
    expect(wrapper.find('.chip-dot').exists()).toBe(false)
  })

  it('卡片字段顺序 lang → path → name → readwrite；C# 不显示 path', async () => {
    const session = prepare('edit')
    const key = String(DOC.indexOf('<linkfield'))
    session.state.links = { [key]: fieldResult(key) }
    const wrapper = mount(DocumentView, { props: { session } })
    await nextTick()

    await wrapper.find('.link-chip-wrap').trigger('mouseenter')
    await nextTick()
    // 例子里的 linkfield 是 c#：没有 path 行
    expect(wrapper.findAll('.card-grid dt').map((node) => node.text()).slice(0, 4)).toEqual([
      'lang',
      'name',
      'readwrite',
      '类型'
    ])
    expect(wrapper.findAll('.card-grid dt').map((node) => node.text())).not.toContain('path')

    // 切到 js 后 path 行出现，并排在 name 前面
    const langSelect = wrapper.findAll('.card-select')[0]
    ;(langSelect.element as HTMLSelectElement).value = 'js'
    await langSelect.trigger('change')
    await flushPromises()

    expect(session.state.source).toContain('lang="js"')
    expect(wrapper.findAll('.card-grid dt').map((node) => node.text()).slice(0, 5)).toEqual([
      'lang',
      'path',
      'name',
      'readwrite',
      '类型'
    ])
  })

  it('卡内改 name → 写回文档标签属性（不写源码文件），并重新定位关联', async () => {
    const session = prepare('edit')
    const key = String(DOC.indexOf('<linkfield'))
    session.state.links = { [key]: fieldResult(key) }
    const wrapper = mount(DocumentView, { props: { session } })
    await nextTick()

    await wrapper.find('.link-chip-wrap').trigger('mouseenter')
    await nextTick()
    const nameInput = wrapper.findAll('.card-input')[0]
    ;(nameInput.element as HTMLInputElement).value = 'MyProject.GameConfig.StartGold'
    await nameInput.trigger('change')
    await flushPromises()

    expect(session.state.source).toContain('name="MyProject.GameConfig.StartGold"')
    expect(session.state.source.startsWith('<h1>标题</h1>')).toBe(true)
    expect(lastBridge.calls.filter((call) => call === 'loadLinks').length).toBeGreaterThan(0)
    expect(session.dirty.value).toBe(true)
    // 属性改动不写入字段的写回队列（那是保存时写源码的动作）
    expect(Object.keys(session.state.fieldEdits)).toHaveLength(0)
  })

  it('卡内改 readwrite=r → 胶囊立即变成只读', async () => {
    const session = prepare('edit')
    const key = String(DOC.indexOf('<linkfield'))
    session.state.links = { [key]: fieldResult(key) }
    const wrapper = mount(DocumentView, { props: { session } })
    await nextTick()

    await wrapper.find('.link-chip-wrap').trigger('mouseenter')
    await nextTick()
    const selects = wrapper.findAll('.card-select')
    ;(selects[1].element as HTMLSelectElement).value = 'r'
    await selects[1].trigger('change')
    await flushPromises()

    expect(session.state.source).toContain('readwrite="r"')
    expect(wrapper.find('input.chip-input').exists()).toBe(false)
  })

  it('阅读模式悬浮卡只读：没有 card-input', async () => {
    const session = prepare('read')
    const key = String(DOC.indexOf('<linkfield'))
    session.state.links = { [key]: fieldResult(key) }
    const wrapper = mount(DocumentView, { props: { session } })
    await nextTick()
    await wrapper.find('.link-chip-wrap').trigger('mouseenter')
    await nextTick()
    expect(wrapper.find('.link-chip-card').exists()).toBe(true)
    expect(wrapper.findAll('.card-input')).toHaveLength(0)
    expect(wrapper.findAll('.card-select')).toHaveLength(0)
  })
})

describe('修正二：六级标题（需求 5.1 / 4.9.1）', () => {
  it('工具栏有 H1~H6 六个按钮', async () => {
    const session = prepare('edit')
    const wrapper = mount(DocumentView, { props: { session } })
    await nextTick()
    for (const level of [1, 2, 3, 4, 5, 6]) {
      expect(wrapper.find(`[data-action="block-h${level}"]`).exists()).toBe(true)
    }
  })

  it('H4 / H5 / H6 都能把当前段落换成对应标题', async () => {
    const session = prepare('edit')
    const wrapper = mount(DocumentView, { props: { session } })
    await nextTick()

    for (const level of [4, 5, 6]) {
      const block = wrapper
        .findAll('.doc-editable')
        .find((node) => node.text() === '说明文字')
      if (!block) throw new Error('找不到目标段落')
      selectText(block.element as HTMLElement, 1, 1)
      await nextTick()
      await wrapper.find(`[data-action="block-h${level}"]`).trigger('click')
      await nextTick()
      expect(session.state.source).toContain(`<h${level}>说明文字</h${level}>`)
    }
  })
})

describe('修正三：撤销 / 重做快捷键（需求 4.9.1）', () => {
  function keydown(key: string, extra: KeyboardEventInit = {}): void {
    window.dispatchEvent(
      new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...extra })
    )
  }

  it('Ctrl+Z 撤销、Ctrl+Shift+Z 重做、Ctrl+Y 重做', async () => {
    const session = prepare('edit')
    const wrapper = mount(DocumentView, { props: { session } })
    await nextTick()

    const paragraph = wrapper.find('.doc-editable[data-tag="p"]').element as HTMLElement
    selectText(paragraph, 0, 2)
    await wrapper.find('[data-action="inline-bold"]').trigger('click')
    await nextTick()
    expect(session.state.source).toContain('<txt bold="1">说明</txt>')

    keydown('z', { ctrlKey: true })
    await nextTick()
    expect(session.state.source).toBe(DOC)

    keydown('z', { ctrlKey: true, shiftKey: true })
    await nextTick()
    expect(session.state.source).toContain('<txt bold="1">说明</txt>')

    keydown('z', { ctrlKey: true })
    await nextTick()
    expect(session.state.source).toBe(DOC)

    keydown('y', { ctrlKey: true })
    await nextTick()
    expect(session.state.source).toContain('<txt bold="1">说明</txt>')
  })

  it('切模式 / 切标签不清空撤销栈；文档重新加载才清空', async () => {
    const session = prepare('edit')
    const wrapper = mount(DocumentView, { props: { session } })
    await nextTick()

    const paragraph = wrapper.find('.doc-editable[data-tag="p"]').element as HTMLElement
    selectText(paragraph, 0, 2)
    await wrapper.find('[data-action="inline-bold"]').trigger('click')
    await nextTick()

    // 切模式来回，撤销栈仍在
    session.setMode('read')
    session.setMode('edit')
    await nextTick()
    expect(session.canUndo.value).toBe(true)
    keydown('z', { ctrlKey: true })
    await nextTick()
    expect(session.state.source).toBe(DOC)

    // 源代码模式改动也进同一个栈，不清空
    session.setSource('<p>手工改的</p>')
    await nextTick()
    expect(session.canUndo.value).toBe(true)
    keydown('z', { ctrlKey: true })
    await nextTick()
    expect(session.state.source).toBe(DOC)

    // 文档重新加载 → 以新内容为基线，栈清空
    lastBridge = installFakeBridge({
      files: { '/proj/docs/demo.codingdoc': '<p>重新加载</p>' }
    })
    await session.loadContent()
    expect(session.state.source).toBe('<p>重新加载</p>')
    expect(session.canUndo.value).toBe(false)
  })
})

describe('修正四：行内代码（需求 5.4.1）', () => {
  it('选中文本点「行内代码」→ <code inline="1">，再点一次还原', async () => {
    const session = prepare('edit')
    const wrapper = mount(DocumentView, { props: { session } })
    await nextTick()

    const paragraph = wrapper.find('.doc-editable[data-tag="p"]').element as HTMLElement
    selectText(paragraph, 0, 2)
    await wrapper.find('[data-action="inline-code"]').trigger('click')
    await nextTick()
    expect(session.state.source).toContain('<p><code inline="1">说明</code>文字</p>')
    expect(wrapper.findAll('code.inline-code').length).toBeGreaterThan(0)

    // 选中行内代码内部再点一次 → 还原
    const codeEl = wrapper.find('code.inline-code').element as HTMLElement
    selectText(codeEl, 0, 2)
    await nextTick()
    await wrapper.find('[data-action="inline-code"]').trigger('click')
    await nextTick()
    expect(session.state.source).toContain('<p>说明文字</p>')
  })

  it('阅读模式按同样样式只读展示，不独占一行', async () => {
    const source = '<p>改 <code inline="1">MaxHp</code> 即可</p>'
    const session = prepare('read')
    session.state.source = source
    session.state.savedSource = source
    const wrapper = mount(DocumentView, { props: { session } })
    await nextTick()
    expect(wrapper.find('code.inline-code').text()).toBe('MaxHp')
    expect(wrapper.find('pre.code-block').exists()).toBe(false)
  })

  it('插入菜单可以插入行内代码骨架', async () => {
    const session = prepare('edit')
    const wrapper = mount(DocumentView, { props: { session } })
    await nextTick()
    const paragraph = wrapper.find('.doc-editable[data-tag="p"]').element as HTMLElement
    selectText(paragraph, 1, 1)
    await nextTick()
    await wrapper.find('[data-action="insert"]').setValue('inlinecode')
    await nextTick()
    expect(session.state.source).toContain('<code inline="1">代码</code>')
  })
})


describe('类型显示（需求 5.9.1）', () => {
  it('C# 卡片在 readwrite 与 当前值 之间显示声明类型', async () => {
    const session = prepare('edit')
    const key = String(DOC.indexOf('<linkfield'))
    session.state.links = { [key]: fieldResult(key) }
    const wrapper = mount(DocumentView, { props: { session } })
    await nextTick()

    await wrapper.find('.link-chip-wrap').trigger('mouseenter')
    await nextTick()
    const labels = wrapper.findAll('.card-grid dt').map((node) => node.text())
    expect(labels.slice(labels.indexOf('readwrite'))).toEqual([
      'readwrite',
      '类型',
      '当前值',
      '解析到',
      '状态'
    ])
    expect(wrapper.find('.card-type-value').text()).toBe('int')
    expect(wrapper.find('.card-type-note').text()).toBe('源码声明类型')
  })

  it('C# int 字段输入文字 → 报错（按声明类型校验）', async () => {
    const session = prepare('edit')
    const key = String(DOC.indexOf('<linkfield'))
    session.state.links = { [key]: fieldResult(key) }
    const wrapper = mount(DocumentView, { props: { session } })
    await nextTick()

    await wrapper.find('input.chip-input').setValue('sdfsd')
    expect(session.state.fieldEdits[key]?.error).toContain('整数')
    expect(session.state.fieldEdits[key]?.error).toContain('sdfsd')
  })

  it('JS：按输入推导类型；"23" 是 number、"sdfs" 是 string、引号不配对报错', async () => {
    const jsDoc =
      '<p>图标：<linkfield readwrite="rw" path="Scripts/Config.js" name="Config.Icon" lang="js" /> 结束</p>'
    const session = prepare('edit')
    session.state.source = jsDoc
    session.state.savedSource = jsDoc
    const key = String(jsDoc.indexOf('<linkfield'))
    session.state.links = {
      [key]: fieldResult(key, {
        value: 'sword',
        literalKind: 'string',
        declaredType: undefined,
        resolvedName: 'Config.Icon',
        resolvedPath: '/proj/Scripts/Config.js'
      })
    }
    const wrapper = mount(DocumentView, { props: { session } })
    await nextTick()

    await wrapper.find('.link-chip-wrap').trigger('mouseenter')
    await nextTick()
    expect(wrapper.find('.card-type-value').text()).toBe('string')
    expect(wrapper.find('.card-type-note').text()).toBe('按输入推导')

    const input = wrapper.find('input.chip-input')
    await input.setValue('23')
    expect(session.state.fieldEdits[key]?.literalKind).toBe('number')

    await input.setValue('"sdfs"')
    expect(session.state.fieldEdits[key]?.literalKind).toBe('string')
    expect(session.state.fieldEdits[key]?.value).toBe('sdfs')
    expect(session.state.fieldEdits[key]?.quote).toBe('"')
    // 输入框里保留用户打的引号
    expect((input.element as HTMLInputElement).value).toBe('"sdfs"')

    await wrapper.find('.link-chip-wrap').trigger('mouseenter')
    await nextTick()
    expect(wrapper.find('.card-type-value').text()).toBe('string')

    await input.setValue('"ds')
    expect(session.state.fieldEdits[key]?.error).toContain('结束引号')
    await wrapper.find('.link-chip-wrap').trigger('mouseenter')
    await nextTick()
    expect(wrapper.find('.card-type-value').text()).toBe('—')
    expect(wrapper.find('.card-type-note').text()).toBe('输入不合法')
  })

  it('JS 重新打开时按源码字面量显示类型（number / bool）', async () => {
    const jsDoc =
      '<p>数值：<linkfield readwrite="rw" path="Scripts/Config.js" name="Config.MaxHp" lang="js" /></p>' +
      '<p>开关：<linkfield readwrite="rw" path="Scripts/Config.js" name="Config.Enabled" lang="js" /></p>'
    const session = prepare('edit')
    session.state.source = jsDoc
    session.state.savedSource = jsDoc
    const firstIndex = jsDoc.indexOf('<linkfield')
    const first = String(firstIndex)
    const second = String(jsDoc.indexOf('<linkfield', firstIndex + 1))
    session.state.links = {
      [first]: fieldResult(first, {
        value: '100',
        literalKind: 'number',
        declaredType: undefined,
        resolvedName: 'Config.MaxHp'
      }),
      [second]: fieldResult(second, {
        value: 'true',
        literalKind: 'bool',
        declaredType: undefined,
        resolvedName: 'Config.Enabled'
      })
    }
    const wrapper = mount(DocumentView, { props: { session } })
    await nextTick()

    const wraps = wrapper.findAll('.link-chip-wrap')
    await wraps[0].trigger('mouseenter')
    await nextTick()
    expect(wrapper.findAll('.link-chip-card')[0].find('.card-type-value').text()).toBe('number')

    await wraps[1].trigger('mouseenter')
    await nextTick()
    expect(wrapper.findAll('.link-chip-card')[1].find('.card-type-value').text()).toBe('bool')
  })
})

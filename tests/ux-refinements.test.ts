// @vitest-environment jsdom
/**
 * 四项体验修正：
 * 1. dataclass → datadef 改名（语法与写回均用新名，功能不变）
 * 2. 取色盘拖动只记一次撤销（用 change 提交，预设色一次一步）
 * 3. 文字颜色 / 背景色预设色板
 * 4. 数据表全屏 + 超长默认折叠
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import DocumentView from '@renderer/components/DocumentView.vue'
import EditToolbar from '@renderer/components/EditToolbar.vue'
import DataTableBlock from '@renderer/components/DataTableBlock.vue'
import { createDocSession, type DocSession } from '@renderer/stores/doc'
import { parseDocument, KNOWN_TAGS } from '@shared/doc/parser'
import { installFakeBridge } from './helpers/fakeBridge'

function prepare(source: string, mode: 'edit' | 'read' = 'edit'): DocSession {
  installFakeBridge()
  const session = createDocSession('/proj/docs/demo.codingdoc')
  Object.assign(session.state, {
    source,
    savedSource: source,
    status: 'ready',
    mode,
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

function selectText(element: HTMLElement, from: number, to: number): void {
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

beforeEach(() => {
  installFakeBridge()
})

describe('1. datadef 改名（功能不变）', () => {
  it('语法层识别 datadef，旧名 dataclass 不再是已知标签', () => {
    expect(KNOWN_TAGS.has('datadef')).toBe(true)
    expect(KNOWN_TAGS.has('dataclass')).toBe(false)

    const parsed = parseDocument('<datadef name="Item" lang="c#">\nstring id;\nList<int> ignores;\n</datadef>')
    const def = parsed.nodes.find((node) => 'tag' in node && node.tag === 'datadef')
    expect(def).toBeTruthy()
    // raw-text：里面的 List<int> 不会再被当标签解析
    expect(def && 'raw' in def ? def.raw : '').toContain('List<int> ignores;')
    expect(parsed.diagnostics.filter((item) => item.severity === 'error')).toHaveLength(0)
  })

  it('数据表按 class 关联到 datadef 结构并渲染真实表格', async () => {
    const session = prepare(
      '<datadef name="Item" lang="c#">\nstring id;\n</datadef>\n<datatable class="Item" name="items" lang="c#" readwrite="rw">\n  <header>\n    <cell>id</cell>\n  </header>\n  <row>\n    <cell>it1</cell>\n  </row>\n</datatable>'
    )
    const wrapper = mount(DocumentView, { props: { session } })
    await nextTick()
    expect(wrapper.findComponent(DataTableBlock).exists()).toBe(true)
    // 编辑模式下单元格是 input，text() 读不到 value，改查 input
    const cell = wrapper.find('.data-table tbody input')
    expect(cell.exists()).toBe(true)
    expect((cell.element as HTMLInputElement).value).toBe('it1')
    expect(wrapper.text()).not.toContain('阶段')
  })
})

describe('2+3. 颜色预设色板与单次撤销', () => {
  it('预设色板：点开面板有一组预设色，点击一次应用一次且只记一步撤销', async () => {
    const source = '<p>说明文字</p>'
    const session = prepare(source)
    const wrapper = mount(DocumentView, { props: { session } })
    await nextTick()

    const paragraph = wrapper.find('.doc-editable[data-tag="p"]').element as HTMLElement
    selectText(paragraph, 0, 2)
    await nextTick()

    await wrapper.find('[data-action="inline-color"]').trigger('click')
    await nextTick()
    const palette = wrapper.find('[data-action="palette-color"]')
    expect(palette.exists()).toBe(true)
    const swatches = palette.findAll('.tb-swatch')
    expect(swatches.length).toBeGreaterThanOrEqual(12)

    await swatches[3].trigger('click')
    await nextTick()
    const colored = session.state.source
    expect(colored).toContain('<txt color=')
    // 面板选中后自动关闭
    expect(wrapper.find('[data-action="palette-color"]').exists()).toBe(false)

    // 一次撤销即回到原样（拖色盘不再产生中间步骤）
    session.undo()
    expect(session.state.source).toBe(source)
  })

  it('自定义取色盘用 change 提交：触发 input 不改文档，change 才改且只记一步', async () => {
    const session = prepare('<p>说明文字</p>')
    const wrapper = mount(DocumentView, { props: { session } })
    await nextTick()

    const paragraph = wrapper.find('.doc-editable[data-tag="p"]').element as HTMLElement
    selectText(paragraph, 0, 2)
    await nextTick()

    await wrapper.find('[data-action="inline-bg"]').trigger('click')
    await nextTick()
    const custom = wrapper.find('[data-action="inline-bg-custom"]')
    expect(custom.exists()).toBe(true)

    // 模拟拖动：多次 input，文档不应变化
    for (const value of ['#111111', '#222222', '#333333', '#123456']) {
      ;(custom.element as HTMLInputElement).value = value
      await custom.trigger('input')
    }
    expect(session.state.source).toBe('<p>说明文字</p>')

    // 用户确认：change 事件提交一次
    await custom.trigger('change')
    await nextTick()
    expect(session.state.source).toContain('bg="#123456"')

    session.undo()
    expect(session.state.source).toBe('<p>说明文字</p>')
  })

  it('工具栏单独挂载也暴露预设色板开关，点击外部关闭', async () => {
    const wrapper = mount(EditToolbar, {
      props: { selection: null, canUndo: false, canRedo: false }
    })
    await wrapper.find('[data-action="inline-color"]').trigger('click')
    expect(wrapper.find('[data-action="palette-color"]').exists()).toBe(true)
    await wrapper.find('[data-action="inline-color"]').trigger('click')
    expect(wrapper.find('[data-action="palette-color"]').exists()).toBe(false)
  })
})

describe('4. 数据表全屏与折叠', () => {
  const shortDoc =
    '<datatable name="short" lang="c#">\n  <header>\n    <cell>id</cell>\n  </header>\n  <row>\n    <cell>a</cell>\n  </row>\n</datatable>'
  const longRows = Array.from({ length: 12 }, (_, i) => `  <row>\n    <cell>it${i}</cell>\n  </row>`).join('\n')
  const longDoc = `<datatable name="long" lang="c#">\n  <header>\n    <cell>id</cell>\n  </header>\n${longRows}\n</datatable>`

  it('短表默认展开且不显示折叠按钮', async () => {
    const session = prepare(shortDoc)
    const wrapper = mount(DocumentView, { props: { session } })
    await nextTick()
    const block = wrapper.findComponent(DataTableBlock)
    expect(block.find('.data-scroll').attributes('style') ?? '').not.toContain('display: none')
    expect(block.find('[data-action="table-fold"]').exists()).toBe(false)
  })

  it('超过 10 行默认折叠，点展开按钮显示全表，再点收起', async () => {
    const session = prepare(longDoc)
    const wrapper = mount(DocumentView, { props: { session } })
    await nextTick()
    const block = wrapper.findComponent(DataTableBlock)
    expect(block.find('.data-scroll').attributes('style') ?? '').toContain('display: none')
    const foldBtn = block.find('[data-action="table-fold"]')
    expect(foldBtn.exists()).toBe(true)
    expect(foldBtn.text()).toContain('展开全部 12 行')

    await foldBtn.trigger('click')
    await nextTick()
    expect(block.find('.data-scroll').attributes('style') ?? '').not.toContain('display: none')
    expect(block.find('[data-action="table-fold"]').text()).toContain('收起')

    await block.find('[data-action="table-fold"]').trigger('click')
    await nextTick()
    expect(block.find('.data-scroll').attributes('style') ?? '').toContain('display: none')
    // 折叠 / 展开不改文档源码
    expect(session.state.source).toBe(longDoc)
  })

  it('全屏按钮切换 data-fullscreen 状态，Esc 退出', async () => {
    const session = prepare(shortDoc)
    const wrapper = mount(DocumentView, { props: { session } })
    await nextTick()
    const block = wrapper.findComponent(DataTableBlock)
    expect(block.classes()).not.toContain('data-fullscreen')

    await block.find('[data-action="table-fullscreen"]').trigger('click')
    expect(block.classes()).toContain('data-fullscreen')

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await nextTick()
    expect(block.classes()).not.toContain('data-fullscreen')
  })
})

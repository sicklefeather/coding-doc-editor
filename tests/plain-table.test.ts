// @vitest-environment jsdom
/** 普通富文本表格 <table>（DECISIONS #92）：结构化渲染 / 单元格富文本 / 编辑回写 */
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import DocumentView from '@renderer/components/DocumentView.vue'
import { createDocSession, type DocSession, type EditorMode } from '@renderer/stores/doc'
import { installFakeBridge } from './helpers/fakeBridge'

const DOC = `<h1>方案对比</h1>
<table>
  <tr><th>方案</th><th>优点</th></tr>
  <tr><td>A</td><td><txt bold="1">快</txt></td></tr>
  <tr><td>B</td><td><code inline="1">便宜</code></td></tr>
</table>`

function prepare(mode: EditorMode = 'edit', source = DOC): DocSession {
  installFakeBridge()
  const session = createDocSession('/proj/docs/demo.codingdoc')
  Object.assign(session.state, {
    source, savedSource: source, mode, status: 'ready',
    rootResolved: true, rootPath: '/proj', links: {}
  })
  return session
}

describe('普通富文本表格 <table>（DECISIONS #92）', () => {
  it('阅读模式结构化渲染 table/tr/th/td，单元格内富文本生效', async () => {
    const read = prepare('read')
    const wrapper = mount(DocumentView, { props: { session: read } })
    await nextTick()
    expect(wrapper.find('table.doc-table-rich').exists()).toBe(true)
    expect(wrapper.findAll('table.doc-table-rich tr')).toHaveLength(3)
    expect(wrapper.findAll('table.doc-table-rich th')).toHaveLength(2)
    // 加粗单元格渲染成带 font-weight 的 span（阅读模式 inlineStyle）
    const styled = wrapper.findAll('table.doc-table-rich td span[style]')
      .filter((s) => (s.attributes('style') ?? '').includes('font-weight'))
    expect(styled.length).toBeGreaterThan(0)
    // 行内代码渲染成 code.inline-code
    expect(wrapper.find('table.doc-table-rich td code.inline-code').exists()).toBe(true)
  })

  it('编辑模式单元格是可编辑块，改文字只写回该 td', async () => {
    const session = prepare()
    const wrapper = mount(DocumentView, { props: { session } })
    await nextTick()
    const cells = wrapper.findAll('table.doc-table-rich td.doc-editable')
    expect(cells.length).toBe(4) // 2 行 × 2 列
    // 第一行第一格「A」是纯文本单元格，直接改 DOM 触发 input
    const cell = cells[0].element as HTMLElement
    cell.textContent = '方案甲'
    cell.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()
    expect(session.state.source).toContain('<td>方案甲</td>')
    expect(session.state.source).toContain('<h1>方案对比</h1>')
    expect(session.state.source).toContain('<txt bold="1">快</txt>')
  })

  it('单元格里的 linkfield 胶囊在编辑模式渲染成原子', async () => {
    const src = '<table><tr><td>值：<linkfield name="A.B" lang="c#" readwrite="rw" /></td></tr></table>'
    const session = prepare('edit', src)
    const wrapper = mount(DocumentView, { props: { session } })
    await nextTick()
    expect(wrapper.find('td.doc-editable .linkfield-atom').exists()).toBe(true)
    expect(wrapper.text()).toContain('值：')
  })

  it('单元格里的 img 在编辑模式渲染成图片原子', async () => {
    const src = '<table><tr><td>图：<img path="icons/a.png" /></td></tr></table>'
    const session = prepare('edit', src)
    const wrapper = mount(DocumentView, { props: { session } })
    await nextTick()
    expect(wrapper.find('td.doc-editable .img-atom').exists()).toBe(true)
  })

  it('含原子的单元格编辑后写回，原子 markup 不丢', async () => {
    const src = '<table><tr><td>前缀<linkfield name="A.B" lang="c#" readwrite="rw" />后缀</td></tr></table>'
    const session = prepare('edit', src)
    const wrapper = mount(DocumentView, { props: { session } })
    await nextTick()
    const cell = wrapper.find('td.doc-editable').element as HTMLElement
    // 改前面的文本节点
    const textNode = Array.from(cell.childNodes).find((n) => n.nodeType === Node.TEXT_NODE && n.textContent === '前缀')
    if (textNode) textNode.textContent = '改后'
    cell.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()
    expect(session.state.source).toContain('<linkfield name="A.B" lang="c#" readwrite="rw" />')
    expect(session.state.source).toContain('后缀')
  })

  it('编辑模式信息条只显示行列数，不再有 +行/−行/+列/−列 按钮（DECISIONS #95）', async () => {
    const session = prepare('edit')
    const wrapper = mount(DocumentView, { props: { session } })
    await nextTick()
    const tools = wrapper.find('.rich-table-tools')
    expect(tools.exists()).toBe(true)
    expect(tools.text()).toContain('行')
    expect(tools.text()).toContain('列')
    expect(tools.findAll('button')).toHaveLength(0)
    expect(wrapper.text()).toContain('右键单元格')
  })

  it('单元格右键弹出 11 项菜单，首行上移/首列左移禁用', async () => {
    const src = '<table><tr><th>方案</th><th>优点</th></tr><tr><td>A</td><td>快</td></tr></table>'
    const session = prepare('edit', src)
    const wrapper = mount(DocumentView, { props: { session }, attachTo: document.body })
    await nextTick()
    const firstCell = wrapper.find('th.doc-editable').element as HTMLElement
    firstCell.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 10, clientY: 10 }))
    await nextTick()
    const menu = wrapper.find('.table-context-menu')
    expect(menu.exists()).toBe(true)
    const buttons = menu.findAll('button')
    expect(buttons).toHaveLength(11)
    expect(buttons.find((b) => b.attributes('data-action') === 'moveRowUp')?.attributes('disabled')).toBeDefined()
    expect(buttons.find((b) => b.attributes('data-action') === 'moveColLeft')?.attributes('disabled')).toBeDefined()
    wrapper.unmount()
  })

  it('右键菜单「下方插入行」「删除该表格」生效', async () => {
    const src = '<table><tr><th>方案</th><th>优点</th></tr><tr><td>A</td><td>快</td></tr></table>'
    const session = prepare('edit', src)
    const wrapper = mount(DocumentView, { props: { session }, attachTo: document.body })
    await nextTick()
    const cell = wrapper.findAll('td.doc-editable')[1].element as HTMLElement
    cell.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 20, clientY: 20 }))
    await nextTick()
    await wrapper.find('[data-action="insertRowBelow"]').trigger('click')
    await nextTick()
    expect(session.state.source).toContain('<td>内容</td><td>内容</td>')
    expect(session.state.source.split('<tr>').length - 1).toBe(3)

    // 再次右键，删除整个表格
    const cell2 = wrapper.findAll('td.doc-editable')[0].element as HTMLElement
    cell2.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 20, clientY: 20 }))
    await nextTick()
    await wrapper.find('[data-action="removeTable"]').trigger('click')
    await nextTick()
    expect(session.state.source).not.toContain('<table>')
    wrapper.unmount()
  })
})

// @vitest-environment jsdom
/** 阶段 4 渲染联动：DSL 编辑器 / 数据表 / combo 候选项 / 锁定（需求 4.5.3 / 6.2~6.5 / 6.8） */
import { describe, expect, it } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import DocumentView from '@renderer/components/DocumentView.vue'
import MonacoEditor from '@renderer/components/MonacoEditor.vue'
import DataDefBlock from '@renderer/components/DataDefBlock.vue'
import { createDocSession, type DocSession, type EditorMode } from '@renderer/stores/doc'
import { installFakeBridge, type FakeBridge } from './helpers/fakeBridge'

const DOC = `<h1>数据</h1>
<datadef name="Item" lang="c#">
// 物品
string id(control="combo", source="本Mod=data:items.id", allowCustom=true);
string name;
List<int> ignores;
</datadef>
<datatable class="Item" name="items" lang="c#" readwrite="rw">
  <header>
    <cell>name</cell>
    <cell>id</cell>
  </header>
  <row>
    <cell>木剑</cell>
    <cell>it_1</cell>
  </row>
</datatable>
<datadef name="Drop" lang="c#">
string itemId(control="combo", source="本Mod=data:items.id", allowCustom=true);
int count;
</datadef>
`

function prepare(source = DOC, mode: EditorMode = 'edit'): { session: DocSession; bridge: FakeBridge } {
  const bridge = installFakeBridge()
  const session = createDocSession('/proj/docs/demo.codingdoc')
  Object.assign(session.state, {
    source,
    savedSource: source,
    mode,
    status: 'ready',
    rootResolved: true,
    rootPath: '/proj',
    links: {},
    fieldEdits: {},
    fileEdits: {},
    codeEdits: {},
    problems: []
  })
  return { session, bridge }
}

describe('DSL 编辑器（需求 6.4 / 4.5.3）', () => {
  it('编辑模式渲染 Monaco，编辑 DSL 只写目标节点原文', async () => {
    const { session } = prepare()
    const wrapper = mount(DocumentView, { props: { session } })
    await nextTick()
    const editor = wrapper.findComponent(MonacoEditor)
    expect(editor.exists()).toBe(true)
    expect(editor.props('readOnly')).toBe(false)
    expect((editor.props('completions') ?? []).length).toBeGreaterThan(0)

    const oldClass = '<datadef name="Item" lang="c#">'
    editor.vm.$emit('update:modelValue', 'string id;\nint price;')
    await nextTick()
    expect(session.state.source).toContain('int price;')
    expect(session.state.source.startsWith(`<h1>数据</h1>\n${oldClass}`)).toBe(true)
    expect(session.state.source).toContain('<cell>木剑</cell>') // datatable 表未动
  })

  it('输入即校验：重复字段 / 不支持类型标记并可点击跳行', async () => {
    const { session } = prepare('<datadef name="A" lang="js">\nint hp;\nstring hp;\n</datadef>')
    const wrapper = mount(DocumentView, { props: { session } })
    await nextTick()
    const block = wrapper.findComponent(DataDefBlock)
    const markers = (block.findComponent(MonacoEditor).props('markers') ?? []) as Array<{ message: string }>
    expect(markers.some((item) => item.message.includes('不属于 lang'))).toBe(true)
    expect(markers.some((item) => item.message.includes('字段名重复'))).toBe(true)
    await block.findAll('.dsl-errors button')[0].trigger('click')
    expect(Number(block.findComponent(MonacoEditor).props('revealLine'))).toBeGreaterThan(0)
  })

  it('locked=1 整段只读，临时解锁后可编辑但不改文档属性', async () => {
    const { session } = prepare('<datadef name="A" lang="c#" locked="1">\nstring id;\n</datadef>')
    const wrapper = mount(DocumentView, { props: { session } })
    await nextTick()
    const block = wrapper.findComponent(DataDefBlock)
    expect(block.findComponent(MonacoEditor).props('readOnly')).toBe(true)
    await block.find('.unlock-btn').trigger('click')
    expect(block.findComponent(MonacoEditor).props('readOnly')).toBe(false)
    expect(session.state.source).toContain('locked="1"')
  })

  it('切换 lang 给出类型转换引导', async () => {
    const { session } = prepare('<datadef name="A" lang="c#">\nint hp;\n</datadef>')
    const wrapper = mount(DocumentView, { props: { session } })
    await nextTick()
    const block = wrapper.findComponent(DataDefBlock)
    const select = block.find('.dsl-lang select')
    ;(select.element as HTMLSelectElement).value = 'js'
    await select.trigger('change')
    await flushPromises()
    expect(session.state.source).toContain('lang="js"')
    expect(block.text()).toContain('可转换为 number')
    await block.find('.convert-btn').trigger('click')
    expect(session.state.source).toContain('number hp;')
  })
})

describe('数据表与候选项（需求 6.3 / 6.5）', () => {
  it('阅读模式只读展示；编辑模式按字段类型渲染控件', async () => {
    const { session } = prepare(DOC, 'read')
    const readWrapper = mount(DocumentView, { props: { session } })
    await nextTick()
    expect(readWrapper.find('.data-table').exists()).toBe(true)
    expect(readWrapper.findAll('.data-table input')).toHaveLength(0)

    const { session: edit } = prepare()
    const wrapper = mount(DocumentView, { props: { session: edit } })
    await nextTick()
    expect(wrapper.findAll('.data-table input').length).toBeGreaterThan(0)
  })

  it('改单元格只写目标 data 节点，表头字段校验提示', async () => {
    const { session } = prepare(DOC.replace('    <cell>id</cell>', '    <cell>extra</cell>'))
    const wrapper = mount(DocumentView, { props: { session } })
    await nextTick()
    expect(wrapper.text()).toContain('缺少字段')
    const input = wrapper.find('.data-table tbody input')
    ;(input.element as HTMLInputElement).value = '火焰术'
    await input.trigger('change')
    expect(session.state.source).toContain('火焰术')
    expect(session.state.source).toContain('<datadef name="Item" lang="c#">')
  })

  it('source="data:items.id" 的候选随表格编辑实时更新', async () => {
    const { session } = prepare()
    const wrapper = mount(DocumentView, { props: { session } })
    await nextTick()
    const datalists = wrapper.findAll('datalist')
    expect(datalists.length).toBeGreaterThan(0)
    expect(datalists[0].findAll('option').map((node) => node.attributes('value'))).toContain('it_1')

    const idCell = wrapper.findAll('.data-table')[0].findAll('tbody input')[1]
    ;(idCell.element as HTMLInputElement).value = 'it_2'
    await idCell.trigger('change')
    await nextTick()

    const after = wrapper.findAll('datalist')[0]
    expect(after.findAll('option').map((node) => node.attributes('value'))).toContain('it_2')
    expect(after.findAll('option').map((node) => node.attributes('value'))).not.toContain('it_1')
  })

  it('代码来源失效时跳过但 options 仍可用；全部失效退化为普通文本框', async () => {
    const { session } = prepare(
      '<datadef name="A" lang="c#">\nstring id(control="combo", source="Bad.Type", options="a,b", allowCustom=true);\n</datadef>\n<datatable class="A" name="rows" lang="c#" readwrite="rw">\n  <header>\n    <cell>id</cell>\n  </header>\n  <row>\n    <cell>a</cell>\n  </row>\n</datatable>'
    )
    const wrapper = mount(DocumentView, { props: { session } })
    await flushPromises()
    expect(wrapper.text()).toContain('来源 Bad.Type')
    expect(wrapper.find('datalist').findAll('option').map((node) => node.attributes('value'))).toEqual(['a', 'b'])
  })

  it('编辑模式插入 datatable 时弹窗选 datadef 并生成完整表头（DECISIONS #97/#142）', async () => {
    const src = '<datadef name="Item" lang="c#">\nstring id;\nstring name;\nint price;\nstring[] tags;\nItemStats stats;\n</datadef>'
    const { session } = prepare(src)
    const wrapper = mount(DocumentView, { props: { session } })
    await flushPromises()
    await wrapper.find('select.tb-insert').setValue('datatable')
    await flushPromises()
    expect(wrapper.find('[data-action="datadef-picker"]').exists()).toBe(true)
    await wrapper.find('[data-action="datadef-picker-confirm"]').trigger('click')
    await flushPromises()
    // 插入的表格带出 id/name/price 三列，跳过数组与嵌套字段
    expect(session.state.source).toContain('<cell>id</cell>')
    expect(session.state.source).toContain('<cell>name</cell>')
    expect(session.state.source).toContain('<cell>price</cell>')
    expect(session.state.source).not.toContain('<cell>tags</cell>')
    expect(session.state.source).not.toContain('<cell>stats</cell>')
    expect(session.state.source).toContain('class="Item"')
  })

  it('已有表格可通过「补齐缺失字段」按钮按 datadef 加列（DECISIONS #97）', async () => {
    const src = '<datadef name="Item" lang="c#">\nstring id;\nstring name;\nint price;\n</datadef>\n<datatable class="Item" name="items" lang="c#" readwrite="rw">\n  <header>\n    <cell>id</cell>\n  </header>\n  <row>\n    <cell>it1</cell>\n  </row>\n</datatable>'
    const { session } = prepare(src)
    const wrapper = mount(DocumentView, { props: { session } })
    await flushPromises()
    expect(wrapper.text()).toContain('缺少字段：name、price')
    await wrapper.find('.fill-fields').trigger('click')
    await flushPromises()
    expect(session.state.source).toContain('<cell>id</cell>')
    expect(session.state.source).toContain('<cell>name</cell>')
    expect(session.state.source).toContain('<cell>price</cell>')
    expect(session.state.source).toContain('<cell>it1</cell>')
  })

  it('datatable 行操作统一在右键菜单，头部无「新增一行」按钮（DECISIONS #142/#144）', async () => {
    const { session } = prepare()
    const wrapper = mount(DocumentView, { props: { session } })
    await flushPromises()
    expect(wrapper.find('.data-head .add-row').exists()).toBe(false)
    await wrapper.find('.data-table tbody td').trigger('contextmenu', { clientX: 100, clientY: 100 })
    await flushPromises()
    expect(wrapper.find('.datatable-context-menu').exists()).toBe(true)
    await wrapper.find('.datatable-context-menu [data-action="setNull"]').trigger('click')
    await flushPromises()
    expect(session.state.source).toContain('<cell null="1" />')

    await wrapper.find('.data-table tbody td').trigger('contextmenu', { clientX: 100, clientY: 100 })
    await wrapper.find('.datatable-context-menu [data-action="insertRowBelow"]').trigger('click')
    await flushPromises()
    expect((session.state.source.match(/<row>/g) ?? []).length).toBe(2)

    await wrapper.find('.data-table tbody td').trigger('contextmenu', { clientX: 100, clientY: 100 })
    expect(wrapper.find('.datatable-context-menu [data-action="moveRowUp"]').attributes('disabled')).toBeDefined()
    await wrapper.find('.datatable-context-menu [data-action="removeTable"]').trigger('click')
    await flushPromises()
    expect(session.state.source).not.toContain('<datatable')
  })

  it('编辑模式可切换 datatable 的 datadef 并对齐列（DECISIONS #142）', async () => {
    const { session } = prepare()
    const wrapper = mount(DocumentView, { props: { session } })
    await flushPromises()
    await wrapper.find('[data-action="datatable-class"]').setValue('Drop')
    await flushPromises()
    expect(session.state.source).toContain('class="Drop"')
    expect(session.state.source).toContain('<cell>itemId</cell>')
    expect(session.state.source).toContain('<cell>count</cell>')
  })

  it('image 字段单元格显示缩略图与路径，点击放大查看（DECISIONS #148）', async () => {
    const src = '<datadef name="Item" lang="c#">\nstring id;\nimage icon(base="Assets/Resources", keepExt=false);\n</datadef>\n' +
      '<datatable class="Item" name="items" lang="c#" readwrite="rw">\n' +
      '  <header>\n    <cell>id</cell>\n    <cell>icon</cell>\n  </header>\n' +
      '  <row>\n    <cell>it_1</cell>\n    <cell>wood</cell>\n  </row>\n</datatable>'
    for (const mode of ['edit', 'read'] as const) {
      const { session, bridge } = prepare(src, mode)
      const wrapper = mount(DocumentView, { props: { session } })
      await flushPromises()
      const thumb = wrapper.find('.dt-image-thumb')
      expect(thumb.exists()).toBe(true)
      expect(thumb.find('img').attributes('src')).toBeTruthy()
      expect(bridge.calls).toContain('resourceInfo')
      if (mode === 'read') expect(wrapper.find('.dt-image-path').text()).toBe('wood')
      else expect(wrapper.find('.dt-image-cell input[type="text"]').attributes('value')).toBe('wood')
      await thumb.trigger('click')
      await flushPromises()
      expect(document.body.querySelector('.image-lightbox img')).not.toBeNull()
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
      await flushPromises()
      expect(document.body.querySelector('.image-lightbox')).toBeNull()
      wrapper.unmount()
    }
  })
})

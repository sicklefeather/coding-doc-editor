// @vitest-environment jsdom
/** 阶段 5 渲染：导出路径配置、过期提示、脚本增强编辑（需求 4.5.3 / 6.7.5 / 6.7.6） */
import { describe, expect, it } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import DocumentView from '@renderer/components/DocumentView.vue'
import DataTableBlock from '@renderer/components/DataTableBlock.vue'
import ExportScriptBlock from '@renderer/components/ExportScriptBlock.vue'
import MonacoEditor from '@renderer/components/MonacoEditor.vue'
import { createDocSession } from '@renderer/stores/doc'
import { installFakeBridge } from './helpers/fakeBridge'

const DOC = `<datadef name="Item" lang="c#">
int id;
image icon(base="Assets/Resources", keepExt=false);
</datadef>
<datatable class="Item" name="items" lang="c#" readwrite="rw">
  <header>
    <cell>id</cell>
    <cell>icon</cell>
  </header>
  <row>
    <cell>1</cell>
    <cell>Icons/sword.png</cell>
  </row>
</datatable>
`

function prepare(source: string, options: Parameters<typeof installFakeBridge>[0] = {}) {
  const bridge = installFakeBridge({ rootPath: '/proj', ...options })
  const session = createDocSession('/proj/docs/items.codingdoc')
  Object.assign(session.state, {
    source,
    savedSource: source,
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
  return { session, bridge }
}

describe('导出路径与过期提示（需求 6.7.4 / 6.7.6）', () => {
  it('首次导出弹窗确认后写回 path 属性', async () => {
    const { session, bridge } = prepare(DOC, { saveFilePath: '/proj/Data/items.json' })
    const wrapper = mount(DocumentView, { props: { session } })
    await nextTick()
    const block = wrapper.findComponent(DataTableBlock)
    await block.find('.export-btn').trigger('click')
    await flushPromises()

    expect(session.state.source).toContain('path="Data/items.json"')
    expect(bridge.calls).toContain('saveFile')
  })

  it('已配置 path 时点击导出走主进程 API，错误显式展示', async () => {
    const { session, bridge } = prepare(DOC.replace('readwrite="rw"', 'readwrite="rw" path="Data/items.json"'), {
      exportResult: { ok: false, files: [], errors: ['写盘失败'] }
    })
    const wrapper = mount(DocumentView, { props: { session } })
    await nextTick()
    await wrapper.findComponent(DataTableBlock).find('.export-btn').trigger('click')
    await flushPromises()
    expect(bridge.calls).toContain('exportDoc')
    expect(session.state.problems).toContain('写盘失败')
  })

  it('过期状态在表格上显示提示', async () => {
    const { session } = prepare(DOC)
    session.state.exportStale = true
    session.state.exportStaleMessage = '数据已过期，请重新导出'
    const wrapper = mount(DocumentView, { props: { session } })
    await nextTick()
    expect(wrapper.find('.data-issues.stale').text()).toContain('数据已过期')
  })
})

describe('资源选择（需求 6.7.2）', () => {
  it('选择资源后单元格显示导出一致的路径，并记住完整相对路径', async () => {
    const { session } = prepare(DOC, {
      resourcePick: {
        ok: true,
        value: 'Icons/sword',
        fullPath: 'Assets/Resources/Icons/sword.png'
      }
    })
    const wrapper = mount(DocumentView, { props: { session } })
    await nextTick()
    const block = wrapper.findComponent(DataTableBlock)
    const pick = block.find('.resource-pick')
    expect(pick.element.tagName).toBe('BUTTON')
    expect(pick.text()).toBe('选择')
    expect(pick.find('input').exists()).toBe(false)
    await pick.trigger('click')
    await flushPromises()
    expect(session.state.source).toContain('Icons/sword')
  })
})

describe('导出脚本增强编辑（需求 4.5.3 / 6.7.5）', () => {
  const SCRIPT = `<datadef name="Item" lang="c#">\nint price;\n</datadef>
<datatable class="Item" name="items" path="Data/items.json" lang="c#" readwrite="rw">
  <header>
    <cell>price</cell>
  </header>
  <row>
    <cell>100</cell>
  </row>
</datatable>
<exportscript name="discount" input="items" path="Data/out.json" lang="js">function transform(input){ return input.items }</exportscript>
`

  it('渲染 JS Monaco，补全包含 input.<表名> 与字段名', async () => {
    const { session } = prepare(SCRIPT)
    const wrapper = mount(DocumentView, { props: { session } })
    await nextTick()
    const block = wrapper.findComponent(ExportScriptBlock)
    expect(block.exists()).toBe(true)
    const editor = block.findComponent(MonacoEditor)
    expect(editor.props('language')).toBe('javascript')
    const labels = (editor.props('completions') ?? []).map((item: { label: string }) => item.label)
    expect(labels).toContain('input.items')
    expect(labels).toContain('price')
  })

  it('语法错误标红并可点击跳行', async () => {
    const { session } = prepare(SCRIPT.replace('function transform(input){ return input.items }', 'function transform(input){ return ('))
    const wrapper = mount(DocumentView, { props: { session } })
    await nextTick()
    const block = wrapper.findComponent(ExportScriptBlock)
    expect(block.find('.script-error').exists()).toBe(true)
    await block.find('.script-error button').trigger('click')
    expect(Number(block.findComponent(MonacoEditor).props('revealLine'))).toBeGreaterThan(0)
  })
})

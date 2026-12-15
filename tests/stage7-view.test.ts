// @vitest-environment jsdom
/** 阶段 7 渲染：入口 / 缩略图 / 画布 / inspector / 写回撤销 / 阅读模式只读（需求 8.2.4） */
import { describe, expect, it } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import DocumentView from '@renderer/components/DocumentView.vue'
import FlowBlock from '@renderer/components/FlowBlock.vue'
import FlowEditorWindow from '@renderer/components/FlowEditorWindow.vue'
import FlowFieldControl from '@renderer/components/FlowFieldControl.vue'
import { createDocSession } from '@renderer/stores/doc'
import { installFakeBridge } from './helpers/fakeBridge'

const DOC = `<h1>对话</h1>
<datadef name="DialogueNode" lang="c#">
string speaker(control="text", shownode=true);
string text(control="textarea");
string secret(control="text", showinspector=false);
</datadef>
<datadef name="DialogueEdge" lang="c#">
string label(control="text", shownode=true);
string condition(control="text");
</datadef>
<flow name="quest1" nodetype="DialogueNode" edgetype="DialogueEdge" path="Data/dialogues.json" lang="c#">
{
  "nodes": [
    { "id": "n1", "x": 100, "y": 50, "speaker": "村长", "text": "愿意吗？", "secret": "内部" }
  ],
  "edges": []
}
</flow>
`

function prepare(source = DOC, mode: 'edit' | 'read' = 'edit') {
  const bridge = installFakeBridge({ rootPath: '/proj' })
  const session = createDocSession('/proj/docs/a.codingdoc')
  Object.assign(session.state, {
    source,
    savedSource: source,
    mode,
    status: 'ready',
    rootResolved: true,
    rootPath: '/proj',
    problems: []
  })
  return { session, bridge }
}

async function setInput(wrapper: ReturnType<typeof mount>, selector: string, value: string) {
  const input = wrapper.find(selector)
  expect(input.exists()).toBe(true)
  ;(input.element as HTMLInputElement | HTMLTextAreaElement).value = value
  await input.trigger('change')
  await nextTick()
}

describe('flow 文档块与编辑窗口（需求 8.2.4）', () => {
  it('编辑模式显示入口与缩略图，阅读模式只有缩略图不可打开', async () => {
    const { session } = prepare()
    const wrapper = mount(DocumentView, { props: { session } })
    await nextTick()
    const block = wrapper.findComponent(FlowBlock)
    expect(block.exists()).toBe(true)
    expect(block.find('svg.flow-thumb').exists()).toBe(true)
    expect(block.find('[data-action="open-flow"]').exists()).toBe(true)

    session.setMode('read')
    await nextTick()
    expect(wrapper.find('[data-action="open-flow"]').exists()).toBe(false)
    expect(wrapper.findComponent(FlowEditorWindow).exists()).toBe(false)
    expect(wrapper.find('svg.flow-thumb').exists()).toBe(true)
  })

  it('未选中时 inspector 显示图信息；新增节点 / 连线按 schema 建字段', async () => {
    const { session } = prepare()
    const wrapper = mount(DocumentView, { props: { session } })
    await nextTick()
    await wrapper.find('[data-action="open-flow"]').trigger('click')
    await nextTick()
    const window = wrapper.findComponent(FlowEditorWindow)
    expect(window.exists()).toBe(true)
    expect(window.text()).toContain('图信息')
    expect(window.text()).toContain('quest1')
    expect(window.find('[data-action="add-node"]').exists()).toBe(true)
    expect(window.find('[data-action="add-edge"]').exists()).toBe(true)

    await window.find('[data-action="add-node"]').trigger('click')
    await nextTick()
    const fields = window.findAllComponents(FlowFieldControl).map((item) => item.props('field').name)
    expect(fields).toEqual(['speaker', 'text'])
    expect(fields).not.toContain('secret')

    await setInput(window, '[data-field="speaker"] input', '猎人')
    await window.find('[data-action="connect-from"]').setValue('n1')
    await window.find('[data-action="connect-to"]').setValue('n2')
    await window.find('[data-action="add-edge"]').trigger('click')
    await nextTick()
    const edgeFields = window.findAllComponents(FlowFieldControl).map((item) => item.props('field').name)
    expect(edgeFields).toEqual(['label', 'condition'])
    await setInput(window, '[data-field="condition"] input', 'hp>0')
  })

  it('应用只改 flow 区间且进撤销栈；取消不改源码', async () => {
    const { session } = prepare()
    const wrapper = mount(DocumentView, { props: { session } })
    await nextTick()
    await wrapper.find('[data-action="open-flow"]').trigger('click')
    await nextTick()
    let window = wrapper.findComponent(FlowEditorWindow)
    await window.find('[data-action="flow-cancel"]').trigger('click')
    await nextTick()
    expect(session.state.source).toBe(DOC)

    await wrapper.find('[data-action="open-flow"]').trigger('click')
    await nextTick()
    window = wrapper.findComponent(FlowEditorWindow)
    await window.find('[data-action="add-node"]').trigger('click')
    await nextTick()
    await setInput(window, '[data-field="speaker"] input', '猎人')
    await window.find('[data-action="flow-apply"]').trigger('click')
    await flushPromises()
    expect(wrapper.findComponent(FlowEditorWindow).exists()).toBe(false)
    const before = DOC.slice(0, DOC.indexOf('<flow'))
    const after = DOC.slice(DOC.indexOf('</flow>'))
    expect(session.state.source.startsWith(before)).toBe(true)
    expect(session.state.source.endsWith(after)).toBe(true)
    expect(session.state.source).toContain('猎人')
    expect(session.canUndo.value).toBe(true)
    session.undo()
    await nextTick()
    expect(session.state.source).toBe(DOC)
  })

  it('删除节点同时移除相关连线；shownode 标签渲染在缩略图', async () => {
    const { session } = prepare()
    const wrapper = mount(DocumentView, { props: { session } })
    await nextTick()
    expect(wrapper.find('svg.flow-thumb').text()).toContain('村长')
    await wrapper.find('[data-action="open-flow"]').trigger('click')
    await nextTick()
    const window = wrapper.findComponent(FlowEditorWindow)
    await window.find('[data-action="mock-node-click"]').trigger('click')
    await nextTick()
    await window.find('[data-action="delete-selected"]').trigger('click')
    await nextTick()
    expect(window.text()).toContain('0 / 0')
  })
})

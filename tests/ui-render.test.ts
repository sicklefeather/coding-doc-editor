// @vitest-environment jsdom
/**
 * 阅读模式渲染测试：验证「标签 → HTML / 控件」这一层不会在运行时炸掉，
 * 以及 readwrite 对可编辑性的影响（需求 4.1 / 5.1 / 5.2 / 5.4 / 5.9 / 8）。
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import DocumentView from '@renderer/components/DocumentView.vue'
import { createDocSession, type DocSession, type EditorMode } from '@renderer/stores/doc'
import { parseDocument } from '@shared/doc/parser'
import { collectLinkRequests } from '@shared/doc/links'
import type { FieldLinkResult, LinkRequest, LinkResult } from '@shared/types'
import { BLANK_TEMPLATE } from '../src/main/newDocument'
import { installFakeBridge } from './helpers/fakeBridge'

const DOC = `<h1>玩家系统</h1>
<p>说明文字</p>
<ul>
  <li>第一项</li>
  <li>第二项</li>
</ul>
<p>最大生命：<linkfield readwrite="rw" name="MyProject.GameConfig.MaxHp" lang="c#" /></p>
<p>只读速度：<linkfield readwrite="r" path="Scripts/Config.js" name="Config.MaxSpeed" lang="js" /></p>
<code lang="js"><![CDATA[const a = 1 < 2]]></code>
<datadef name="Item" lang="c#">string id;</datadef>
`

function makeField(key: string, name: string, value: string): FieldLinkResult {
  return {
    key,
    kind: 'field',
    ok: true,
    value,
    literalKind: 'number',
    mtimeMs: 1,
    resolvedPath: '/proj/Scripts/GameConfig.cs',
    resolvedName: name,
    editable: true
  }
}

function prepare(
  source = DOC,
  mode: EditorMode = 'read'
): { session: DocSession; requests: LinkRequest[] } {
  installFakeBridge()
  const session = createDocSession('/proj/docs/demo.codingdoc')
  session.state.source = source
  session.state.savedSource = source
  session.state.mode = mode
  session.state.status = 'ready'
  session.state.rootResolved = true
  session.state.rootPath = '/proj'
  session.state.fieldEdits = {}
  session.state.fileEdits = {}
  session.state.problems = []

  const requests = collectLinkRequests(parseDocument(source))
  const links: Record<string, LinkResult> = {}
  for (const request of requests) {
    if (request.tag !== 'linkfield') continue
    const value = request.readwrite === 'rw' ? '100' : '320'
    links[request.key] = makeField(request.key, request.name ?? '', value)
  }
  session.state.links = links
  return { session, requests }
}

beforeEach(() => {
  installFakeBridge()
})

describe('阅读模式渲染', () => {
  it('排版标签按语义渲染', () => {
    const { session } = prepare()
    const wrapper = mount(DocumentView, { props: { session } })
    expect(wrapper.find('h1').text()).toBe('玩家系统')
    expect(wrapper.findAll('li')).toHaveLength(2)
    expect(wrapper.text()).toContain('说明文字')
  })

  it('代码块按原文渲染，不被当成标签', () => {
    const { session } = prepare()
    const wrapper = mount(DocumentView, { props: { session } })
    expect(wrapper.find('pre.code-block').exists()).toBe(true)
    expect(wrapper.find('pre.code-block').text()).toContain('const a = 1 < 2')
  })

  it('linkfield 渲染成行内胶囊：rw 在编辑模式是输入框，r 是只读文本（需求 5.9.1）', () => {
    const { session } = prepare(DOC, 'edit')
    const wrapper = mount(DocumentView, { props: { session } })
    const chips = wrapper.findAll('.link-chip')
    expect(chips).toHaveLength(2)
    // 行内元素：不是独占一行的块
    expect((chips[0].element as HTMLElement).tagName.toLowerCase()).toBe('span')
    const inputs = wrapper.findAll('input.chip-input')
    expect(inputs).toHaveLength(1)
    expect((inputs[0].element as HTMLInputElement).value).toBe('100')
    expect(wrapper.text()).toContain('320')
    expect(wrapper.findAll('.link-chip.ro')).toHaveLength(1)
  })

  it('阅读模式纯只读：胶囊展示值、无输入框、无工具栏（需求 4.1 / 4.9 / 5.9.1）', () => {
    const { session } = prepare(DOC, 'read')
    const wrapper = mount(DocumentView, { props: { session } })
    expect(wrapper.findAll('input.chip-input')).toHaveLength(0)
    expect(wrapper.findAll('input')).toHaveLength(0)
    expect(wrapper.findAll('[contenteditable]')).toHaveLength(0)
    expect(wrapper.find('[data-edit-toolbar]').exists()).toBe(false)
    expect(wrapper.findAll('.link-chip')).toHaveLength(2)
    expect(wrapper.text()).toContain('100')
    expect(wrapper.text()).toContain('320')
  })

  it('改数值只进待写区，不直接改文档文本（手动保存）', async () => {
    const { session, requests } = prepare(DOC, 'edit')
    const wrapper = mount(DocumentView, { props: { session } })
    const rwRequest = requests.find((request) => request.readwrite === 'rw')
    if (!rwRequest) throw new Error('缺少 rw 关联')

    await wrapper.find('input.chip-input').setValue('250')
    expect(session.state.fieldEdits[rwRequest.key]?.value).toBe('250')
    expect(session.state.source).toBe(DOC)
    expect(session.dirty.value).toBe(true)
  })

  it('非法数值会被标记，保存前就能看到错误', async () => {
    const { session, requests } = prepare(DOC, 'edit')
    const wrapper = mount(DocumentView, { props: { session } })
    const rwRequest = requests.find((request) => request.readwrite === 'rw')
    if (!rwRequest) throw new Error('缺少 rw 关联')

    await wrapper.find('input.chip-input').setValue('abc')
    expect(session.state.fieldEdits[rwRequest.key]?.error).toContain('数字')
    expect(wrapper.find('.link-chip.invalid').exists()).toBe(true)
  })

  it('阶段 4 标签渲染为 DSL 编辑器与数据表，而不是占位说明', () => {
    const { session } = prepare()
    const wrapper = mount(DocumentView, { props: { session } })
    expect(wrapper.find('.dsl-block').exists()).toBe(true)
  })

  it('关联块读取失败时显示错误信息（需求 7.5）', async () => {
    const { session, requests } = prepare()
    const rwRequest = requests.find((request) => request.readwrite === 'rw')
    if (!rwRequest) throw new Error('缺少 rw 关联')
    session.state.links = {
      ...session.state.links,
      [rwRequest.key]: {
        key: rwRequest.key,
        ok: false,
        code: 'symbol-not-found',
        message: '找不到符号：MyProject.GameConfig.MaxHp',
        detail: 'C# 按全限定名在项目内 .cs 文件中查找'
      }
    }
    const wrapper = mount(DocumentView, { props: { session } })
    expect(wrapper.find('.link-chip.error').exists()).toBe(true)
    // 错误信息在悬浮卡里（需求 5.9.1）
    await wrapper.find('.link-chip-wrap').trigger('mouseenter')
    await nextTick()
    expect(wrapper.text()).toContain('找不到符号')
  })

  it('编辑模式悬浮卡的 path / name placeholder 带「如」前缀，避免误认成真实值', async () => {
    // 用 JS 的 linkfield（有 path）验证两个输入框
    const src = '<p>图标：<linkfield readwrite="rw" path="Scripts/Config.js" name="Config.Icon" lang="js" /></p>'
    const { session } = prepare(src, 'edit')
    const wrapper = mount(DocumentView, { props: { session } })
    await wrapper.find('.link-chip-wrap').trigger('mouseenter')
    await nextTick()
    const pathInput = wrapper.find('.link-chip-card input[placeholder^="如"]')
    expect(pathInput.exists()).toBe(true)
    // 两个输入框（path / name）都以「如」开头
    const placeholders = wrapper.findAll('.link-chip-card input').map((i) => i.attributes('placeholder') ?? '')
    expect(placeholders.filter((p) => p.startsWith('如 '))).toHaveLength(2)
    wrapper.unmount()
  })

  it('新建出来的模板能在阅读模式正常渲染（占位符号只报错、不崩）', () => {
    const { session } = prepare(BLANK_TEMPLATE)
    const requests = collectLinkRequests(parseDocument(BLANK_TEMPLATE))
    const links: Record<string, LinkResult> = {}
    for (const request of requests) {
      links[request.key] = {
        key: request.key,
        ok: false,
        code: 'symbol-not-found',
        message: `找不到符号：${request.name ?? request.path ?? ''}`
      }
    }
    session.state.links = links

    const wrapper = mount(DocumentView, { props: { session } })
    expect(wrapper.find('h1').text()).toBe('未命名文档')
    expect(wrapper.find('.dsl-block').exists()).toBe(true)
    expect(wrapper.find('.data-block').exists()).toBe(true)
    expect(wrapper.findAll('.link-chip.error')).toHaveLength(3)
    expect(wrapper.text()).not.toContain('文档语法提示')
  })

  it('标题带跳转锚点（大纲点击用）', () => {
    const { session } = prepare()
    const wrapper = mount(DocumentView, { props: { session } })
    expect(wrapper.find('h1').attributes('data-node-start')).toBe('0')
    expect(wrapper.find('[data-doc-path]').attributes('data-doc-path')).toBe(
      '/proj/docs/demo.codingdoc'
    )
  })

  it('阅读模式空段落带 doc-empty-p，以保留空行高度（DECISIONS #100）', () => {
    const { session } = prepare('<p>有内容</p><p></p><p></p><table><tr><td>x</td></tr></table><p></p>')
    const wrapper = mount(DocumentView, { props: { session } })
    const empty = wrapper.findAll('p.doc-empty-p')
    expect(empty).toHaveLength(3)
    expect(wrapper.find('p').classes()).not.toContain('doc-empty-p')
  })
})

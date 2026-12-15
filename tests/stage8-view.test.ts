// @vitest-environment jsdom
/** 阶段 8 渲染：媒体展示 / 右键菜单 / Markdown 粘贴（需求 5.10 / 8.1 / 5.0.4） */
import { describe, expect, it } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import DocumentView from '@renderer/components/DocumentView.vue'
import MediaBlock from '@renderer/components/MediaBlock.vue'
import ResourceContextMenu from '@renderer/components/ResourceContextMenu.vue'
import { createDocSession } from '@renderer/stores/doc'
import { installFakeBridge } from './helpers/fakeBridge'

const DOC = `<h1>媒体</h1>
<img path="Images/hero.png" width="320" height="50%" align="right" caption="主角立绘" />
<audio path="Audio/bgm.mp3" controls="1" />
<video path="Video/demo.mp4" width="640" align="left" />
`

function prepare(source = DOC, options: Parameters<typeof installFakeBridge>[0] = {}, mode: 'edit' | 'read' = 'edit') {
  const bridge = installFakeBridge({ rootPath: '/proj', ...options })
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

describe('内联媒体渲染（需求 5.10）', () => {
  it('图片 / 音频 / 视频按 path 展示，尺寸与 align 由属性决定', async () => {
    const { session } = prepare(DOC, {
      resourceInfo: { exists: true, url: 'file:///proj/Images/hero.png?v=1', mtimeMs: 1 }
    })
    const wrapper = mount(DocumentView, { props: { session } })
    await flushPromises()
    const blocks = wrapper.findAllComponents(MediaBlock)
    expect(blocks).toHaveLength(3)
    const imgBlock = blocks[0]
    expect(imgBlock.find('img').exists()).toBe(true)
    expect(imgBlock.attributes('class')).toContain('align-right')
    expect(imgBlock.find('img').attributes('style')).toContain('width: 320px')
    expect(imgBlock.find('img').attributes('style')).toContain('height: 50%')
    expect(imgBlock.text()).toContain('主角立绘')
    expect(blocks[1].find('audio').attributes('controls')).toBeDefined()
    expect(blocks[2].find('video').attributes('style')).toContain('width: 640px')
  })

  it('文件不存在时显示占位提示，不崩溃', async () => {
    const { session } = prepare('<img path="Images/missing.png" />', {
      resourceInfo: { exists: false, message: '文件不存在' }
    })
    const wrapper = mount(DocumentView, { props: { session } })
    await flushPromises()
    expect(wrapper.find('.media-missing').text()).toContain('文件不存在')
    expect(wrapper.find('img').exists()).toBe(false)
  })

  it('align / 尺寸非法时给提示并回退', async () => {
    const { session } = prepare('<img path="Images/hero.png" align="top" width="abc" />', {
      resourceInfo: { exists: true, url: 'file:///proj/Images/hero.png' }
    })
    const wrapper = mount(DocumentView, { props: { session } })
    await flushPromises()
    const block = wrapper.findComponent(MediaBlock)
    expect(block.attributes('class')).toContain('align-left')
    expect(block.text()).toContain('align 只能是 left / center / right')
    expect(block.text()).toContain('width 只能是像素或百分比')
  })

  it('阅读模式仍展示媒体，但没有任何编辑控件', async () => {
    const { session } = prepare(DOC, { resourceInfo: { exists: true, url: 'file:///x.png' } }, 'read')
    const wrapper = mount(DocumentView, { props: { session } })
    await flushPromises()
    expect(wrapper.findAllComponents(MediaBlock)).toHaveLength(3)
    expect(wrapper.find('.doc-editable').exists()).toBe(false)
  })
})

describe('外部程序右键菜单（需求 8.1）', () => {
  it('打开方式子菜单 + 系统默认打开；点击走主进程 API', async () => {
    const { session, bridge } = prepare(DOC, {
      resourceInfo: { exists: true, url: 'file:///x.png' },
      externalApps: {
        apps: [{ id: 'ps', name: 'Photoshop', command: 'ps.exe', args: '{path}', extensions: ['.png'] }]
      }
    })
    const wrapper = mount(DocumentView, { props: { session } })
    await flushPromises()
    const block = wrapper.findComponent(MediaBlock)
    await block.trigger('contextmenu')
    await flushPromises()
    const menu = wrapper.findComponent(ResourceContextMenu)
    expect(menu.exists()).toBe(true)
    expect(menu.text()).toContain('打开方式')
    await menu.find('.resource-submenu').trigger('mouseenter')
    await nextTick()
    expect(wrapper.findComponent(ResourceContextMenu).text()).toContain('Photoshop')
    await menu.find('[data-action="open-system-direct"]').trigger('click')
    await flushPromises()
    expect(bridge.calls).toContain('openExternal')
  })

  it('识别到 drawio 时顶层出现智能项', async () => {
    const { session } = prepare(DOC, { resourceInfo: { exists: true, isDrawio: true } })
    const wrapper = mount(DocumentView, { props: { session } })
    await flushPromises()
    await wrapper.findComponent(MediaBlock).trigger('contextmenu')
    await flushPromises()
    const menu = wrapper.findComponent(ResourceContextMenu)
    expect(menu.find('[data-action="open-drawio"]').exists()).toBe(true)
  })
})

describe('Markdown 输入转换（需求 5.0.4）', () => {
  it('粘贴纯文本 Markdown 时写入统一标签，而不是字面量', async () => {
    const { session } = prepare('<p>原文</p>')
    const wrapper = mount(DocumentView, { props: { session } })
    await nextTick()
    const editable = wrapper.find('.doc-editable')
    const event = new Event('paste', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'clipboardData', {
      value: { getData: () => '# 标题\n**粗体** [链接](https://example.com)' }
    })
    editable.element.dispatchEvent(event)
    await flushPromises()
    expect(session.state.source).toContain('<h1>标题</h1>')
    expect(session.state.source).toContain('<txt bold="1">粗体</txt>')
    expect(session.state.source).toContain('<a href="https://example.com">链接</a>')
    expect(session.state.source).not.toContain('# 标题')
  })

  it('普通文本粘贴保持原样，不触发 Markdown 转换', async () => {
    const { session } = prepare('<p>原文</p>')
    const wrapper = mount(DocumentView, { props: { session } })
    await nextTick()
    const event = new Event('paste', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'clipboardData', { value: { getData: () => '普通文本' } })
    wrapper.find('.doc-editable').element.dispatchEvent(event)
    await flushPromises()
    expect(session.state.source).toContain('普通文本')
    expect(session.state.source).not.toContain('<p>普通文本</p>')
  })
})

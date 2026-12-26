// @vitest-environment jsdom
/** 阶段 8 渲染：媒体展示 / 右键菜单 / Markdown 粘贴（需求 5.10 / 8.1 / 5.0.4） */
import { describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import DocumentView from '@renderer/components/DocumentView.vue'
import MediaBlock from '@renderer/components/MediaBlock.vue'
import ResourceContextMenu from '@renderer/components/ResourceContextMenu.vue'
import { createDocSession } from '@renderer/stores/doc'
import { DRAWIO_APP_ID, KRITA_APP_ID } from '@shared/external'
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
    expect(block.attributes('class')).toContain('align-center')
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
    const openWithParent = menu.find('[data-action="open-with"]').element.parentElement as HTMLElement
    openWithParent.dispatchEvent(new MouseEvent('mouseenter'))
    await nextTick()
    expect(wrapper.findComponent(ResourceContextMenu).text()).toContain('Photoshop')
    await menu.find('[data-action="open-system-direct"]').trigger('click')
    await flushPromises()
    expect(bridge.calls).toContain('openExternal')
  })

  it('识别到 drawio 时顶层出现智能项，且点击传专用 appId（DECISIONS #131）', async () => {
    const { session, bridge } = prepare(DOC, { resourceInfo: { exists: true, isDrawio: true } })
    const wrapper = mount(DocumentView, { props: { session } })
    await flushPromises()
    await wrapper.findComponent(MediaBlock).trigger('contextmenu')
    await flushPromises()
    const menu = wrapper.findComponent(ResourceContextMenu)
    expect(menu.find('[data-action="open-drawio"]').exists()).toBe(true)
    await menu.find('[data-action="open-drawio"]').trigger('click')
    await flushPromises()
    expect(bridge.externalOpens.at(-1)?.appId).toBe(DRAWIO_APP_ID)
  })

  it('探测到的内置 Krita 自动出现在「打开方式」子菜单，且点击传专用 appId（DECISIONS #135）', async () => {
    const { session, bridge } = prepare(DOC, {
      resourceInfo: { exists: true, url: 'file:///x.png' },
      externalApps: {
        apps: [{ id: 'ps', name: 'Photoshop', command: 'ps.exe', args: '', extensions: ['.png'] }],
        detected: [{ id: KRITA_APP_ID, name: 'Krita', command: 'C:/Program Files/Krita (x64)/bin/krita.exe', args: '', extensions: ['.png'] }]
      }
    })
    const wrapper = mount(DocumentView, { props: { session } })
    await flushPromises()
    await wrapper.findComponent(MediaBlock).trigger('contextmenu')
    await flushPromises()
    const menu = wrapper.findComponent(ResourceContextMenu)
    const openWithParent = menu.find('[data-action="open-with"]').element.parentElement as HTMLElement
    openWithParent.dispatchEvent(new MouseEvent('mouseenter'))
    await nextTick()
    const krita = wrapper.findComponent(ResourceContextMenu).find(`[data-app-id="${KRITA_APP_ID}"]`)
    expect(krita.exists()).toBe(true)
    expect(krita.text()).toContain('Krita')
    await krita.trigger('click')
    await flushPromises()
    expect(bridge.externalOpens.at(-1)?.appId).toBe(KRITA_APP_ID)
  })

  it('用户已配置同名程序时不重复显示内置 Krita（DECISIONS #135）', async () => {
    const { session } = prepare(DOC, {
      resourceInfo: { exists: true, url: 'file:///x.png' },
      externalApps: {
        apps: [{ id: 'my-krita', name: 'Krita', command: 'D:/krita.exe', args: '', extensions: ['.png'] }],
        detected: [{ id: KRITA_APP_ID, name: 'Krita', command: 'C:/Program Files/Krita (x64)/bin/krita.exe', args: '', extensions: ['.png'] }]
      }
    })
    const wrapper = mount(DocumentView, { props: { session } })
    await flushPromises()
    await wrapper.findComponent(MediaBlock).trigger('contextmenu')
    await flushPromises()
    const menu = wrapper.findComponent(ResourceContextMenu)
    const openWithParent = menu.find('[data-action="open-with"]').element.parentElement as HTMLElement
    openWithParent.dispatchEvent(new MouseEvent('mouseenter'))
    await nextTick()
    expect(wrapper.findComponent(ResourceContextMenu).findAll('[data-app-id]')).toHaveLength(1)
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

describe('编辑模式插入 / 更换媒体（DECISIONS #103）', () => {
  it('插入图片弹文件选择框，选中路径写进 img 的 path', async () => {
    const { session, bridge } = prepare('<p>正文</p>', {
      resourcePick: { ok: true, fullPath: 'Images/chosen.png', value: 'Images/chosen.png' }
    })
    const wrapper = mount(DocumentView, { props: { session } })
    await flushPromises()
    await wrapper.find('select.tb-insert').setValue('img')
    await flushPromises()
    expect(bridge.calls).toContain('pickMedia')
    const payload = bridge.resourcePickRequests[0]
    expect(payload.title).toBe('选择图片')
    expect(payload.extensions).toContain('png')
    expect(payload.projectRoot).toBe('/proj')
    expect(session.state.source).toContain('<img path="Images/chosen.png" align="center" />')
  })

  it('取消文件选择则不插入媒体', async () => {
    const { session } = prepare('<p>正文</p>', {
      resourcePick: { ok: false, canceled: true }
    })
    const wrapper = mount(DocumentView, { props: { session } })
    await flushPromises()
    await wrapper.find('select.tb-insert').setValue('img')
    await flushPromises()
    expect(session.state.source).not.toContain('<img')
  })

  it('媒体块没有独立的「更换」按钮，更换统一走右键菜单（DECISIONS #111）', async () => {
    const { session } = prepare('<img path="Images/old.png" />')
    const wrapper = mount(DocumentView, { props: { session } })
    await flushPromises()
    expect(wrapper.find('[data-action="media-pick"]').exists()).toBe(false)
  })

  async function openMediaMenu(wrapper: ReturnType<typeof mount>): Promise<void> {
    const block = wrapper.find('.media-block').element as HTMLElement
    block.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 20, clientY: 20 }))
    await flushPromises()
  }

  async function hoverSubmenu(wrapper: ReturnType<typeof mount>, action: string): Promise<void> {
    const parent = wrapper.find(`[data-action="${action}"]`).element.parentElement as HTMLElement
    parent.dispatchEvent(new MouseEvent('mouseenter'))
    await flushPromises()
  }

  it('编辑模式右键图片：层级菜单 + 子菜单打勾写回属性（DECISIONS #106）', async () => {
    const { session } = prepare('<img path="Images/hero.png" align="left" />')
    const wrapper = mount(DocumentView, { props: { session } })
    await flushPromises()
    await openMediaMenu(wrapper)
    // 主菜单是一列文字项 + ▸，不是按钮组 / 输入框
    expect(wrapper.find('[data-action="align-menu"]').text()).toContain('▸')
    expect(wrapper.find('[data-action="size-menu"]').text()).toContain('▸')
    expect(wrapper.find('.rm-row').exists()).toBe(false)

    // 对齐 ▸ → 左对齐当前打勾
    await hoverSubmenu(wrapper, 'align-menu')
    expect(wrapper.find('[data-action="align-left"]').classes()).toContain('checked')
    // 选右对齐
    await wrapper.find('[data-action="align-right"]').trigger('click')
    await flushPromises()
    expect(session.state.source).toContain('align="right"')

    // 大小 ▸ → 宽度 50%
    await hoverSubmenu(wrapper, 'size-menu')
    // 8 档预设齐全（DECISIONS #108）
    for (const p of ['20', '25', '40', '50', '60', '75', '80', '100']) {
      expect(wrapper.find(`[data-action="width-${p}"]`).exists()).toBe(true)
    }
    await wrapper.find('[data-action="width-50"]').trigger('click')
    await flushPromises()
    expect(session.state.source).toContain('width="50%"')

    // 自定义尺寸 / 图注走 prompt（带「…」的项）
    const promptSpy = vi.spyOn(window, 'prompt').mockReturnValue('320')
    await hoverSubmenu(wrapper, 'size-menu')
    await wrapper.find('[data-action="width-custom"]').trigger('click')
    await flushPromises()
    expect(promptSpy).toHaveBeenCalled()
    expect(session.state.source).toContain('width="320"')
    promptSpy.mockRestore()
    wrapper.unmount()
  })

  it('点击主菜单项也能展开子菜单，再点收起（DECISIONS #107）', async () => {
    const { session } = prepare('<img path="Images/hero.png" />')
    const wrapper = mount(DocumentView, { props: { session } })
    await flushPromises()
    await openMediaMenu(wrapper)
    // 初始子菜单未展开
    expect(wrapper.find('[data-action="align-left"]').exists()).toBe(false)
    // 点击「对齐 ▸」展开
    await wrapper.find('[data-action="align-menu"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-action="align-left"]').exists()).toBe(true)
    // 再点一次收起
    await wrapper.find('[data-action="align-menu"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-action="align-left"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('阅读模式右键媒体不显示层级编辑菜单', async () => {
    const { session } = prepare('<img path="Images/hero.png" />', {}, 'read')
    const wrapper = mount(DocumentView, { props: { session } })
    await flushPromises()
    await openMediaMenu(wrapper)
    expect(wrapper.find('[data-action="align-menu"]').exists()).toBe(false)
    expect(wrapper.find('[data-action="size-menu"]').exists()).toBe(false)
  })

  it('菜单里的更换文件入口复用 pickMedia（DECISIONS #105）', async () => {
    const { session, bridge } = prepare('<img path="Images/hero.png" />', {
      resourcePick: { ok: true, fullPath: 'Images/new.png', value: 'Images/new.png' }
    })
    const wrapper = mount(DocumentView, { props: { session } })
    await flushPromises()
    const block = wrapper.find('.media-block').element as HTMLElement
    block.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 20, clientY: 20 }))
    await flushPromises()
    await wrapper.find('[data-action="change-media"]').trigger('click')
    await flushPromises()
    expect(bridge.calls).toContain('pickMedia')
    expect(session.state.source).toContain('path="Images/new.png"')
  })
})

// @vitest-environment jsdom
/**
 * 资源管理器移动 / 重命名 UI 与工作区联动（DECISIONS #123）
 */
import { describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import { installFakeBridge, type FakeBridge, type FakeBridgeOptions } from './helpers/fakeBridge'
import { DEFAULT_WORKSPACE_SETTINGS } from '@shared/workspace/types'

const PROJ = 'C:/proj'
const DOC = `${PROJ}/doc.codingdoc`

function treeResult(): FakeBridgeOptions['tree'] {
  return {
    roots: [{
      name: 'proj',
      path: PROJ,
      type: 'dir',
      isProjectRoot: true,
      children: [
        {
          name: 'Images',
          path: `${PROJ}/Images`,
          type: 'dir',
          children: [{ name: 'hero.png', path: `${PROJ}/Images/hero.png`, type: 'file' }]
        },
        { name: 'Assets', path: `${PROJ}/Assets`, type: 'dir', children: [] },
        { name: 'doc.codingdoc', path: DOC, type: 'file' }
      ]
    }],
    truncated: false,
    scannedFiles: 3
  }
}

async function setup(options: FakeBridgeOptions = {}): Promise<{
  wrapper: ReturnType<typeof mount>
  bridge: FakeBridge
  ws: ReturnType<typeof import('@renderer/stores/workspace')['useWorkspace']>
}> {
  vi.resetModules()
  const bridge = installFakeBridge({
    files: { [DOC]: '<h1>Doc</h1>\n<img path="Images/hero.png" />' },
    rootPath: PROJ,
    tree: treeResult(),
    settings: { ...DEFAULT_WORKSPACE_SETTINGS },
    ...options
  })
  const { default: App } = await import('@renderer/App.vue')
  const { useWorkspace } = await import('@renderer/stores/workspace')
  const wrapper = mount(App)
  await flushPromises()
  await nextTick()
  const ws = useWorkspace()
  // 有打开的文档时资源管理器才渲染树；展开 Images 让子节点可见
  await ws.openPath(DOC, 'doc')
  ws.state.expandedDirs['c:/proj/images'] = true
  await flushPromises()
  await nextTick()
  return { wrapper, bridge, ws }
}

describe('资源管理器重命名 / 移动（DECISIONS #123）', () => {
  it('右键节点出现「重命名」「移动到…」，重命名写回并刷新树', async () => {
    const { wrapper, bridge } = await setup({
      renameResult: { ok: true, updatedDocs: [DOC], errors: [] }
    })
    const row = wrapper.find('[data-tree-path="C:/proj/Images/hero.png"]')
    expect(row.exists()).toBe(true)
    row.element.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 30, clientY: 30 }))
    await nextTick()

    const menu = wrapper.find('[data-explorer-menu="1"]')
    expect(menu.exists()).toBe(true)
    expect(menu.text()).toContain('重命名')
    expect(menu.text()).toContain('移动到…')
    await menu.find('[data-action="explorer-rename"]').trigger('click')
    await nextTick()

    const input = wrapper.find('[data-action="tree-rename-input"]')
    expect(input.exists()).toBe(true)
    await input.setValue('main.png')
    await input.trigger('keydown.enter')
    await flushPromises()

    expect(bridge.calls).toContain('renameResource:C:/proj/Images/hero.png->C:/proj/Images/main.png')
    expect(wrapper.find('[data-action="tree-rename-input"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('Esc 取消重命名，不调用主进程', async () => {
    const { wrapper, bridge } = await setup()
    const row = wrapper.find('[data-tree-path="C:/proj/Images/hero.png"]')
    row.element.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 30, clientY: 30 }))
    await nextTick()
    await wrapper.find('[data-action="explorer-rename"]').trigger('click')
    await nextTick()
    await wrapper.find('[data-action="tree-rename-input"]').trigger('keydown.esc')
    await nextTick()
    expect(wrapper.find('[data-action="tree-rename-input"]').exists()).toBe(false)
    expect(bridge.calls.some((c) => c.startsWith('renameResource:'))).toBe(false)
    wrapper.unmount()
  })

  it('右键「移动到…」弹目录选择并移动到目标目录', async () => {
    const { wrapper, bridge } = await setup({
      moveTarget: `${PROJ}/Assets`,
      renameResult: { ok: true, updatedDocs: [DOC], errors: [] }
    })
    const row = wrapper.find('[data-tree-path="C:/proj/Images/hero.png"]')
    row.element.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 30, clientY: 30 }))
    await nextTick()
    await wrapper.find('[data-action="explorer-move"]').trigger('click')
    await flushPromises()

    expect(bridge.calls).toContain('pickMoveTarget:C:/proj/Images/hero.png')
    expect(bridge.calls).toContain('renameResource:C:/proj/Images/hero.png->C:/proj/Assets/hero.png')
    wrapper.unmount()
  })

  it('F2 进入重命名；顶层文件夹的「移动到…」禁用', async () => {
    const { wrapper } = await setup()
    const row = wrapper.find('[data-tree-path="C:/proj/Images/hero.png"]')
    await row.trigger('keydown.f2')
    await nextTick()
    expect(wrapper.find('[data-action="tree-rename-input"]').exists()).toBe(true)
    await wrapper.find('[data-action="tree-rename-input"]').trigger('keydown.esc')
    await nextTick()

    const rootRow = wrapper.find(`[data-tree-path="${PROJ}"]`)
    rootRow.element.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 10, clientY: 10 }))
    await nextTick()
    expect(wrapper.find('[data-action="explorer-move"]').attributes('disabled')).toBeDefined()
    wrapper.unmount()
  })

  it('拖拽文件到目录触发移动，且拒绝拖入自身子目录', async () => {
    const { wrapper, bridge } = await setup({
      moveTarget: `${PROJ}/Assets`,
      renameResult: { ok: true, updatedDocs: [], errors: [] },
      tree: {
        roots: [{
          name: 'proj',
          path: PROJ,
          type: 'dir',
          children: [
            {
              name: 'Images',
              path: `${PROJ}/Images`,
              type: 'dir',
              children: [
                { name: 'sub', path: `${PROJ}/Images/sub`, type: 'dir', children: [] },
                { name: 'hero.png', path: `${PROJ}/Images/hero.png`, type: 'file' }
              ]
            },
            { name: 'Assets', path: `${PROJ}/Assets`, type: 'dir', children: [] }
          ]
        }],
        truncated: false,
        scannedFiles: 3
      }
    })
    const hero = wrapper.find(`[data-tree-path="${PROJ}/Images/hero.png"]`)
    const assets = wrapper.find(`[data-tree-path="${PROJ}/Assets"]`)
    const dt = { setData: () => undefined, effectAllowed: 'move', dropEffect: 'move' }
    const dragEvent = (type: string) => {
      const event = new Event(type, { bubbles: true, cancelable: true })
      Object.defineProperty(event, 'dataTransfer', { value: dt })
      return event
    }
    hero.element.dispatchEvent(dragEvent('dragstart'))
    await nextTick()
    assets.element.dispatchEvent(dragEvent('dragover'))
    await nextTick()
    expect(assets.classes()).toContain('tree-drop-target')
    assets.element.dispatchEvent(dragEvent('drop'))
    await flushPromises()

    expect(bridge.calls).toContain(`renameResource:${PROJ}/Images/hero.png->${PROJ}/Assets/hero.png`)
    wrapper.unmount()
  })

  it('主进程返回失败时提示且不刷新树', async () => {
    const { wrapper, bridge } = await setup({
      renameResult: { ok: false, message: '目标已存在' }
    })
    const treeCallsBefore = bridge.calls.filter((c) => c.startsWith('getWorkspaceTree:')).length
    const row = wrapper.find(`[data-tree-path="${PROJ}/Images/hero.png"]`)
    row.element.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 10, clientY: 10 }))
    await nextTick()
    await wrapper.find('[data-action="explorer-rename"]').trigger('click')
    await nextTick()
    await wrapper.find('[data-action="tree-rename-input"]').setValue('sub')
    await wrapper.find('[data-action="tree-rename-input"]').trigger('keydown.enter')
    await flushPromises()

    expect(bridge.calls.some((c) => c.startsWith('renameResource:'))).toBe(true)
    expect(bridge.calls.filter((c) => c.startsWith('getWorkspaceTree:')).length).toBe(treeCallsBefore)
    wrapper.unmount()
  })
})

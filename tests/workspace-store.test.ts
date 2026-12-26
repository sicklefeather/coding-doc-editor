// @vitest-environment jsdom
/**
 * 工作区状态（阶段 2.5）：多标签、分屏 / 合并、持久化恢复、关闭汇总提醒、资源管理器根
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import App from '@renderer/App.vue'
import { pathKey } from '@renderer/stores/workspace'
import { installFakeBridge, type FakeBridge, type FakeBridgeOptions } from './helpers/fakeBridge'
import { DEFAULT_WORKSPACE_SETTINGS, type PersistedUiState } from '@shared/workspace/types'

const DOC_A = 'C:/proj/docs/a.codingdoc'
const DOC_B = 'C:/proj/docs/b.codingdoc'
const CODE_FILE = 'C:/proj/Scripts/Player.js'

const A_SOURCE = '<h1>A 标题</h1><h2>A 子标题</h2>'
const B_SOURCE = '<h1>B 标题</h1>'

async function freshWorkspace(options: FakeBridgeOptions = {}): Promise<{
  ws: ReturnType<typeof import('@renderer/stores/workspace')['useWorkspace']>
  bridge: FakeBridge
}> {
  vi.resetModules()
  const bridge = installFakeBridge({
    files: { [DOC_A]: A_SOURCE, [DOC_B]: B_SOURCE, [CODE_FILE]: 'export class Player {}' },
    rootPath: 'C:/proj',
    settings: { ...DEFAULT_WORKSPACE_SETTINGS },
    ...options
  })
  const mod = await import('@renderer/stores/workspace')
  return { ws: mod.useWorkspace(), bridge }
}

// freshWorkspace 每次 vi.resetModules() 都会重新加载 store；模块级 watch 的防抖定时器
// 若拖到 jsdom teardown 之后触发，会抛 window is not defined，逐个测试结束前统一清掉
const pendingTimers = new Set<number>()
const nativeSetTimeout = window.setTimeout.bind(window)

beforeEach(() => {
  installFakeBridge()
  vi.spyOn(window, 'setTimeout').mockImplementation(((handler: TimerHandler, delay?: number, ...args: unknown[]) => {
    const id = nativeSetTimeout(handler as (...a: unknown[]) => void, delay, ...args)
    pendingTimers.add(id as unknown as number)
    return id
  }) as typeof window.setTimeout)
})

afterEach(() => {
  for (const id of pendingTimers) window.clearTimeout(id)
  pendingTimers.clear()
  vi.restoreAllMocks()
})

describe('新建文档（走工作区标签）', () => {
  it('新建后成为活动标签，并完成项目根解析', async () => {
    const created = 'C:/proj/docs/新建.codingdoc'
    const { ws, bridge } = await freshWorkspace({
      createResult: { ok: true, path: created, overwritten: false },
      files: { [created]: '<h1>新文档</h1>' }
    })

    const ok = await ws.newDocument()

    expect(ok).toBe(true)
    expect(bridge.calls).toContain('createDocument')
    expect(ws.state.layout.groups[0].tabs).toHaveLength(1)
    expect(ws.activeDoc.value?.state.path).toBe(created)
    expect(ws.activeDoc.value?.state.status).toBe('ready')
    expect(ws.activeDoc.value?.state.rootPath).toBe('C:/proj')
    expect(ws.activeDoc.value?.state.mode).toBe('read')
    expect(ws.anyDirty.value).toBe(false)
  })

  it('取消保存对话框则不产生标签', async () => {
    const { ws, bridge } = await freshWorkspace({ createResult: { ok: false, canceled: true } })
    expect(await ws.newDocument()).toBe(false)
    expect(bridge.calls).toContain('createDocument')
    expect(ws.state.layout.groups[0].tabs).toHaveLength(0)
  })

  it('写盘失败给出提示且不产生标签', async () => {
    const { ws } = await freshWorkspace({
      createResult: { ok: false, canceled: false, message: '写入失败：权限不足' }
    })
    expect(await ws.newDocument()).toBe(false)
    expect(ws.state.toast).toContain('写入失败')
    expect(ws.state.layout.groups[0].tabs).toHaveLength(0)
  })

  it('项目根缓存未命中时会走「选择项目根目录」弹窗', async () => {
    const created = 'C:/proj/docs/新建.codingdoc'
    const { ws, bridge } = await freshWorkspace({
      rootPath: null,
      suggested: 'C:/proj',
      createResult: { ok: true, path: created, overwritten: false },
      files: { [created]: '<h1>新文档</h1>' }
    })

    await ws.newDocument()

    expect(bridge.calls.some((call) => call.startsWith('showRootDialog'))).toBe(true)
    expect(ws.activeDoc.value?.state.rootPath).toBe('C:/proj')
  })
})

describe('打开多个文档', () => {
  it('两个文档各占一个标签，活动标签跟随最近打开的', async () => {
    const { ws } = await freshWorkspace()
    await ws.openPath(DOC_A, 'doc')
    await ws.openPath(DOC_B, 'doc')

    expect(ws.state.layout.groups[0].tabs).toHaveLength(2)
    expect(ws.activeDoc.value?.state.path).toBe(DOC_B)

    await ws.activateTabById(`doc:${DOC_A.toLowerCase()}`)
    expect(ws.activeDoc.value?.state.path).toBe(DOC_A)
  })

  it('重复打开同一文件只聚焦，不新增标签', async () => {
    const { ws } = await freshWorkspace()
    await ws.openPath(DOC_A, 'doc')
    await ws.openPath(DOC_A, 'doc')
    expect(ws.state.layout.groups[0].tabs).toHaveLength(1)
  })

  it('代码文件以只读标签打开，大纲为空', async () => {
    const { ws } = await freshWorkspace()
    await ws.openPath(DOC_A, 'doc')
    await ws.openPath(CODE_FILE, 'code')

    expect(ws.state.layout.groups[0].tabs.map((tab) => tab.kind)).toEqual(['doc', 'code'])
    expect(ws.activeCode.value?.status).toBe('ready')
    expect(ws.activeCode.value?.content).toContain('export class Player')
    expect(ws.outline.value).toEqual([])
  })

  it('图片 / 音视频文件走媒体预览，不按 UTF-8 文本读取（DECISIONS #138）', async () => {
    const { ws, bridge } = await freshWorkspace()
    await ws.openPath('C:/proj/Assets/hero.png', 'code')
    expect(ws.activeCode.value?.mediaKind).toBe('img')
    expect(ws.activeCode.value?.url).toBeTruthy()
    expect(ws.activeCode.value?.content).toBe('')
    expect(bridge.calls).toContain('resourceInfo')
    expect(bridge.calls).not.toContain('readDocument:C:/proj/Assets/hero.png')

    const { default: CodeFileView } = await import('@renderer/components/CodeFileView.vue')
    const wrapper = mount(CodeFileView, { props: { file: ws.activeCode.value! } })
    await nextTick()
    expect(wrapper.find('.media-preview img').attributes('src')).toBe(ws.activeCode.value?.url)
    expect(wrapper.find('.code-view-body').exists()).toBe(false)
    expect(wrapper.find('[data-action="zoom-in"]').exists()).toBe(true)
    expect(wrapper.find('[data-action="zoom-out"]').exists()).toBe(true)
    expect(wrapper.find('[data-action="zoom-fit"]').exists()).toBe(true)
    expect(wrapper.find('[data-action="zoom-actual"]').exists()).toBe(true)

    // 围绕图片中心缩放 + 拖拽平移（DECISIONS #140）
    const img = wrapper.find('.media-preview img')
    Object.defineProperty(img.element, 'naturalWidth', { value: 120, configurable: true })
    Object.defineProperty(img.element, 'naturalHeight', { value: 80, configurable: true })
    await img.trigger('load')
    await nextTick()
    expect(wrapper.find('.media-preview img').attributes('style')).toContain('scale(1)')
    await wrapper.find('[data-action="zoom-in"]').trigger('click')
    expect(wrapper.find('.media-preview img').attributes('style')).toContain('scale(1.25)')
    expect(wrapper.find('.media-preview-percent').text()).toBe('125%')

    const stage = wrapper.find('.media-preview-stage')
    await stage.trigger('pointerdown', { button: 0, pointerId: 1, clientX: 100, clientY: 100 })
    await stage.trigger('pointermove', { pointerId: 1, clientX: 140, clientY: 120 })
    await stage.trigger('pointerup', { pointerId: 1, clientX: 140, clientY: 120 })
    const draggedStyle = wrapper.find('.media-preview img').attributes('style') ?? ''
    expect(draggedStyle).toContain('calc(-50% + 40px)')
    expect(draggedStyle).toContain('calc(-50% + 20px)')

    await wrapper.find('[data-action="zoom-fit"]').trigger('click')
    const fitStyle = wrapper.find('.media-preview img').attributes('style') ?? ''
    expect(fitStyle).toContain('calc(-50% + 0px)')
    expect(fitStyle).toContain('scale(1)')
    wrapper.unmount()
  })
})

describe('分屏与合并', () => {
  it('拖到右边缘拆成两个组，方向为左右', async () => {
    const { ws } = await freshWorkspace()
    await ws.openPath(DOC_A, 'doc')
    await ws.openPath(DOC_B, 'doc')

    const groupId = ws.state.layout.groups[0].id
    ws.beginDrag(`doc:${DOC_B.toLowerCase()}`, groupId, 1)
    ws.setDropTarget({ kind: 'split', groupId, side: 'right' })
    ws.performDrop()

    expect(ws.state.layout.groups).toHaveLength(2)
    expect(ws.state.layout.direction).toBe('row')
    expect(ws.state.layout.groups[1].tabs[0].path).toBe(DOC_B)
    expect(ws.activeDoc.value?.state.path).toBe(DOC_B)
  })

  it('拖到下边缘拆出上下布局', async () => {
    const { ws } = await freshWorkspace()
    await ws.openPath(DOC_A, 'doc')
    await ws.openPath(DOC_B, 'doc')

    const groupId = ws.state.layout.groups[0].id
    ws.beginDrag(`doc:${DOC_B.toLowerCase()}`, groupId, 1)
    ws.setDropTarget({ kind: 'split', groupId, side: 'bottom' })
    ws.performDrop()

    expect(ws.state.layout.direction).toBe('column')
    expect(ws.state.layout.groups).toHaveLength(2)
  })

  it('拖回另一个组中间就合并回一个组，顺序按落点', async () => {
    const { ws } = await freshWorkspace()
    await ws.openPath(DOC_A, 'doc')
    await ws.openPath(DOC_B, 'doc')

    const firstGroupId = ws.state.layout.groups[0].id
    ws.beginDrag(`doc:${DOC_B.toLowerCase()}`, firstGroupId, 1)
    ws.setDropTarget({ kind: 'split', groupId: firstGroupId, side: 'right' })
    ws.performDrop()
    expect(ws.state.layout.groups).toHaveLength(2)

    const secondGroupId = ws.state.layout.groups[1].id
    ws.beginDrag(`doc:${DOC_B.toLowerCase()}`, secondGroupId, 0)
    ws.setDropTarget({ kind: 'index', groupId: firstGroupId, index: 0 })
    ws.performDrop()

    expect(ws.state.layout.groups).toHaveLength(1)
    expect(ws.state.layout.groups[0].tabs.map((tab) => tab.path)).toEqual([DOC_B, DOC_A])
  })

  it('同组拖拽只改变顺序，不改活动标签', async () => {
    const { ws } = await freshWorkspace()
    await ws.openPath(DOC_A, 'doc')
    await ws.openPath(DOC_B, 'doc')

    const groupId = ws.state.layout.groups[0].id
    ws.beginDrag(`doc:${DOC_A.toLowerCase()}`, groupId, 0)
    ws.setDropTarget({ kind: 'index', groupId, index: 2 })
    ws.performDrop()

    expect(ws.state.layout.groups[0].tabs.map((tab) => tab.path)).toEqual([DOC_B, DOC_A])
    expect(ws.state.layout.activeTabId).toBe(`doc:${DOC_B.toLowerCase()}`)
  })

  it('已有两个组时不再拆第三个（本阶段上限）', async () => {
    const { ws } = await freshWorkspace()
    await ws.openPath(DOC_A, 'doc')
    await ws.openPath(DOC_B, 'doc')

    const groupId = ws.state.layout.groups[0].id
    ws.beginDrag(`doc:${DOC_B.toLowerCase()}`, groupId, 1)
    ws.setDropTarget({ kind: 'split', groupId, side: 'right' })
    ws.performDrop()

    const second = ws.state.layout.groups[1]
    ws.beginDrag(`doc:${DOC_A.toLowerCase()}`, ws.state.layout.groups[0].id, 0)
    ws.setDropTarget({ kind: 'split', groupId: second.id, side: 'bottom' })
    ws.performDrop()

    expect(ws.state.layout.groups).toHaveLength(2)
    expect(ws.state.toast).toContain('最多 2 个编辑器组')
  })
})

describe('布局持久化与重启恢复', () => {
  it('保存的 UI 状态包含分组、活动标签与侧边栏', async () => {
    const { ws, bridge } = await freshWorkspace()
    await ws.openPath(DOC_A, 'doc')
    await ws.openPath(DOC_B, 'doc')

    const groupId = ws.state.layout.groups[0].id
    ws.beginDrag(`doc:${DOC_B.toLowerCase()}`, groupId, 1)
    ws.setDropTarget({ kind: 'split', groupId, side: 'right' })
    ws.performDrop()
    ws.setSidebarView('outline')
    ws.setSidebarWidth(300)
    ws.persistNow()

    const saved = bridge.savedUi.at(-1)
    expect(saved).toBeTruthy()
    expect(saved?.layout.groups).toHaveLength(2)
    expect(saved?.layout.activeTabId).toBe(`doc:${DOC_B.toLowerCase()}`)
    expect(saved?.sidebar).toMatchObject({ view: 'outline', width: 300, collapsed: false })
    // 缓存里只有 UI 状态，不含文档内容
    expect(JSON.stringify(saved)).not.toContain('A 标题')
  })

  it('重启后按缓存恢复两个组与活动标签', async () => {
    const ui: PersistedUiState = {
      version: 1,
      layout: {
        direction: 'row',
        groups: [
          { id: 'g1', tabs: [{ kind: 'doc', path: DOC_A }], activeTabId: `doc:${DOC_A.toLowerCase()}` },
          { id: 'g2', tabs: [{ kind: 'doc', path: DOC_B }], activeTabId: `doc:${DOC_B.toLowerCase()}` }
        ],
        activeGroupId: 'g2',
        activeTabId: `doc:${DOC_B.toLowerCase()}`
      },
      sidebar: { view: 'outline', width: 280, collapsed: false }
    }

    const { ws, bridge } = await freshWorkspace({ ui })
    await ws.init()

    expect(ws.state.layout.groups).toHaveLength(2)
    expect(ws.state.layout.direction).toBe('row')
    expect(ws.state.sidebar).toMatchObject({ view: 'outline', width: 280 })
    expect(ws.activeDoc.value?.state.path).toBe(DOC_B)
    expect(ws.activeDoc.value?.state.status).toBe('ready')
    // 另一个组里的文档也已读入（切过去就能用）
    expect(ws.state.docs[`c:/proj/docs/a.codingdoc`]?.state.status).toBe('ready')

    // 恢复时未激活的标签也要拿到缓存里的项目根，否则资源管理器会多出一个「文档所在目录」根
    expect(ws.state.docs[`c:/proj/docs/a.codingdoc`]?.state.rootResolved).toBe(true)
    bridge.calls.length = 0
    await ws.refreshTree()
    expect(bridge.calls.find((call) => call.startsWith('getWorkspaceTree:'))).toBe(
      'getWorkspaceTree:C:/proj:C:/proj'
    )
  })

  it('恢复时丢掉已经不存在的文件', async () => {
    const ui: PersistedUiState = {
      version: 1,
      layout: {
        direction: 'row',
        groups: [
          {
            id: 'g1',
            tabs: [
              { kind: 'doc', path: DOC_A },
              { kind: 'doc', path: 'C:/proj/docs/missing.codingdoc' }
            ],
            activeTabId: `doc:${DOC_A.toLowerCase()}`
          }
        ],
        activeGroupId: 'g1',
        activeTabId: `doc:${DOC_A.toLowerCase()}`
      },
      sidebar: { view: 'explorer', width: 264, collapsed: false }
    }

    const { ws } = await freshWorkspace({ ui })
    await ws.init()

    expect(ws.state.layout.groups[0].tabs.map((tab) => tab.path)).toEqual([DOC_A])
    expect(ws.state.toast).toContain('已不存在')
  })
})

describe('关闭与未保存提醒', () => {
  it('关闭窗口时把所有未保存文档汇总成一次提醒（2 个文档）', async () => {
    const { ws, bridge } = await freshWorkspace({ askUnsaved: 'save' })
    await ws.openPath(DOC_A, 'doc')
    await ws.openPath(DOC_B, 'doc')

    const docA = ws.state.docs[`c:/proj/docs/a.codingdoc`]
    const docB = ws.state.docs[`c:/proj/docs/b.codingdoc`]
    if (!docA || !docB) throw new Error('文档会话缺失')
    docA.setSource('<h1>改 A</h1>')
    docB.setSource('<h1>改 B</h1>')
    expect(ws.dirtyDocs.value).toHaveLength(2)

    await ws.handleCloseRequest()

    expect(bridge.askCounts).toEqual([2])
    expect(bridge.savedDocs.map((entry) => entry.path).sort()).toEqual([DOC_A, DOC_B].sort())
    expect(bridge.closed).toBe(1)
  })

  it('选择取消则既不保存也不关闭', async () => {
    const { ws, bridge } = await freshWorkspace({ askUnsaved: 'cancel' })
    await ws.openPath(DOC_A, 'doc')
    ws.state.docs[`c:/proj/docs/a.codingdoc`]?.setSource('<h1>改 A</h1>')

    await ws.handleCloseRequest()

    expect(bridge.savedDocs).toHaveLength(0)
    expect(bridge.closed).toBe(0)
  })

  it('关闭单个脏标签：选取消则标签保留', async () => {
    const { ws, bridge } = await freshWorkspace({ askUnsaved: 'cancel' })
    await ws.openPath(DOC_A, 'doc')
    ws.state.docs[`c:/proj/docs/a.codingdoc`]?.setSource('<h1>改 A</h1>')

    expect(await ws.closeTab(`doc:${DOC_A.toLowerCase()}`)).toBe(false)
    expect(ws.state.layout.groups[0].tabs).toHaveLength(1)
    expect(bridge.askCounts).toEqual([1])
  })

  it('关闭最后一个标签后保留空组，活动标签为空', async () => {
    const { ws } = await freshWorkspace()
    await ws.openPath(DOC_A, 'doc')
    await ws.closeTab(`doc:${DOC_A.toLowerCase()}`)

    expect(ws.state.layout.groups).toHaveLength(1)
    expect(ws.state.layout.groups[0].tabs).toHaveLength(0)
    expect(ws.activeTab.value).toBeNull()
  })
})

describe('大纲跟随活动标签', () => {
  it('切换标签时大纲内容随之变化', async () => {
    const { ws } = await freshWorkspace()
    await ws.openPath(DOC_A, 'doc')
    await ws.openPath(DOC_B, 'doc')

    expect(ws.outline.value.map((item) => item.text)).toEqual(['B 标题'])
    await ws.activateTabById(`doc:${DOC_A.toLowerCase()}`)
    expect(ws.outline.value.map((item) => item.text)).toEqual(['A 标题'])
    expect(ws.outline.value[0].children.map((item) => item.text)).toEqual(['A 子标题'])
  })

  it('点击大纲会记录跳转目标（阅读模式滚动 / 源码模式定位）', async () => {
    const { ws } = await freshWorkspace()
    await ws.openPath(DOC_A, 'doc')
    const target = ws.outline.value[0].children[0]
    ws.jumpTo(target)

    expect(ws.state.jump).toMatchObject({ docPath: DOC_A, start: target.start, line: target.line })
  })
})

describe('资源管理器根与项目根着色', () => {
  it('已确认项目根的文档：顶层用项目根，并标记为项目根', async () => {
    const { ws, bridge } = await freshWorkspace()
    await ws.openPath(DOC_A, 'doc')
    bridge.calls.length = 0
    await ws.refreshTree()

    const call = bridge.calls.find((item) => item.startsWith('getWorkspaceTree:'))
    expect(call).toBe('getWorkspaceTree:C:/proj:C:/proj')
  })

  it('只有兜底根（非项目根）时用文档所在目录，且不标记', async () => {
    const { ws, bridge } = await freshWorkspace({ rootPath: null, suggested: 'C:/proj', files: { [DOC_A]: A_SOURCE } })
    await ws.openPath(DOC_A, 'doc')
    expect(ws.activeDoc.value?.state.rootIsFallback).toBe(true)

    bridge.calls.length = 0
    await ws.refreshTree()
    const call = bridge.calls.find((item) => item.startsWith('getWorkspaceTree:'))
    expect(call).toBe('getWorkspaceTree:C:/proj/docs:')
  })

  it('只打开代码文件时用它的所在目录，且不标记项目根', async () => {
    const { ws, bridge } = await freshWorkspace()
    await ws.openPath(CODE_FILE, 'code')
    bridge.calls.length = 0
    await ws.refreshTree()

    const call = bridge.calls.find((item) => item.startsWith('getWorkspaceTree:'))
    expect(call).toBe('getWorkspaceTree:C:/proj/Scripts:')
  })
})


describe('打开文件夹（需求 4.8.2）', () => {
  const GAME_ROOT = 'C:/other/game'
  const PLAIN_DIR = 'C:/other/notes'

  it('选中的文件夹成为顶层节点；自身是项目根时异色标记', async () => {
    const { ws, bridge } = await freshWorkspace({
      folderPick: GAME_ROOT,
      projectFolders: [GAME_ROOT]
    })

    expect(await ws.openFolderDialog()).toBe(true)
    expect(bridge.calls).toContain('openFolder')
    expect(ws.state.openedFolders).toEqual([{ path: GAME_ROOT, isProjectRoot: true }])

    bridge.calls.length = 0
    await ws.refreshTree()
    expect(bridge.calls.find((call) => call.startsWith('getWorkspaceTree:'))).toBe(
      `getWorkspaceTree:${GAME_ROOT}:${GAME_ROOT}`
    )
  })

  it('普通文件夹按目录原样展示，不被当成项目根', async () => {
    const { ws, bridge } = await freshWorkspace({ folderPick: PLAIN_DIR })
    await ws.openFolderDialog()

    bridge.calls.length = 0
    await ws.refreshTree()
    expect(bridge.calls.find((call) => call.startsWith('getWorkspaceTree:'))).toBe(
      `getWorkspaceTree:${PLAIN_DIR}:`
    )
  })

  it('取消对话框不产生顶层节点', async () => {
    const { ws } = await freshWorkspace()
    expect(await ws.openFolderDialog()).toBe(false)
    expect(ws.state.openedFolders).toEqual([])
  })

  it('重复打开同一文件夹只保留一个，并给出提示', async () => {
    const { ws } = await freshWorkspace({ folderPick: GAME_ROOT, projectFolders: [GAME_ROOT] })
    await ws.openFolderDialog()

    expect(await ws.openFolderDialog()).toBe(false)
    expect(ws.state.openedFolders).toHaveLength(1)
    expect(ws.state.toast).toContain('已在资源管理器')
  })

  it('打开的文件夹存进 UI 状态，重启后仍在资源管理器里', async () => {
    const { ws, bridge } = await freshWorkspace({ folderPick: GAME_ROOT, projectFolders: [GAME_ROOT] })
    await ws.openFolderDialog()
    ws.persistNow()
    const saved = bridge.savedUi[bridge.savedUi.length - 1]
    expect(saved?.openedFolders).toEqual([{ path: GAME_ROOT, isProjectRoot: true }])

    vi.resetModules()
    const restoredBridge = installFakeBridge({ ui: saved })
    const mod = await import('@renderer/stores/workspace')
    const restored = mod.useWorkspace()
    await restored.init()

    expect(restored.state.openedFolders).toEqual([{ path: GAME_ROOT, isProjectRoot: true }])
    restoredBridge.calls.length = 0
    await restored.refreshTree()
    expect(restoredBridge.calls.find((call) => call.startsWith('getWorkspaceTree:'))).toBe(
      `getWorkspaceTree:${GAME_ROOT}:${GAME_ROOT}`
    )
  })

  it('菜单动作 open-folder 走同一套打开逻辑', async () => {
    const { ws, bridge } = await freshWorkspace({ folderPick: GAME_ROOT })
    await ws.handleMenuAction('open-folder')

    expect(bridge.calls).toContain('openFolder')
    expect(ws.state.openedFolders).toHaveLength(1)
  })

  it('只打开文件夹、没有文档时，资源管理器仍显示目录树', async () => {
    const { ws } = await freshWorkspace({ folderPick: GAME_ROOT })
    await ws.openFolderDialog()
    expect(Object.keys(ws.state.docs)).toHaveLength(0)

    ws.state.tree = [
      {
        name: 'game',
        path: GAME_ROOT,
        type: 'dir',
        children: [{ name: 'items.codingdoc', path: `${GAME_ROOT}/items.codingdoc`, type: 'file' }]
      }
    ]
    // 与 freshWorkspace 的 vi.resetModules 保持同一 store 实例，必须动态 import 组件
    const { default: SidebarExplorer } = await import(
      '@renderer/components/workspace/SidebarExplorer.vue'
    )
    const wrapper = mount(SidebarExplorer)
    await nextTick()

    expect(wrapper.text()).not.toContain('还没有打开文档或文件夹')
    expect(wrapper.find(`[data-tree-path="${GAME_ROOT}"]`).exists()).toBe(true)
    wrapper.unmount()
  })

  it('顶部工具栏有「打开文件夹」按钮，点了就弹目录选择', async () => {
    const { bridge } = await freshWorkspace({ folderPick: GAME_ROOT })
    const wrapper = mount(App)
    await nextTick()

    const button = wrapper.find('[data-action="open-folder"]')
    expect(button.exists()).toBe(true)
    expect(button.text()).toBe('打开文件夹')
    await button.trigger('click')
    await nextTick()

    expect(bridge.calls).toContain('openFolder')
    wrapper.unmount()
  })

  it('工具栏不再重复显示项目根与「修改」按钮，状态栏仍显示项目根（DECISIONS #130）', async () => {
    const { ws } = await freshWorkspace()
    await ws.openPath(DOC_A, 'doc')
    const { default: FreshApp } = await import('@renderer/App.vue')
    const wrapper = mount(FreshApp)
    await nextTick()

    const toolbar = wrapper.find('.toolbar')
    expect(toolbar.find('.root-chip').exists()).toBe(false)
    expect(toolbar.findAll('button').some((btn) => btn.text() === '修改')).toBe(false)
    expect(wrapper.find('.statusbar').text()).toContain('项目根：C:/proj')
    wrapper.unmount()
  })

  it('关闭文件夹只移除该顶层节点，其他文件夹保留', async () => {
    const { ws, bridge } = await freshWorkspace({ folderPick: GAME_ROOT })
    await ws.openFolderDialog()
    ws.state.openedFolders.push({ path: PLAIN_DIR, isProjectRoot: false })

    expect(await ws.closeFolder(GAME_ROOT)).toBe(true)
    expect(ws.state.openedFolders).toEqual([{ path: PLAIN_DIR, isProjectRoot: false }])
    expect(ws.state.toast).toContain('已关闭文件夹')

    bridge.calls.length = 0
    await ws.refreshTree()
    expect(bridge.calls.find((call) => call.startsWith('getWorkspaceTree:'))).toBe(
      `getWorkspaceTree:${PLAIN_DIR}:`
    )
  })

  it('关闭不存在的文件夹不改状态也不刷新', async () => {
    const { ws, bridge } = await freshWorkspace({ folderPick: GAME_ROOT })
    await ws.openFolderDialog()
    bridge.calls.length = 0

    expect(await ws.closeFolder('C:/nowhere')).toBe(false)
    expect(ws.state.openedFolders).toHaveLength(1)
    expect(bridge.calls.some((call) => call.startsWith('getWorkspaceTree:'))).toBe(false)
  })

  it('关闭后本地 UI 状态自动更新', async () => {
    vi.useFakeTimers()
    try {
      const { ws, bridge } = await freshWorkspace({ folderPick: GAME_ROOT })
      await ws.openFolderDialog()
      expect(await ws.closeFolder(GAME_ROOT)).toBe(true)
      vi.advanceTimersByTime(350)

      const saved = bridge.savedUi[bridge.savedUi.length - 1]
      expect(saved?.openedFolders).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })

  it('树节点的关闭按钮只移除文件夹，不触发目录展开切换', async () => {
    const { ws } = await freshWorkspace({ folderPick: GAME_ROOT })
    await ws.openFolderDialog()
    ws.state.expandedDirs[pathKey(GAME_ROOT)] = false
    ws.state.tree = [{ name: 'game', path: GAME_ROOT, type: 'dir', isProjectRoot: true }]

    const { default: ExplorerTreeNode } = await import(
      '@renderer/components/workspace/ExplorerTreeNode.vue'
    )
    const wrapper = mount(ExplorerTreeNode, { props: { node: ws.state.tree[0], depth: 0 } })
    await nextTick()

    const close = wrapper.find('[data-action="close-folder"]')
    expect(close.exists()).toBe(true)
    expect(close.attributes('title')).toBe('关闭文件夹')
    await close.trigger('click')
    await nextTick()

    expect(ws.state.openedFolders).toEqual([])
    // 关闭时会清理该目录的展开状态；若按钮点击冒泡到行，toggleDir 会重新写回一个布尔值
    expect(ws.state.expandedDirs[pathKey(GAME_ROOT)]).toBeUndefined()
    expect(wrapper.find('[data-action="close-folder"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('非打开的文件夹节点不显示关闭按钮', async () => {
    const { ws } = await freshWorkspace()
    ws.state.tree = [{ name: 'derived', path: 'C:/proj', type: 'dir' }]

    const { default: ExplorerTreeNode } = await import(
      '@renderer/components/workspace/ExplorerTreeNode.vue'
    )
    const wrapper = mount(ExplorerTreeNode, { props: { node: ws.state.tree[0], depth: 0 } })
    await nextTick()

    expect(wrapper.find('[data-action="close-folder"]').exists()).toBe(false)
    wrapper.unmount()
  })
})

describe('设置窗口（DECISIONS #112）', () => {
  it('左下角齿轮打开模态设置窗口，保存媒体导入目录写回设置', async () => {
    const { bridge } = await freshWorkspace()
    const wrapper = mount(App)
    await nextTick()

    // 设置入口在活动栏底部，不在侧边栏头部
    expect(wrapper.find('[data-action="explorer-settings"]').exists()).toBe(false)
    const gear = wrapper.find('[data-activity="settings"]')
    expect(gear.exists()).toBe(true)
    expect(wrapper.find('.settings-window').exists()).toBe(false)
    await gear.trigger('click')
    await nextTick()
    expect(wrapper.find('.settings-window').exists()).toBe(true)
    expect(wrapper.find('.modal-backdrop').exists()).toBe(true)

    // 改媒体导入目录并保存
    const input = wrapper.find('[data-field="media-dir"]')
    expect(input.exists()).toBe(true)
    await input.setValue('Assets/Textures')
    await wrapper.find('[data-action="save-settings"]').trigger('click')
    await flushPromises()

    expect(bridge.calls).toContain('saveWorkspaceSettings')
    expect(bridge.savedSettings[0]?.mediaDir).toBe('Assets/Textures')
    expect(wrapper.find('.settings-window').exists()).toBe(false)
    wrapper.unmount()
  })

  it('外部程序「选择…」挑 exe 自动填路径并补 drawio 默认配置（DECISIONS #132）', async () => {
    const exe = 'D:\\Application\\drawio\\draw.io-24.7.17-windows-no-installer.exe'
    const { bridge } = await freshWorkspace({ externalAppPick: exe })
    const wrapper = mount(App)
    await nextTick()
    await wrapper.find('[data-activity="settings"]').trigger('click')
    await nextTick()
    await wrapper.find('[data-action="add-external-app"]').trigger('click')
    await nextTick()
    await wrapper.find('[data-action="pick-app-command-0"]').trigger('click')
    await flushPromises()

    expect(bridge.calls).toContain('chooseExternalApp')
    expect((wrapper.find('[data-field="app-command-0"]').element as HTMLInputElement).value).toBe(exe)
    expect((wrapper.find('[data-field="app-name-0"]').element as HTMLInputElement).value).toBe('drawio')
    expect((wrapper.find('[data-field="app-ext-0"]').element as HTMLInputElement).value).toBe('.png,.svg')
    await wrapper.find('[data-action="save-settings"]').trigger('click')
    await flushPromises()
    wrapper.unmount()
  })

  it('点关闭按钮 / Esc 关闭设置窗口且不保存', async () => {
    await freshWorkspace()
    const wrapper = mount(App)
    await nextTick()
    await wrapper.find('[data-activity="settings"]').trigger('click')
    await nextTick()
    expect(wrapper.find('.settings-window').exists()).toBe(true)
    await wrapper.find('[data-action="close-settings"]').trigger('click')
    await nextTick()
    expect(wrapper.find('.settings-window').exists()).toBe(false)

    await wrapper.find('[data-activity="settings"]').trigger('click')
    await nextTick()
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await nextTick()
    expect(wrapper.find('.settings-window').exists()).toBe(false)
    wrapper.unmount()
  })
})

describe('符号表扫描完成自动刷新（阶段 3，需求 4.6.4）', () => {
  it('handleIndexReady 触发该项目根下所有文档重新读取关联', async () => {
    const { ws, bridge } = await freshWorkspace({
      files: {
        [DOC_A]: '<p><linkfield name="MyProject.A" lang="c#" readwrite="rw" /></p>',
        [DOC_B]: '<p><linkclass name="MyProject.B" lang="c#" readwrite="rw" /></p>'
      }
    })
    await ws.openPath(DOC_A, 'doc')
    await ws.openPath(DOC_B, 'doc')
    const before = bridge.calls.filter((call) => call === 'loadLinks').length

    await ws.handleIndexReady('C:/proj')

    const after = bridge.calls.filter((call) => call === 'loadLinks').length
    expect(after - before).toBe(2)
    expect(ws.state.toast).toContain('符号表')
  })

  it('项目根不同的文档不会被刷新', async () => {
    const { ws, bridge } = await freshWorkspace()
    await ws.openPath(DOC_A, 'doc')
    const before = bridge.calls.filter((call) => call === 'loadLinks').length

    await ws.handleIndexReady('D:/other')

    expect(bridge.calls.filter((call) => call === 'loadLinks').length).toBe(before)
  })
})

describe('代码文件标签自动刷新（DECISIONS #154）', () => {
  const CODE_B = 'C:/proj/Scripts/Config.js'

  it('切回已打开的代码标签时重读磁盘最新内容', async () => {
    const files: Record<string, string> = {
      [DOC_A]: A_SOURCE,
      [CODE_FILE]: 'export class Player {}'
    }
    const { ws } = await freshWorkspace({ files })
    await ws.openPath(CODE_FILE, 'code')
    expect(ws.activeCode.value?.content).toBe('export class Player {}')

    files[CODE_FILE] = 'export class Player { hp = 250 }'
    await ws.openPath(DOC_A, 'doc')
    await ws.openPath(CODE_FILE, 'code')

    expect(ws.activeCode.value?.content).toBe('export class Player { hp = 250 }')
  })

  it('refreshCodeTabs 重读全部已打开的代码标签', async () => {
    const files: Record<string, string> = {
      [CODE_FILE]: 'export class Player {}',
      [CODE_B]: 'export const MaxHp = 100'
    }
    const { ws } = await freshWorkspace({ files })
    await ws.openPath(CODE_FILE, 'code')
    await ws.openPath(CODE_B, 'code')

    files[CODE_FILE] = 'export class Player { hp = 1 }'
    files[CODE_B] = 'export const MaxHp = 120'
    await ws.refreshCodeTabs()

    expect(ws.state.code[pathKey(CODE_FILE)].content).toBe('export class Player { hp = 1 }')
    expect(ws.state.code[pathKey(CODE_B)].content).toBe('export const MaxHp = 120')
  })

  it('保存文档后刷新已打开的代码标签', async () => {
    const files: Record<string, string> = {
      [DOC_A]: A_SOURCE,
      [CODE_FILE]: 'export class Player {}'
    }
    const { ws } = await freshWorkspace({ files })
    await ws.openPath(DOC_A, 'doc')
    await ws.openPath(CODE_FILE, 'code')
    await ws.openPath(DOC_A, 'doc')

    files[CODE_FILE] = 'export class Player { hp = 250 }'
    await ws.saveActive()

    expect(ws.state.code[pathKey(CODE_FILE)].content).toBe('export class Player { hp = 250 }')
  })
})

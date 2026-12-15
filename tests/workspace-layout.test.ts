import { describe, expect, it } from 'vitest'
import {
  activateTab,
  createLayout,
  findTab,
  getActiveTab,
  insertTab,
  MAX_GROUPS,
  moveTabToGroup,
  removeTab,
  reorderTab,
  sanitizeLayout,
  splitTabToNewGroup,
  tabId
} from '@shared/workspace/layout'
import type { LayoutState, TabRef } from '@shared/workspace/types'

const A: TabRef = { kind: 'doc', path: 'C:/p/docs/a.codingdoc' }
const B: TabRef = { kind: 'doc', path: 'C:/p/docs/b.codingdoc' }
const D: TabRef = { kind: 'doc', path: 'C:/p/docs/d.codingdoc' }
const CODE: TabRef = { kind: 'code', path: 'C:/p/Scripts/x.js' }

function layoutWith(...tabs: TabRef[]): LayoutState {
  let layout = createLayout('g1')
  for (const tab of tabs) layout = insertTab(layout, tab)
  return layout
}

function ids(layout: LayoutState): string[][] {
  return layout.groups.map((group) => group.tabs.map((tab) => tabId(tab)))
}

describe('编辑器标签：打开与聚焦', () => {
  it('两个文档进同一个组，活动标签是最后打开的', () => {
    const layout = layoutWith(A, B)
    expect(layout.groups).toHaveLength(1)
    expect(ids(layout)).toEqual([[tabId(A), tabId(B)]])
    expect(layout.activeTabId).toBe(tabId(B))
    expect(getActiveTab(layout)).toEqual(B)
  })

  it('同一文件重复打开只聚焦，不新增标签', () => {
    const layout = layoutWith(A, B)
    const again = insertTab(layout, A)
    expect(ids(again)).toEqual([[tabId(A), tabId(B)]])
    expect(again.activeTabId).toBe(tabId(A))
    expect(again.groups[0].activeTabId).toBe(tabId(A))
  })

  it('路径大小写不同视为同一个文件（Windows）', () => {
    const layout = layoutWith(A)
    const again = insertTab(layout, { kind: 'doc', path: 'c:/P/DOCS/A.CODINGDOC' })
    expect(ids(again)[0]).toHaveLength(1)
  })

  it('代码文件与文档可以共存同一组', () => {
    const layout = layoutWith(A, CODE)
    expect(layout.groups[0].tabs.map((tab) => tab.kind)).toEqual(['doc', 'code'])
  })

  it('activateTab 把全局活动组切到标签所在组', () => {
    const layout = layoutWith(A, B, D)
    const activated = activateTab(layout, tabId(A))
    expect(activated.activeTabId).toBe(tabId(A))
    expect(findTab(activated, tabId(A))?.index).toBe(0)
  })
})

describe('标签排序与移动', () => {
  it('同组拖拽排序：把第一个拖到最后', () => {
    const layout = layoutWith(A, B, D)
    const moved = reorderTab(layout, 'g1', 0, 3)
    expect(ids(moved)).toEqual([[tabId(B), tabId(D), tabId(A)]])
    // 拖拽不改变活动标签
    expect(moved.activeTabId).toBe(tabId(D))
  })

  it('同组拖拽排序：把最后一个拖到最前', () => {
    const layout = layoutWith(A, B, D)
    const moved = reorderTab(layout, 'g1', 2, 0)
    expect(ids(moved)).toEqual([[tabId(D), tabId(A), tabId(B)]])
  })

  it('无效索引不动布局', () => {
    const layout = layoutWith(A, B)
    expect(reorderTab(layout, 'g1', 5, 0)).toBe(layout)
  })
})

describe('拆分编辑器组（左右 / 上下）', () => {
  it('拖到右侧边缘：新建一个右组，方向为 row', () => {
    const layout = layoutWith(A, B)
    const split = splitTabToNewGroup(layout, tabId(B), 'right', 'g2')
    expect(split).not.toBeNull()
    const next = split as LayoutState
    expect(next.groups.map((group) => group.id)).toEqual(['g1', 'g2'])
    expect(next.direction).toBe('row')
    expect(ids(next)).toEqual([[tabId(A)], [tabId(B)]])
    expect(next.activeTabId).toBe(tabId(B))
    expect(next.activeGroupId).toBe('g2')
  })

  it('拖到左侧边缘：新组插在原组左边', () => {
    const layout = layoutWith(A, B)
    const next = splitTabToNewGroup(layout, tabId(B), 'left', 'g2') as LayoutState
    expect(next.groups.map((group) => group.id)).toEqual(['g2', 'g1'])
    expect(next.direction).toBe('row')
  })

  it('拖到下边缘：方向为 column，新组在下方', () => {
    const layout = layoutWith(A, B)
    const next = splitTabToNewGroup(layout, tabId(B), 'bottom', 'g2') as LayoutState
    expect(next.direction).toBe('column')
    expect(next.groups.map((group) => group.id)).toEqual(['g1', 'g2'])
  })

  it('拖到上边缘：方向为 column，新组在上方', () => {
    const layout = layoutWith(A, B)
    const next = splitTabToNewGroup(layout, tabId(B), 'top', 'g2') as LayoutState
    expect(next.direction).toBe('column')
    expect(next.groups.map((group) => group.id)).toEqual(['g2', 'g1'])
  })

  it('只有一个标签且只有一个组：拒绝拆分（拆了也没有第二个视图）', () => {
    const layout = layoutWith(A)
    expect(splitTabToNewGroup(layout, tabId(A), 'right', 'g2')).toBeNull()
  })

  it('已有 2 个组：拒绝拆出第三组（任务书 6.2 上限）', () => {
    const layout = layoutWith(A, B)
    const two = splitTabToNewGroup(layout, tabId(B), 'right', 'g2') as LayoutState
    expect(two.groups).toHaveLength(MAX_GROUPS)
    expect(splitTabToNewGroup(two, tabId(A), 'bottom', 'g3')).toBeNull()
  })
})

describe('跨组移动与合并', () => {
  it('拖到另一组中间：标签移动过去，源组空了就被移除（合并回一个组）', () => {
    const layout = layoutWith(A, B)
    const two = splitTabToNewGroup(layout, tabId(B), 'right', 'g2') as LayoutState
    expect(two.groups).toHaveLength(2)

    const merged = moveTabToGroup(two, tabId(B), 'g1')
    expect(merged.groups).toHaveLength(1)
    expect(ids(merged)).toEqual([[tabId(A), tabId(B)]])
    expect(merged.activeTabId).toBe(tabId(B))
  })

  it('移动到另一组的指定位置（插入到中间）', () => {
    const layout = layoutWith(A, B, D)
    const two = splitTabToNewGroup(layout, tabId(D), 'right', 'g2') as LayoutState
    const moved = moveTabToGroup(two, tabId(D), 'g1', 1)
    expect(moved.groups).toHaveLength(1)
    expect(ids(moved)).toEqual([[tabId(A), tabId(D), tabId(B)]])
  })

  it('同组指定插入位等同于重排（插入位置按移动前的数组算）', () => {
    const layout = layoutWith(A, B, D)
    const moved = moveTabToGroup(layout, tabId(A), 'g1', 3)
    expect(ids(moved)).toEqual([[tabId(B), tabId(D), tabId(A)]])

    const middle = moveTabToGroup(layout, tabId(A), 'g1', 2)
    expect(ids(middle)).toEqual([[tabId(B), tabId(A), tabId(D)]])
  })
})

describe('关闭标签', () => {
  it('关闭活动标签后，活动标签落到相邻标签', () => {
    const layout = layoutWith(A, B, D)
    const closed = removeTab(layout, tabId(D))
    expect(ids(closed)).toEqual([[tabId(A), tabId(B)]])
    expect(closed.activeTabId).toBeTruthy()
    expect(closed.groups[0].tabs.map((tab) => tabId(tab))).toContain(closed.activeTabId)
  })

  it('关闭组内最后一个标签时移除该组，并回到剩下的组', () => {
    const layout = layoutWith(A, B)
    const two = splitTabToNewGroup(layout, tabId(B), 'right', 'g2') as LayoutState
    const closed = removeTab(two, tabId(B))
    expect(closed.groups).toHaveLength(1)
    expect(closed.groups[0].id).toBe('g1')
    expect(closed.activeTabId).toBe(tabId(A))
  })

  it('关闭唯一标签后保留一个空组（界面显示空状态）', () => {
    const layout = layoutWith(A)
    const closed = removeTab(layout, tabId(A))
    expect(closed.groups).toHaveLength(1)
    expect(closed.groups[0].tabs).toEqual([])
    expect(closed.activeTabId).toBeNull()
  })

  it('关闭非活动组的标签不影响全局活动标签', () => {
    const layout = layoutWith(A, B, D)
    const two = splitTabToNewGroup(layout, tabId(D), 'right', 'g2') as LayoutState
    const activated = activateTab(two, tabId(B))
    const closed = removeTab(activated, tabId(D))
    expect(closed.activeTabId).toBe(tabId(B))
  })
})

describe('重启恢复：sanitizeLayout', () => {
  it('形状不合法返回 null', () => {
    expect(sanitizeLayout(null)).toBeNull()
    expect(sanitizeLayout({})).toBeNull()
    expect(sanitizeLayout({ groups: [] })).toBeNull()
  })

  it('丢掉非法标签、修正活动标签、限制组数', () => {
    const restored = sanitizeLayout({
      direction: 'column',
      groups: [
        { id: 'g1', tabs: [{ kind: 'doc', path: 'C:/a.codingdoc' }, { kind: 'nope', path: 'x' }], activeTabId: 'missing' },
        { id: 'g2', tabs: [{ kind: 'code', path: 'C:/x.js' }], activeTabId: null },
        { id: 'g3', tabs: [{ kind: 'doc', path: 'C:/c.codingdoc' }], activeTabId: null }
      ],
      activeGroupId: 'g2',
      activeTabId: 'missing'
    })

    expect(restored).not.toBeNull()
    const layout = restored as LayoutState
    expect(layout.groups).toHaveLength(MAX_GROUPS)
    expect(layout.direction).toBe('column')
    expect(layout.groups[0].tabs).toHaveLength(1)
    expect(layout.groups[0].activeTabId).toBe('doc:c:/a.codingdoc')
    expect(layout.activeGroupId).toBe('g2')
    expect(layout.activeTabId).toBe('code:c:/x.js')
  })

  it('恢复后重复路径去重', () => {
    const layout = sanitizeLayout({
      groups: [
        {
          id: 'g1',
          tabs: [
            { kind: 'doc', path: 'C:/a.codingdoc' },
            { kind: 'doc', path: 'c:/A.codingdoc' }
          ],
          activeTabId: null
        }
      ],
      activeGroupId: 'g1',
      activeTabId: null
    }) as LayoutState
    expect(layout.groups[0].tabs).toHaveLength(1)
  })
})

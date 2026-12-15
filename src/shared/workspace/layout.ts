/**
 * 编辑器标签 / 组的布局状态机（需求 4.8.4，任务书 6.2）
 *
 * 故意做成**纯函数 + 不可变更新**：拖拽排序、四向拆分、跨组合并这些容易出错的逻辑
 * 可以脱离 Vue 与 Electron 单独测（见 tests/workspace-layout.test.ts）。
 */
import type { LayoutGroup, LayoutState, TabRef } from './types'

/** 当前上限 2 组；继续拆成 3 组以上留到后续（任务书 6.2） */
export const MAX_GROUPS = 2

export type SplitSide = 'left' | 'right' | 'top' | 'bottom'

export function tabId(tab: TabRef): string {
  // 路径大小写不敏感（Windows），保证同一文件只有一个标签
  return `${tab.kind}:${tab.path.replace(/\\/g, '/').toLowerCase()}`
}

export function createLayout(groupId: string): LayoutState {
  return {
    groups: [{ id: groupId, tabs: [], activeTabId: null }],
    direction: 'row',
    activeGroupId: groupId,
    activeTabId: null
  }
}

export function allTabs(layout: LayoutState): TabRef[] {
  return layout.groups.flatMap((group) => group.tabs)
}

export function findTab(
  layout: LayoutState,
  id: string
): { group: LayoutGroup; index: number; groupIndex: number } | null {
  for (let g = 0; g < layout.groups.length; g++) {
    const group = layout.groups[g]
    const index = group.tabs.findIndex((tab) => tabId(tab) === id)
    if (index !== -1) return { group, index, groupIndex: g }
  }
  return null
}

export function getActiveTab(layout: LayoutState): TabRef | null {
  if (!layout.activeTabId) return null
  const found = findTab(layout, layout.activeTabId)
  return found ? found.group.tabs[found.index] : null
}

function cloneGroups(layout: LayoutState): LayoutGroup[] {
  return layout.groups.map((group) => ({ ...group, tabs: [...group.tabs] }))
}

/** 让活动的组 / 标签始终指向真实存在的对象 */
function normalize(state: LayoutState): LayoutState {
  const groups = cloneGroups(state)
  if (groups.length === 0) groups.push({ id: 'g1', tabs: [], activeTabId: null })

  for (const group of groups) {
    if (group.tabs.length === 0) {
      group.activeTabId = null
    } else if (!group.activeTabId || !group.tabs.some((tab) => tabId(tab) === group.activeTabId)) {
      group.activeTabId = tabId(group.tabs[0])
    }
  }

  const activeGroup = groups.find((group) => group.id === state.activeGroupId)
  let activeTabId: string | null = null
  let activeGroupId = activeGroup?.id ?? groups[0].id

  if (activeGroup && activeGroup.activeTabId) {
    activeTabId = activeGroup.activeTabId
  } else {
    const fallback = groups.find((group) => group.activeTabId)
    if (fallback?.activeTabId) {
      activeGroupId = fallback.id
      activeTabId = fallback.activeTabId
    }
  }

  return { groups, direction: state.direction, activeGroupId, activeTabId }
}

/** 打开文件：已存在则聚焦，不存在则插入到指定组（默认活动组）末尾 */
export function insertTab(
  layout: LayoutState,
  tab: TabRef,
  options: { groupId?: string; index?: number; activate?: boolean } = {}
): LayoutState {
  const id = tabId(tab)
  const existing = findTab(layout, id)
  if (existing) {
    return options.activate === false
      ? layout
      : activateTab(layout, id)
  }

  const groups = cloneGroups(layout)
  const target = groups.find((group) => group.id === (options.groupId ?? layout.activeGroupId)) ?? groups[0]
  const index = options.index ?? target.tabs.length
  target.tabs.splice(Math.max(0, Math.min(index, target.tabs.length)), 0, tab)
  target.activeTabId = id

  const next: LayoutState = {
    groups,
    direction: layout.direction,
    activeGroupId: target.id,
    activeTabId: id
  }
  return options.activate === false ? { ...next, activeGroupId: layout.activeGroupId, activeTabId: layout.activeTabId } : normalize(next)
}

export function activateTab(layout: LayoutState, id: string): LayoutState {
  const found = findTab(layout, id)
  if (!found) return layout
  const groups = cloneGroups(layout)
  groups[found.groupIndex].activeTabId = id
  return normalize({ groups, direction: layout.direction, activeGroupId: groups[found.groupIndex].id, activeTabId: id })
}

/** 关闭标签：组空了就移除该组；最后一个组保留为空组（显示空状态） */
export function removeTab(layout: LayoutState, id: string): LayoutState {
  const found = findTab(layout, id)
  if (!found) return layout

  const groups = cloneGroups(layout)
  const group = groups[found.groupIndex]
  group.tabs.splice(found.index, 1)

  if (group.tabs.length === 0) {
    if (groups.length > 1) groups.splice(found.groupIndex, 1)
    else group.activeTabId = null
  }

  const wasActiveTab = layout.activeTabId === id
  let activeGroupId = layout.activeGroupId
  if (wasActiveTab || !groups.some((item) => item.id === activeGroupId)) {
    activeGroupId = groups[found.groupIndex]?.id ?? groups[0].id
  }

  return normalize({ groups, direction: layout.direction, activeGroupId, activeTabId: null })
}

/**
 * 同组内拖拽排序。
 * `toIndex` 是**移动前**数组里的插入位置（0..length），也就是界面上「插到第几个标签之前」。
 * 拖拽不会改变活动标签。
 */
export function reorderTab(layout: LayoutState, groupId: string, fromIndex: number, toIndex: number): LayoutState {
  const groups = cloneGroups(layout)
  const group = groups.find((item) => item.id === groupId)
  if (!group) return layout
  if (fromIndex < 0 || fromIndex >= group.tabs.length) return layout
  const clamped = Math.max(0, Math.min(toIndex, group.tabs.length))
  if (fromIndex === clamped || fromIndex === clamped - 1) return layout

  const [moved] = group.tabs.splice(fromIndex, 1)
  const insertAt = fromIndex < clamped ? clamped - 1 : clamped
  group.tabs.splice(insertAt, 0, moved)

  return normalize({
    groups,
    direction: layout.direction,
    activeGroupId: layout.activeGroupId,
    activeTabId: layout.activeTabId
  })
}

/** 把标签移动到另一组（index 省略则追加到末尾）；源组空了会被移除 */
export function moveTabToGroup(
  layout: LayoutState,
  id: string,
  targetGroupId: string,
  index?: number
): LayoutState {
  const found = findTab(layout, id)
  if (!found) return layout
  if (found.group.id === targetGroupId) {
    return index === undefined ? layout : reorderTab(layout, targetGroupId, found.index, index)
  }

  const groups = cloneGroups(layout)
  const source = groups[found.groupIndex]
  const tab = source.tabs[found.index]
  source.tabs.splice(found.index, 1)
  if (source.tabs.length === 0 && groups.length > 1) groups.splice(found.groupIndex, 1)

  const target = groups.find((group) => group.id === targetGroupId)
  if (!target) return layout
  const insertAt = index === undefined ? target.tabs.length : Math.max(0, Math.min(index, target.tabs.length))
  target.tabs.splice(insertAt, 0, tab)
  target.activeTabId = tabId(tab)

  return normalize({
    groups,
    direction: layout.direction,
    activeGroupId: target.id,
    activeTabId: tabId(tab)
  })
}

/**
 * 拖到组的四向边缘 → 拆成新组。
 * 返回 null 表示不允许（已到 2 组上限 / 只有一个标签且只有一个组，拆了也没有意义）。
 */
export function splitTabToNewGroup(
  layout: LayoutState,
  id: string,
  side: SplitSide,
  newGroupId: string
): LayoutState | null {
  if (layout.groups.length >= MAX_GROUPS) return null
  const found = findTab(layout, id)
  if (!found) return null
  if (layout.groups.length === 1 && found.group.tabs.length === 1) return null

  const groups = cloneGroups(layout)
  const source = groups[found.groupIndex]
  const tab = source.tabs.splice(found.index, 1)[0]
  if (source.tabs.length === 0) groups.splice(found.groupIndex, 1)

  const newGroup: LayoutGroup = { id: newGroupId, tabs: [tab], activeTabId: tabId(tab) }
  const insertBefore = side === 'left' || side === 'top'
  const anchorIndex = groups.findIndex((group) => group.id === source.id)
  const position = anchorIndex === -1 ? groups.length : insertBefore ? anchorIndex : anchorIndex + 1
  groups.splice(position, 0, newGroup)

  return normalize({
    groups,
    direction: side === 'left' || side === 'right' ? 'row' : 'column',
    activeGroupId: newGroup.id,
    activeTabId: tabId(tab)
  })
}

/** 从持久化数据里恢复：形状不合法就返回 null，由调用方退回默认布局 */
export function sanitizeLayout(input: unknown): LayoutState | null {
  if (!input || typeof input !== 'object') return null
  const raw = input as Partial<LayoutState>
  if (!Array.isArray(raw.groups) || raw.groups.length === 0) return null

  const groups: LayoutGroup[] = []
  for (const item of raw.groups.slice(0, MAX_GROUPS)) {
    if (!item || typeof item !== 'object') continue
    const group = item as Partial<LayoutGroup>
    if (typeof group.id !== 'string' || !group.id) continue
    const tabs: TabRef[] = []
    for (const tab of Array.isArray(group.tabs) ? group.tabs : []) {
      if (!tab || typeof tab !== 'object') continue
      const ref = tab as Partial<TabRef>
      if (ref.kind !== 'doc' && ref.kind !== 'code') continue
      if (typeof ref.path !== 'string' || !ref.path) continue
      if (tabs.some((existing) => tabId(existing) === tabId(ref as TabRef))) continue
      tabs.push({ kind: ref.kind, path: ref.path })
    }
    groups.push({
      id: group.id,
      tabs,
      activeTabId: typeof group.activeTabId === 'string' ? group.activeTabId : null
    })
  }

  if (groups.length === 0) return null

  return normalize({
    groups,
    direction: raw.direction === 'column' ? 'column' : 'row',
    activeGroupId: typeof raw.activeGroupId === 'string' ? raw.activeGroupId : groups[0].id,
    activeTabId: typeof raw.activeTabId === 'string' ? raw.activeTabId : null
  })
}

export function sameTab(a: TabRef | null, b: TabRef | null): boolean {
  if (!a || !b) return a === b
  return tabId(a) === tabId(b)
}

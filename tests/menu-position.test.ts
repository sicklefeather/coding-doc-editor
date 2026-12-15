/**
 * 右键菜单视口内定位（DECISIONS #98）
 */
import { describe, expect, it } from 'vitest'
import { clampMenuPos } from '@renderer/dom/menuPosition'

describe('右键菜单不超出视口（DECISIONS #98）', () => {
  const W = 148   // 菜单宽
  const H = 300   // 11 项菜单的大致高度

  it('空间充足时就在鼠标位置', () => {
    expect(clampMenuPos(100, 100, W, H, 1280, 800)).toEqual({ left: 100, top: 100 })
  })

  it('靠近下方时向上翻，菜单完整落在视口内', () => {
    const pos = clampMenuPos(100, 760, W, H, 1280, 800)
    expect(pos.top).toBe(760 - H)
    expect(pos.top + H).toBeLessThanOrEqual(800)
  })

  it('靠近右侧时向左翻', () => {
    const pos = clampMenuPos(1200, 100, W, H, 1280, 800)
    expect(pos.left).toBe(1200 - W)
    expect(pos.left + W).toBeLessThanOrEqual(1280)
  })

  it('视口比菜单还小时贴左上角，不为负', () => {
    const pos = clampMenuPos(2, 2, W, H, 100, 100)
    expect(pos.left).toBeGreaterThanOrEqual(4)
    expect(pos.top).toBeGreaterThanOrEqual(4)
  })
})

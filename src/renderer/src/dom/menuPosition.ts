/**
 * 右键菜单视口内定位（DECISIONS #98）
 * 纯函数，不碰 DOM，便于单测：靠右 / 靠下空间不够时翻到左上侧。
 */

export interface MenuPos { left: number; top: number }

/**
 * @param x y   期望的左上角坐标（鼠标位置）
 * @param w h   菜单实际尺寸
 * @param vw vh 视口尺寸
 * @param margin 距视口边缘的最小留白
 */
export function clampMenuPos(
  x: number, y: number, w: number, h: number, vw: number, vh: number, margin = 4
): MenuPos {
  const left = x + w + margin > vw ? Math.max(margin, x - w) : x
  const top = y + h + margin > vh ? Math.max(margin, y - h) : y
  return { left, top }
}

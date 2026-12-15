/** 资源右键菜单的复用状态（需求 8.1）：只记录位置与目标值，菜单内容由 ResourceContextMenu 决定 */
import { ref } from 'vue'

export interface ResourceMenuState {
  x: number
  y: number
  value: string
  base?: string
}

export function useResourceMenu() {
  const menu = ref<ResourceMenuState | null>(null)
  function openMenu(event: MouseEvent, value: string, base?: string): void {
    if (!value) return
    menu.value = { x: event.clientX, y: event.clientY, value, base }
  }
  function closeMenu(): void {
    menu.value = null
  }
  return { menu, openMenu, closeMenu }
}

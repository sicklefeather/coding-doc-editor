/**
 * 设置窗口开关（DECISIONS #112）：ActivityBar 左下角齿轮打开，App 渲染模态窗口。
 * 独立轻量模块，避免把纯 UI 瞬态塞进持久化的 workspace store。
 */
import { ref } from 'vue'

export const settingsWindowOpen = ref(false)
export function openSettingsWindow(): void { settingsWindowOpen.value = true }
export function closeSettingsWindow(): void { settingsWindowOpen.value = false }

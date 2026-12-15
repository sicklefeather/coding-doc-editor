/**
 * 渲染进程主题状态（需求 5.3.2）
 * 配置在主进程 electron-store；这里只保存当前副本并把属性解析成 CSS，不碰 fs。
 */
import { computed, reactive } from 'vue'
import {
  DEFAULT_THEME,
  DARK_THEME,
  FALLBACK_COLOR,
  LIGHT_THEME,
  resolveThemeColor,
  normalizeTheme,
  type ThemeConfig,
  type ThemeMode,
  type ThemePalette
} from '@shared/theme'

const state = reactive<ThemeConfig>(normalizeTheme(DEFAULT_THEME))
let version = 0

const palette = computed<ThemePalette>(() => {
  if (state.mode === 'dark') return DARK_THEME
  if (state.mode === 'custom') return state.custom
  return LIGHT_THEME
})

function apply(): void {
  const root = document.documentElement
  root.dataset.theme = state.mode
  for (const [name, color] of Object.entries(palette.value)) {
    root.style.setProperty(`--theme-${name}`, color)
  }
  root.style.setProperty('--theme-fallback', FALLBACK_COLOR)
  version += 1
}

async function init(): Promise<void> {
  const loaded = await window.codingdoc?.getTheme?.() ?? DEFAULT_THEME
  Object.assign(state, normalizeTheme(loaded))
  apply()
}

async function setMode(mode: ThemeMode): Promise<void> {
  const next = normalizeTheme({ ...state, mode })
  Object.assign(state, next)
  apply()
  await window.codingdoc?.saveTheme?.(next)
}

async function setVariable(name: keyof ThemePalette, color: string): Promise<void> {
  const custom = { ...state.custom, [name]: color }
  const next = normalizeTheme({ ...state, mode: 'custom', custom })
  Object.assign(state, next)
  apply()
  await window.codingdoc?.saveTheme?.(next)
}

function color(value: string | undefined) {
  // version 依赖保证主题切换后 v-html 重新生成
  void version
  return resolveThemeColor(value, state as ThemeConfig)
}

export function useTheme() {
  return {
    state,
    palette,
    init,
    setMode,
    setVariable,
    color,
    get version() {
      return version
    }
  }
}

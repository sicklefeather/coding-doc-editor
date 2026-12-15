/**
 * 颜色与主题变量（需求 5.3.2）
 *
 * `<txt color/bg>` 的取值优先级：$主题变量 > 命名色 > 色值。
 * 主题定义放编辑器本地配置，不写进 .codingdoc；变量名按用途命名（语义化），
 * 不把具体颜色写死在文档里。
 */
export type ThemeMode = 'light' | 'dark' | 'custom'

export const THEME_VARIABLES = ['danger', 'warn', 'ok', 'info', 'accent'] as const
export type ThemeVariable = (typeof THEME_VARIABLES)[number]

export type ThemePalette = Record<ThemeVariable, string>

export const LIGHT_THEME: ThemePalette = {
  danger: '#d93025',
  warn: '#b7791f',
  ok: '#1f8b4c',
  info: '#1b6ec2',
  accent: '#2f6fed'
}

export const DARK_THEME: ThemePalette = {
  danger: '#ff807b',
  warn: '#e3b341',
  ok: '#56d38a',
  info: '#79b8ff',
  accent: '#8ab4ff'
}

/** 未定义 $变量 时的中性回退色（不静默、不崩溃） */
export const FALLBACK_COLOR = '#8a9099'

export interface ThemeConfig {
  mode: ThemeMode
  custom: ThemePalette
}

export const DEFAULT_THEME: ThemeConfig = {
  mode: 'light',
  custom: { ...LIGHT_THEME }
}

export interface ColorResolution {
  color: string
  warning?: string
}

const NAMED_COLOR = /^[a-zA-Z]{3,20}$/
const HEX_COLOR = /^#[0-9a-fA-F]{3,8}$/

function paletteFor(theme: ThemeConfig): ThemePalette {
  if (theme.mode === 'dark') return DARK_THEME
  if (theme.mode === 'custom') return theme.custom
  return LIGHT_THEME
}

export function normalizeTheme(input: unknown): ThemeConfig {
  const raw = (input ?? {}) as Partial<ThemeConfig>
  const mode: ThemeMode = raw.mode === 'dark' || raw.mode === 'custom' ? raw.mode : 'light'
  const source = (raw.custom ?? {}) as Partial<ThemePalette>
  const fallback = mode === 'dark' ? DARK_THEME : LIGHT_THEME
  const custom = { ...fallback }
  for (const key of THEME_VARIABLES) {
    const value = typeof source[key] === 'string' ? source[key]!.trim() : ''
    if (HEX_COLOR.test(value) || NAMED_COLOR.test(value)) custom[key] = value
  }
  return { mode, custom }
}

/**
 * 把 color / bg 属性值解析成安全 CSS 色值。
 * $变量始终优先；未定义时回退中性色并给出提示；命名色与 #色值按原样（经过安全校验）返回。
 */
export function resolveThemeColor(value: string | undefined, theme: ThemeConfig): ColorResolution | null {
  if (!value) return null
  const text = value.trim()
  if (!text) return null
  if (text.startsWith('$')) {
    const name = text.slice(1).toLowerCase()
    const color = paletteFor(theme)[name as ThemeVariable]
    if (color) return { color }
    return {
      color: FALLBACK_COLOR,
      warning: `未定义的主题变量 ${text}，已回退为中性色`
    }
  }
  if (HEX_COLOR.test(text) || NAMED_COLOR.test(text)) return { color: text }
  return {
    color: FALLBACK_COLOR,
    warning: `非法颜色值 ${text}，已回退为中性色`
  }
}

export function themeLabel(mode: ThemeMode): string {
  if (mode === 'dark') return '深色'
  if (mode === 'custom') return '自定义'
  return '浅色'
}

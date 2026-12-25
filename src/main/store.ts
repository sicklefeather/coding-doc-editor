/**
 * 应用级本地缓存（electron-store 单例）
 *
 * 只存在系统应用数据目录（如 %APPDATA%/coding-doc-editor/），**不写进 .codingdoc、不放项目目录、不随 Git**。
 * 所有需要持久化的东西都走这一个 store：
 * - projectRoots：文档 → 项目根映射（需求 4.3）
 * - settings：编辑器级设置（资源管理器白名单 / 排除目录）
 * - ui：工作区界面状态（标签 / 组布局 / 活动标签 / 侧边栏，需求 4.8）
 *
 * 之所以合到一个实例：electron-store 每次 set 会把内存里的整份数据写回文件，
 * 同一文件开两个实例会互相覆盖。
 */
import Store from 'electron-store'
import {
  DEFAULT_SIDEBAR,
  DEFAULT_WORKSPACE_SETTINGS,
  migrateWorkspaceSettings,
  normalizeMediaDir,
  SETTINGS_DEFAULTS_VERSION,
  type PersistedUiState,
  type WorkspaceSettings
} from '@shared/workspace/types'
import type { RootCacheEntry } from './project/rootCache'
import { DEFAULT_THEME, normalizeTheme } from '@shared/theme'
import type { ThemeConfig } from '@shared/theme'
import { DEFAULT_EXTERNAL_APPS, normalizeExternalApps } from '@shared/external'
import type { ExternalAppsConfig } from '@shared/external'

interface Schema {
  projectRoots: Record<string, RootCacheEntry>
  settings: WorkspaceSettings
  ui: PersistedUiState | null
  theme: ThemeConfig
  externalApps: ExternalAppsConfig
}

export const store = new Store<Schema>({
  name: 'codingdoc-editor',
  defaults: {
    projectRoots: {},
    settings: DEFAULT_WORKSPACE_SETTINGS,
    ui: null,
    theme: DEFAULT_THEME,
    externalApps: DEFAULT_EXTERNAL_APPS
  }
})

export function readSettings(): WorkspaceSettings {
  const raw = store.get('settings')
  const normalized = normalizeSettings(raw)
  const version = Number(raw?.settingsVersion) || 1
  if (version >= SETTINGS_DEFAULTS_VERSION) return normalized
  const migrated = normalizeSettings(migrateWorkspaceSettings(normalized, version))
  store.set('settings', migrated)
  return migrated
}

const MAX_PATTERNS = 50

function cleanPatterns(input: unknown, fallback: string[]): string[] {
  if (!Array.isArray(input)) return [...fallback]
  const seen = new Set<string>()
  const output: string[] = []
  for (const item of input) {
    if (typeof item !== 'string') continue
    const value = item.trim()
    if (!value) continue
    const key = value.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    output.push(value)
    if (output.length >= MAX_PATTERNS) break
  }
  return output
}

/** 设置允许用户改，但要清洗：去空、去重、限量；清空则退回默认值 */
export function normalizeSettings(input: unknown): WorkspaceSettings {
  const raw = (input ?? {}) as Partial<WorkspaceSettings>
  const includeGlobs = cleanPatterns(raw.includeGlobs, DEFAULT_WORKSPACE_SETTINGS.includeGlobs)
  const excludeDirs = cleanPatterns(raw.excludeDirs, DEFAULT_WORKSPACE_SETTINGS.excludeDirs)
  return {
    includeGlobs: includeGlobs.length > 0 ? includeGlobs : [...DEFAULT_WORKSPACE_SETTINGS.includeGlobs],
    excludeDirs,
    mediaDir: normalizeMediaDir(raw.mediaDir),
    settingsVersion: SETTINGS_DEFAULTS_VERSION
  }
}

export function writeSettings(input: unknown): WorkspaceSettings {
  const settings = normalizeSettings(input)
  store.set('settings', settings)
  return settings
}

export function readUiState(): PersistedUiState | null {
  return store.get('ui') ?? null
}

export function writeUiState(input: PersistedUiState | null): void {
  store.set('ui', input ?? null)
}

export function readTheme(): ThemeConfig {
  return normalizeTheme(store.get('theme'))
}

export function writeTheme(input: unknown): ThemeConfig {
  const theme = normalizeTheme(input)
  store.set('theme', theme)
  return theme
}

export function readExternalApps(): ExternalAppsConfig {
  return normalizeExternalApps(store.get('externalApps'))
}

export function writeExternalApps(input: unknown): ExternalAppsConfig {
  const config = normalizeExternalApps(input)
  store.set('externalApps', config)
  return config
}

export { DEFAULT_SIDEBAR }

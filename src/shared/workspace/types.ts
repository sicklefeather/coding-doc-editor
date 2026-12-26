/**
 * 工作区界面用到的公共类型（需求 4.8）
 * 纯数据：既用于主进程扫描结果，也用于渲染进程状态与 electron-store 缓存。
 */
import { MEDIA_PICK } from '../doc/snippets'

/* ------------------------------ 编辑器标签 / 组 ------------------------------ */

export type TabKind = 'doc' | 'code'

export interface TabRef {
  kind: TabKind
  /** 绝对路径 */
  path: string
}

export interface LayoutGroup {
  id: string
  tabs: TabRef[]
  activeTabId: string | null
}

/**
 * 编辑器组布局。
 * 最多 2 个组（任务书 6.2）；direction 决定 2 个组是左右(row)还是上下(column)。
 */
export interface LayoutState {
  groups: LayoutGroup[]
  direction: 'row' | 'column'
  activeGroupId: string
  activeTabId: string | null
}

/* ------------------------------ 资源管理器 ------------------------------ */

export interface ExplorerTreeNode {
  name: string
  /** 绝对路径 */
  path: string
  type: 'dir' | 'file'
  /** 顶层节点命中 4.3 的项目根时置 true（只在顶层着色） */
  isProjectRoot?: boolean
  children?: ExplorerTreeNode[]
}

export interface ExplorerTreeResult {
  roots: ExplorerTreeNode[]
  /** 扫描被截断（文件太多）时为 true，界面提示用户用白名单收窄 */
  truncated: boolean
  scannedFiles: number
}

/** 改写前的文档内容快照，供撤销文件操作还原（DECISIONS #124） */
export interface DocSnapshot {
  path: string
  content: string
}

/** 移动 / 重命名及其撤销的统一结果 */
export interface RenameResourceResult {
  ok: boolean
  source: string
  target: string
  /** 已同步改写的 .codingdoc 绝对路径 */
  updatedDocs: string[]
  /** 改写前的文档内容快照（只有正向操作返回） */
  snapshots: DocSnapshot[]
  errors: string[]
  message?: string
}

/* ------------------------------ 编辑器级设置 ------------------------------ */

export interface WorkspaceSettings {
  /** glob 白名单，默认代码文件 + 文档支持的图片 / 视频 / 音频 */
  includeGlobs: string[]
  /** 目录遍历时跳过的目录名 */
  excludeDirs: string[]
  /** 插入媒体时，项目外文件复制进项目的相对目录（默认 images）；DECISIONS #110 */
  mediaDir?: string
  /** 默认设置增量迁移版本（DECISIONS #128） */
  settingsVersion?: number
}

export type SidebarView = 'explorer' | 'outline'

export interface SidebarState {
  view: SidebarView
  /** 像素宽度 */
  width: number
  collapsed: boolean
}

/** 用户显式打开的文件夹（需求 4.8.2）：作为资源管理器顶层节点 */
export interface OpenedFolder {
  path: string
  /** 打开时探测：该文件夹自身含工程文件 / .git */
  isProjectRoot: boolean
}

/** 存进 electron-store 的 UI 状态（不写进文档、不进项目目录） */
export interface PersistedUiState {
  version: 1
  layout: LayoutState
  sidebar: SidebarState
  /** 旧版本缓存没有这个字段，恢复时按空数组处理 */
  openedFolders?: OpenedFolder[]
}

/** 文档支持的媒体扩展名对应的 glob（与 MEDIA_PICK 保持单一来源） */
export const MEDIA_INCLUDE_GLOBS: string[] = Object.values(MEDIA_PICK).flatMap((pick) =>
  pick.extensions.map((ext) => `*.${ext}`)
)

/** 默认设置变更版本：新增默认项时递增，并在 SETTINGS_MIGRATIONS 登记增量 */
export const SETTINGS_DEFAULTS_VERSION = 3

/** 每次版本递增时向旧配置追加的默认项，不覆盖用户自己的删除与自定义 */
export const SETTINGS_MIGRATIONS: Record<number, { includeGlobs: string[]; excludeDirs: string[] }> = {
  2: { includeGlobs: MEDIA_INCLUDE_GLOBS, excludeDirs: ['.vs'] },
  3: { includeGlobs: ['*.ts'], excludeDirs: [] }
}

/** 把旧版本已保存的设置补齐到当前默认项（幂等，大小写不敏感去重） */
export function migrateWorkspaceSettings(
  input: WorkspaceSettings,
  fromVersion: number
): WorkspaceSettings {
  const includeGlobs = [...input.includeGlobs]
  const excludeDirs = [...input.excludeDirs]
  const appendMissing = (target: string[], additions: string[]): void => {
    const seen = new Set(target.map((item) => item.toLowerCase()))
    for (const item of additions) {
      const key = item.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      target.push(item)
    }
  }
  for (let version = fromVersion + 1; version <= SETTINGS_DEFAULTS_VERSION; version++) {
    const delta = SETTINGS_MIGRATIONS[version]
    if (!delta) continue
    appendMissing(includeGlobs, delta.includeGlobs)
    appendMissing(excludeDirs, delta.excludeDirs)
  }
  return { ...input, includeGlobs, excludeDirs, settingsVersion: SETTINGS_DEFAULTS_VERSION }
}

export const DEFAULT_WORKSPACE_SETTINGS: WorkspaceSettings = {
  includeGlobs: ['*.codingdoc', '*.js', '*.ts', '*.cs', '*.json', ...MEDIA_INCLUDE_GLOBS],
  excludeDirs: [
    '.git',
    'node_modules',
    'dist',
    'out',
    'bin',
    'obj',
    '.vscode',
    '.vs',
    '.idea',
    'Library',
    'Temp'
  ],
  mediaDir: 'images',
  settingsVersion: SETTINGS_DEFAULTS_VERSION
}

/** 清洗媒体导入目录：去首尾斜杠与 . 段，拒绝绝对路径 / 越界 ..，空则退回默认 */
export function normalizeMediaDir(value: unknown): string {
  if (typeof value !== 'string') return DEFAULT_WORKSPACE_SETTINGS.mediaDir!
  const cleaned = value.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
  if (!cleaned || /^[A-Za-z]:/.test(cleaned)) return DEFAULT_WORKSPACE_SETTINGS.mediaDir!
  const segments = cleaned.split('/')
  if (segments.some((seg) => seg === '..' || seg === '.')) return DEFAULT_WORKSPACE_SETTINGS.mediaDir!
  return segments.join('/')
}

export const DEFAULT_SIDEBAR: SidebarState = { view: 'explorer', width: 264, collapsed: false }

/**
 * 测试用的 preload 桥桩（jsdom 环境下模拟 window.codingdoc）
 */
import {
  DEFAULT_WORKSPACE_SETTINGS,
  type PersistedUiState,
  type WorkspaceSettings
} from '@shared/workspace/types'
import type {
  ApplyPayload,
  ApplyResult,
  CodingDocApi,
  CreateDocumentResult,
  LinkResult,
  OpenExternalPayload,
  RootState,
  ThemeConfig
} from '@shared/types'
import { parentDir, samePath } from '@shared/workspace/paths'

export interface FakeBridgeOptions {
  /** 已存在的文件内容（路径 → 内容），读取不到就报错 */
  files?: Record<string, string>
  createResult?: CreateDocumentResult
  /** 「打开文件夹」对话框返回的路径；null / 缺省表示取消 */
  folderPick?: string | null
  /** 设置窗口「选择程序…」返回的可执行文件路径 */
  externalAppPick?: string | null
  /** 自身含工程文件 / .git 的文件夹（打开时会被标成项目根） */
  projectFolders?: string[]
  /** 已确认的项目根；null 表示需要弹窗确认 */
  rootPath?: string | null
  suggested?: string | null
  ui?: PersistedUiState | null
  settings?: WorkspaceSettings
  askUnsaved?: 'save' | 'discard' | 'cancel'
  links?: LinkResult[]
  candidates?: Array<{ name: string; ok: boolean; values: string[] }>
  exportResult?: { ok: boolean; files: string[]; errors: string[] }
  exportStale?: { stale: boolean; message?: string }
  resourcePick?: { ok: boolean; value?: string; fullPath?: string; warning?: string; canceled?: boolean }
  saveFilePath?: string | null
  theme?: ThemeConfig
  externalApps?: import('@shared/external').ExternalAppsConfig
  resourceInfo?: {
    exists?: boolean
    url?: string
    mtimeMs?: number
    isDrawio?: boolean
    message?: string
  }
  openResult?: { ok: boolean; message?: string }
  markdownImport?: { ok: boolean; canceled?: boolean; text?: string; message?: string }
  /** 移动 / 重命名资源的结果（DECISIONS #123） */
  renameResult?: {
    ok: boolean
    message?: string
    updatedDocs?: string[]
    snapshots?: Array<{ path: string; content: string }>
    errors?: string[]
  }
  undoResult?: { ok: boolean; message?: string; updatedDocs?: string[]; errors?: string[] }
  /** 「移动到…」对话框选中的目标目录；null / 缺省表示取消 */
  moveTarget?: string | null
  /** 资源管理器目录树（不传时返回空树） */
  tree?: import('@shared/workspace/types').ExplorerTreeResult
}

export interface FakeBridge {
  calls: string[]
  externalOpens: Array<{ appId?: string; value: string }>
  askCounts: number[]
  savedUi: PersistedUiState[]
  savedDocs: Array<{ path: string; content: string }>
  savedSettings: WorkspaceSettings[]
  applied: ApplyPayload[]
  resourcePickRequests: Array<Record<string, unknown>>
  closed: number
}

function lookup(files: Record<string, string>, path: string): string | undefined {
  const key = path.replace(/\\/g, '/').toLowerCase()
  for (const [filePath, content] of Object.entries(files)) {
    if (filePath.replace(/\\/g, '/').toLowerCase() === key) return content
  }
  return undefined
}

export function installFakeBridge(options: FakeBridgeOptions = {}): FakeBridge {
  const calls: string[] = []
  const externalOpens: Array<{ appId?: string; value: string }> = []
  const askCounts: number[] = []
  const savedUi: PersistedUiState[] = []
  const savedDocs: Array<{ path: string; content: string }> = []
  const applied: ApplyPayload[] = []
  const resourcePickRequests: Array<Record<string, unknown>> = []
  const savedSettings: WorkspaceSettings[] = []
  const files = options.files ?? {}

  const record: FakeBridge = {
    calls,
    externalOpens,
    askCounts,
    savedUi,
    savedDocs,
    savedSettings,
    applied,
    resourcePickRequests,
    closed: 0
  }

  const bridge = {
    createDocument: async (): Promise<CreateDocumentResult> => {
      calls.push('createDocument')
      return options.createResult ?? { ok: false, canceled: true }
    },
    openDocument: async () => {
      calls.push('openDocument')
      return null
    },
    openFolder: async () => {
      calls.push('openFolder')
      return options.folderPick ?? null
    },
    chooseExternalApp: async () => {
      calls.push('chooseExternalApp')
      return options.externalAppPick ?? null
    },
    readDocument: async (path: string) => {
      calls.push(`readDocument:${path}`)
      const content = lookup(files, path)
      if (content === undefined) throw new Error(`文件不存在：${path}`)
      return { path, content, mtimeMs: 1 }
    },
    saveDocument: async (path: string, content: string) => {
      calls.push(`saveDocument:${path}`)
      savedDocs.push({ path, content })
      return { ok: true, mtimeMs: 2, exportErrors: [], exportedFiles: [] }
    },

    resolveRoot: async (docPath: string): Promise<RootState> => {
      calls.push(`resolveRoot:${docPath}`)
      if (options.rootPath) {
        return {
          docPath,
          rootPath: options.rootPath,
          isFallback: false,
          needsConfirm: false,
          suggested: null,
          source: 'cache'
        }
      }
      return {
        docPath,
        rootPath: null,
        isFallback: false,
        needsConfirm: true,
        suggested: options.suggested ?? null,
        source: 'pending'
      }
    },
    showRootDialog: async (docPath: string, suggested: string | null): Promise<RootState> => {
      calls.push(`showRootDialog:${String(suggested)}`)
      const rootPath = options.suggested ?? parentDir(docPath)
      return {
        docPath,
        rootPath,
        isFallback: true,
        needsConfirm: false,
        suggested: null,
        source: 'fallback'
      }
    },
    changeRoot: async () => null,

    loadLinks: async (): Promise<LinkResult[]> => {
      calls.push('loadLinks')
      return options.links ?? []
    },
    loadCandidates: async (): Promise<Array<{ name: string; ok: boolean; values: string[] }>> => {
      calls.push('loadCandidates')
      return options.candidates ?? []
    },
    exportDoc: async (): Promise<{ ok: boolean; files: string[]; errors: string[] }> => {
      calls.push('exportDoc')
      return options.exportResult ?? { ok: true, files: [], errors: [] }
    },
    checkExportStale: async (): Promise<{ stale: boolean; message?: string }> => {
      calls.push('checkExportStale')
      return options.exportStale ?? { stale: false }
    },
    pickResource: async (payload?: Record<string, unknown>) => {
      calls.push('pickResource')
      if (payload) resourcePickRequests.push(payload)
      return options.resourcePick ?? { ok: false, canceled: true }
    },
    pickMedia: async (payload?: Record<string, unknown>) => {
      calls.push('pickMedia')
      if (payload) resourcePickRequests.push(payload)
      return options.resourcePick ?? { ok: false, canceled: true }
    },
    getExternalApps: async () => {
      calls.push('getExternalApps')
      return options.externalApps ?? { apps: [] }
    },
    saveExternalApps: async (config: import('@shared/external').ExternalAppsConfig) => {
      calls.push('saveExternalApps')
      return config
    },
    resourceInfo: async () => {
      calls.push('resourceInfo')
      return {
        exists: options.resourceInfo?.exists ?? true,
        url: options.resourceInfo?.url ?? 'file:///proj/Images/hero.png?v=1',
        mtimeMs: options.resourceInfo?.mtimeMs ?? 1,
        isDrawio: options.resourceInfo?.isDrawio ?? false,
        message: options.resourceInfo?.message
      }
    },
    openExternal: async (payload: OpenExternalPayload) => {
      calls.push('openExternal')
      externalOpens.push({ appId: payload.appId, value: payload.value })
      return options.openResult ?? { ok: true }
    },
    readMarkdownFile: async () => {
      calls.push('readMarkdownFile')
      return options.markdownImport ?? { ok: false, canceled: true }
    },
    applySync: async (payload: ApplyPayload): Promise<ApplyResult> => {
      calls.push('applySync')
      applied.push(payload)
      return { ok: true, items: [], errors: [] }
    },

    setDirty: () => undefined,
    askUnsaved: async (count?: number) => {
      calls.push('askUnsaved')
      askCounts.push(count ?? 0)
      return options.askUnsaved ?? 'discard'
    },
    closeConfirmed: () => {
      record.closed += 1
    },

    getWorkspaceTree: async (payload: { roots: string[]; projectRoots: string[] }) => {
      calls.push(`getWorkspaceTree:${payload.roots.join('|')}:${payload.projectRoots.join('|')}`)
      return options.tree ?? { roots: [], truncated: false, scannedFiles: 0 }
    },
    renameResource: async (payload: { source: string; target: string; roots: string[] }) => {
      calls.push(`renameResource:${payload.source}->${payload.target}`)
      const result = options.renameResult ?? { ok: true, updatedDocs: [], errors: [] }
      return {
        ok: result.ok,
        source: payload.source,
        target: payload.target,
        updatedDocs: result.updatedDocs ?? [],
        snapshots: result.snapshots ?? [],
        errors: result.errors ?? [],
        message: result.message
      }
    },
    undoRenameResource: async (payload: {
      source: string
      target: string
      snapshots: Array<{ path: string; content: string }>
      roots: string[]
    }) => {
      calls.push(`undoRenameResource:${payload.target}->${payload.source}`)
      const result = options.undoResult ?? { ok: true, updatedDocs: [], errors: [] }
      return {
        ok: result.ok,
        source: payload.source,
        target: payload.target,
        updatedDocs: result.updatedDocs ?? [],
        snapshots: [],
        errors: result.errors ?? [],
        message: result.message
      }
    },
    pickMoveTarget: async (source: string) => {
      calls.push(`pickMoveTarget:${source}`)
      return options.moveTarget ?? null
    },
    isProjectRootFolder: async (folder: string) => {
      calls.push(`isProjectRootFolder:${folder}`)
      return (options.projectFolders ?? []).some((item) => samePath(item, folder))
    },
    getWorkspaceSettings: async () => options.settings ?? { ...DEFAULT_WORKSPACE_SETTINGS },
    saveWorkspaceSettings: async (next: WorkspaceSettings) => {
      calls.push('saveWorkspaceSettings')
      savedSettings.push(next)
      return next
    },
    getUiState: async () => options.ui ?? null,
    getTheme: async () => options.theme ?? { mode: 'light' },
    saveTheme: async (theme: ThemeConfig) => {
      calls.push('saveTheme')
      return theme
    },
    saveUiState: (state: PersistedUiState | null) => {
      calls.push('saveUiState')
      if (state) savedUi.push(state)
    },
    onOpenPaths: () => () => undefined,
    onIndexReady: () => () => undefined,

    onMenuAction: () => () => undefined,
    onCloseRequested: () => () => undefined,

    dialog: {
      getParams: async () => ({ docPath: '', suggested: null }),
      saveFile: async () => {
        calls.push('saveFile')
        return options.saveFilePath ?? null
      },
      browse: async () => null,
      confirm: async () => undefined
    }
  } as unknown as CodingDocApi

  ;(window as unknown as { codingdoc: CodingDocApi }).codingdoc = bridge
  return record
}

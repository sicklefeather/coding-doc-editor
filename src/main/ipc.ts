/**
 * 主进程 IPC（渲染进程能碰的系统能力的唯一入口）
 *
 * 渲染进程不碰 fs：读文档、写文档、项目根探测与弹窗、关联读取、同步写回全部走这里。
 */
import { app, BrowserWindow, dialog, ipcMain } from 'electron'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type {
  ApplyPayload,
  ApplyResult,
  CandidateRequest,
  CandidateResult,
  ExportRequest,
  ExportResult,
  ExportStaleRequest,
  ResourcePickRequest,
  ResourceTarget,
  OpenExternalPayload,
  MarkdownImportResult,
  OpenExternalResult,
  ResourceInfoResult,
  CreateDocumentResult,
  LinkRequest,
  LinkResult,
  OpenDocumentResult,
  RootState
} from '@shared/types'
import type { PersistedUiState, WorkspaceSettings } from '@shared/workspace/types'
import { detectBuiltinApps, type ExternalAppsConfig } from '@shared/external'
import { readTextFile, writeTextFileAtomic } from './fsx'
import { createDocumentAt, DEFAULT_DOC_NAME } from './newDocument'
import { createRootService } from './project/rootService'
import { isProjectRootFolder } from './project/probe'
import { electronRootCache } from './project/electronRootCache'
import { applySync, loadCandidates, loadLinks, setIndexReadyNotifier } from './links/service'
import {
  checkExportStale,
  describeResource,
  exportDocument
} from './export/service'
import { showRootDialog } from './rootDialog'
import { importMediaFile } from './resourceImport'
import {
  readExternalApps, readSettings, readTheme, readUiState,
  writeExternalApps, writeSettings, writeTheme, writeUiState
} from './store'
import { openExternal, readMarkdownFile } from './external/service'
import { resourceInfo } from './external/resource'
import { detectedInstallDirs } from './external/detect'
import { scanWorkspace } from './workspace/tree'
import { renameResource, undoRenameResource } from './workspace/fileOps'

export interface AppRuntimeState {
  isDirty: boolean
  allowClose: boolean
}


/** 保存时自动导出需要项目根：优先缓存，其次从 .codingdoc 同目录向上探测工程文件 */
async function detectRootForExport(docPath: string): Promise<string | null> {
  const cached = await electronRootCache.get(docPath)
  return cached?.rootPath ?? dirnamePath(docPath)
}

function dirnamePath(path: string): string {
  const normalized = path.replace(/\\/g, '/')
  return normalized.slice(0, normalized.lastIndexOf('/')) || '.'
}

export function registerIpc(getWindow: () => BrowserWindow | null, state: AppRuntimeState): void {
  const rootService = createRootService({ cache: electronRootCache })

  // 符号表后台扫描完成 → 通知渲染进程自动刷新（需求 4.6.4）
  setIndexReadyNotifier((root) => {
    const win = getWindow()
    if (win && !win.isDestroyed()) win.webContents.send('links:index-ready', root)
  })

  const openFolder = async (parent: BrowserWindow | null, title: string, defaultPath?: string) => {
    const options = {
      title,
      properties: ['openDirectory'] as const,
      ...(defaultPath ? { defaultPath } : {})
    }
    const result =
      parent && !parent.isDestroyed()
        ? await dialog.showOpenDialog(parent, { ...options, properties: [...options.properties] })
        : await dialog.showOpenDialog({ ...options, properties: [...options.properties] })
    if (result.canceled || result.filePaths.length === 0) return null
    return result.filePaths[0]
  }

  ipcMain.handle('app:new-doc', async (_event, explicitPath?: string): Promise<CreateDocumentResult> => {
    let target = explicitPath?.trim() ? explicitPath : undefined

    // 入口是菜单「文件 ▸ 新建文档…」：先让用户选目录 + 文件名，默认名「未命名.codingdoc」
    if (!target) {
      const parent = getWindow()
      const options = {
        title: '新建 CodingDoc 文档',
        defaultPath: join(app.getPath('documents'), DEFAULT_DOC_NAME),
        filters: [{ name: 'CodingDoc 文档', extensions: ['codingdoc'] }],
        properties: ['createDirectory' as const]
      }
      const result =
        parent && !parent.isDestroyed()
          ? await dialog.showSaveDialog(parent, options)
          : await dialog.showSaveDialog(options)
      if (result.canceled || !result.filePath) return { ok: false, canceled: true }
      target = result.filePath
    }

    return createDocumentAt(target, {
      // 目标已存在 → 覆盖前二次确认；选「取消」则整个新建流程中止
      confirmOverwrite: async (path: string) => {
        const parent = getWindow()
        const box = {
          type: 'warning' as const,
          title: '文件已存在',
          message: '该文件已存在，确定要覆盖吗？',
          detail: `${path}\n\n覆盖会清空它原来的内容。`,
          buttons: ['覆盖', '取消'],
          defaultId: 1,
          cancelId: 1,
          noLink: true
        }
        const answer =
          parent && !parent.isDestroyed()
            ? await dialog.showMessageBox(parent, box)
            : await dialog.showMessageBox(box)
        return answer.response === 0
      }
    })
  })

  ipcMain.handle('app:choose-doc', async (): Promise<OpenDocumentResult | null> => {
    const parent = getWindow()
    const options = {
      title: '打开 CodingDoc 文档',
      properties: ['openFile' as const],
      filters: [
        { name: 'CodingDoc 文档', extensions: ['codingdoc'] },
        { name: '所有文件', extensions: ['*'] }
      ]
    }
    const result =
      parent && !parent.isDestroyed()
        ? await dialog.showOpenDialog(parent, options)
        : await dialog.showOpenDialog(options)
    if (result.canceled || result.filePaths.length === 0) return null
    const path = result.filePaths[0]
    const file = await readTextFile(path)
    return { path, content: file.content, mtimeMs: file.mtimeMs }
  })

  /** 「打开文件夹」：目录选择对话框（需求 4.8.2） */
  ipcMain.handle('app:choose-folder', async (): Promise<string | null> => {
    return openFolder(getWindow(), '打开文件夹')
  })

  /** 设置窗口「选择程序…」：挑外部可执行文件路径，免去手输（DECISIONS #132） */
  ipcMain.handle('app:choose-external-app', async (): Promise<string | null> => {
    const options: Electron.OpenDialogOptions = {
      title: '选择外部程序',
      properties: ['openFile'],
      ...(process.platform === 'win32'
        ? { filters: [{ name: '可执行程序', extensions: ['exe', 'cmd', 'bat', 'com'] }] }
        : {})
    }
    const win = getWindow()
    const result =
      win && !win.isDestroyed()
        ? await dialog.showOpenDialog(win, options)
        : await dialog.showOpenDialog(options)
    if (result.canceled || result.filePaths.length === 0) return null
    return result.filePaths[0]
  })

  ipcMain.handle('app:read-doc', async (_event, path: string): Promise<OpenDocumentResult> => {
    const file = await readTextFile(path)
    return { path, content: file.content, mtimeMs: file.mtimeMs }
  })

  ipcMain.handle('app:save-doc', async (_event, path: string, content: string) => {
    try {
      const mtimeMs = await writeTextFileAtomic(path, content)
      // 需求 6.7.4：保存 .codingdoc 与自动导出是同一个动作
      let exportErrors: string[] = []
      let exportedFiles: string[] = []
      try {
        const root = await detectRootForExport(path)
        if (root) {
          const result = await exportDocument(path, root, { content })
          exportErrors = result.errors
          exportedFiles = result.files
        }
      } catch (error) {
        exportErrors = [(error as Error).message]
      }
      return { ok: true, mtimeMs, exportErrors, exportedFiles }
    } catch (error) {
      return { ok: false, message: (error as Error).message }
    }
  })

  ipcMain.handle('root:resolve', async (_event, docPath: string): Promise<RootState> => {
    return rootService.resolve(docPath)
  })

  ipcMain.handle(
    'root:show-dialog',
    async (_event, payload: { docPath: string; suggested: string | null }): Promise<RootState> => {
      const parent = getWindow()
      const result = await showRootDialog(parent, payload.docPath, payload.suggested)
      if (result.confirmed && result.rootPath) {
        return rootService.confirm(payload.docPath, result.rootPath, 'confirmed')
      }
      // 取消 / 未选择 → 文档所在目录兜底（需求 4.3.3）
      return rootService.useFallback(payload.docPath)
    }
  )

  ipcMain.handle('root:change', async (_event, docPath: string): Promise<RootState | null> => {
    const current = await rootService.resolve(docPath)
    const picked = await openFolder(
      getWindow(),
      '修改项目根目录',
      current.rootPath ?? undefined
    )
    if (!picked) return null
    return rootService.confirm(docPath, picked, 'manual')
  })

  ipcMain.handle(
    'links:load',
    async (
      _event,
      payload: { docPath: string; projectRoot: string | null; requests: LinkRequest[] }
    ): Promise<LinkResult[]> => {
      return loadLinks(payload)
    }
  )

  ipcMain.handle(
    'links:candidates',
    async (
      _event,
      payload: { projectRoot: string | null; sources: CandidateRequest[] }
    ): Promise<CandidateResult[]> => loadCandidates(payload)
  )

  ipcMain.handle('export:run', async (_event, payload: ExportRequest): Promise<ExportResult> => {
    return exportDocument(payload.docPath, payload.projectRoot, { content: payload.content })
  })

  ipcMain.handle('export:stale', async (_event, payload: ExportStaleRequest) => {
    return checkExportStale(payload)
  })

  ipcMain.handle('export:pick-resource', async (_event, payload: ResourcePickRequest) => {
    const parent = getWindow()
    const initial = payload.defaultPath
      ? join(payload.projectRoot, dirname(payload.defaultPath.replace(/\\/g, '/')))
      : null
    const options = {
      title: payload.title ?? '选择资源文件',
      properties: ['openFile' as const],
      defaultPath: payload.base ? join(payload.projectRoot, payload.base) : (initial ?? payload.projectRoot),
      filters: payload.extensions?.length
        ? [{ name: '媒体文件', extensions: payload.extensions }]
        : undefined
    }
    const result =
      parent && !parent.isDestroyed()
        ? await dialog.showOpenDialog(parent, options)
        : await dialog.showOpenDialog(options)
    if (result.canceled || result.filePaths.length === 0) return { ok: false, canceled: true }
    try {
      return { ok: true, ...(await describeResource(payload.projectRoot, result.filePaths[0], payload.base, payload.keepExt)) }
    } catch (error) {
      return { ok: false, message: (error as Error).message }
    }
  })

  // 插入 / 更换媒体（DECISIONS #104）：选任意位置的图片，项目外的自动复制进项目
  ipcMain.handle('media:pick', async (_event, payload: ResourcePickRequest) => {
    const parent = getWindow()
    const options = {
      title: payload.title ?? '选择媒体文件',
      properties: ['openFile' as const],
      defaultPath: payload.defaultPath
        ? join(payload.projectRoot, dirname(payload.defaultPath.replace(/\\/g, '/')))
        : payload.projectRoot,
      filters: payload.extensions?.length ? [{ name: '媒体文件', extensions: payload.extensions }] : undefined
    }
    const result =
      parent && !parent.isDestroyed()
        ? await dialog.showOpenDialog(parent, options)
        : await dialog.showOpenDialog(options)
    if (result.canceled || result.filePaths.length === 0) return { ok: false, canceled: true }
    try {
      // 导入目录取编辑器设置（DECISIONS #110）；normalizeMediaDir 保证不越出项目根
      const mediaDir = readSettings().mediaDir ?? 'images'
      const imported = await importMediaFile(payload.projectRoot, result.filePaths[0], mediaDir)
      return { ok: true, ...imported }
    } catch (error) {
      return { ok: false, message: (error as Error).message }
    }
  })

  ipcMain.handle('sync:apply', async (_event, payload: ApplyPayload): Promise<ApplyResult> => {
    return applySync(payload)
  })

  // 工作区（需求 4.8）：目录扫描由主进程做，渲染进程只拿结果
  ipcMain.handle(
    'workspace:tree',
    async (_event, payload: { roots: string[]; projectRoots: string[] }) => {
      return scanWorkspace(payload?.roots ?? [], {
        settings: readSettings(),
        projectRoots: payload?.projectRoots ?? []
      })
    }
  )

  // 移动 / 重命名资源并同步改写文档路径（DECISIONS #123）
  ipcMain.handle('workspace:rename-resource', async (_event, payload) => {
    return renameResource({ ...payload, excludeDirs: readSettings().excludeDirs })
  })

  ipcMain.handle('workspace:undo-rename-resource', async (_event, payload) => {
    return undoRenameResource(payload)
  })

  ipcMain.handle('workspace:pick-move-target', async (_event, source: string) => {
    const parent = source ? dirname(source) : undefined
    const options: Electron.OpenDialogOptions = {
      title: '移动到…',
      properties: ['openDirectory'],
      ...(parent ? { defaultPath: parent } : {})
    }
    const win = getWindow()
    const result =
      win && !win.isDestroyed()
        ? await dialog.showOpenDialog(win, options)
        : await dialog.showOpenDialog(options)
    if (result.canceled || result.filePaths.length === 0) return null
    return result.filePaths[0]
  })

  /** 显式打开的文件夹自身是否是项目根（工程文件 / .git），不改项目根缓存 */
  ipcMain.handle('workspace:is-project-root-folder', async (_event, folder: string): Promise<boolean> =>
    isProjectRootFolder(folder)
  )

  ipcMain.handle('workspace:settings:get', (): WorkspaceSettings => readSettings())
  ipcMain.handle('workspace:settings:set', (_event, settings: WorkspaceSettings) =>
    writeSettings(settings)
  )

  ipcMain.handle('ui:get', () => readUiState())
  ipcMain.handle('theme:get', () => readTheme())
  ipcMain.handle('theme:set', (_event, input) => writeTheme(input))

  ipcMain.handle('external:apps-get', () => ({
    ...readExternalApps(),
    detected: detectBuiltinApps(process.env, existsSync, detectedInstallDirs())
  }))
  ipcMain.handle('external:apps-set', (_event, config: ExternalAppsConfig) => writeExternalApps(config))
  ipcMain.handle('external:resource-info', async (_event, target: ResourceTarget): Promise<ResourceInfoResult> =>
    resourceInfo(target)
  )
  ipcMain.handle('external:open', async (_event, payload: OpenExternalPayload): Promise<OpenExternalResult> =>
    openExternal(payload)
  )
  ipcMain.handle('markdown:import', async (): Promise<MarkdownImportResult> => readMarkdownFile())

  ipcMain.on('ui:set', (_event, state: PersistedUiState | null) => {
    writeUiState(state)
  })

  ipcMain.on('app:set-dirty', (_event, dirty: boolean) => {
    state.isDirty = !!dirty
  })

  ipcMain.handle('app:ask-unsaved', async (_event, count?: number): Promise<'save' | 'discard' | 'cancel'> => {
    const parent = getWindow()
    const dirtyCount = typeof count === 'number' && count > 0 ? count : 1
    const options = {
      type: 'warning' as const,
      title: '有未保存的修改',
      message:
        dirtyCount > 1 ? `有 ${dirtyCount} 个文档未保存` : '当前文档有未保存的改动',
      detail:
        dirtyCount > 1
          ? '保存会把所有文档的改动同步到代码文件 / 导出数据；丢弃则这些改动都不写入磁盘。'
          : '保存后会把改动同步到代码文件 / 导出数据；丢弃则本次改动不写入磁盘。',
      buttons: ['保存', '丢弃', '取消'],
      defaultId: 0,
      cancelId: 2,
      noLink: true
    }
    const result =
      parent && !parent.isDestroyed()
        ? await dialog.showMessageBox(parent, options)
        : await dialog.showMessageBox(options)
    if (result.response === 0) return 'save'
    if (result.response === 1) return 'discard'
    return 'cancel'
  })

  ipcMain.on('app:close-confirmed', () => {
    state.allowClose = true
    const win = getWindow()
    if (win && !win.isDestroyed()) win.close()
  })
}

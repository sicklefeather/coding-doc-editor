/**
 * preload：只暴露最小 API（contextIsolation + 无 nodeIntegration）
 * 渲染进程拿不到 fs / child_process，只能调用下面这些受控通道。
 */
import { contextBridge, ipcRenderer } from 'electron'
import type {
  ApplyPayload,
  CandidateRequest,
  CodingDocApi,
  ExportRequest,
  ExportStaleRequest,
  ResourcePickRequest,
  LinkRequest,
  MenuAction,
  ThemeConfig,
  ResourceTarget,
  OpenExternalPayload,
} from '@shared/types'
import type { DocSnapshot, PersistedUiState, WorkspaceSettings } from '@shared/workspace/types'
import type { ExternalAppsConfig } from '@shared/external'

const api: CodingDocApi = {
  createDocument: (path?: string) => ipcRenderer.invoke('app:new-doc', path),
  openDocument: () => ipcRenderer.invoke('app:choose-doc'),
  openFolder: () => ipcRenderer.invoke('app:choose-folder'),
  chooseExternalApp: () => ipcRenderer.invoke('app:choose-external-app'),
  readDocument: (path: string) => ipcRenderer.invoke('app:read-doc', path),
  saveDocument: (path: string, content: string) => ipcRenderer.invoke('app:save-doc', path, content),

  resolveRoot: (docPath: string) => ipcRenderer.invoke('root:resolve', docPath),
  showRootDialog: (docPath: string, suggested: string | null) =>
    ipcRenderer.invoke('root:show-dialog', { docPath, suggested }),
  changeRoot: (docPath: string) => ipcRenderer.invoke('root:change', docPath),

  loadLinks: (payload: { docPath: string; projectRoot: string | null; requests: LinkRequest[] }) =>
    ipcRenderer.invoke('links:load', payload),
  loadCandidates: (payload: { projectRoot: string | null; sources: CandidateRequest[] }) =>
    ipcRenderer.invoke('links:candidates', payload),
  exportDoc: (payload: ExportRequest) => ipcRenderer.invoke('export:run', payload),
  checkExportStale: (payload: ExportStaleRequest) => ipcRenderer.invoke('export:stale', payload),
  pickResource: (payload: ResourcePickRequest) => ipcRenderer.invoke('export:pick-resource', payload),
  pickMedia: (payload: ResourcePickRequest) => ipcRenderer.invoke('media:pick', payload),
  getExternalApps: () => ipcRenderer.invoke('external:apps-get'),
  saveExternalApps: (config: ExternalAppsConfig) => ipcRenderer.invoke('external:apps-set', config),
  resourceInfo: (target: ResourceTarget) => ipcRenderer.invoke('external:resource-info', target),
  openExternal: (payload: OpenExternalPayload) => ipcRenderer.invoke('external:open', payload),
  readMarkdownFile: () => ipcRenderer.invoke('markdown:import'),
  applySync: (payload: ApplyPayload) => ipcRenderer.invoke('sync:apply', payload),

  setDirty: (dirty: boolean) => ipcRenderer.send('app:set-dirty', dirty),
  askUnsaved: (count?: number) => ipcRenderer.invoke('app:ask-unsaved', count),
  closeConfirmed: () => ipcRenderer.send('app:close-confirmed'),

  getWorkspaceTree: (payload: { roots: string[]; projectRoots: string[] }) =>
    ipcRenderer.invoke('workspace:tree', payload),
  renameResource: (payload: { source: string; target: string; roots: string[] }) =>
    ipcRenderer.invoke('workspace:rename-resource', payload),
  undoRenameResource: (payload: {
    source: string
    target: string
    snapshots: DocSnapshot[]
    roots: string[]
  }) => ipcRenderer.invoke('workspace:undo-rename-resource', payload),
  pickMoveTarget: (source: string) => ipcRenderer.invoke('workspace:pick-move-target', source),
  isProjectRootFolder: (folder: string) => ipcRenderer.invoke('workspace:is-project-root-folder', folder),
  getWorkspaceSettings: () => ipcRenderer.invoke('workspace:settings:get'),
  saveWorkspaceSettings: (settings: WorkspaceSettings) =>
    ipcRenderer.invoke('workspace:settings:set', settings),
  getUiState: () => ipcRenderer.invoke('ui:get'),
  saveUiState: (state: PersistedUiState | null) => ipcRenderer.send('ui:set', state),
  getTheme: () => ipcRenderer.invoke('theme:get'),
  saveTheme: (theme: ThemeConfig) => ipcRenderer.invoke('theme:set', theme),

  onOpenPaths: (cb: (paths: string[]) => void) => {
    const handler = (_event: unknown, paths: string[]) => cb(paths)
    ipcRenderer.on('workspace:open-paths', handler)
    return () => {
      ipcRenderer.removeListener('workspace:open-paths', handler)
    }
  },

  onIndexReady: (cb: (root: string) => void) => {
    const handler = (_event: unknown, root: string) => cb(root)
    ipcRenderer.on('links:index-ready', handler)
    return () => {
      ipcRenderer.removeListener('links:index-ready', handler)
    }
  },

  onMenuAction: (cb: (action: MenuAction) => void) => {
    const handler = (_event: unknown, action: MenuAction) => cb(action)
    ipcRenderer.on('menu:action', handler)
    return () => {
      ipcRenderer.removeListener('menu:action', handler)
    }
  },

  onCloseRequested: (cb: () => void) => {
    const handler = () => cb()
    ipcRenderer.on('app:close-requested', handler)
    return () => {
      ipcRenderer.removeListener('app:close-requested', handler)
    }
  },

  dialog: {
    getParams: () => ipcRenderer.invoke('root-dialog:params'),
    browse: (defaultPath: string | null) => ipcRenderer.invoke('root-dialog:browse', defaultPath),
    saveFile: (defaultPath: string | null) => ipcRenderer.invoke('dialog:save-file', defaultPath),
    confirm: (rootPath: string | null) => ipcRenderer.invoke('root-dialog:confirm', rootPath)
  }
}

contextBridge.exposeInMainWorld('codingdoc', api)

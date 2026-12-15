/**
 * 「选择项目根目录」弹窗（需求 4.3.1）
 *
 * 三种探测情况（命中工程文件 / 命中 .git / 无候选）复用同一个窗口，
 * 区别只在预填值。探测只给建议，必须用户确认后才生效。
 */
import { BrowserWindow, dialog, ipcMain } from 'electron'
import { join } from 'node:path'

export interface RootDialogResult {
  confirmed: boolean
  rootPath: string | null
}

let dialogWindow: BrowserWindow | null = null
let pendingResolve: ((result: RootDialogResult) => void) | null = null
let params: { docPath: string; suggested: string | null } = { docPath: '', suggested: null }

function finish(result: RootDialogResult): void {
  const resolve = pendingResolve
  pendingResolve = null
  const win = dialogWindow
  dialogWindow = null
  resolve?.(result)
  if (win && !win.isDestroyed()) win.close()
}

export function registerRootDialogIpc(): void {
  ipcMain.handle('root-dialog:params', () => params)

  ipcMain.handle('root-dialog:browse', async (_event, defaultPath: string | null) => {
    const result = await dialog.showOpenDialog({
      title: '选择项目根目录',
      properties: ['openDirectory'],
      defaultPath: defaultPath ?? undefined
    })
    if (result.canceled || result.filePaths.length === 0) return null
    return result.filePaths[0]
  })

  ipcMain.handle('dialog:save-file', async (_event, defaultPath: string | null) => {
    const result = await dialog.showSaveDialog({
      title: '选择导出路径',
      defaultPath: defaultPath ?? undefined,
      filters: [{ name: 'JSON 数据', extensions: ['json'] }]
    })
    if (result.canceled || !result.filePath) return null
    return result.filePath
  })

  ipcMain.handle('root-dialog:confirm', (_event, rootPath: string | null) => {
    finish({ confirmed: !!rootPath, rootPath: rootPath ?? null })
  })
}

export function showRootDialog(
  parent: BrowserWindow | null,
  docPath: string,
  suggested: string | null
): Promise<RootDialogResult> {
  if (dialogWindow && !dialogWindow.isDestroyed()) {
    dialogWindow.focus()
    return Promise.resolve({ confirmed: false, rootPath: null })
  }

  params = { docPath, suggested }

  return new Promise<RootDialogResult>((resolve) => {
    pendingResolve = resolve
    const win = new BrowserWindow({
      width: 560,
      height: 200,
      resizable: false,
      minimizable: false,
      maximizable: false,
      title: '选择项目根目录',
      parent: parent ?? undefined,
      modal: !!parent,
      show: false,
      backgroundColor: '#ffffff',
      webPreferences: {
        preload: join(__dirname, '../preload/index.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false
      }
    })
    dialogWindow = win
    win.setMenuBarVisibility(false)
    // 界面上只有「标签 + 路径 + 两个按钮」，所以按内容高度收紧窗口。
    // 用 setContentSize 而不是构造参数 useContentSize：后者在 Windows 上会把标题栏高度算进内容里。
    win.setContentSize(560, 150)
    win.once('ready-to-show', () => win.show())
    win.on('closed', () => {
      const resolvePending = pendingResolve
      pendingResolve = null
      dialogWindow = null
      resolvePending?.({ confirmed: false, rootPath: null })
    })

    const devUrl = process.env['ELECTRON_RENDERER_URL']
    if (devUrl) void win.loadURL(`${devUrl}/root-dialog.html`)
    else void win.loadURL('app://local/root-dialog.html')
  })
}

export function closeRootDialog(): void {
  if (dialogWindow && !dialogWindow.isDestroyed()) dialogWindow.close()
}

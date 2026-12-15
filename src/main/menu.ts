/**
 * 应用菜单（Electron 主进程）
 * 只发「动作」给渲染进程，具体行为由渲染进程决定（例如保存前的未保存提醒）。
 */
import { Menu, type BrowserWindow, type MenuItemConstructorOptions } from 'electron'
import type { MenuAction } from '@shared/types'

export function buildAppMenu(getWindow: () => BrowserWindow | null): void {
  const send = (action: MenuAction) => {
    const win = getWindow()
    if (!win || win.isDestroyed()) return
    win.webContents.send('menu:action', action)
  }

  const template: MenuItemConstructorOptions[] = [
    {
      label: '文件',
      submenu: [
        { label: '新建文档…', accelerator: 'CmdOrCtrl+N', click: () => send('new') },
        { label: '打开文档…', accelerator: 'CmdOrCtrl+O', click: () => send('open') },
        { label: '打开文件夹…', click: () => send('open-folder') },
        { label: '保存', accelerator: 'CmdOrCtrl+S', click: () => send('save') },
        { label: '关闭文档', accelerator: 'CmdOrCtrl+W', click: () => send('close-doc') },
        { type: 'separator' },
        { role: 'quit', label: '退出' }
      ]
    },
    {
      label: '视图',
      submenu: [
        { label: '源代码模式', accelerator: 'CmdOrCtrl+1', click: () => send('mode-source') },
        { label: '编辑模式', accelerator: 'CmdOrCtrl+2', click: () => send('mode-edit') },
        { label: '阅读模式', accelerator: 'CmdOrCtrl+3', click: () => send('mode-read') },
        { type: 'separator' },
        { label: '重新读取关联', accelerator: 'F5', click: () => send('reload-links') },
        { role: 'toggleDevTools', label: '开发者工具' }
      ]
    },
    {
      label: '项目',
      submenu: [{ label: '修改项目根目录…', click: () => send('change-root') }]
    }
  ]

  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

/**
 * 外部程序打开（需求 8.1）：主进程碰 shell / 子进程，渲染进程只收到最小结果。
 * 资源定位 / stat 在 resource.ts，不加载 electron-store，便于普通 Node 测试。
 */
import { spawn } from 'node:child_process'
import { promises as fs } from 'node:fs'
import { shell } from 'electron'
import { appsForExtension, renderArgs } from '@shared/external'
import type { MarkdownImportResult, OpenExternalPayload, OpenExternalResult } from '@shared/types'
import { readExternalApps } from '../store'
import { locateResource } from './resource'

export async function openExternal(payload: OpenExternalPayload): Promise<OpenExternalResult> {
  let abs: string
  try {
    abs = locateResource(payload)
  } catch (error) {
    return { ok: false, message: (error as Error).message }
  }
  const apps = appsForExtension(readExternalApps(), abs)
  const app =
    payload.appId && payload.appId !== 'system' ? apps.find((item) => item.id === payload.appId) : undefined
  if (app) {
    try {
      const child = spawn(app.command, renderArgs(app.args, abs), {
        shell: true,
        detached: true,
        stdio: 'ignore',
        windowsHide: true
      })
      child.unref()
      return { ok: true }
    } catch (error) {
      return { ok: false, message: `启动 ${app.name} 失败：${(error as Error).message}` }
    }
  }
  try {
    const message = await shell.openPath(abs)
    return message ? { ok: false, message } : { ok: true }
  } catch (error) {
    return { ok: false, message: (error as Error).message }
  }
}

/** Markdown 导入：对话框与读文件都在主进程，渲染层拿到的只是文本 */
export async function readMarkdownFile(): Promise<MarkdownImportResult> {
  const { dialog } = await import('electron')
  const result = await dialog.showOpenDialog({
    title: '导入 Markdown',
    properties: ['openFile'],
    filters: [{ name: 'Markdown', extensions: ['md', 'markdown', 'txt'] }]
  })
  if (result.canceled || !result.filePaths.length) return { ok: false, canceled: true }
  try {
    const text = await fs.readFile(result.filePaths[0], 'utf8')
    return { ok: true, text }
  } catch (error) {
    return { ok: false, message: (error as Error).message }
  }
}

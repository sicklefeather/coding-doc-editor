/**
 * 外部程序打开（需求 8.1）：主进程碰 shell / 子进程，渲染进程只收到最小结果。
 * 资源定位 / stat 在 resource.ts，不加载 electron-store，便于普通 Node 测试。
 */
import { spawn } from 'node:child_process'
import { existsSync, promises as fs } from 'node:fs'
import { shell } from 'electron'
import {
  appsForExtension,
  detectBuiltinApps,
  detectDrawioCommand,
  DRAWIO_APP_ID,
  KRITA_APP_ID,
  renderArgs
} from '@shared/external'
import type { MarkdownImportResult, OpenExternalPayload, OpenExternalResult } from '@shared/types'
import { readExternalApps } from '../store'
import { locateResource } from './resource'
import { detectedInstallDirs } from './detect'

export async function openExternal(payload: OpenExternalPayload): Promise<OpenExternalResult> {
  let abs: string
  try {
    abs = locateResource(payload)
  } catch (error) {
    return { ok: false, message: (error as Error).message }
  }
  const apps = appsForExtension(readExternalApps(), abs)
  const isDrawio = payload.appId === DRAWIO_APP_ID
  const isKrita = payload.appId === KRITA_APP_ID
  const app = isDrawio
    ? apps.find((item) => /drawio/i.test(`${item.name} ${item.command}`))
    : payload.appId && payload.appId !== 'system'
      ? apps.find((item) => item.id === payload.appId)
      : undefined
  // 内置程序（drawio / Krita）必须显式启动对应 exe：已配置的程序优先，否则探测常见安装路径；
  // 找不到时明确提示配置，绝不退回 shell.openPath（否则会变成 Windows 图片查看器，DECISIONS #131/#135）
  const extraDirs = detectedInstallDirs()
  const builtinApp = !app && isKrita
    ? detectBuiltinApps(process.env, existsSync, extraDirs).find((item) => item.id === KRITA_APP_ID)
    : undefined
  const detected = isDrawio && !app ? detectDrawioCommand(process.env, existsSync, extraDirs) : null
  const command = app?.command ?? builtinApp?.command ?? detected
  if (command) {
    try {
      // shell:true 下 cmd 不会自动给含空格的可执行路径加引号（如 C:/Program Files/draw.io/...）
      const exe = command.includes(' ') && !command.startsWith('"') ? `"${command}"` : command
      // 参数为空时兜底为 '{path}'：让含空格的文件路径也被 renderArgs 加引号（DECISIONS #135）
      const child = spawn(exe, renderArgs(app?.args || builtinApp?.args || '{path}', abs), {
        shell: true,
        detached: true,
        stdio: 'ignore',
        windowsHide: true
      })
      child.unref()
      return { ok: true }
    } catch (error) {
      return { ok: false, message: `启动 ${app?.name ?? builtinApp?.name ?? 'draw.io'} 失败：${(error as Error).message}` }
    }
  }
  if (isDrawio) {
    return {
      ok: false,
      message: '未找到 draw.io，请在左下角「设置 → 外部程序」添加 drawio 并关联 .png / .svg'
    }
  }
  if (isKrita) {
    return {
      ok: false,
      message: '未找到 Krita，请在左下角「设置 → 外部程序」添加 Krita 并关联图片扩展名'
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

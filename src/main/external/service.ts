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
  const configured = isDrawio
    ? apps.find((item) => /drawio/i.test(`${item.name} ${item.command}`))
    : payload.appId && payload.appId !== 'system'
      ? apps.find((item) => item.id === payload.appId)
      : undefined
  // 内置程序优先用已配置条目，否则探测本机安装路径；绝不退回 shell.openPath（DECISIONS #131/#135）
  const extraDirs = detectedInstallDirs()
  const builtin = !configured && isKrita
    ? detectBuiltinApps(process.env, existsSync, extraDirs).find((item) => item.id === KRITA_APP_ID)
    : !configured && isDrawio
      ? { id: DRAWIO_APP_ID, name: 'draw.io', args: '', command: detectDrawioCommand(process.env, existsSync, extraDirs) ?? '' }
      : undefined
  const program = configured ?? builtin
  if (program?.command) {
    try {
      // shell:true 下含空格的可执行路径需手动加引号；args 为空时兜底 '{path}' 让文件路径也加引号
      const command = program.command
      const exe = command.includes(' ') && !command.startsWith('"') ? `"${command}"` : command
      const child = spawn(exe, renderArgs(program.args || '{path}', abs), {
        shell: true,
        detached: true,
        stdio: 'ignore',
        windowsHide: true
      })
      child.unref()
      return { ok: true }
    } catch (error) {
      return { ok: false, message: `启动 ${program.name} 失败：${(error as Error).message}` }
    }
  }
  if (isDrawio || isKrita) {
    const name = isDrawio ? 'draw.io' : 'Krita'
    return {
      ok: false,
      message: `未找到 ${name}，请在左下角「设置 → 外部程序」添加 ${name} 并关联${isDrawio ? ' .png / .svg' : '图片扩展名'}`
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

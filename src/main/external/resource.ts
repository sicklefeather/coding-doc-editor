/**
 * 资源定位与信息读取（需求 8.1.5）：只有 fs 与路径计算，不加载 electron-store / shell，
 * 便于在普通 Node 测试里直接验证。
 */
import { inflateSync } from 'node:zlib'
import { promises as fs } from 'node:fs'
import { extname, relative } from 'node:path'
import { detectDrawioPng, detectDrawioSvg } from '@shared/external'
import type { ResourceInfoResult, ResourceTarget } from '@shared/types'
import { resolveExportPath } from '../export/service'

/** 「项目根 / base / 字段值」定位真实文件 */
export function locateResource(target: ResourceTarget): string {
  const value = String(target.value ?? '').trim().replace(/\\/g, '/')
  if (!value) throw new Error('资源路径为空')
  if (/^[A-Za-z]:/.test(value) || value.startsWith('/')) throw new Error(`资源路径必须相对项目根：${value}`)
  const base = String(target.base ?? '').trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
  const rel =
    base && !value.toLowerCase().startsWith(`${base.toLowerCase()}/`)
      ? `${base}/${value}`
      : value
  return resolveExportPath(target.projectRoot, rel)
}

async function detectDrawio(abs: string, ext: string): Promise<boolean> {
  try {
    if (ext === '.svg') return detectDrawioSvg(await fs.readFile(abs, 'utf8'))
    if (ext === '.png') {
      const bytes = await fs.readFile(abs)
      return detectDrawioPng(new Uint8Array(bytes), (data) => new Uint8Array(inflateSync(data)))
    }
  } catch {
    /* 识别失败静默降级 */
  }
  return false
}

export async function resourceInfo(target: ResourceTarget): Promise<ResourceInfoResult> {
  let abs: string
  try {
    abs = locateResource(target)
  } catch (error) {
    return { exists: false, message: (error as Error).message }
  }
  try {
    const stat = await fs.stat(abs)
    if (!stat.isFile()) return { exists: false, absolutePath: abs, message: '不是文件' }
    const isDrawio = await detectDrawio(abs, extname(abs).toLowerCase())
    return {
      exists: true,
      absolutePath: abs,
      url: `app://resource/${Buffer.from(target.projectRoot, 'utf8').toString('base64url')}/${relative(
        target.projectRoot,
        abs
      )
        .replace(/\\/g, '/')
        .split('/')
        .map(encodeURIComponent)
        .join('/')}#v=${stat.mtimeMs}`,
      mtimeMs: stat.mtimeMs,
      size: stat.size,
      isDrawio
    }
  } catch {
    return { exists: false, absolutePath: abs, message: '文件不存在' }
  }
}

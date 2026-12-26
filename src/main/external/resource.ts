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

/** 字段值去掉扩展名（keepExt=false）时，按候选扩展名反查真实文件 */
async function locateExisting(target: ResourceTarget): Promise<string | null> {
  const candidates = [
    (() => {
      try { return locateResource(target) } catch { return null }
    })()
  ]
  for (const ext of target.extensions ?? []) {
    const suffix = ext.startsWith('.') ? ext : `.${ext}`
    try {
      candidates.push(locateResource({ ...target, value: `${target.value}${suffix}` }))
    } catch { /* 跳过非法候选 */ }
  }
  for (const abs of candidates) {
    if (!abs) continue
    try {
      if ((await fs.stat(abs)).isFile()) return abs
    } catch { /* 试下一个候选 */ }
  }
  return null
}

export async function resourceInfo(target: ResourceTarget): Promise<ResourceInfoResult> {
  const abs = await locateExisting(target)
  if (!abs) return { exists: false, message: '文件不存在' }
  try {
    const stat = await fs.stat(abs)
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

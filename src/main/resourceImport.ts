/**
 * 媒体导入（DECISIONS #104）：插入 / 更换媒体时，用户可从任意位置选文件。
 * 文件在项目根外的，复制进项目的媒体导入目录后再引用——保证 .codingdoc 可移植、
 * 且 path 始终是相对项目根的路径（resourceInfo 的硬约束）。
 */
import { promises as fs } from 'node:fs'
import { basename, extname, join, relative, resolve, sep } from 'node:path'

/** 目标是否位于根目录内（与 export/service 的 isInside 同口径） */
export function isInsideRoot(root: string, target: string): boolean {
  const rel = relative(resolve(root), resolve(target))
  return rel !== '..' && !rel.startsWith(`..${sep}`) && !rel.startsWith('/') && !/^[A-Za-z]:/.test(rel)
}

/** 同名冲突时加 -2 / -3 …，返回相对导入目录的文件名 */
export function uniqueImportName(existing: string[], fileName: string): string {
  if (!existing.includes(fileName.toLowerCase())) return fileName
  const ext = extname(fileName)
  const stem = fileName.slice(0, fileName.length - ext.length)
  let index = 2
  while (existing.includes(`${stem}-${index}${ext}`.toLowerCase())) index++
  return `${stem}-${index}${ext}`
}

export interface ImportResult {
  /** 相对项目根的路径（posix 分隔符），供 <img path> 使用 */
  fullPath: string
  /** 是否发生了复制（项目外文件 → true） */
  copied: boolean
}

/**
 * 把选中的文件变成可写入文档的「相对项目根路径」。
 * 文件已在项目内：直接返回相对路径（不复制）；在根外：复制进导入目录并去重。
 */
export async function importMediaFile(
  projectRoot: string,
  absoluteFile: string,
  importDir = 'images'
): Promise<ImportResult> {
  const root = resolve(projectRoot)
  const abs = resolve(absoluteFile)
  if (isInsideRoot(root, abs)) {
    return { fullPath: relative(root, abs).replace(/\\/g, '/'), copied: false }
  }
  const cleanDir = importDir.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '') || 'images'
  const dir = join(root, cleanDir)
  // 导入目录必须仍在项目根内（防止配置成 ../ 越界写盘）
  if (!isInsideRoot(root, dir)) throw new Error(`媒体导入目录越出项目根：${importDir}`)
  await fs.mkdir(dir, { recursive: true })
  const existing = (await fs.readdir(dir).catch(() => [] as string[])).map((name) => name.toLowerCase())
  const name = uniqueImportName(existing, basename(abs))
  await fs.copyFile(abs, join(dir, name))
  return { fullPath: `${cleanDir}/${name}`, copied: true }
}

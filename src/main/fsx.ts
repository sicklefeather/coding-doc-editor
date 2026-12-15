/**
 * 主进程文件读写工具：UTF-8 文本读取 + 原子写入（需求 4.3 / 7.3 / 8）
 * 写入采用「临时文件 + rename」，避免中途失败留下半成品。
 */
import { promises as fs } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { randomBytes } from 'node:crypto'

export interface TextFileStat {
  content: string
  mtimeMs: number
}

export async function readTextFile(path: string): Promise<TextFileStat> {
  const stat = await fs.stat(path)
  if (!stat.isFile()) throw new Error(`不是文件：${path}`)
  const content = await fs.readFile(path, 'utf8')
  return { content, mtimeMs: stat.mtimeMs }
}

export async function writeTextFileAtomic(path: string, content: string): Promise<number> {
  let mode: number | undefined
  try {
    const stat = await fs.stat(path)
    mode = stat.mode
  } catch {
    mode = undefined
  }

  const tempPath = join(
    dirname(path),
    `.${basename(path)}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
  )
  try {
    await fs.writeFile(tempPath, content, { encoding: 'utf8', mode })
  } catch (error) {
    // 写到临时文件就失败：清掉残片，目标文件（若已存在）保持原样
    await fs.rm(tempPath, { force: true }).catch(() => undefined)
    throw error
  }
  try {
    await fs.rename(tempPath, path)
  } catch (error) {
    await fs.rm(tempPath, { force: true }).catch(() => undefined)
    throw error
  }
  const stat = await fs.stat(path)
  return stat.mtimeMs
}

export async function pathExists(path: string): Promise<boolean> {
  try {
    await fs.access(path)
    return true
  } catch {
    return false
  }
}

export async function isDirectory(path: string): Promise<boolean> {
  try {
    const stat = await fs.stat(path)
    return stat.isDirectory()
  } catch {
    return false
  }
}

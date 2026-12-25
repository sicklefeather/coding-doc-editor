/**
 * 资源管理器文件移动 / 重命名（主进程）
 *
 * - 源与目标都在磁盘上做原子 rename（跨盘退化为复制 + 删除）；
 * - 移动 / 重命名后，扫描当前工作区所有项目根下的 .codingdoc，
 *   把开始标签 path 属性里对应的相对路径同步改成新路径（DECISIONS #123）。
 */
import { promises as fs } from 'node:fs'
import { dirname, join } from 'node:path'
import { readTextFile, writeTextFileAtomic } from '../fsx'
import { isExcludedDir } from '@shared/workspace/globs'
import { isSubPathOrEqual, normalizePath, samePath } from '@shared/workspace/paths'
import { buildPathMappings, rewriteDocPaths } from '@shared/workspace/pathRewrite'

export interface RenameResourcePayload {
  source: string
  target: string
  /** 当前工作区的项目根（用于把绝对磁盘路径换算成文档里的相对路径） */
  roots: string[]
  /** 排除目录名（由调用方从设置读取，便于纯模块测试） */
  excludeDirs?: string[]
}

export interface DocSnapshot {
  path: string
  content: string
}

export interface RenameResourceResult {
  ok: boolean
  source: string
  target: string
  /** 已同步改写的 .codingdoc 绝对路径 */
  updatedDocs: string[]
  /** 改写前的文档内容快照，供 Ctrl+Z 撤销（DECISIONS #124） */
  snapshots: DocSnapshot[]
  errors: string[]
  message?: string
}

export interface UndoRenamePayload {
  /** 旧路径（撤销时移回这里） */
  source: string
  /** 新路径（撤销时从这里移走） */
  target: string
  snapshots: DocSnapshot[]
  roots: string[]
}

/** 安全校验：返回错误说明，合法时返回 null */
export async function validateRename(source: string, target: string): Promise<string | null> {
  if (!source || !target) return '源路径或目标路径为空'
  if (samePath(source, target)) return '源和目标相同'
  if (isSubPathOrEqual(target, source)) return '不能把文件夹移动到自身内部'

  let stat
  try {
    stat = await fs.stat(source)
  } catch {
    return `源不存在：${source}`
  }
  if (!stat.isFile() && !stat.isDirectory()) return '只能移动或重命名文件与文件夹'

  try {
    await fs.stat(target)
    return `目标已存在：${target}`
  } catch {
    // 目标不存在，符合预期
  }

  try {
    const parentStat = await fs.stat(dirname(target))
    if (!parentStat.isDirectory()) return `目标父目录不存在：${dirname(target)}`
  } catch {
    return `目标父目录不存在：${dirname(target)}`
  }
  return null
}

const CODINGDOC_RE = /\.codingdoc$/i
const MAX_DEPTH = 12
const MAX_FILES = 4000

/** 扫描 roots 下所有 .codingdoc（同一文件只收一次，跳过排除目录与软链） */
export async function collectDocFiles(
  roots: string[],
  excludeDirs: string[] = []
): Promise<string[]> {
  const seen = new Set<string>()
  const result: string[] = []
  let count = 0

  const walk = async (dir: string, depth: number): Promise<void> => {
    if (depth > MAX_DEPTH || count >= MAX_FILES) return
    let entries
    try {
      entries = await fs.readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (count >= MAX_FILES) return
      if (entry.isSymbolicLink()) continue
      const full = join(dir, entry.name)
      if (entry.isDirectory()) {
        if (isExcludedDir(entry.name, excludeDirs)) continue
        await walk(full, depth + 1)
        continue
      }
      if (!entry.isFile() || !CODINGDOC_RE.test(entry.name)) continue
      const key = normalizePath(full).toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      count += 1
      result.push(full)
    }
  }

  const rootSeen = new Set<string>()
  for (const root of roots) {
    const key = normalizePath(root).toLowerCase()
    if (rootSeen.has(key)) continue
    rootSeen.add(key)
    await walk(root, 0)
  }
  return result
}

async function moveOnDisk(source: string, target: string): Promise<void> {
  try {
    await fs.rename(source, target)
  } catch (error) {
    // 跨盘符 rename 会报 EXDEV：退化为递归复制 + 删除
    if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error
    const stat = await fs.stat(source)
    await fs.cp(source, target, { recursive: true })
    await fs.rm(source, { recursive: stat.isDirectory(), force: true })
  }
}

export async function renameResource(payload: RenameResourcePayload): Promise<RenameResourceResult> {
  const { source, target, roots } = payload
  const failure = (message: string): RenameResourceResult => ({
    ok: false, source, target, updatedDocs: [], snapshots: [], errors: [], message
  })

  const invalid = await validateRename(source, target)
  if (invalid) return failure(invalid)

  try {
    await moveOnDisk(source, target)
  } catch (error) {
    return failure(`移动失败：${(error as Error).message}`)
  }

  const mappings = buildPathMappings(source, target, roots)
  const updatedDocs: string[] = []
  const snapshots: DocSnapshot[] = []
  const errors: string[] = []
  if (mappings.length) {
    const docs = await collectDocFiles(roots, payload.excludeDirs ?? [])
    for (const doc of docs) {
      try {
        const { content } = await readTextFile(doc)
        const rewritten = rewriteDocPaths(content, mappings)
        if (!rewritten.changed) continue
        await writeTextFileAtomic(doc, rewritten.content)
        snapshots.push({ path: doc, content })
        updatedDocs.push(doc)
      } catch (error) {
        errors.push(`${doc}：${(error as Error).message}`)
      }
    }
  }

  return { ok: true, source, target, updatedDocs, snapshots, errors }
}

/** 撤销最近一次移动 / 重命名：把 target 移回 source，并还原改写过的文档内容（DECISIONS #124） */
export async function undoRenameResource(payload: UndoRenamePayload): Promise<RenameResourceResult> {
  const { source, target, snapshots } = payload
  const failure = (message: string): RenameResourceResult => ({
    ok: false, source, target, updatedDocs: [], snapshots: [], errors: [], message
  })

  const invalid = await validateRename(target, source)
  if (invalid) return failure(`无法撤销：${invalid}`)

  try {
    await moveOnDisk(target, source)
  } catch (error) {
    return failure(`撤销移动失败：${(error as Error).message}`)
  }

  const updatedDocs: string[] = []
  const errors: string[] = []
  for (const snap of snapshots) {
    try {
      await writeTextFileAtomic(snap.path, snap.content)
      updatedDocs.push(snap.path)
    } catch (error) {
      errors.push(`${snap.path}：${(error as Error).message}`)
    }
  }
  return { ok: true, source, target, updatedDocs, snapshots: [], errors }
}

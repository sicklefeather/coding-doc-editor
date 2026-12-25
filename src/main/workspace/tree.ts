/**
 * 资源管理器目录扫描（需求 4.8.2，任务书 4.8 / 6.2）
 *
 * 渲染进程不碰 fs：这里按编辑器级 glob 白名单 + 排除目录递归扫描，
 * 回传「目录 + 命中的文件」的树。规则：
 * - 所有 `.codingdoc` 一定显示（不看白名单，需求 4.8.2 明确）；
 * - 其他文件必须命中白名单；
 * - 未被排除的目录都显示，包括空目录（DECISIONS #125 推翻 #23 的剪枝）；
 * - 文件夹在前、文件在后，同类按名称排序（大小写不敏感）。
 */
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { isExcludedDir, matchesGlobs } from '@shared/workspace/globs'
import { basename, samePath } from '@shared/workspace/paths'
import type { ExplorerTreeNode, ExplorerTreeResult, WorkspaceSettings } from '@shared/workspace/types'

const CODINGDOC_RE = /\.codingdoc$/i
const DEFAULT_MAX_FILES = 4000
const DEFAULT_MAX_DIRS = 2000
const DEFAULT_MAX_DEPTH = 12

export interface ScanOptions {
  settings: WorkspaceSettings
  /** 需要着色的项目根（只对顶层节点生效） */
  projectRoots?: string[]
  maxFiles?: number
  maxDirs?: number
  maxDepth?: number
}

function byName(a: ExplorerTreeNode, b: ExplorerTreeNode): number {
  const left = a.name.toLowerCase()
  const right = b.name.toLowerCase()
  if (left < right) return -1
  if (left > right) return 1
  return a.name < b.name ? -1 : a.name > b.name ? 1 : 0
}

export async function scanWorkspace(roots: string[], options: ScanOptions): Promise<ExplorerTreeResult> {
  const includeGlobs = options.settings.includeGlobs
  const excludeDirs = options.settings.excludeDirs
  const projectRoots = options.projectRoots ?? []
  const maxFiles = options.maxFiles ?? DEFAULT_MAX_FILES
  const maxDirs = options.maxDirs ?? DEFAULT_MAX_DIRS
  const maxDepth = options.maxDepth ?? DEFAULT_MAX_DEPTH

  let scannedFiles = 0
  let scannedDirs = 0
  let truncated = false

  const scanDir = async (dir: string, relPath: string, depth: number): Promise<ExplorerTreeNode | null> => {
    if (depth > maxDepth) {
      truncated = true
      return null
    }

    let entries
    try {
      entries = await fs.readdir(dir, { withFileTypes: true })
    } catch {
      return null
    }

    const dirs: ExplorerTreeNode[] = []
    const files: ExplorerTreeNode[] = []

    for (const entry of entries) {
      if (scannedFiles >= maxFiles) {
        truncated = true
        break
      }
      if (entry.isSymbolicLink()) continue // 避免软链成环
      const fullPath = join(dir, entry.name)
      const childRel = relPath ? `${relPath}/${entry.name}` : entry.name

      if (entry.isDirectory()) {
        if (isExcludedDir(entry.name, excludeDirs)) continue
        if (scannedDirs >= maxDirs) {
          truncated = true
          continue
        }
        scannedDirs += 1
        const child = await scanDir(fullPath, childRel, depth + 1)
        if (child) dirs.push(child)
        continue
      }
      if (!entry.isFile()) continue

      const matched = CODINGDOC_RE.test(entry.name) || matchesGlobs(childRel, entry.name, includeGlobs)
      if (!matched) continue

      scannedFiles += 1
      files.push({ name: entry.name, path: fullPath, type: 'file' })
    }

    dirs.sort(byName)
    files.sort(byName)
    return {
      name: basename(dir),
      path: dir,
      type: 'dir',
      children: [...dirs, ...files]
    }
  }

  // 去重（大小写不敏感），保持调用方顺序
  const seen = new Set<string>()
  const uniqueRoots: string[] = []
  for (const root of roots) {
    if (!root || seen.has(root.toLowerCase())) continue
    seen.add(root.toLowerCase())
    uniqueRoots.push(root)
  }

  const nodes: ExplorerTreeNode[] = []
  for (const root of uniqueRoots) {
    const node = await scanDir(root, '', 0)
    if (!node) continue
    if (projectRoots.some((item) => samePath(item, root))) node.isProjectRoot = true
    nodes.push(node)
  }

  return { roots: nodes, truncated, scannedFiles }
}

/**
 * 扫描项目内的 .cs 文件（需求 4.6.1）
 * 跳过构建产物与依赖目录，避免把一个 Unity 项目扫成几万个文件。
 */
import { promises as fs } from 'node:fs'
import { join, resolve } from 'node:path'

const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  'bin',
  'obj',
  'Library',
  'Temp',
  'Logs',
  '.vs',
  '.idea',
  '.vscode',
  'dist',
  'out',
  'release',
  'packages',
  'Build',
  'Builds'
])

const MAX_FILE_BYTES = 2 * 1024 * 1024

export interface CsFileSource {
  path: string
  content: string
}

export async function collectCsFiles(root: string, limit = 4000): Promise<CsFileSource[]> {
  const result: CsFileSource[] = []
  const start = resolve(root)

  const walk = async (dir: string): Promise<void> => {
    if (result.length >= limit) return
    let entries
    try {
      entries = await fs.readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (result.length >= limit) return
      const full = join(dir, entry.name)
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue
        await walk(full)
        continue
      }
      if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.cs')) continue
      try {
        const stat = await fs.stat(full)
        if (stat.size > MAX_FILE_BYTES) continue
        const content = await fs.readFile(full, 'utf8')
        result.push({ path: full, content })
      } catch {
        // 单个文件读不了就跳过，不影响其它符号
      }
    }
  }

  await walk(start)
  return result
}

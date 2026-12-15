/**
 * 项目根探测（需求 4.3.1）
 *
 * 从文档所在目录**逐级向上**，每一层先看「工程文件」，再看 `.git`：
 *   优先级 1：*.sln / *.csproj / package.json / project.godot → 该文件所在目录
 *   优先级 2：.git                                          → .git 所在目录
 *   优先级 3：都没有                                        → 无建议值
 * 探测只提供建议，是否采用由用户在弹窗里确认（需求 4.3.1 末段）。
 */
import { promises as fs } from 'node:fs'
import { dirname, resolve } from 'node:path'

const PROJECT_FILE_RE = [/\.sln$/i, /\.csproj$/i, /^package\.json$/i, /^project\.godot$/i]

export type ProbeHit = 'project-file' | 'git' | null

export interface ProbeResult {
  suggested: string | null
  hit: ProbeHit
  /** 命中的文件名，用于弹窗里解释建议来源 */
  hitFile?: string
}

/**
 * 判断一个目录自身是不是项目根（只看这一层，不向上找）。
 * 用于「打开文件夹」：用户显式选的文件夹命中工程文件 / .git 就在资源管理器里异色标识。
 * 与 4.3 的文档项目根确认流程分开：这里不改缓存、不弹窗。
 */
export async function isProjectRootFolder(folderPath: string): Promise<boolean> {
  let names: string[]
  try {
    const entries = await fs.readdir(resolve(folderPath), { withFileTypes: true })
    names = entries.map((entry) => entry.name)
  } catch {
    return false
  }
  return (
    names.some((name) => PROJECT_FILE_RE.some((re) => re.test(name))) || names.includes('.git')
  )
}

export async function probeProjectRoot(docPath: string): Promise<ProbeResult> {
  let dir = dirname(resolve(docPath))

  for (;;) {
    let names: string[] = []
    try {
      const entries = await fs.readdir(dir, { withFileTypes: true })
      names = entries.map((entry) => entry.name)
    } catch {
      names = []
    }

    const projectFile = names.find((name) => PROJECT_FILE_RE.some((re) => re.test(name)))
    if (projectFile) return { suggested: dir, hit: 'project-file', hitFile: projectFile }

    if (names.includes('.git')) return { suggested: dir, hit: 'git', hitFile: '.git' }

    const parent = dirname(dir)
    if (parent === dir) return { suggested: null, hit: null }
    dir = parent
  }
}

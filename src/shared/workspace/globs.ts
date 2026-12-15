/**
 * 编辑器级 glob 白名单与目录排除（需求 4.8.2，任务书 4.8）
 *
 * 只实现资源管理器需要的子集：`*`（单层任意字符）、`**`（任意层级）、`?`（单字符）。
 * 规则：
 * - 模式里不含 `/` 时只匹配文件名（`*.js` 能命中 `src/a/b.js`）；
 * - 模式里含 `/` 时匹配相对路径（`Scripts/*.cs`）；
 * - 匹配大小写不敏感（Windows 习惯，避免同一文件因大小写重复出现）。
 */
import { normalizePath } from './paths'

export function globToRegExp(glob: string): RegExp {
  const pattern = normalizePath(glob.trim())
  let source = '^'
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i]
    if (ch === '*') {
      if (pattern[i + 1] === '*') {
        // `**/` 吞掉任意层目录；单独的 `**` 匹配任意字符
        if (pattern[i + 2] === '/') {
          source += '(?:.*/)?'
          i += 2
        } else {
          source += '.*'
          i += 1
        }
        continue
      }
      source += '[^/]*'
      continue
    }
    if (ch === '?') {
      source += '[^/]'
      continue
    }
    source += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&')
  }
  source += '$'
  return new RegExp(source, 'i')
}

const cache = new Map<string, RegExp>()

function regexOf(glob: string): RegExp {
  const key = glob.trim()
  let regex = cache.get(key)
  if (!regex) {
    regex = globToRegExp(key)
    cache.set(key, regex)
  }
  return regex
}

/** 该 glob 是否针对路径（含 `/`） */
export function isPathGlob(glob: string): boolean {
  return normalizePath(glob).includes('/')
}

/**
 * 判断一个文件是否命中白名单。
 * @param relPath 相对扫描根的路径（`/` 分隔）
 * @param name    文件名
 */
export function matchesGlobs(relPath: string, name: string, globs: string[]): boolean {
  const normalizedRel = normalizePath(relPath)
  for (const glob of globs) {
    if (!glob.trim()) continue
    const target = isPathGlob(glob) ? normalizedRel : name
    if (regexOf(glob).test(target)) return true
  }
  return false
}

export function isExcludedDir(name: string, excludes: string[]): boolean {
  const lowered = name.toLowerCase()
  return excludes.some((item) => item.trim().toLowerCase() === lowered)
}

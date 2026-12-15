/**
 * 路径小工具（不依赖 node:path，渲染进程也能用）
 * 统一按 Windows 习惯处理：分隔符 `/` 或 `\` 都接受，比较时大小写不敏感。
 */

export function normalizePath(input: string): string {
  return input.replace(/\\/g, '/')
}

export function samePath(a: string, b: string): boolean {
  return normalizePath(a).toLowerCase() === normalizePath(b).toLowerCase()
}

export function basename(input: string): string {
  const normalized = normalizePath(input).replace(/\/+$/, '')
  const index = normalized.lastIndexOf('/')
  return index === -1 ? normalized : normalized.slice(index + 1)
}

/** 父目录；根目录返回自身 */
export function parentDir(input: string): string {
  const normalized = normalizePath(input).replace(/\/+$/, '')
  const index = normalized.lastIndexOf('/')
  if (index <= 0) return normalized
  // 保留盘符形式（C:/dir → C:）
  return normalized.slice(0, index)
}

/** child 是否位于 parent 之下（含相等） */
export function isSubPathOrEqual(child: string, parent: string): boolean {
  const c = normalizePath(child).toLowerCase()
  const p = normalizePath(parent).replace(/\/+$/, '').toLowerCase()
  if (!p) return false
  return c === p || c.startsWith(`${p}/`)
}

/** 取相对路径（用 `/` 分隔）；不在其下时返回 null */
export function relativePath(child: string, parent: string): string | null {
  if (!isSubPathOrEqual(child, parent)) return null
  const c = normalizePath(child)
  const p = normalizePath(parent).replace(/\/+$/, '')
  if (c.length === p.length) return ''
  return c.slice(p.length + 1)
}

export function extensionOf(input: string): string {
  const name = basename(input)
  const index = name.lastIndexOf('.')
  return index <= 0 ? '' : name.slice(index).toLowerCase()
}

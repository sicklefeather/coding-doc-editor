/**
 * 文档内路径重写（资源管理器移动 / 重命名时同步更新 .codingdoc 里的 path 属性）
 *
 * 路径一律相对项目根，用 `/` 分隔；匹配大小写不敏感（Windows）。
 * 只改开始标签的 `path="..."` 属性，正文与 raw-text 标签（code / datadef / data /
 * flow / exportscript）内部原文都不动——复用解析器拿开始标签区间，避免误伤。
 */
import { parseDocument, walkNodes } from '@shared/doc/parser'
import { normalizePath, relativePath } from '@shared/workspace/paths'

export interface PathMapping {
  /** 旧相对路径（相对项目根，目录不带尾斜杠） */
  from: string
  /** 新相对路径 */
  to: string
}

function cleanRel(input: string): string {
  let value = normalizePath(input).trim()
  while (value.startsWith('./')) value = value.slice(2)
  return value.replace(/^\/+|\/+$/g, '')
}

/** 单个 path 属性值重写；未命中返回原值 */
export function rewritePathValue(value: string, mappings: PathMapping[]): string {
  if (!mappings.length) return value
  const trimmed = value.trim()
  const leadingDot = trimmed.startsWith('./') ? './' : ''
  const trailingSlash = trimmed.endsWith('/') || trimmed.endsWith('\\')
  const norm = cleanRel(trimmed)
  if (!norm) return value

  const lower = norm.toLowerCase()
  // 长前缀优先，避免 Images 与 Images2 这类前缀冲突
  const sorted = [...mappings].sort((a, b) => b.from.length - a.from.length)
  for (const mapping of sorted) {
    const from = cleanRel(mapping.from)
    const to = cleanRel(mapping.to)
    if (!from || !to || from.toLowerCase() === to.toLowerCase()) continue
    if (lower !== from.toLowerCase() && !lower.startsWith(`${from.toLowerCase()}/`)) continue
    const replaced = `${to}${norm.slice(from.length)}`
    return `${leadingDot}${replaced}${trailingSlash && !replaced.endsWith('/') ? '/' : ''}`
  }
  return value
}

/** 按项目根计算相对路径映射；源或目标不在根下时跳过该根 */
export function buildPathMappings(
  oldAbs: string,
  newAbs: string,
  projectRoots: string[]
): PathMapping[] {
  const mappings: PathMapping[] = []
  const seen = new Set<string>()
  for (const root of projectRoots) {
    const from = relativePath(oldAbs, root)
    const to = relativePath(newAbs, root)
    if (from === null || to === null) continue
    const cleanFrom = cleanRel(from)
    const cleanTo = cleanRel(to)
    if (!cleanFrom || !cleanTo) continue
    const key = `${cleanFrom.toLowerCase()}|${cleanTo.toLowerCase()}`
    if (seen.has(key)) continue
    seen.add(key)
    mappings.push({ from: cleanFrom, to: cleanTo })
  }
  return mappings
}

interface TextEdit {
  start: number
  end: number
  text: string
}

/** 只替换开始标签里的 path 属性；倒序应用防偏移漂移 */
export function rewriteDocPaths(
  content: string,
  mappings: PathMapping[]
): { content: string; changed: boolean } {
  if (!mappings.length) return { content, changed: false }
  const parsed = parseDocument(content)
  const edits: TextEdit[] = []

  walkNodes(parsed.nodes, (node) => {
    if (node.type !== 'element') return
    const openTag = content.slice(node.start, node.openEnd)
    const attrRe = /(\bpath\s*=\s*)(["'])(.*?)\2/g
    let match: RegExpExecArray | null
    while ((match = attrRe.exec(openTag)) !== null) {
      const next = rewritePathValue(match[3], mappings)
      if (next === match[3]) continue
      const start = node.start + match.index + match[1].length + 1
      const end = start + match[3].length
      edits.push({ start, end, text: next })
    }
  })

  if (!edits.length) return { content, changed: false }
  let result = content
  edits.sort((a, b) => b.start - a.start)
  for (const edit of edits) {
    result = result.slice(0, edit.start) + edit.text + result.slice(edit.end)
  }
  return { content: result, changed: result !== content }
}

/**
 * 从解析后的文档树里提取关联请求（需求 5.5 / 5.9）。
 * 渲染进程用它决定要向后端请求哪些文件 / 符号。
 */
import { getAttr, walkNodes } from './parser'
import type { CodeLang, DocElement, DocNode, LinkRequest, LinkTag, ParsedDoc } from '../types'

const LINK_TAGS: LinkTag[] = ['linkfile', 'linkclass', 'linkstruct', 'linkenum', 'linkfield']

export function isLinkTag(tag: string): tag is LinkTag {
  return (LINK_TAGS as string[]).includes(tag)
}

export function normalizeLang(value: string | undefined): CodeLang | null {
  if (!value) return null
  const v = value.trim().toLowerCase()
  if (v === 'js' || v === 'javascript') return 'js'
  if (v === 'ts' || v === 'typescript') return 'ts'
  if (v === 'c#' || v === 'cs' || v === 'csharp') return 'c#'
  return null
}

/** JS / TS 共用导出符号定位与写回（DECISIONS #153） */
export function isJsLang(lang: CodeLang | null | undefined): lang is 'js' | 'ts' {
  return lang === 'js' || lang === 'ts'
}

export function readwriteOf(element: DocElement): 'r' | 'rw' {
  return getAttr(element, 'readwrite')?.trim() === 'rw' ? 'rw' : 'r'
}

/** 提取文档中所有关联标签（按文档顺序） */
export function collectLinkRequests(doc: ParsedDoc): LinkRequest[] {
  const requests: LinkRequest[] = []
  walkNodes(doc.nodes, (node: DocNode) => {
    if (node.type !== 'element') return
    if (!isLinkTag(node.tag)) return
    const lang = normalizeLang(getAttr(node, 'lang'))
    requests.push({
      key: String(node.start),
      tag: node.tag,
      lang,
      readwrite: readwriteOf(node),
      path: getAttr(node, 'path')?.trim() || undefined,
      name: getAttr(node, 'name')?.trim() || undefined
    })
  })
  return requests
}

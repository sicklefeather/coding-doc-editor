/**
 * .codingdoc 标签解析器（需求 5.0 / 5.0.3）
 *
 * 语法严格 XML 风格：标签小写、属性双引号、必须闭合、自闭合写作 <tag ... />。
 * 解析产物是一棵「标签树 + 文本节点」，并保留每个节点在源文本中的偏移，
 * 便于后续按区间改写（导出路径写回等）与精确报错。
 *
 * code / exportscript / datadef / datatable / flow 是 raw-text 元素：内部不解析任何标签，
 * 内容整段存进 element.raw（需求 5.0.3 / 6.4 / 6.5 / 8.2.3）。
 */
import type {
  DocAttr,
  DocDiagnostic,
  DocElement,
  DocNode,
  DocTextNode,
  ParsedDoc
} from '../types'
import { decodeText } from './text'

/**
 * 内容按原文处理、不解析标签的元素。
 * datadef 里是 DSL（// 注释、List<int> 不是标签），datatable 里是 XML 表格（由 table.ts 用标签树解析），
 * flow 里是独立 JSON（< > / // 都是数据）。
 */
const RAW_TEXT_TAGS = new Set(['code', 'exportscript', 'datadef', 'datatable', 'flow'])

/** 需求 5.0.2 标签总表 */
export const KNOWN_TAGS = new Set([
  'p',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'ul',
  'ol',
  'li',
  'txt',
  'a',
  'quote',
  'code',
  'linkfile',
  'linkclass',
  'linkstruct',
  'linkenum',
  'linkfield',
  'img',
  'audio',
  'video',
  'datadef',
  'datatable',
  'table',
  'tr',
  'th',
  'td',
  'exportscript',
  'flow'
])

/** 关联类标签：必须是自闭合的（需求 4.4） */
export const LINK_TAGS = new Set(['linkfile', 'linkclass', 'linkstruct', 'linkenum', 'linkfield'])

const TAG_NAME_RE = /^[A-Za-z][A-Za-z0-9_-]*/
const ATTR_NAME_RE = /^[A-Za-z_:@][A-Za-z0-9_:.@-]*/

interface OpenScan {
  kind: 'open'
  tag: string
  attrs: DocAttr[]
  selfClosing: boolean
  start: number
  /** '>' 之后的位置 */
  end: number
}

interface CloseScan {
  kind: 'close'
  tag: string
  start: number
  end: number
}

type TagScan = OpenScan | CloseScan

function isWs(ch: string): boolean {
  return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f' || ch === '\u000B'
}

/** 从 pos（必须指向 '<'）尝试扫描一个标签；不是合法标签则返回 null */
function scanTag(src: string, pos: number): TagScan | null {
  if (src[pos] !== '<') return null
  let i = pos + 1
  const closing = src[i] === '/'
  if (closing) i++
  const nameMatch = TAG_NAME_RE.exec(src.slice(i, i + 64))
  if (!nameMatch) return null
  const tag = nameMatch[0]
  i += tag.length

  if (closing) {
    while (i < src.length && isWs(src[i])) i++
    if (src[i] !== '>') return null
    return { kind: 'close', tag, start: pos, end: i + 1 }
  }

  const attrs: DocAttr[] = []
  let selfClosing = false
  for (;;) {
    while (i < src.length && isWs(src[i])) i++
    if (i >= src.length) return null
    const ch = src[i]
    if (ch === '>') {
      i++
      break
    }
    if (ch === '/' && src[i + 1] === '>') {
      selfClosing = true
      i += 2
      break
    }
    const attrMatch = ATTR_NAME_RE.exec(src.slice(i, i + 128))
    if (!attrMatch) return null
    const name = attrMatch[0]
    i += name.length

    let j = i
    while (j < src.length && isWs(src[j])) j++
    if (src[j] === '=') {
      j++
      while (j < src.length && isWs(src[j])) j++
      const quote = src[j]
      if (quote === '"' || quote === "'") {
        const close = src.indexOf(quote, j + 1)
        if (close === -1) return null
        attrs.push({
          name,
          value: src.slice(j + 1, close),
          valueStart: j + 1,
          valueEnd: close,
          quoted: true
        })
        i = close + 1
      } else {
        const bare = /^[^\s>]+/.exec(src.slice(j, j + 512))
        if (!bare) return null
        attrs.push({
          name,
          value: bare[0],
          valueStart: j,
          valueEnd: j + bare[0].length,
          quoted: false
        })
        i = j + bare[0].length
      }
    } else {
      // 布尔属性简写：<txt bold>
      attrs.push({ name, value: '', valueStart: i, valueEnd: i, quoted: false })
    }
  }

  return { kind: 'open', tag, attrs, selfClosing, start: pos, end: i }
}

export function parseDocument(src: string): ParsedDoc {
  const diagnostics: DocDiagnostic[] = []
  const nodes: DocNode[] = []
  let pos = 0

  function pushDiagnostic(severity: 'error' | 'warning', message: string, start: number, end: number) {
    diagnostics.push({ severity, message, start, end })
  }

  function parseChildren(out: DocNode[], parentTag: string | null): void {
    while (pos < src.length) {
      const ch = src[pos]

      if (ch === '<') {
        // 注释：语法里没有定义，按原文保留成文本，避免往返丢失
        if (src.startsWith('<!--', pos)) {
          const close = src.indexOf('-->', pos + 4)
          const end = close === -1 ? src.length : close + 3
          out.push({ type: 'text', text: src.slice(pos, end), start: pos, end })
          pos = end
          continue
        }

        const scan = scanTag(src, pos)
        if (scan && scan.kind === 'close') {
          if (parentTag && scan.tag === parentTag) return // 交给调用方消费
          pushDiagnostic('error', `多余的结束标签 </${scan.tag}>`, scan.start, scan.end)
          pos = scan.end
          continue
        }
        if (scan && scan.kind === 'open') {
          out.push(buildElement(scan))
          continue
        }

        // 不是标签（例如 <p> 里直接写的 "a < b"），当普通文本
        out.push({ type: 'text', text: '<', start: pos, end: pos + 1 })
        pos += 1
        continue
      }

      const nextLt = src.indexOf('<', pos)
      const end = nextLt === -1 ? src.length : nextLt
      out.push({ type: 'text', text: src.slice(pos, end), start: pos, end })
      pos = end
    }
  }

  function buildElement(scan: OpenScan): DocElement {
    const element: DocElement = {
      type: 'element',
      tag: scan.tag,
      attrs: scan.attrs,
      selfClosing: scan.selfClosing,
      children: [],
      start: scan.start,
      end: scan.end,
      openEnd: scan.end
    }

    if (scan.tag !== scan.tag.toLowerCase()) {
      pushDiagnostic('error', `标签名必须小写：<${scan.tag}>`, scan.start, scan.end)
    }
    if (!KNOWN_TAGS.has(scan.tag)) {
      pushDiagnostic('warning', `未知标签 <${scan.tag}>`, scan.start, scan.end)
    }
    for (const attr of scan.attrs) {
      if (!attr.quoted && attr.valueStart !== attr.valueEnd) {
        pushDiagnostic(
          'warning',
          `属性 ${attr.name} 的值应该用双引号包裹`,
          attr.valueStart,
          attr.valueEnd
        )
      }
    }
    if (LINK_TAGS.has(scan.tag) && !scan.selfClosing) {
      pushDiagnostic('error', `<${scan.tag}> 是自闭合标签，应写作 <${scan.tag} ... />`, scan.start, scan.end)
    }

    pos = scan.end
    if (scan.selfClosing) return element

    if (RAW_TEXT_TAGS.has(scan.tag)) {
      const closeTag = `</${scan.tag}>`
      const idx = src.toLowerCase().indexOf(closeTag, pos)
      const rawEnd = idx === -1 ? src.length : idx
      const rawSlice = src.slice(pos, rawEnd)
      const trimmed = rawSlice.trim()
      if (trimmed.startsWith('<![CDATA[') && trimmed.endsWith(']]>')) {
        const innerStart = pos + rawSlice.indexOf('<![CDATA[') + '<![CDATA['.length
        const innerEnd = pos + rawSlice.lastIndexOf(']]>')
        element.raw = src.slice(innerStart, innerEnd)
        element.rawStart = innerStart
        element.rawEnd = innerEnd
        element.cdata = true
      } else {
        element.raw = rawSlice
        element.rawStart = pos
        element.rawEnd = rawEnd
        element.cdata = false
      }
      if (idx === -1) {
        pushDiagnostic('error', `<${scan.tag}> 未闭合`, scan.start, scan.end)
        pos = src.length
      } else {
        pos = idx + closeTag.length
      }
      element.end = pos
      return element
    }

    parseChildren(element.children, scan.tag)

    if (src.startsWith('</', pos)) {
      const closeScan = scanTag(src, pos)
      if (closeScan && closeScan.kind === 'close' && closeScan.tag === scan.tag) {
        pos = closeScan.end
        element.end = pos
        return element
      }
    }
    pushDiagnostic('error', `<${scan.tag}> 未闭合`, scan.start, scan.end)
    element.end = pos
    return element
  }

  parseChildren(nodes, null)
  return { nodes, diagnostics }
}

/* ------------------------------------------------------------------ *
 * 序列化（供往返一致性测试、以及将来按树写回文档）
 * ------------------------------------------------------------------ */

function escapeAttr(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;')
}

export function serializeNodes(nodes: DocNode[]): string {
  let out = ''
  for (const node of nodes) {
    if (node.type === 'text') {
      out += node.text
      continue
    }
    out += `<${node.tag}`
    for (const attr of node.attrs) {
      out += attr.valueStart === attr.valueEnd && !attr.quoted ? ` ${attr.name}` : ` ${attr.name}="${escapeAttr(attr.value)}"`
    }
    if (node.selfClosing) {
      out += ' />'
      continue
    }
    out += '>'
    if (node.raw !== undefined) {
      out += node.cdata ? `<![CDATA[${node.raw}]]>` : node.raw
    } else {
      out += serializeNodes(node.children)
    }
    out += `</${node.tag}>`
  }
  return out
}

/* ------------------------------------------------------------------ *
 * 便捷工具
 * ------------------------------------------------------------------ */

export function getAttr(element: DocElement, name: string): string | undefined {
  return element.attrs.find((attr) => attr.name === name)?.value
}

/** 取元素的纯文本内容（用于标题 / 列表项），raw-text 元素返回原文 */
export function textContent(node: DocNode): string {
  // 编辑模式写回时会把 & 与 < 转义，这里还原成用户看到的文本（需求 4.9.3）
  if (node.type === 'text') return decodeText(node.text)
  if (node.raw !== undefined) return node.raw
  return node.children.map(textContent).join('')
}

export function walkNodes(nodes: DocNode[], visit: (node: DocNode, parent: DocElement | null) => void): void {
  for (const node of nodes) {
    visit(node, null)
    if (node.type === 'element') {
      walkChildren(node, visit)
    }
  }
}

function walkChildren(element: DocElement, visit: (node: DocNode, parent: DocElement | null) => void): void {
  for (const child of element.children) {
    visit(child, element)
    if (child.type === 'element') walkChildren(child, visit)
  }
}

export function isTextNode(node: DocNode): node is DocTextNode {
  return node.type === 'text'
}

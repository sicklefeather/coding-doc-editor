/**
 * Markdown → 统一标签（需求 5.0.4）
 *
 * 独立纯函数：只在进入文档之前调用，文档里存的永远是统一标签。
 * 富文本粘贴不做自动转换（需求 4.9 边界），只有纯文本看起来像 Markdown 时才调用本模块。
 */
import { escapeAttrValue, escapeText } from './text'

const CODE_TOKEN = '\u0000CDCODE'

function inline(text: string): string {
  const generated: string[] = []
  const token = (html: string): string => {
    generated.push(html)
    return `${CODE_TOKEN}${generated.length - 1}\u0000`
  }

  let protectedText = text.replace(/`([^`]+)`/g, (_all, body: string) =>
    token(`<code inline="1">${escapeText(body)}</code>`)
  )
  protectedText = protectedText
    .replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (_all, alt: string, path: string) =>
      token(`<img path="${escapeAttrValue(path.trim())}" caption="${escapeAttrValue(alt)}" />`)
    )
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_all, label: string, href: string) =>
      token(`<a href="${escapeAttrValue(href.trim())}">${escapeText(label)}</a>`)
    )
    .replace(/\*\*([^*]+)\*\*/g, (_all, body: string) => token(`<txt bold="1">${escapeText(body)}</txt>`))
    .replace(/__([^_]+)__/g, (_all, body: string) => token(`<txt bold="1">${escapeText(body)}</txt>`))
    .replace(/\*([^*]+)\*/g, (_all, body: string) => token(`<txt italic="1">${escapeText(body)}</txt>`))
    .replace(/_([^_]+)_/g, (_all, body: string) => token(`<txt italic="1">${escapeText(body)}</txt>`))

  let out = ''
  let index = 0
  const pattern = new RegExp(`${CODE_TOKEN}(\\d+)\\u0000`)
  while (index < protectedText.length) {
    const match = pattern.exec(protectedText.slice(index))
    if (!match) {
      out += escapeText(protectedText.slice(index))
      break
    }
    out += escapeText(protectedText.slice(index, index + match.index))
    out += generated[Number(match[1])] ?? ''
    index += match.index + match[0].length
  }
  return out
}

const HEADING = /^(#{1,6})\s+(.+)$/
const BULLET = /^\s*[-*+]\s+(.+)$/
const ORDERED = /^\s*\d+\.\s+(.+)$/
const QUOTE = /^\s*>\s?(.*)$/
const FENCE = /^\s*```\s*([\w-]*)\s*$/

/** 纯文本看起来像 Markdown 时才在输入层转换 */
export function looksLikeMarkdown(text: string): boolean {
  const lines = text.split(/\r?\n/)
  if (lines.some((line) => FENCE.test(line))) return true
  if (lines.some((line) => HEADING.test(line) || BULLET.test(line) || ORDERED.test(line) || QUOTE.test(line))) {
    return true
  }
  return /!?\[[^\]]+\]\([^)]+\)|\*\*[^*]+\*\*|`[^`]+`|(?<!\w)_[^_\n]+_(?!\w)/.test(text)
}

/** Markdown 全文 → 统一标签文本（块之间以换行分隔） */
export function markdownToTags(input: string): string {
  const lines = input.replace(/\r\n?/g, '\n').split('\n')
  const blocks: string[] = []
  let i = 0

  while (i < lines.length) {
    const line = lines[i]

    const fence = FENCE.exec(line)
    if (fence) {
      const lang = fence[1]
      const body: string[] = []
      i++
      while (i < lines.length && !FENCE.test(lines[i])) body.push(lines[i++])
      if (i < lines.length) i++
      const attr = lang ? ` lang="${escapeAttrValue(lang)}"` : ''
      blocks.push(`<code${attr}><![CDATA[\n${body.join('\n')}\n]]></code>`)
      continue
    }

    const heading = HEADING.exec(line)
    if (heading) {
      blocks.push(`<h${heading[1].length}>${inline(heading[2])}</h${heading[1].length}>`)
      i++
      continue
    }

    if (BULLET.test(line) || ORDERED.test(line)) {
      const ordered = ORDERED.test(line)
      const items: string[] = []
      const pattern = ordered ? ORDERED : BULLET
      while (i < lines.length) {
        const match = pattern.exec(lines[i])
        if (!match) break
        items.push(`  <li>${inline(match[1])}</li>`)
        i++
      }
      const tag = ordered ? 'ol' : 'ul'
      blocks.push(`<${tag}>\n${items.join('\n')}\n</${tag}>`)
      continue
    }

    if (QUOTE.test(line)) {
      const parts: string[] = []
      while (i < lines.length) {
        const match = QUOTE.exec(lines[i])
        if (!match) break
        parts.push(inline(match[1]))
        i++
      }
      blocks.push(`<quote>${parts.join(' ')}</quote>`)
      continue
    }

    if (!line.trim()) {
      i++
      continue
    }

    const imageOnly = /^\s*!\[([^\]]*)\]\(([^)]+)\)\s*$/.exec(line)
    if (imageOnly) {
      blocks.push(
        `<img path="${escapeAttrValue(imageOnly[2].trim())}" caption="${escapeAttrValue(imageOnly[1])}" />`
      )
      i++
      continue
    }

    blocks.push(`<p>${inline(line)}</p>`)
    i++
  }

  return blocks.join('\n')
}

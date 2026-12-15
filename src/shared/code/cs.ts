/**
 * C# 轻量词法 / 语法解析（需求 4.6 / 4.6.1）
 *
 * 目的不是完整解析 C#，而是可靠地回答一个问题：
 *   「某个全限定名（命名空间 + 类型 + 成员）在源文件的哪个字节区间？」
 * 因此只做三件事：切 token、认 namespace / class / struct / enum、认字段与属性的初始值区间。
 * 定位不到或形态超出能力一律返回 null，绝不猜测（宁可只读，也不误改源码）。
 */
import type { CodeToken } from '../types'
import { classifyLiteral, type LiteralInfo } from './literal'

export interface CsMember {
  name: string
  kind: 'field' | 'property'
  typeText: string
  literal: LiteralInfo
}

export interface CsType {
  name: string
  /** 全限定名：命名空间 + 外层类型 + 名字 */
  fullName: string
  kind: 'class' | 'struct' | 'enum' | 'interface' | 'record'
  /** 声明区间起点（含 public/static/partial 等修饰符与特性） */
  start: number
  /** 声明区间终点（右花括号之后） */
  end: number
  bodyStart: number
  bodyEnd: number
  members: CsMember[]
}

export interface CsFile {
  source: string
  types: CsType[]
}

const MULTI_CHAR_PUNCT = [
  '=>',
  '==',
  '!=',
  '<=',
  '>=',
  '&&',
  '||',
  '++',
  '--',
  '+=',
  '-=',
  '*=',
  '/=',
  '%=',
  '?.',
  '??',
  '::',
  '->'
]

const MODIFIERS = new Set([
  'public',
  'private',
  'protected',
  'internal',
  'static',
  'readonly',
  'const',
  'new',
  'volatile',
  'unsafe',
  'required',
  'partial',
  'extern',
  'abstract',
  'virtual',
  'override',
  'sealed',
  'event',
  'fixed',
  'ref',
  'async',
  'scoped'
])

const TYPE_KEYWORDS = new Set(['class', 'struct', 'enum', 'interface', 'record'])

export function tokenizeCs(src: string): CodeToken[] {
  const tokens: CodeToken[] = []
  const n = src.length
  let i = 0

  const push = (kind: CodeToken['kind'], start: number, end: number) => {
    tokens.push({ kind, text: src.slice(start, end), start, end })
  }

  while (i < n) {
    const c = src[i]

    if (c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\f' || c === '\v' || c === '\uFEFF') {
      i++
      continue
    }
    // 注释
    if (c === '/' && src[i + 1] === '/') {
      const j = src.indexOf('\n', i)
      i = j === -1 ? n : j
      continue
    }
    if (c === '/' && src[i + 1] === '*') {
      const j = src.indexOf('*/', i + 2)
      i = j === -1 ? n : j + 2
      continue
    }
    // 预处理指令
    if (c === '#') {
      const j = src.indexOf('\n', i)
      i = j === -1 ? n : j
      continue
    }
    // 字符串：支持 "" / @"..." / $"..." / $@"..." / """..."""
    if (c === '"' || ((c === '@' || c === '$') && isCsStringStart(src, i))) {
      const end = readCsString(src, i)
      push('string', i, end)
      i = end
      continue
    }
    if (c === "'") {
      let j = i + 1
      while (j < n) {
        if (src[j] === '\\') {
          j += 2
          continue
        }
        if (src[j] === "'") {
          j++
          break
        }
        if (src[j] === '\n') break
        j++
      }
      push('char', i, j)
      i = j
      continue
    }
    // 数字
    if (c >= '0' && c <= '9') {
      const m = /^(?:0[xX][0-9a-fA-F_]+|0[bB][01_]+|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d+)?)[fFdDmMuUlL]*/.exec(
        src.slice(i, i + 64)
      )
      const len = m ? m[0].length : 1
      push('number', i, i + len)
      i += len
      continue
    }
    // 标识符（允许 @ 转义）
    if (/[A-Za-z_@]/.test(c)) {
      let j = i + 1
      while (j < n && /[A-Za-z0-9_]/.test(src[j])) j++
      const start = i
      const text = src.slice(start, j)
      tokens.push({ kind: 'ident', text: text.startsWith('@') ? text.slice(1) : text, start, end: j })
      i = j
      continue
    }
    // 标点
    const multi = MULTI_CHAR_PUNCT.find((p) => src.startsWith(p, i))
    const len = multi ? multi.length : 1
    push('punct', i, i + len)
    i += len
  }

  return tokens
}

function isCsStringStart(src: string, i: number): boolean {
  let j = i
  while (j < i + 3 && (src[j] === '@' || src[j] === '$')) j++
  return src[j] === '"'
}

function readCsString(src: string, start: number): number {
  let i = start
  let verbatim = false
  while (src[i] === '@' || src[i] === '$') {
    if (src[i] === '@') verbatim = true
    i++
  }
  // 原始字符串 """..."""
  if (src.startsWith('"""', i)) {
    const close = src.indexOf('"""', i + 3)
    return close === -1 ? src.length : close + 3
  }
  i++ // 跳过开头的 "
  const n = src.length
  while (i < n) {
    const ch = src[i]
    if (verbatim && ch === '"' && src[i + 1] === '"') {
      i += 2
      continue
    }
    if (!verbatim && ch === '\\') {
      i += 2
      continue
    }
    if (ch === '"') return i + 1
    i++
  }
  return n
}

function isIdent(token: CodeToken | undefined, text: string): boolean {
  return !!token && token.kind === 'ident' && token.text === text
}

/** 从类型关键字往前吃掉修饰符 / 特性，得到声明区间起点（需求 5.6~5.8 / 7.3） */
function declarationStartIndex(tokens: CodeToken[], keywordIdx: number): number {
  let i = keywordIdx - 1
  while (i >= 0) {
    const token = tokens[i]
    if (token.kind === 'ident' && MODIFIERS.has(token.text)) {
      i--
      continue
    }
    if (token.text === ']') {
      let depth = 0
      let j = i
      for (; j >= 0; j--) {
        if (tokens[j].text === ']') depth++
        else if (tokens[j].text === '[') {
          depth--
          if (depth === 0) break
        }
      }
      if (j >= 0) {
        i = j - 1
        continue
      }
    }
    break
  }
  return Math.max(0, i + 1)
}

function matchBrace(tokens: CodeToken[], openIdx: number, limit: number): number {
  let depth = 0
  for (let i = openIdx; i < limit; i++) {
    const t = tokens[i].text
    if (t === '{') depth++
    else if (t === '}') {
      depth--
      if (depth === 0) return i
    }
  }
  return limit - 1
}

function readQualifiedName(tokens: CodeToken[], from: number, limit: number): { name: string; next: number } {
  const parts: string[] = []
  let i = from
  while (i < limit) {
    const t = tokens[i]
    if (t.kind === 'ident') {
      parts.push(t.text)
      i++
      if (tokens[i]?.text === '.') {
        i++
        continue
      }
      break
    }
    break
  }
  return { name: parts.join('.'), next: i }
}

/** 解析单个 .cs 文件里所有（含嵌套）类型及其可写回的成员 */
export function parseCsFile(src: string): CsFile {
  const tokens = tokenizeCs(src)
  const types: CsType[] = []

  const scan = (from: number, to: number, scopePath: string[]): void => {
    let i = from
    while (i < to) {
      const token = tokens[i]

      if (isIdent(token, 'namespace')) {
        const { name, next } = readQualifiedName(tokens, i + 1, to)
        if (!name) {
          i++
          continue
        }
        const nsPath = [...scopePath, ...name.split('.')]
        if (tokens[next]?.text === '{') {
          const close = matchBrace(tokens, next, to)
          scan(next + 1, close, nsPath)
          i = close + 1
          continue
        }
        if (tokens[next]?.text === ';') {
          // 文件作用域命名空间：后续全部归属
          scan(next + 1, to, nsPath)
          return
        }
        i++
        continue
      }

      if (token.kind === 'ident' && TYPE_KEYWORDS.has(token.text)) {
        const kind = token.text as CsType['kind']
        let k = i + 1
        // record class X / record struct X
        while (k < to && tokens[k].kind === 'ident' && (tokens[k].text === 'class' || tokens[k].text === 'struct')) k++
        if (k >= to || tokens[k].kind !== 'ident') {
          i++
          continue
        }
        const nameToken = tokens[k]

        let brace = k + 1
        while (brace < to && tokens[brace].text !== '{' && tokens[brace].text !== ';') brace++
        if (brace >= to || tokens[brace].text === ';') {
          i = brace + 1
          continue
        }
        const close = matchBrace(tokens, brace, to)
        const typePath = [...scopePath, nameToken.text]
        const declStart = declarationStartIndex(tokens, i)
        types.push({
          name: nameToken.text,
          fullName: typePath.join('.'),
          kind,
          start: tokens[declStart].start,
          end: tokens[close].end,
          bodyStart: tokens[brace].end,
          bodyEnd: tokens[close].start,
          members: kind === 'enum' ? [] : parseMembers(tokens, brace + 1, close)
        })
        // 嵌套类型
        scan(brace + 1, close, typePath)
        i = close + 1
        continue
      }

      if (token.text === '{') {
        const close = matchBrace(tokens, i, to)
        i = close + 1
        continue
      }

      i++
    }
  }

  scan(0, tokens.length, [])
  return { source: src, types }
}

function parseMembers(tokens: CodeToken[], from: number, to: number): CsMember[] {
  const members: CsMember[] = []
  let segStart = from
  let i = from

  const hasDepth0Equals = (start: number, end: number): boolean => {
    let depth = 0
    for (let k = start; k < end; k++) {
      const t = tokens[k].text
      if (t === '(' || t === '[' || t === '{') depth++
      else if (t === ')' || t === ']' || t === '}') depth--
      else if (t === '=' && depth === 0) return true
    }
    return false
  }

  while (i < to) {
    const token = tokens[i]

    if (token.text === '{') {
      const close = matchBrace(tokens, i, to)
      const hasEquals = hasDepth0Equals(segStart, i)
      if (hasEquals) {
        // 初始值里的对象字面量 / 初始化器
        i = close + 1
        continue
      }
      if (tokens[close + 1]?.text === '=') {
        // 带初始值的属性：访问器块之后还有 `= 5`
        i = close + 1
        continue
      }
      // 方法体 / 无初始值的属性：本段丢弃
      segStart = close + 1
      i = close + 1
      continue
    }

    if (token.text === ';') {
      collectDeclarators(tokens.slice(segStart, i), members)
      segStart = i + 1
      i++
      continue
    }

    i++
  }

  return members
}

function collectDeclarators(segment: CodeToken[], out: CsMember[]): void {
  if (segment.length === 0) return

  // 按深度 0 的逗号拆成多个声明符（int a = 1, b = 2;）
  const chunks: CodeToken[][] = []
  let depth = 0
  let current: CodeToken[] = []
  for (const token of segment) {
    if (token.text === '(' || token.text === '[' || token.text === '{') depth++
    else if (token.text === ')' || token.text === ']' || token.text === '}') depth--
    if (token.text === ',' && depth === 0) {
      chunks.push(current)
      current = []
      continue
    }
    current.push(token)
  }
  chunks.push(current)

  let inheritedType = ''
  for (const chunk of chunks) {
    if (chunk.length === 0) continue

    let eq = -1
    let d = 0
    for (let k = 0; k < chunk.length; k++) {
      const t = chunk[k].text
      if (t === '(' || t === '[' || t === '{') d++
      else if (t === ')' || t === ']' || t === '}') d--
      else if (t === '=' && d === 0) {
        eq = k
        break
      }
    }
    if (eq === -1) continue

    let nameIdx = -1
    let d2 = 0
    for (let k = 0; k < eq; k++) {
      const t = chunk[k]
      if (t.text === '(' || t.text === '[' || t.text === '{') d2++
      else if (t.text === ')' || t.text === ']' || t.text === '}') d2--
      if (d2 === 0 && t.kind === 'ident' && !MODIFIERS.has(t.text)) nameIdx = k
    }
    if (nameIdx === -1) continue

    const typeIdents = chunk
      .slice(0, nameIdx)
      .filter((t) => t.kind === 'ident' && !MODIFIERS.has(t.text))
      .map((t) => t.text)
    if (typeIdents.length > 0) inheritedType = typeIdents.join(' ')

    const literal = classifyLiteral(chunk.slice(eq + 1))
    if (!literal) continue

    out.push({
      name: chunk[nameIdx].text,
      kind: chunk.some((t) => t.text === '{') ? 'property' : 'field',
      typeText: inheritedType,
      literal
    })
  }
}

/** 在单文件解析结果里按全限定名找类型 */
export function findCsType(file: CsFile, fullName: string): CsType | null {
  return file.types.find((type) => type.fullName === fullName) ?? null
}

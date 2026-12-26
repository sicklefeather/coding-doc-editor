/**
 * JavaScript / TypeScript 轻量解析（需求 4.6.1 / DECISIONS #153）
 *
 * 定位规则：`path` 定位模块文件 + `name` 定位导出名（`export default` 统一写 `default`）。
 * 支持三种最常见的「可改初始值」形态：
 *   1. export const MAX_HP = 100;
 *   2. export const Config = { MaxHp: 100, ... }        （含一层/多层嵌套对象）
 *   3. export default { ... } / export default class   （default 绑定）
 * TS 额外兼容声明类型注解（`export const MaxHp: number = 100`）、`as const` / `satisfies`，
 * 并跳过 `type` / `interface` 声明；interface 成员类型用于 `linkfield lang="ts"` 的类型显示。
 * 其它形态（class 静态字段、getter、计算属性、TS enum / 泛型实例）不猜测：定位不到就报「符号找不到」。
 */
import type { CodeToken } from '../types'
import { classifyLiteral, type LiteralInfo } from './literal'

export interface JsMember {
  name: string
  literal: LiteralInfo | null
  nested: Map<string, JsMember> | null
}

export interface JsBinding {
  name: string
  kind: 'const' | 'let' | 'var' | 'class' | 'function' | 'object'
  isDefault: boolean
  literal: LiteralInfo | null
  members: Map<string, JsMember> | null
  /** TS 声明类型注解（如 number / IConfig） */
  declaredType?: string
}

/** 类 / 默认导出的定义区间（需求 5.6：linkclass 局部写回用） */
export interface JsClassInfo {
  name: string
  isDefault: boolean
  /** 含 export / export default 起始 */
  start: number
  /** 右花括号之后 */
  end: number
}

export interface JsModule {
  source: string
  bindings: Map<string, JsBinding>
  classes: JsClassInfo[]
  /** interface / type 字面量声明的成员类型（如 IConfig → MaxHp: number） */
  typeMembers: Map<string, Map<string, string>>
}

const JS_MULTI_PUNCT = [
  '===',
  '!==',
  '...',
  '=>',
  '==',
  '!=',
  '<=',
  '>=',
  '&&',
  '||',
  '??',
  '?.',
  '**',
  '+=',
  '-=',
  '*=',
  '/=',
  '++',
  '--'
]

const DECL_KEYWORDS = new Set(['const', 'let', 'var'])
const STOP_KEYWORDS = new Set([
  'export',
  'const',
  'let',
  'var',
  'function',
  'class',
  'import',
  'async'
])

export function tokenizeJs(src: string): CodeToken[] {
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
    if (c === '"' || c === "'" || c === '`') {
      const end = readJsString(src, i)
      push('string', i, end)
      i = end
      continue
    }
    if (c >= '0' && c <= '9') {
      const m = /^(?:0[xX][0-9a-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d+)?)n?/.exec(
        src.slice(i, i + 64)
      )
      const len = m ? m[0].length : 1
      push('number', i, i + len)
      i += len
      continue
    }
    if (/[A-Za-z_$]/.test(c)) {
      let j = i + 1
      while (j < n && /[A-Za-z0-9_$]/.test(src[j])) j++
      push('ident', i, j)
      i = j
      continue
    }
    const multi = JS_MULTI_PUNCT.find((p) => src.startsWith(p, i))
    const len = multi ? multi.length : 1
    push('punct', i, i + len)
    i += len
  }

  return tokens
}

function readJsString(src: string, start: number): number {
  const quote = src[start]
  const n = src.length
  let i = start + 1
  while (i < n) {
    const ch = src[i]
    if (ch === '\\') {
      i += 2
      continue
    }
    if (ch === quote) return i + 1
    if (quote !== '`' && ch === '\n') return i
    i++
  }
  return n
}

function matchBraceAt(tokens: CodeToken[], openIdx: number, limit: number, open = '{', close = '}'): number {
  let depth = 0
  for (let i = openIdx; i < limit; i++) {
    const t = tokens[i].text
    if (t === open) depth++
    else if (t === close) {
      depth--
      if (depth === 0) return i
    }
  }
  return limit - 1
}

/** 从 from 开始吃掉「一个值表达式」，返回结束位置（不含） */
function consumeValue(tokens: CodeToken[], from: number): number {
  const n = tokens.length
  if (from >= n) return n
  const first = tokens[from]
  if (first.text === '{') return matchBraceAt(tokens, from, n) + 1
  if (first.text === '[') return matchBraceAt(tokens, from, n, '[', ']') + 1
  if (first.text === '(') return matchBraceAt(tokens, from, n, '(', ')') + 1

  let depth = 0
  let i = from
  while (i < n) {
    const t = tokens[i]
    if (t.text === '{' || t.text === '[' || t.text === '(') depth++
    else if (t.text === '}' || t.text === ']' || t.text === ')') {
      if (depth === 0) return i
      depth--
    } else if (depth === 0) {
      if (t.text === ';' || t.text === ',') return i
      // TS 值断言（as const / satisfies IConfig）不属于字面量本身
      if (i > from && t.kind === 'ident' && (STOP_KEYWORDS.has(t.text) || t.text === 'as' || t.text === 'satisfies')) return i
    }
    i++
  }
  return n
}

/** 从 `:` 开始吃掉 TS 类型注解，返回 `=` 的 token 索引与注解文本；找不到 `=` 返回 null */
function consumeTypeAnnotation(
  tokens: CodeToken[],
  colonIdx: number,
  src: string
): { eqIdx: number; text: string } | null {
  let angle = 0
  let brace = 0
  let bracket = 0
  let paren = 0
  for (let i = colonIdx + 1; i < tokens.length; i++) {
    const text = tokens[i].text
    if (text === '<') angle++
    else if (text === '>') angle = Math.max(0, angle - 1)
    else if (text === '{') brace++
    else if (text === '}') brace--
    else if (text === '[') bracket++
    else if (text === ']') bracket--
    else if (text === '(') paren++
    else if (text === ')') paren--
    else if (angle === 0 && brace === 0 && bracket === 0 && paren === 0) {
      if (text === '=') {
        const first = tokens[colonIdx + 1]
        const last = tokens[i - 1]
        return { eqIdx: i, text: first && last ? src.slice(first.start, last.end).trim() : '' }
      }
      if (text === ';' || text === ',') return null
    }
  }
  return null
}

/** 解析 interface / type 字面量体中的「成员名 → 类型文本」 */
function collectTypeMembers(
  tokens: CodeToken[],
  openIdx: number,
  closeIdx: number,
  src: string
): Map<string, string> {
  const members = new Map<string, string>()
  let depth = 0
  for (let i = openIdx; i <= closeIdx; i++) {
    const t = tokens[i]
    if (t.text === '{' || t.text === '[' || t.text === '(' || t.text === '<') {
      depth++
      continue
    }
    if (t.text === '}' || t.text === ']' || t.text === ')' || t.text === '>') {
      depth--
      continue
    }
    if (depth !== 1) continue
    if ((t.kind === 'ident' || t.kind === 'string') && tokens[i + 1]?.text === ':') {
      const name = stripQuotes(t.text)
      let j = i + 2
      let nested = 0
      while (j <= closeIdx) {
        const cur = tokens[j].text
        if (cur === '{' || cur === '[' || cur === '(' || cur === '<') nested++
        else if (cur === '}' || cur === ']' || cur === ')' || cur === '>') nested = Math.max(0, nested - 1)
        else if (nested === 0 && (cur === ';' || cur === ',')) break
        j++
      }
      const first = tokens[i + 2]
      const last = tokens[j - 1]
      if (first && last && j > i + 2) members.set(name, src.slice(first.start, last.end).trim())
      i = j - 1
    }
  }
  return members
}

function stripQuotes(text: string): string {
  if (text.length >= 2 && (text[0] === '"' || text[0] === "'" || text[0] === '`') && text[text.length - 1] === text[0]) {
    return text.slice(1, -1)
  }
  return text
}

/** 解析对象字面量（tokens[openIdx] 必须是 '{'） */
function parseObjectLiteral(tokens: CodeToken[], openIdx: number, closeIdx: number): Map<string, JsMember> {
  const members = new Map<string, JsMember>()
  let depth = 0
  for (let i = openIdx; i <= closeIdx; i++) {
    const t = tokens[i]
    if (t.text === '{' || t.text === '[' || t.text === '(') {
      depth++
      continue
    }
    if (t.text === '}' || t.text === ']' || t.text === ')') {
      depth--
      continue
    }
    if (depth !== 1) continue
    const isKey = t.kind === 'ident' || t.kind === 'string'
    if (!isKey) continue
    if (tokens[i + 1]?.text !== ':') continue
    const valueStart = i + 2
    if (valueStart > closeIdx) continue
    const valueEnd = Math.min(consumeValue(tokens, valueStart), closeIdx)
    const valueTokens = tokens.slice(valueStart, valueEnd)
    if (valueTokens.length === 0) continue
    const name = stripQuotes(t.text)
    if (valueTokens[0].text === '{') {
      const nestedClose = matchBraceAt(tokens, valueStart, closeIdx + 1) 
      members.set(name, {
        name,
        literal: null,
        nested: parseObjectLiteral(tokens, valueStart, Math.min(nestedClose, closeIdx))
      })
    } else {
      members.set(name, { name, literal: classifyLiteral(valueTokens), nested: null })
    }
    i = valueEnd - 1
  }
  return members
}

export function parseJsModule(src: string): JsModule {
  const tokens = tokenizeJs(src)
  const bindings = new Map<string, JsBinding>()
  const classes: JsClassInfo[] = []
  const typeMembers = new Map<string, Map<string, string>>()
  const n = tokens.length
  let i = 0

  while (i < n) {
    let exported = false
    let isDefault = false
    let start = i

    if (tokens[start]?.kind === 'ident' && tokens[start].text === 'export') {
      exported = true
      start++
      if (tokens[start]?.kind === 'ident' && tokens[start].text === 'default') {
        isDefault = true
        start++
      }
    }

    const head = tokens[start]
    if (!head) break

    // TS type / interface 声明：跳过整句，只记录成员类型供 linkfield 显示声明类型
    if (head.kind === 'ident' && (head.text === 'type' || head.text === 'interface')) {
      const nameToken = tokens[start + 1]
      if (nameToken?.kind === 'ident') {
        if (head.text === 'interface') {
          let brace = start + 2
          while (brace < n && tokens[brace].text !== '{' && tokens[brace].text !== ';') brace++
          if (tokens[brace]?.text === '{') {
            const close = matchBraceAt(tokens, brace, n)
            typeMembers.set(nameToken.text, collectTypeMembers(tokens, brace, close, src))
            i = close + 1
          } else {
            i = brace + 1
          }
          continue
        }
        let eq = start + 2
        let angle = 0
        while (eq < n) {
          const text = tokens[eq].text
          if (text === '<') angle++
          else if (text === '>') angle = Math.max(0, angle - 1)
          else if (angle === 0 && (text === '=' || text === ';')) break
          eq++
        }
        if (tokens[eq]?.text === '=') {
          const valueStart = eq + 1
          if (tokens[valueStart]?.text === '{') {
            const close = matchBraceAt(tokens, valueStart, n)
            typeMembers.set(nameToken.text, collectTypeMembers(tokens, valueStart, close, src))
            i = close + 1
          } else {
            i = consumeValue(tokens, valueStart)
          }
          continue
        }
        i = eq + 1
        continue
      }
      // export type { A, B } 等纯类型导出
      let j = start + 1
      while (j < n && tokens[j].text !== ';') {
        if (tokens[j].text === '{') {
          j = matchBraceAt(tokens, j, n)
          break
        }
        j++
      }
      i = j + 1
      continue
    }

    // export default { ... }
    if (isDefault && head.text === '{') {
      const close = matchBraceAt(tokens, start, n)
      bindings.set('default', {
        name: 'default',
        kind: 'object',
        isDefault: true,
        literal: null,
        members: parseObjectLiteral(tokens, start, close)
      })
      i = close + 1
      continue
    }

    if (head.kind === 'ident' && DECL_KEYWORDS.has(head.text)) {
      const nameToken = tokens[start + 1]
      if (nameToken && nameToken.kind === 'ident') {
        let cursor = start + 2
        let declaredType: string | undefined
        if (tokens[cursor]?.text === ':') {
          const annotation = consumeTypeAnnotation(tokens, cursor, src)
          if (annotation) {
            declaredType = annotation.text || undefined
            cursor = annotation.eqIdx
          }
        }
        if (tokens[cursor]?.text === '=') {
          const valueStart = cursor + 1
          const valueEnd = consumeValue(tokens, valueStart)
          const valueTokens = tokens.slice(valueStart, valueEnd)
          const binding: JsBinding = {
            name: nameToken.text,
            kind: head.text as JsBinding['kind'],
            isDefault,
            literal: null,
            members: null,
            declaredType
          }
          if (valueTokens[0]?.text === '{') {
            const close = matchBraceAt(tokens, valueStart, n)
            binding.members = parseObjectLiteral(tokens, valueStart, close)
          } else {
            binding.literal = classifyLiteral(valueTokens)
          }
          bindings.set(nameToken.text, binding)
          if (isDefault) bindings.set('default', { ...binding, name: 'default', isDefault: true })
          i = valueEnd
          continue
        }
        i = cursor
        continue
      }
    }

    if (head.kind === 'ident' && head.text === 'class') {
      const nameIdx = start + 1
      const named = tokens[nameIdx]?.kind === 'ident'
      // export default class { ... } 没有名字，也允许关联到 default
      if (named || (isDefault && tokens[nameIdx]?.text === '{')) {
        const name = named ? tokens[nameIdx].text : 'default'
        // 找到类体
        let brace = named ? nameIdx + 1 : nameIdx
        while (brace < n && tokens[brace].text !== '{') brace++
        const close = brace < n ? matchBraceAt(tokens, brace, n) : n - 1
        const binding: JsBinding = {
          name: isDefault ? 'default' : name,
          kind: 'class',
          isDefault,
          literal: null,
          members: null
        }
        bindings.set(binding.name, binding)
        if (isDefault) bindings.set(name, binding)

        const declStart = tokens[i].start
        const declEnd = close < n ? tokens[close].end : src.length
        classes.push({ name: binding.name, isDefault, start: declStart, end: declEnd })
        if (isDefault && named) {
          classes.push({ name, isDefault: true, start: declStart, end: declEnd })
        }
        i = close + 1
        continue
      }
    }

    i = start + 1
    void exported
  }

  return { source: src, bindings, classes, typeMembers }
}

/** 按导出名定位类：`export default` 统一写 `default`（需求 4.6.1 / 5.6） */
export function locateJsClass(module: JsModule, name: string): JsClassInfo | null {
  return module.classes.find((item) => item.name === name) ?? null
}

export interface JsFieldLocation {
  literal: LiteralInfo
  owner: string
  /** TS 声明类型（顶层注解或 interface 成员注解），无注解时留空由调用方按输入推导 */
  declaredType?: string
}

/** 按 `Config.MaxHp` / `MAX_HP` 定位字段初始值 */
export function locateJsField(module: JsModule, name: string): JsFieldLocation | null {
  const parts = name.split('.').filter(Boolean)
  if (parts.length === 0) return null

  const binding = module.bindings.get(parts[0])
  if (!binding) return null
  const interfaceMembers = binding.declaredType
    ? module.typeMembers.get(binding.declaredType)
    : undefined

  if (parts.length === 1) {
    if (!binding.literal) return null
    return { literal: binding.literal, owner: binding.name, declaredType: binding.declaredType }
  }

  let current: Map<string, JsMember> | null = binding.members
  if (!current) return null

  for (let idx = 1; idx < parts.length; idx++) {
    const member: JsMember | undefined = current.get(parts[idx])
    if (!member) return null
    if (idx === parts.length - 1) {
      if (!member.literal) return null
      return {
        literal: member.literal,
        owner: parts.slice(0, idx + 1).join('.'),
        declaredType: parts.length === 2 ? interfaceMembers?.get(parts[1]) : undefined
      }
    }
    const next: Map<string, JsMember> | null = member.nested
    if (!next) return null
    current = next
  }
  return null
}

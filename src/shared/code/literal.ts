/**
 * 字面量（字段初始值）的识别、校验与文本化（需求 4.6.3 / 6.7.7）
 *
 * 只处理「简单字面量」：整数 / 浮点、布尔、字符串、枚举成员 / 常量引用。
 * 表达式、方法调用、多行对象一律识别为 expression → 只读，不允许在文档内改写。
 */
import type { CodeToken, LiteralKind } from '../types'

export interface LiteralInfo {
  kind: LiteralKind
  start: number
  end: number
  /** 源码中的原始文本（字符串含引号） */
  raw: string
  quote?: string
}

const BOOL_KEYWORDS = new Set(['true', 'false'])

const NUMBER_LITERAL_RE = /^[+-]?(?:\d[\d_]*\.?[\d_]*|\.\d[\d_]*)(?:[eE][+-]?\d+)?[fFdDmMuUlL]*$/

/**
 * 把「= 右侧」的 token 列表分类成字面量。
 * tokens 必须已经切好且只覆盖初始值本身。
 */
export function classifyLiteral(tokens: CodeToken[]): LiteralInfo | null {
  if (tokens.length === 0) return null
  const first = tokens[0]
  const last = tokens[tokens.length - 1]
  const raw = tokens.map((t) => t.text).join(' ')

  // 负数 / 正号数字
  if (tokens.length === 2 && (first.text === '-' || first.text === '+') && tokens[1].kind === 'number') {
    return { kind: 'number', start: first.start, end: last.end, raw: `${first.text}${tokens[1].text}` }
  }

  if (tokens.length === 1) {
    const t = first
    if (t.kind === 'number') return { kind: 'number', start: t.start, end: t.end, raw: t.text }
    if (t.kind === 'string') {
      const quote = t.text[0]
      // 模板字符串内含插值 / 多行，不能安全按字面量改写
      if (quote === '`') {
        return { kind: 'expression', start: t.start, end: t.end, raw: t.text }
      }
      return {
        kind: 'string',
        start: t.start,
        end: t.end,
        raw: t.text,
        quote: quote === '"' || quote === "'" ? quote : '"'
      }
    }
    if (t.kind === 'char') {
      return { kind: 'string', start: t.start, end: t.end, raw: t.text, quote: "'" }
    }
    if (t.kind === 'ident' && BOOL_KEYWORDS.has(t.text)) {
      return { kind: 'bool', start: t.start, end: t.end, raw: t.text }
    }
    if (t.kind === 'ident') {
      // 单个标识符：常量引用（如 DamageType），可写回
      return { kind: 'ref', start: t.start, end: t.end, raw: t.text }
    }
    return { kind: 'expression', start: t.start, end: t.end, raw }
  }

  // 形如 A.B.C（枚举成员 / 常量引用）
  const isRefChain = tokens.every((t, i) => (i % 2 === 0 ? t.kind === 'ident' : t.text === '.'))
  if (isRefChain && tokens.length >= 3) {
    return {
      kind: 'ref',
      start: first.start,
      end: last.end,
      raw: tokens.map((t) => t.text).join('')
    }
  }

  return { kind: 'expression', start: first.start, end: last.end, raw }
}

export interface LiteralValidation {
  ok: boolean
  /** 规范化后的文本（用于写回，字符串不含引号） */
  value?: string
  message?: string
}

const REF_RE = /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/

/** 按字面量类型校验用户输入 */
export function validateLiteralValue(kind: LiteralKind, input: string): LiteralValidation {
  const value = input.trim()
  switch (kind) {
    case 'number': {
      if (!NUMBER_LITERAL_RE.test(value)) {
        return { ok: false, message: `不是合法的数字字面量：${input}` }
      }
      return { ok: true, value }
    }
    case 'bool': {
      if (value !== 'true' && value !== 'false') {
        return { ok: false, message: `布尔值只能是 true / false：${input}` }
      }
      return { ok: true, value }
    }
    case 'string': {
      return { ok: true, value: input }
    }
    case 'ref': {
      if (!REF_RE.test(value)) {
        return { ok: false, message: `不是合法的符号引用：${input}` }
      }
      return { ok: true, value }
    }
    default:
      return { ok: false, message: '初始值是表达式 / 方法调用 / 多行对象，请在 IDE 中修改' }
  }
}

function escapeString(value: string, quote: string): string {
  let out = ''
  for (const ch of value) {
    if (ch === '\\') out += '\\\\'
    else if (ch === quote) out += `\\${quote}`
    else if (ch === '\n') out += '\\n'
    else if (ch === '\r') out += '\\r'
    else if (ch === '\t') out += '\\t'
    else out += ch
  }
  return `${quote}${out}${quote}`
}

/** 把校验通过的值转成要写进源码的字面量文本 */
export function formatLiteral(kind: LiteralKind, value: string, quote = '"'): string {
  if (kind === 'string') return escapeString(value, quote)
  return value
}

/** 去掉字符串字面量的引号并还原转义（阅读模式显示的当前值） */
export function unquoteLiteral(raw: string): string {
  if (raw.length < 2) return raw
  const first = raw[0]
  if (first !== '"' && first !== "'" && first !== '`') return raw
  const body = raw[raw.length - 1] === first ? raw.slice(1, -1) : raw.slice(1)
  let out = ''
  for (let i = 0; i < body.length; i++) {
    const ch = body[i]
    if (ch === '\\') {
      const next = body[i + 1]
      if (next === undefined) break
      i++
      if (next === 'n') out += '\n'
      else if (next === 'r') out += '\r'
      else if (next === 't') out += '\t'
      else if (next === '0') out += '\0'
      else out += next
      continue
    }
    out += ch
  }
  return out
}

/* ------------------------------------------------------------------ *
 * 编辑模式输入的类型推导（需求 5.9.1）
 *
 * - JS：语言本身可以是任意类型，直接把输入框内容当作最终字面量，
 *   由这里判断它是 number / string / bool / ref，并做基本语法校验；
 * - C#：字段 / 属性有声明类型，按声明类型校验（int 只能整数、string 写字符串等），
 *   避免把 int 字段写成字符串导致编译不过。
 * ------------------------------------------------------------------ */

export interface InputLiteralValidation extends LiteralValidation {
  /** 输入被判定成的字面量形态（写回时用它） */
  kind?: LiteralKind
  /** 字符串实际使用的引号（写回时保留用户选择的引号） */
  quote?: string
}

/** JS 数字字面量（不含 C# 的 f/d/m 后缀） */
const JS_NUMBER_RE =
  /^[+-]?(?:0[xX][0-9a-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d+)?|\.\d[\d_]*)$/

/** 把输入拆成「不带引号的值 + 引号」；引号不配对 / 后面有残留则报错 */
function stripQuotes(input: string): { value?: string; quote?: string; error?: string } {
  const text = input.trim()
  const first = text[0]
  if (first !== '"' && first !== "'") return { value: text }
  let i = 1
  let close = -1
  while (i < text.length) {
    if (text[i] === '\\') {
      i += 2
      continue
    }
    if (text[i] === first) {
      close = i
      break
    }
    i++
  }
  if (close === -1) return { error: `字符串缺少结束引号：${input}` }
  if (text.slice(close + 1).trim() !== '') return { error: `字符串字面量后面还有内容：${input}` }
  return { value: unquoteLiteral(text), quote: first }
}

/**
 * JS：把输入框内容当成最终字面量，推导类型 + 校验语法。
 * `23` / `23.3` → number；`"sdfs"` / `'SDF'` → string；`true` → bool；`A.B` → ref。
 */
export function classifyInputLiteral(input: string): InputLiteralValidation {
  const text = input.trim()
  if (text === '') return { ok: false, message: '请输入值' }
  if (text[0] === '`') {
    return { ok: false, message: '模板字符串（反引号）不支持在文档内编辑，请在 IDE 中修改' }
  }
  if (text[0] === '"' || text[0] === "'") {
    const quoted = stripQuotes(text)
    if (quoted.error) return { ok: false, message: quoted.error }
    return { ok: true, kind: 'string', value: quoted.value, quote: quoted.quote }
  }
  if (JS_NUMBER_RE.test(text)) return { ok: true, kind: 'number', value: text }
  if (BOOL_KEYWORDS.has(text)) return { ok: true, kind: 'bool', value: text }
  if (REF_RE.test(text)) return { ok: true, kind: 'ref', value: text }
  return {
    ok: false,
    message: `不是合法的 JS 字面量：${input}（可填数字 / 带引号的字符串 / true|false / 符号引用）`
  }
}

const CS_INTEGRAL_TYPES = new Set([
  'byte',
  'sbyte',
  'short',
  'ushort',
  'int',
  'uint',
  'long',
  'ulong',
  'nint',
  'nuint'
])
const CS_FLOAT_TYPES = new Set(['float', 'double', 'decimal'])
const CS_NUMBER_RE = /^[+-]?(?:\d[\d_]*\.?[\d_]*|\.\d[\d_]*)(?:[eE][+-]?\d+)?[fFdDmM]?$/

/** 去掉可空标记 / global:: 前缀，便于按基础类型判断 */
function baseCsType(typeText: string): string {
  let type = typeText.trim()
  if (type.startsWith('global::')) type = type.slice('global::'.length)
  while (type.endsWith('?')) type = type.slice(0, -1).trim()
  return type
}

/**
 * C#：按字段 / 属性的**声明类型**校验输入。
 * 返回的 kind/quote 是写回时真正使用的形态（例如 string 字段写回时补引号）。
 */
export function validateForCsType(typeText: string, input: string): InputLiteralValidation {
  const type = baseCsType(typeText)
  if (type === '') return classifyInputLiteral(input)
  const lower = type.toLowerCase()

  if (type.includes('<') || type.endsWith(']')) {
    return { ok: false, message: `${type} 是集合 / 数组类型，初始值不支持在文档内改（需求 4.6.3）` }
  }

  if (CS_INTEGRAL_TYPES.has(lower)) {
    const value = input.trim()
    if (!/^[+-]?\d[\d_]*$/.test(value)) return { ok: false, message: `${type} 只能填整数：${input}` }
    return { ok: true, kind: 'number', value }
  }

  if (CS_FLOAT_TYPES.has(lower)) {
    const value = input.trim()
    if (!CS_NUMBER_RE.test(value)) return { ok: false, message: `${type} 只能填数字：${input}` }
    return { ok: true, kind: 'number', value }
  }

  if (lower === 'bool') {
    const value = input.trim().toLowerCase()
    if (value !== 'true' && value !== 'false') {
      return { ok: false, message: `bool 只能填 true / false：${input}` }
    }
    return { ok: true, kind: 'bool', value }
  }

  if (lower === 'string') {
    const quoted = stripQuotes(input)
    if (quoted.error) return { ok: false, message: quoted.error }
    return { ok: true, kind: 'string', value: quoted.value, quote: '"' }
  }

  if (lower === 'char') {
    const quoted = stripQuotes(input)
    if (quoted.error) return { ok: false, message: quoted.error }
    if ([...(quoted.value ?? '')].length !== 1) {
      return { ok: false, message: `char 只能填一个字符：${input}` }
    }
    return { ok: true, kind: 'string', value: quoted.value, quote: "'" }
  }

  // object / dynamic 可以放任意字面量，按 JS 规则推导
  if (lower === 'object' || lower === 'dynamic') return classifyInputLiteral(input)

  // 枚举 / 自定义类型 / 常量：按符号引用写回
  const value = input.trim()
  if (!REF_RE.test(value)) {
    return { ok: false, message: `${type} 只能填符号引用（如 ${type}.Xxx）：${input}` }
  }
  return { ok: true, kind: 'ref', value }
}


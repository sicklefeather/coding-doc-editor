/**
 * `<datadef>` 内的字段声明 DSL（需求 6.2 / 6.4）
 *
 * 每条一行：`类型 字段名(选项); // 注释`。本模块只做解析与校验，不改 DOM、不碰 fs。
 * 类型按 lang 裁剪：JS 只有 number / bool / string / 资源类型；C# 额外有整数 / 小数 / enum:X。
 * 数组与嵌套结构可以声明，但数据表不填这些列（6.4.3）。
 */
import type { CodeLang, DocDiagnostic } from '../types'
import { normalizeLang } from './links'

export interface DslOption {
  name: string
  value: string
}

export interface DslField {
  /** 声明里的完整类型（如 enum:ElementType / string[] / ItemStats） */
  type: string
  /** 去掉 [] 与 enum: 前缀的基础类型 */
  baseType: string
  name: string
  /** 由 label="中文名" 选项提供的界面显示名，缺省时用 name */
  label?: string
  array: boolean
  nested: boolean
  options: Record<string, string>
  comment: string
  /** 1 起的行号（用于错误定位 / Monaco 跳行） */
  line: number
  start: number
  end: number
}

export interface DslDiagnostic extends DocDiagnostic {
  line: number
}

export interface DslParse {
  fields: DslField[]
  diagnostics: DslDiagnostic[]
  lang: CodeLang
  name: string
}

export const COMMON_TYPES = ['bool', 'string', 'url', 'image', 'video', 'file', 'audio']
export const JS_TYPES = ['number']
export const CS_TYPES = ['int', 'long', 'float', 'double', 'decimal']
export const ENUM_PREFIX = 'enum:'

export const OPTION_NAMES = [
  'control',
  'options',
  'source',
  'sourcepath',
  'allowCustom',
  'base',
  'keepExt',
  'label',
  'shownode',
  'showinspector'
]

export const CONTROL_NAMES = ['text', 'number', 'checkbox', 'select', 'combo', 'textarea', 'image', 'list']

/**
 * `<datadef>` 的 Monaco 轻量分词规则（需求 6.4 / 10.6）。纯数据，便于单测直接校验。
 * 注意：正则里的单词边界必须写成 `\b` 两个字符；历史上被脚本转义成退格符后类型一直不高亮。
 * token 名沿用 Monaco 内置 `vs` 主题的配色：type 青色 / keyword 蓝色 / number 绿色 / comment 绿色。
 */
export const DSL_TOKENIZER = {
  tokenizer: {
    root: [
      [/\/\/.*$/, 'comment'],
      [/"[^"]*"|'[^']*'/, 'string'],
      [
        /\b(?:control|options|source|sourcepath|allowCustom|base|keepExt|label|shownode|showinspector)\b(?=\s*=)/,
        'attribute.name'
      ],
      [/\b(?:true|false)\b/, 'keyword'],
      [/\b\d+(?:\.\d+)?\b/, 'number'],
      // 已知基础类型：C# / JS 通用，enum: 前缀里的 enum 也按类型着色
      [/\b(?:bool|string|number|int|long|float|double|decimal|url|image|video|file|audio|enum)\b/, 'type'],
      // 自定义 / 嵌套结构：首字母大写（ItemStats / MyProject.Item），也覆盖 List<int> ids; 这种泛型
      [/\b[A-Z][\w.]*(?=(?:\s*<[^>]*>)?\s+[A-Za-z_]\w*\s*(?:[;(]|=|\[))/, 'type'],
      [/[A-Za-z_]\w*/, 'identifier']
    ]
  }
}

/** datadef / datatable / flow 等标签的 lang 归一：js/ts 共用 JS 类型集，缺省按 c# */
export function dslLang(value: string | undefined): CodeLang {
  return normalizeLang(value) ?? 'c#'
}

export function typesForLang(lang: CodeLang): string[] {
  return [...COMMON_TYPES, ...(lang === 'c#' ? [...CS_TYPES, `${ENUM_PREFIX}<枚举名>`] : JS_TYPES)]
}

/** 该类型是否可在表格里填写（数组 / 嵌套结构本期只读声明，见 6.4.3） */
export function isFillable(field: DslField): boolean {
  return !field.array && !field.nested
}

/** 界面显示名：有 label 时显示「中文名(字段名)」，否则显示字段名；仅影响显示，不参与表头 / 导出 / 引用（DECISIONS #84/#149/#150） */
export function fieldLabel(field: DslField | undefined): string {
  if (!field) return ''
  return field.label ? `${field.label}(${field.name})` : field.name
}

function diagnostic(
  severity: 'error' | 'warning',
  message: string,
  line: number,
  start: number,
  end: number
): DslDiagnostic {
  return { severity, message, line, start, end }
}

/** 去掉引号外的 // 注释；返回代码部分与注释 */
function splitComment(line: string): { code: string; comment: string } {
  let quote: string | null = null
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (quote) {
      if (ch === '\\') i++
      else if (ch === quote) quote = null
      continue
    }
    if (ch === '"' || ch === "'") quote = ch
    else if (ch === '/' && line[i + 1] === '/') {
      return { code: line.slice(0, i), comment: line.slice(i + 2).trim() }
    }
  }
  return { code: line, comment: '' }
}

/** 按逗号切分选项，忽略引号 / 括号内的逗号 */
function splitOptions(text: string): string[] {
  const out: string[] = []
  let current = ''
  let quote: string | null = null
  let depth = 0
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (quote) {
      current += ch
      if (ch === '\\') current += text[++i] ?? ''
      else if (ch === quote) quote = null
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      current += ch
    } else if (ch === '(') {
      depth++
      current += ch
    } else if (ch === ')') {
      depth--
      current += ch
    } else if (ch === ',' && depth === 0) {
      out.push(current.trim())
      current = ''
    } else current += ch
  }
  if (current.trim()) out.push(current.trim())
  return out
}

function parseOption(raw: string, line: number, offset: number, diagnostics: DslDiagnostic[]): DslOption | null {
  const match = /^([A-Za-z_][\w]*)\s*=\s*(.+)$/.exec(raw)
  if (!match) {
    diagnostics.push(diagnostic('error', `非法选项：${raw}`, line, offset, offset + raw.length))
    return null
  }
  const name = match[1]
  let value = match[2].trim()
  if (!OPTION_NAMES.includes(name)) {
    diagnostics.push(diagnostic('warning', `未知选项 ${name}`, line, offset, offset + name.length))
  }
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
    value = value.slice(1, -1)
  } else if (value.startsWith('"') || value.startsWith("'")) {
    diagnostics.push(diagnostic('error', `选项 ${name} 的值缺少结束引号`, line, offset, offset + raw.length))
  }
  if (name === 'allowCustom' || name === 'keepExt' || name === 'shownode' || name === 'showinspector') {
    if (value !== 'true' && value !== 'false') {
      diagnostics.push(diagnostic('error', `${name} 只能是 true / false`, line, offset, offset + raw.length))
    }
  }
  return { name, value }
}

/** 类型是否被目标 lang 支持；嵌套结构（首字母大写 / 含点）允许声明 */
export function typeSupported(type: string, lang: CodeLang): boolean {
  const base = type.replace(/\[\]$/, '')
  if (COMMON_TYPES.includes(base)) return true
  // 自定义 / 嵌套结构：类型名以大写字母开头（如 ItemStats / MyProject.Item）
  if (/^[A-Z]/.test(base)) return true
  if (lang !== 'c#') return JS_TYPES.includes(base)
  if (CS_TYPES.includes(base)) return true
  if (base.startsWith(ENUM_PREFIX)) return Boolean(base.slice(ENUM_PREFIX.length))
  return false
}

export function parseDsl(raw: string, lang: CodeLang, name: string): DslParse {
  const fields: DslField[] = []
  const diagnostics: DslDiagnostic[] = []
  raw.split(/\r?\n/).forEach((lineText, index) => {
    const line = index + 1
    const baseOffset = raw.split(/\r?\n/).slice(0, index).reduce((sum, item) => sum + item.length + 1, 0)
    const { code, comment } = splitComment(lineText)
    const trimmed = code.trim()
    if (!trimmed) return
    if (!trimmed.endsWith(';')) {
      diagnostics.push(diagnostic('error', '字段声明缺了结尾的 ;', line, baseOffset, baseOffset + lineText.length))
      return
    }
    const statement = trimmed.slice(0, -1)
    const head = /^([A-Za-z_][\w.]*(?::[A-Za-z_][\w.]*)?)(\[\])?\s+([A-Za-z_]\w*)\s*(\((.*)\))?$/.exec(statement)
    if (!head) {
      diagnostics.push(diagnostic('error', `无法解析字段声明：${trimmed}`, line, baseOffset, baseOffset + lineText.length))
      return
    }
    const fullType = `${head[1]}${head[2] ?? ''}`
    const baseType = head[1]
    const fieldName = head[3]
    const options: Record<string, string> = {}
    if (head[5] !== undefined) {
      for (const item of splitOptions(head[5])) {
        const at = baseOffset + lineText.indexOf(item)
        const parsed = parseOption(item, line, Math.max(baseOffset, at), diagnostics)
        if (parsed) options[parsed.name] = parsed.value
      }
    }
    if (!typeSupported(fullType, lang)) {
      const suggestion = suggestedType(fullType, lang)
      diagnostics.push(
        diagnostic(
          'error',
          `类型 ${fullType} 不属于 lang="${lang}"${suggestion ? `，可改为 ${suggestion}` : ''}`,
          line,
          baseOffset,
          baseOffset + lineText.indexOf(head[1]) + head[1].length
        )
      )
    }
    if (fields.some((field) => field.name === fieldName)) {
      diagnostics.push(diagnostic('error', `字段名重复：${fieldName}`, line, baseOffset, baseOffset + lineText.length))
    }
    const control = options['control']
    if (control && !CONTROL_NAMES.includes(control)) {
      diagnostics.push(diagnostic('error', `未知控件：${control}`, line, baseOffset, baseOffset + lineText.length))
    }
    fields.push({
      type: fullType,
      baseType,
      name: fieldName,
      label: options['label']?.trim() || undefined,
      array: Boolean(head[2]),
      nested: /^[A-Z]/.test(baseType) && !COMMON_TYPES.includes(baseType) && !CS_TYPES.includes(baseType),
      options,
      comment,
      line,
      start: baseOffset,
      end: baseOffset + lineText.length
    })
  })
  return { fields, diagnostics, lang, name }
}

/** 切 lang 时给出类型转换建议（需求 6.2 联动规则） */
export function suggestedType(type: string, target: CodeLang): string | null {
  const base = type.replace(/\[\]$/, '')
  const suffix = type.endsWith('[]') ? '[]' : ''
  if (target !== 'c#') {
    if (CS_TYPES.includes(base)) return `number${suffix}`
    if (base.startsWith(ENUM_PREFIX)) return `string${suffix}`
  } else {
    if (base === 'number') return `int${suffix}`
  }
  return null
}

export function langSwitchIssues(
  fields: DslField[],
  target: CodeLang
): Array<{ field: string; from: string; to: string; line: number }> {
  const out: Array<{ field: string; from: string; to: string; line: number }> = []
  for (const field of fields) {
    if (typeSupported(field.type, target)) continue
    const to = suggestedType(field.type, target)
    if (to) out.push({ field: field.name, from: field.type, to, line: field.line })
  }
  return out
}

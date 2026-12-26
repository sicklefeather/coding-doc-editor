/**
 * 数据表 → 导出数据的转换（需求 6.7.1 / 6.7.2 / 6.7.3 / 6.7.7）
 * 复用 dsl.ts / table.ts，不再写第二套解析器。
 */
import type { ParsedDoc } from '../types'
import { getAttr } from '../doc/parser'
import { isFillable, parseDsl, type DslField } from '../doc/dsl'
import { findDataDefElement, parseTable } from '../doc/table'
import { flowExportData } from '../doc/flow'
import { RawNumber } from './raw'

export interface ExportIssue {
  level: 'error' | 'warning'
  message: string
}

export interface ExportTable {
  name: string
  path?: string
  className: string
  fields: DslField[]
  rows: Array<Record<string, unknown>>
  issues: ExportIssue[]
}

export interface ExportScript {
  name: string
  path: string
  input: string[]
  lang: string
  code: string
  start: number
  issues: ExportIssue[]
}

export interface ExportFlow {
  name: string
  path?: string
  nodes: Array<Record<string, unknown>>
  edges: Array<Record<string, unknown>>
  issues: ExportIssue[]
}

export interface ExportPlan {
  tables: ExportTable[]
  scripts: ExportScript[]
  flows: ExportFlow[]
  issues: ExportIssue[]
}

const RESOURCE_TYPES = new Set(['image', 'video', 'audio', 'file'])

/** 不经过 Number() 的十进制定点格式化（需求 6.7.7：小数按字段精度格式化） */
export function preciseFixed(text: string, fractionDigits: number): string {
  const negative = text.startsWith('-')
  const unsigned = text.replace(/^[+-]/, '')
  const [whole = '0', fraction = ''] = unsigned.split('.')
  const padded = (fraction + '0'.repeat(fractionDigits)).slice(0, fractionDigits)
  const roundUp = fraction.length > fractionDigits && Number(fraction[fractionDigits]) >= 5
  let digits = BigInt(whole || '0') * (10n ** BigInt(fractionDigits))
  digits += BigInt(padded || '0')
  if (roundUp) digits += 1n
  const size = fractionDigits > 0 ? fractionDigits + 1 : 1
  let out = digits.toString().padStart(size, '0')
  if (fractionDigits > 0) out = `${out.slice(0, -fractionDigits)}.${out.slice(-fractionDigits)}`
  return (negative ? '-' : '') + out
}

function withoutExt(value: string): string {
  const slash = Math.max(value.lastIndexOf('/'), value.lastIndexOf('\\'))
  const name = value.slice(slash + 1)
  const dot = name.lastIndexOf('.')
  return dot <= 0 ? value : value.slice(0, slash + 1) + name.slice(0, dot)
}

/** 资源字段导出值：相对 base、按 keepExt 去后缀；base 相对项目根，统一 "/" 分隔 */
export function resourceExportValue(
  value: string,
  field: DslField
): { value: string; issues: ExportIssue[] } {
  const issues: ExportIssue[] = []
  let text = value.trim().replace(/\\/g, '/')
  if (!text) return { value: '', issues }
  const base = (field.options['base'] ?? '').trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
  if (base) {
    const prefix = `${base}/`
    if (text.toLowerCase().startsWith(prefix.toLowerCase())) {
      text = text.slice(prefix.length)
    } else if (!text.includes('/')) {
      // 文件选择只记住文件名时，按 base 当作其下文件处理
    } else {
      issues.push({
        level: 'error',
        message: `资源 ${value} 不在基准路径 ${base} 下，导出值会包含 ..`,
      })
    }
  }
  if (/^\.\.?(?:\/|$)/.test(text)) {
    issues.push({ level: 'error', message: `资源 ${value} 相对基准路径越界` })
  }
  const keepExt = (field.options['keepExt'] ?? 'true') !== 'false'
  const finalValue = keepExt ? text : withoutExt(text)
  return { value: finalValue, issues }
}

/** 按字段声明把表格文本变成运行时值；原始十进制文本不经过 Number() */
export function cellValue(
  raw: string,
  field: DslField,
  issues: ExportIssue[],
  isNull = false
): unknown {
  if (isNull) return null
  const text = raw.trim()
  if (text === '') return ''
  const base = field.baseType
  if (RESOURCE_TYPES.has(base)) return resourceExportValue(text, field).value
  if (base === 'url') return text
  if (base === 'bool') {
    if (text === 'true' || text === 'false') return text === 'true'
    issues.push({ level: 'error', message: `${field.name} 的布尔值只能是 true / false：${text}` })
    return text
  }
  const numeric = ['int', 'long', 'float', 'double', 'decimal', 'number'].includes(base)
  if (!numeric) return text
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(text)) {
    issues.push({ level: 'error', message: `${field.name} 不是合法数字：${text}` })
    return text
  }
  const precision = field.options['precision']
  if (precision && /^\d+$/.test(precision) && text.includes('.')) {
    return new RawNumber(preciseFixed(text, Number(precision)))
  }
  // 所有数字都保留原始十进制文本；序列化时作为裸数字字面量写出，不做 Number() 转换。
  return new RawNumber(text)
}

export function buildExportPlan(parsed: ParsedDoc): ExportPlan {
  const issues: ExportIssue[] = []
  const tables: ExportTable[] = []
  const scripts: ExportScript[] = []
  const flows: ExportFlow[] = []

  for (const node of parsed.nodes) {
    if (node.type !== 'element') continue
    if (node.tag === 'datatable') {
      const name = getAttr(node, 'name') ?? ''
      const className = getAttr(node, 'class') ?? ''
      const classElement = findDataDefElement(parsed, className)
      const lang = getAttr(node, 'lang') === 'js' ? 'js' : 'c#'
      const fields = classElement
        ? parseDsl(classElement.raw ?? '', lang, className).fields.filter(isFillable)
        : []
      const table = parseTable(node.raw ?? '', name, className)
      const tableIssues: ExportIssue[] = []
      if (!name) tableIssues.push({ level: 'error', message: '<datatable> 缺少 name 属性' })
      if (!classElement) {
        tableIssues.push({ level: 'warning', message: `找不到结构定义 ${className}，表头无法按字段校验` })
      }
      const headerSet = new Set(table.headers)
      for (const field of fields) {
        if (!headerSet.has(field.name)) {
          tableIssues.push({ level: 'warning', message: `表头缺少字段 ${field.name}` })
        }
      }
      const fieldByName = new Map(fields.map((field) => [field.name, field]))
      for (const header of table.headers) {
        if (!fieldByName.has(header)) {
          tableIssues.push({ level: 'warning', message: `表中多余字段 ${header}` })
        }
      }
      const rows = table.rows.map((row, rowIndex) => {
        const out: Record<string, unknown> = {}
        table.headers.forEach((header, index) => {
          const field = fieldByName.get(header)
          if (!field) return
          out[header] = cellValue(row[index] ?? '', field, tableIssues, table.nullRows[rowIndex]?.[index] === true)
        })
        return out
      })
      issues.push(...tableIssues)
      tables.push({
        name,
        path: getAttr(node, 'path') || undefined,
        className,
        fields,
        rows,
        issues: tableIssues
      })
      continue
    }
    if (node.tag === 'flow') {
      const flowIssues: ExportIssue[] = []
      const name = getAttr(node, 'name') ?? ''
      if (!name) flowIssues.push({ level: 'error', message: '<flow> 缺少 name 属性' })
      if (!getAttr(node, 'path')) flowIssues.push({ level: 'warning', message: '<flow> 未声明 path，跳过导出' })
      const data = flowExportData(parsed, node, flowIssues)
      issues.push(...flowIssues)
      flows.push({
        name,
        path: getAttr(node, 'path') || undefined,
        nodes: data.nodes,
        edges: data.edges,
        issues: flowIssues
      })
      continue
    }
    if (node.tag === 'exportscript') {
      const input = (getAttr(node, 'input') ?? '')
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean)
      const scriptIssues: ExportIssue[] = []
      const path = getAttr(node, 'path') ?? ''
      if (!path) scriptIssues.push({ level: 'error', message: '<exportscript> 缺少 path 属性' })
      if (input.length === 0) scriptIssues.push({ level: 'error', message: '<exportscript> 缺少 input 属性' })
      issues.push(...scriptIssues)
      scripts.push({
        name: getAttr(node, 'name') ?? '',
        path,
        input,
        lang: getAttr(node, 'lang') ?? 'js',
        code: node.raw ?? '',
        start: node.start,
        issues: scriptIssues
      })
    }
  }
  return { tables, scripts, flows, issues }
}

/**
 * `<data>` 的 Markdown 表格解析与按列写回（需求 6.5）
 * 只处理表格文本本身；源文件区间替换由 edit.ts 的 setElementRaw 负责。
 */
import type { DocElement, ParsedDoc } from '../types'
import { getAttr } from './parser'
import { isFillable, type DslField } from './dsl'

export interface DataTable {
  name: string
  className: string
  headers: string[]
  rows: string[][]
  /** 每列原样宽度，序列化时尽量保持列对齐 */
  widths: number[]
}

function splitRow(line: string): string[] {
  const text = line.trim().replace(/^\|/, '').replace(/\|$/, '')
  return text.split('|').map((cell) => cell.trim())
}

function isSeparator(line: string): boolean {
  return splitRow(line).every((cell) => /^:?-{2,}:?$/.test(cell))
}

export function parseTable(raw: string, name: string, className: string): DataTable {
  const lines = raw.split(/\r?\n/)
  const headers: string[] = []
  const rows: string[][] = []
  let seenHeader = false
  for (const line of lines) {
    if (!line.trim()) continue
    if (!line.trim().startsWith('|')) continue
    if (!seenHeader) {
      headers.push(...splitRow(line))
      seenHeader = true
      continue
    }
    if (isSeparator(line)) continue
    rows.push(splitRow(line))
  }
  const displayWidth = (value: string): number =>
    Array.from(value).reduce((sum, char) => sum + (/[\u2e80-\uffff]/.test(char) ? 2 : 1), 0)
  const widths = headers.map((header, index) =>
    Math.max(displayWidth(header), ...rows.map((row) => displayWidth(row[index] ?? '')))
  )
  return { name, className, headers, rows, widths }
}

export function serializeTable(table: DataTable): string {
  const displayWidth = (value: string): number =>
    Array.from(value).reduce((sum, char) => sum + (/[\u2e80-\uffff]/.test(char) ? 2 : 1), 0)
  const pad = (value: string, index: number): string =>
    value + ' '.repeat(Math.max(0, (table.widths[index] ?? value.length) - displayWidth(value)))
  const line = (cells: string[]): string =>
    `| ${table.headers.map((_, index) => pad(cells[index] ?? '', index)).join(' | ')} |`
  const separator = `| ${table.headers.map((_, index) => '-'.repeat(table.widths[index] ?? 3)).join(' | ')} |`
  return [line(table.headers), separator, ...table.rows.map(line)].join('\n')
}

/**
 * 表头与字段声明的一致性检查：只检查可在表格里填的列（嵌套 / 数组字段不填，6.4.3）。
 */
export function tableHeaderIssues(
  table: DataTable,
  fields: DslField[]
): { missing: string[]; extra: string[] } {
  const expected = fields.filter(isFillable).map((field) => field.name)
  return {
    missing: expected.filter((name) => !table.headers.includes(name)),
    extra: table.headers.filter((name) => !expected.includes(name))
  }
}

/** 按列名收集非空单元格（combo 的 data:表.列 来源，6.3.1） */
export function tableColumnValues(parsed: ParsedDoc, name: string, column: string): string[] {
  const element = findDataElement(parsed, name)
  if (!element || element.raw === undefined) return []
  const table = parseTable(element.raw, name, getAttr(element, 'class') ?? '')
  const index = table.headers.indexOf(column)
  if (index < 0) return []
  const values = table.rows.map((row) => (row[index] ?? '').trim()).filter(Boolean)
  return Array.from(new Set(values))
}

export function findDataElement(parsed: ParsedDoc, name: string): DocElement | null {
  for (const node of parsed.nodes) {
    if (node.type !== 'element' || node.tag !== 'data') continue
    if (getAttr(node, 'name') === name) return node
  }
  return null
}

export function findDataDefElement(parsed: ParsedDoc, name: string): DocElement | null {
  for (const node of parsed.nodes) {
    if (node.type !== 'element' || node.tag !== 'datadef') continue
    if (getAttr(node, 'name') === name) return node
  }
  return null
}

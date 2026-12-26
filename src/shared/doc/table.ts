/**
 * `<datatable>` 的 XML 表格解析、序列化与按列写回（需求 6.5，DECISIONS #142）
 * 内部用标签树解析（parseDocument），只处理表格文本本身；源文件区间替换由 edit.ts 的 setElementRaw 负责。
 */
import type { DocElement, ParsedDoc } from '../types'
import { getAttr, parseDocument, textContent } from './parser'
import { escapeText } from './text'
import { isFillable, type DslField } from './dsl'

export interface DataTable {
  name: string
  className: string
  headers: string[]
  rows: string[][]
  /** 与 rows 同形状：true 表示该单元格是 null（<cell null="1" />），空串则是 <cell></cell> */
  nullRows: boolean[][]
}

/** 用标签树解析 XML 表格：<header> 提供表头，<row> 提供数据行，<cell> 提供单元格 */
export function parseTable(raw: string, name: string, className: string): DataTable {
  const headers: string[] = []
  const rows: string[][] = []
  const nullRows: boolean[][] = []
  for (const node of parseDocument(raw).nodes) {
    if (node.type !== 'element' || (node.tag !== 'header' && node.tag !== 'row')) continue
    const cells = node.children.filter(
      (item): item is DocElement => item.type === 'element' && item.tag === 'cell'
    )
    const values = cells.map((cell) => textContent(cell))
    const nulls = cells.map((cell) => getAttr(cell, 'null') === '1')
    if (node.tag === 'header') headers.push(...values)
    else {
      rows.push(values)
      nullRows.push(nulls)
    }
  }
  return { name, className, headers, rows, nullRows }
}

function cellXml(value: string, isNull: boolean): string {
  return isNull ? '<cell null="1" />' : `<cell>${escapeText(value)}</cell>`
}

export function serializeTable(table: DataTable): string {
  const lines = ['<header>', ...table.headers.map((header) => `  ${cellXml(header, false)}`), '</header>']
  for (let rowIndex = 0; rowIndex < table.rows.length; rowIndex++) {
    lines.push('<row>')
    for (let colIndex = 0; colIndex < table.headers.length; colIndex++) {
      lines.push(
        `  ${cellXml(table.rows[rowIndex]?.[colIndex] ?? '', table.nullRows[rowIndex]?.[colIndex] === true)}`
      )
    }
    lines.push('</row>')
  }
  return lines.join('\n')
}

/** 表头与字段声明的一致性检查：只检查可在表格里填的列（嵌套 / 数组字段不填，6.4.3）。 */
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

/** 按列名收集非空单元格（combo 的 data:表.列 来源，6.3.1）；null 与空串都不作为候选 */
export function tableColumnValues(parsed: ParsedDoc, name: string, column: string): string[] {
  const element = findDataTableElement(parsed, name)
  if (!element || element.raw === undefined) return []
  const table = parseTable(element.raw, name, getAttr(element, 'class') ?? '')
  const index = table.headers.indexOf(column)
  if (index < 0) return []
  const values = table.rows
    .map((row, rowIndex) => (table.nullRows[rowIndex]?.[index] ? '' : (row[index] ?? '').trim()))
    .filter(Boolean)
  return Array.from(new Set(values))
}

export function findDataTableElement(parsed: ParsedDoc, name: string): DocElement | null {
  for (const node of parsed.nodes) {
    if (node.type !== 'element' || node.tag !== 'datatable') continue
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

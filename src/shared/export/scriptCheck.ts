/**
 * exportscript 的语义校验（需求 4.5.3 / 6.7.5）
 *
 * JS 语法错误之外，这里补「input 里不存在的表名 / 字段名拼写错误」。
 * 复用 Monaco markers 通道：返回 line + message，由 ExportScriptBlock 直接标红 / 跳行。
 * 这是轻量静态检查，不做类型推断 / 控制流分析。
 */
import type { ParsedDoc } from '../types'
import { getAttr } from '../doc/parser'
import { parseDsl } from '../doc/dsl'
import { findDataDefElement, parseTable } from '../doc/table'

export interface ScriptTableInfo {
  name: string
  fields: string[]
}

export interface ScriptDiagnostic {
  line: number
  message: string
  start: number
  end: number
}

/** 从当前文档取 input 声明的表名与字段清单（datatable + 对应 datadef） */
export function collectScriptTables(parsed: ParsedDoc, inputNames: string[]): ScriptTableInfo[] {
  const tables: ScriptTableInfo[] = []
  for (const name of inputNames) {
    const data = parsed.nodes.find(
      (node) => node.type === 'element' && node.tag === 'datatable' && getAttr(node, 'name') === name
    )
    if (!data || data.type !== 'element' || data.raw === undefined) continue
    const classNode = findDataDefElement(parsed, getAttr(data, 'class') ?? '')
    const fields = classNode
      ? parseDsl(classNode.raw ?? '', getAttr(data, 'lang') === 'js' ? 'js' : 'c#', '').fields.map((field) => field.name)
      : parseTable(data.raw, name, '').headers
    tables.push({ name, fields })
  }
  return tables
}

const ARRAY_MEMBERS = new Set([
  'map', 'filter', 'reduce', 'forEach', 'length', 'slice', 'sort', 'join', 'find', 'some', 'every', 'push', 'pop',
  'concat', 'includes', 'indexOf', 'flat', 'flatMap', 'keys', 'values', 'entries', 'toString'
])

function lineAt(code: string, offset: number): number {
  return code.slice(0, offset).split('\n').length
}

/** 校验脚本里引用的表名 / 字段名；已声明但文档里找不到的表也提示 */
export function checkScriptSemantics(
  code: string,
  inputNames: string[],
  tables: ScriptTableInfo[]
): ScriptDiagnostic[] {
  const diagnostics: ScriptDiagnostic[] = []
  const declared = new Set(inputNames)
  const tableByName = new Map(tables.map((table) => [table.name, table]))

  for (const match of code.matchAll(/\binput\s*\.\s*([A-Za-z_$][\w$]*)/g)) {
    const name = match[1]
    const offset = match.index ?? 0
    if (!declared.has(name)) {
      diagnostics.push({
        line: lineAt(code, offset),
        message: `input 未声明数据表：${name}（请在 <exportscript input="..."> 中加入）`,
        start: offset,
        end: offset + match[0].length
      })
      continue
    }
    if (!tableByName.has(name)) {
      diagnostics.push({
        line: lineAt(code, offset),
        message: `找不到数据表：${name}`,
        start: offset,
        end: offset + match[0].length
      })
    }
  }

  // 直接访问：input.items[0].missing
  for (const match of code.matchAll(/\binput\s*\.\s*([A-Za-z_$][\w$]*)\s*(?:\[[^\]]*\])?\s*\.\s*([A-Za-z_$][\w$]*)/g)) {
    const [, name, field] = match
    if (!tableByName.has(name)) continue
    if (ARRAY_MEMBERS.has(field)) continue
    const offset = (match.index ?? 0) + match[0].lastIndexOf(field)
    if (!tableByName.get(name)!.fields.includes(field)) {
      diagnostics.push({
        line: lineAt(code, offset),
        message: `数据表 ${name} 不存在字段：${field}`,
        start: offset,
        end: offset + field.length
      })
    }
  }

  // 别名访问：const rows = input.items; rows[0].missing / rows.map(it => it.missing)
  const aliases = new Map<string, string>()
  for (const match of code.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*input\s*\.\s*([A-Za-z_$][\w$]*)/g)) {
    aliases.set(match[1], match[2])
  }
  for (const match of code.matchAll(/\binput\s*\.\s*([A-Za-z_$][\w$]*)\s*\.map\s*\(\s*(?:function\s*\(\s*)?([A-Za-z_$][\w$]*)/g)) {
    aliases.set(match[2], match[1])
  }
  // rows.map(function(it) { ... }) / rows.map(it => ...)：把回调参数也绑定到 rows 对应的表
  for (const [alias, tableName] of [...aliases]) {
    const safe = alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const pattern = new RegExp(`\\b${safe}\\s*\\.map\\s*\\(\\s*(?:function\\s*\\(\\s*)?([A-Za-z_$][\\w$]*)`, 'g')
    for (const match of code.matchAll(pattern)) aliases.set(match[1], tableName)
  }
  for (const [alias, tableName] of aliases) {
    const table = tableByName.get(tableName)
    if (!table) continue
    const safeAlias = alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    for (const match of code.matchAll(new RegExp(`\\b${safeAlias}\\s*(?:\\[[^\\]]*\\])?\\s*\\.\\s*([A-Za-z_$][\\w$]*)`, 'g'))) {
      const field = match[1]
      if (ARRAY_MEMBERS.has(field) || table.fields.includes(field)) continue
      const offset = (match.index ?? 0) + match[0].lastIndexOf(field)
      diagnostics.push({
        line: lineAt(code, offset),
        message: `数据表 ${tableName} 不存在字段：${field}`,
        start: offset,
        end: offset + field.length
      })
    }
  }

  return diagnostics.sort((a, b) => a.start - b.start)
}

/**
 * `<flow>` 内嵌图数据（需求 8.2.2 ~ 8.2.5）
 *
 * 图数据是独立 JSON：节点 / 连线的字段 schema 来自文档里的 datadef，复用 dsl.ts。
 * shownode / showinspector 只决定界面显示，不参与导出；本模块不碰 DOM、不碰 fs。
 */
import type { CodeLang, DocElement, ParsedDoc } from '../types'
import { getAttr } from './parser'
import { parseDsl, type DslField } from './dsl'
import { findDataDefElement } from './table'
import { cellValue, type ExportIssue } from '../export/data'
import { RawNumber } from '../export/raw'

export interface FlowNodeData {
  id: string
  x: number
  y: number
  [field: string]: unknown
}

export interface FlowEdgeData {
  id: string
  from: string
  to: string
  [field: string]: unknown
}

export interface FlowGraph {
  nodes: FlowNodeData[]
  edges: FlowEdgeData[]
}

export interface FlowParse {
  graph: FlowGraph
  issues: string[]
}

export interface FlowSchema {
  name: string
  nodeType: string
  edgeType: string
  nodeFields: DslField[]
  edgeFields: DslField[]
  issues: string[]
}

export const DEFAULT_EDGE_LABEL: DslField = {
  type: 'string',
  baseType: 'string',
  name: 'label',
  array: false,
  nested: false,
  options: { control: 'text', shownode: 'true' },
  comment: '默认连线标签',
  line: 1,
  start: 0,
  end: 0
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function finiteNumber(value: unknown, fallback: number): number {
  if (value instanceof RawNumber) return finiteNumber(value.text, fallback)
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() && Number.isFinite(Number(value))) return Number(value)
  return fallback
}

/**
 * JSON.parse 会先把大整数变成 Number（丢精度）。先把数字字面量换成占位字符串，
 * 解析后再还原成 RawNumber，保证编辑与导出都不经过 Number()。
 */
const NUMBER_TOKEN = '__CODINGDOC_FLOW_RAW_'

function preserveNumbers(raw: string): { text: string; values: string[] } {
  const values: string[] = []
  let out = ''
  let i = 0
  let inString = false
  while (i < raw.length) {
    const ch = raw[i]
    if (inString) {
      out += ch
      if (ch === '\\') {
        out += raw[++i] ?? ''
      } else if (ch === '"') inString = false
      i++
      continue
    }
    if (ch === '"') {
      inString = true
      out += ch
      i++
      continue
    }
    const match = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(raw.slice(i))
    if (match && (i === 0 || !/[\w.]/.test(raw[i - 1]))) {
      values.push(match[0])
      out += `"${NUMBER_TOKEN}${values.length - 1}__"`
      i += match[0].length
      continue
    }
    out += ch
    i++
  }
  return { text: out, values }
}

function reviveNumbers(value: unknown, numbers: string[]): unknown {
  if (Array.isArray(value)) return value.map((item) => reviveNumbers(item, numbers))
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(value)) out[key] = reviveNumbers(item, numbers)
    return out
  }
  if (typeof value === 'string' && value.startsWith(NUMBER_TOKEN) && value.endsWith('__')) {
    const index = Number(value.slice(NUMBER_TOKEN.length, -2))
    if (Number.isInteger(index) && numbers[index] !== undefined) return new RawNumber(numbers[index])
  }
  return value
}

/** 容错解析：非法 JSON 不崩溃，给出提示并退化为空图 */
export function parseFlow(raw: string | undefined): FlowParse {
  const issues: string[] = []
  const graph: FlowGraph = { nodes: [], edges: [] }
  if (!raw || !raw.trim()) return { graph, issues }
  let data: unknown
  try {
    const prepared = preserveNumbers(raw)
    data = reviveNumbers(JSON.parse(prepared.text), prepared.values)
  } catch (error) {
    issues.push(`图数据不是合法 JSON：${(error as Error).message}`)
    return { graph, issues }
  }
  if (!isRecord(data)) {
    issues.push('图数据顶层必须是对象（含 nodes / edges）')
    return { graph, issues }
  }
  const nodes = Array.isArray(data.nodes) ? data.nodes : []
  const edges = Array.isArray(data.edges) ? data.edges : []
  const seen = new Set<string>()
  nodes.forEach((item, index) => {
    if (!isRecord(item)) {
      issues.push(`第 ${index + 1} 个节点不是对象，已跳过`)
      return
    }
    let id = String(item.id ?? `n${index + 1}`)
    if (seen.has(id)) {
      issues.push(`节点 id 重复：${id}，已重新编号`)
      id = `n${index + 1}_dup`
    }
    seen.add(id)
    graph.nodes.push({ ...item, id, x: finiteNumber(item.x, 0), y: finiteNumber(item.y, 0) })
  })
  const edgeIds = new Set<string>()
  edges.forEach((item, index) => {
    if (!isRecord(item)) {
      issues.push(`第 ${index + 1} 条连线不是对象，已跳过`)
      return
    }
    let id = String(item.id ?? `e${index + 1}`)
    if (edgeIds.has(id)) {
      issues.push(`连线 id 重复：${id}，已重新编号`)
      id = `e${index + 1}_dup`
    }
    edgeIds.add(id)
    graph.edges.push({
      ...item,
      id,
      from: String(item.from ?? ''),
      to: String(item.to ?? '')
    })
  })
  return { graph, issues }
}

/** 只写回内嵌 JSON 正文；开标签 / 闭标签字节不动（需求 8.2.4） */
export function serializeFlow(graph: FlowGraph): string {
  const values: string[] = []
  const replace = (value: unknown): unknown => {
    if (value instanceof RawNumber || typeof value === 'bigint') {
      values.push(String(value instanceof RawNumber ? value.text : value))
      return `${NUMBER_TOKEN}${values.length - 1}__`
    }
    if (Array.isArray(value)) return value.map(replace)
    if (value && typeof value === 'object') {
      const out: Record<string, unknown> = {}
      for (const [key, item] of Object.entries(value)) out[key] = replace(item)
      return out
    }
    return value
  }
  const payload = replace({ nodes: graph.nodes, edges: graph.edges })
  let text = JSON.stringify(payload, null, 2)
  for (let index = 0; index < values.length; index++) {
    text = text.split(JSON.stringify(`${NUMBER_TOKEN}${index}__`)).join(values[index])
  }
  return text
}

function schemaFields(
  parsed: ParsedDoc,
  typeName: string,
  lang: CodeLang,
  issues: string[]
): DslField[] {
  if (!typeName) return []
  const element = findDataDefElement(parsed, typeName)
  if (!element) {
    issues.push(`找不到${lang === 'js' ? '图节点/边' : '结构'}类型定义：${typeName}`)
    return []
  }
  const result = parseDsl(element.raw ?? '', lang, typeName)
  for (const item of result.diagnostics) {
    if (item.severity === 'error') issues.push(`${typeName} 第 ${item.line} 行：${item.message}`)
  }
  return result.fields
}

/** 从 flow 标签属性 + 文档内的 datadef 推出节点 / 边字段 schema */
export function flowSchema(parsed: ParsedDoc, element: DocElement): FlowSchema {
  const issues: string[] = []
  const lang: CodeLang = getAttr(element, 'lang') === 'js' ? 'js' : 'c#'
  const nodeType = getAttr(element, 'nodetype') ?? ''
  const edgeType = getAttr(element, 'edgetype') ?? ''
  const nodeFields = schemaFields(parsed, nodeType, lang, issues)
  const edgeFields = edgeType ? schemaFields(parsed, edgeType, lang, issues) : [DEFAULT_EDGE_LABEL]
  if (!nodeType) issues.push('<flow> 缺少 nodetype 属性')
  return {
    name: getAttr(element, 'name') ?? '',
    nodeType,
    edgeType,
    nodeFields,
    edgeFields,
    issues
  }
}

/** shownode 默认 false（需求 8.2.3） */
export function shownFields(fields: DslField[]): DslField[] {
  return fields.filter((field) => (field.options['shownode'] ?? 'false') === 'true')
}

/** showinspector 默认 true（需求 8.2.3） */
export function inspectorFields(fields: DslField[]): DslField[] {
  return fields.filter((field) => (field.options['showinspector'] ?? 'true') !== 'false')
}

function displayValue(value: unknown): string {
  if (value === undefined || value === null) return ''
  if (Array.isArray(value)) return value.map(displayValue).filter(Boolean).join('、')
  if (typeof value === 'object') return Object.values(value).map(displayValue).filter(Boolean).join(' ')
  return String(value)
}

/** 画布节点 / 连线上显示的文本：只取 shownode=true 的字段 */
export function nodeText(node: FlowNodeData, fields: DslField[]): string {
  return shownFields(fields)
    .map((field) => displayValue(node[field.name]))
    .filter(Boolean)
    .join(' · ')
}

export function edgeText(edge: FlowEdgeData, fields: DslField[]): string {
  return shownFields(fields)
    .map((field) => displayValue(edge[field.name]))
    .filter(Boolean)
    .join(' · ')
}

function nextId(prefix: string, used: Set<string>): string {
  let index = used.size + 1
  while (used.has(`${prefix}${index}`)) index++
  return `${prefix}${index}`
}

export function addFlowNode(graph: FlowGraph, schema: FlowSchema, x = 80, y = 80): FlowNodeData {
  const used = new Set(graph.nodes.map((node) => node.id))
  const node: FlowNodeData = { id: nextId('n', used), x, y }
  for (const field of schema.nodeFields) {
    node[field.name] = field.array ? [] : field.baseType === 'bool' ? false : ''
  }
  graph.nodes.push(node)
  return node
}

export function addFlowEdge(
  graph: FlowGraph,
  schema: FlowSchema,
  from: string,
  to: string
): FlowEdgeData {
  const used = new Set(graph.edges.map((edge) => edge.id))
  const edge: FlowEdgeData = { id: nextId('e', used), from, to }
  for (const field of schema.edgeFields) edge[field.name] = ''
  graph.edges.push(edge)
  return edge
}

/** 导出结构：节点 + 连线，字段按 schema 生成；shownode/showinspector 不进导出 */
export function flowExportData(
  parsed: ParsedDoc,
  element: DocElement,
  issues: ExportIssue[]
): { nodes: Array<Record<string, unknown>>; edges: Array<Record<string, unknown>> } {
  const schema = flowSchema(parsed, element)
  for (const message of schema.issues) issues.push({ level: 'error', message })
  const parsedGraph = parseFlow(element.raw).graph

  const convert = (value: unknown, field: DslField): unknown => {
    if (Array.isArray(value)) return value.map((item) => convert(item, { ...field, array: false }))
    if (typeof value === 'object' && value !== null) return value
    if (typeof value === 'number' || typeof value === 'boolean') return value
    return cellValue(String(value ?? ''), field, issues)
  }
  const fieldsTo = (record: Record<string, unknown>, fields: DslField[]): Record<string, unknown> => {
    const out: Record<string, unknown> = {}
    for (const field of fields) {
      out[field.name] = convert(record[field.name], field)
    }
    return out
  }

  return {
    nodes: parsedGraph.nodes.map((node) => ({
      id: node.id,
      x: node.x,
      y: node.y,
      ...fieldsTo(node, schema.nodeFields)
    })),
    edges: parsedGraph.edges.map((edge) => ({
      id: edge.id,
      from: edge.from,
      to: edge.to,
      ...fieldsTo(edge, schema.edgeFields)
    }))
  }
}

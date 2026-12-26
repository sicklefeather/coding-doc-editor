/**
 * 数据导出（需求 6.7）：主进程做脚本执行与写盘，渲染进程不碰 fs。
 *
 * - 直转：<datatable> 表格按 datadef 字段序列化为 { 表名: [行对象] }；
 * - 脚本：<exportscript> 在隔离 vm 中运行 transform(input)，只返回数据，导出器统一写盘；
 * - _source：源文档内容哈希，编辑器启动 / 命令行可比对是否过期；
 * - 原子写入：临时文件 + rename，失败清理临时文件。
 */
import { createHash } from 'node:crypto'
import { dirname, relative, resolve, sep } from 'node:path'
import { promises as fs } from 'node:fs'
import vm from 'node:vm'
import { parseDocument } from '@shared/doc/parser'
import { buildExportPlan, type ExportIssue } from '@shared/export/data'
import { serializeJson } from '@shared/export/json'
import { RawNumber } from '@shared/export/raw'
import { writeTextFileAtomic, readTextFile } from '../fsx'
import type { ExportResult, ExportStaleRequest } from '@shared/types'

export const EXPORT_TIMEOUT_MS = 1000

export function sourceHash(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex').slice(0, 16)
}

function isInside(root: string, target: string): boolean {
  const rel = relative(resolve(root), resolve(target))
  return rel !== '..' && !rel.startsWith(`..${sep}`) && !rel.startsWith('/')
}

/** 把相对项目根的路径解析为绝对路径，拒绝越出项目根 */
export function resolveExportPath(root: string, path: string): string {
  const clean = path.trim().replace(/\\/g, '/')
  if (!clean || clean.startsWith('/') || /^[A-Za-z]:/.test(clean)) {
    throw new Error(`导出路径必须相对项目根：${path}`)
  }
  const abs = resolve(root, clean)
  if (!isInside(root, abs)) throw new Error(`导出路径越出项目根：${path}`)
  return abs
}

/** 脚本输入：精确整数交给脚本 BigInt；其它原始数字用可 toString 的 RawNumber */
function scriptInput(plan: ReturnType<typeof buildExportPlan>) {
  const input: Record<string, unknown> = {}
  for (const table of plan.tables) {
    input[table.name] = table.rows.map((row) => {
      const out: Record<string, unknown> = {}
      for (const [key, value] of Object.entries(row)) {
        const field = table.fields.find((item) => item.name === key)
        if (value instanceof RawNumber) {
          if (field?.baseType === 'long') out[key] = BigInt(value.text)
          else if (field?.baseType === 'decimal') out[key] = value.text
          else if (['int', 'float', 'double', 'number'].includes(field?.baseType ?? '')) {
            out[key] = Number(value.text)
          } else out[key] = value
        } else {
          out[key] = value
        }
      }
      return out
    })
  }
  return input
}

export interface ScriptResult {
  ok: boolean
  data?: unknown
  error?: string
}

/** 隔离运行 transform：无 DOM / 网络 / fs / require / process；超时中断 */
export function runExportScript(code: string, input: Record<string, unknown>): ScriptResult {
  let script: vm.Script
  try {
    script = new vm.Script(`"use strict";\n(function(input){\n${code}\nreturn transform(input);\n})`, {
      filename: 'exportscript.js'
    })
  } catch (error) {
    return { ok: false, error: `导出脚本语法错误：${(error as Error).message}` }
  }
  const sandbox: Record<string, unknown> = Object.create(null)
  Object.assign(sandbox, {
    input,
    console: Object.freeze({ log() {}, warn() {}, error() {} }),
    BigInt,
    Math,
    JSON,
    Array,
    Object,
    String,
    Number,
    Boolean,
    Date,
    RegExp,
    isNaN,
    isFinite,
    parseInt,
    parseFloat
  })
  try {
    const context = vm.createContext(sandbox, { codeGeneration: { strings: false, wasm: false } })
    const factory = script.runInContext(context, { timeout: EXPORT_TIMEOUT_MS }) as (value: unknown) => unknown
    const data = factory(Object.freeze(input))
    return { ok: true, data }
  } catch (error) {
    return { ok: false, error: `导出脚本执行失败：${(error as Error).message}` }
  }
}

export interface ExportOptions {
  content?: string
  /** 只导出指定表 / 脚本（默认全部声明了 path 的） */
  only?: string[]
}

/** 执行一份文档的所有导出任务 */
export async function exportDocument(
  docPath: string,
  projectRoot: string,
  options: ExportOptions = {}
): Promise<ExportResult> {
  const content = options.content ?? (await readTextFile(docPath)).content
  const parsed = parseDocument(content)
  const plan = buildExportPlan(parsed)
  const hash = sourceHash(content)
  const errors: string[] = []
  const files: string[] = []
  const written = new Set<string>()

  for (const issue of plan.issues.filter((item) => item.level === 'error')) {
    errors.push(issue.message)
  }

  const jobs: Array<{ key: string; path: string; data: unknown; issues: ExportIssue[] }> = []
  for (const table of plan.tables) {
    if (!table.path) continue
    if (options.only && !options.only.includes(table.name)) continue
    jobs.push({
      key: table.name,
      path: table.path,
      data: { [table.name]: table.rows },
      issues: table.issues
    })
  }

  for (const flow of plan.flows) {
    if (!flow.path) continue
    if (options.only && !options.only.includes(flow.name)) continue
    jobs.push({
      key: flow.name || 'flow',
      path: flow.path,
      data: { nodes: flow.nodes, edges: flow.edges },
      issues: flow.issues
    })
  }

  const input = scriptInput(plan)
  for (const script of plan.scripts) {
    if (!script.path) continue
    if (options.only && !options.only.includes(script.name)) continue
    const scoped: Record<string, unknown> = {}
    for (const name of script.input) scoped[name] = input[name] ?? []
    const result = runExportScript(script.code, scoped)
    if (!result.ok) {
      errors.push(`${script.name || 'exportscript'}：${result.error}`)
      continue
    }
    jobs.push({ key: script.name || 'exportscript', path: script.path, data: result.data, issues: script.issues })
  }

  for (const job of jobs) {
    if (job.issues.some((item) => item.level === 'error')) {
      errors.push(`${job.key}：表格 / 标签存在错误，跳过导出`)
      continue
    }
    let abs: string
    try {
      abs = resolveExportPath(projectRoot, job.path)
    } catch (error) {
      errors.push(`${job.key}：${(error as Error).message}`)
      continue
    }
    let text: string
    try {
      text = serializeJson(job.data, { source: hash })
    } catch (error) {
      errors.push(`${job.key}：${(error as Error).message}`)
      continue
    }
    try {
      await fs.mkdir(dirname(abs), { recursive: true })
      await writeTextFileAtomic(abs, text)
      files.push(relative(projectRoot, abs).replace(/\\/g, '/'))
      written.add(abs)
    } catch (error) {
      errors.push(`${job.key}：写入 ${job.path} 失败：${(error as Error).message}`)
    }
  }

  return { ok: errors.length === 0, files, errors }
}

/** 比对源文档与产物的 _source；返回是否过期 */
export async function checkExportStale(payload: ExportStaleRequest): Promise<{ stale: boolean; message?: string }> {
  const content = payload.content ?? (await readTextFile(payload.docPath)).content
  const parsed = parseDocument(content)
  const plan = buildExportPlan(parsed)
  const hash = sourceHash(content)
  const paths = [
    ...plan.tables.filter((table) => table.path).map((table) => table.path!),
    ...plan.scripts.filter((script) => script.path).map((script) => script.path),
    ...plan.flows.filter((flow) => flow.path).map((flow) => flow.path!)
  ]
  if (paths.length === 0) return { stale: false }
  for (const path of paths) {
    let abs: string
    try {
      abs = resolveExportPath(payload.projectRoot, path)
    } catch {
      return { stale: true, message: '导出路径无效，请重新导出' }
    }
    try {
      const raw = await fs.readFile(abs, 'utf8')
      const data = JSON.parse(raw) as { _source?: string }
      if (data._source !== hash) {
        return { stale: true, message: '数据已过期，请重新导出' }
      }
    } catch {
      return { stale: true, message: '数据已过期，请重新导出' }
    }
  }
  return { stale: false }
}

/** 文件选择器返回的资源信息：完整相对路径 + 相对 base 的显示值（与导出一致） */
export async function describeResource(
  projectRoot: string,
  absoluteFile: string,
  base = '',
  keepExt = true
): Promise<{ fullPath: string; value: string; warning?: string }> {
  if (!isInside(projectRoot, absoluteFile)) throw new Error('所选文件不在项目根下')
  const fullPath = relative(projectRoot, absoluteFile).replace(/\\/g, '/')
  const baseClean = base.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
  let value = fullPath
  let warning: string | undefined
  if (baseClean) {
    if (fullPath.toLowerCase().startsWith(`${baseClean.toLowerCase()}/`)) {
      value = fullPath.slice(baseClean.length + 1)
    } else {
      warning = `所选文件不在基准路径 ${baseClean} 下，导出值将相对项目根`
    }
  }
  if (!keepExt) {
    const without = value.replace(/\.[^./]+$/, '')
    const baseDir = dirname(absoluteFile)
    const stem = without.split('/').pop() ?? ''
    const matches = (await fs.readdir(baseDir).catch(() => [] as string[])).filter(
      (name) => name !== stem && name.startsWith(`${stem}.`)
    )
    if (matches.length > 0) {
      warning = `去后缀后存在同名不同扩展的文件（${[stem, ...matches].join('、')}），可能产生歧义`
    }
    value = without
  }
  return { fullPath, value, warning }
}

/**
 * 关联标签的读取与写回（需求 4.6 / 5.5 / 5.9 / 7.2 / 7.3 / 7.4）
 *
 * - 文件 → 文档：每次渲染都从真实文件读最新内容，文档不复制代码。
 * - 文档 → 文件：linkfile 整文件覆盖；linkfield 只替换 `=` 右侧的初始值字面量。
 * - 写回前校验类型、检测外部修改冲突；原子写入，失败不留半成品。
 */
import { resolve, relative, isAbsolute } from 'node:path'
import { readTextFile, writeTextFileAtomic } from '../fsx'
import {
  buildCsIndex,
  findCsFieldTarget,
  locateCsFieldInFile,
  type CsIndex
} from '@shared/code/csIndex'
import { findCsType, parseCsFile } from '@shared/code/cs'
import { locateJsClass, locateJsField, parseJsModule, type JsMember } from '@shared/code/js'
import { isJsLang } from '@shared/doc/links'
import { unquoteLiteral } from '@shared/code/literal'
import { rewriteLiteral } from '@shared/sync/rewrite'
import type { LiteralInfo } from '@shared/code/literal'
import type {
  ApplyPayload,
  ApplyResult,
  ApplyItemResult,
  FieldLinkResult,
  LinkErrorCode,
  LinkRequest,
  LinkResult,
  PendingLinkResult,
  CandidateRequest,
  CandidateResult
} from '@shared/types'
import { collectCsFiles } from './csScan'

/* ------------------------------------------------------------------ *
 * C# 符号表：后台扫描（需求 4.6.4）
 *
 * 打开文档 / 读取关联时不阻塞：未就绪先返回 pending（占位、只读、不写回），
 * 扫描完成后通过 notifier 通知渲染进程自动刷新。
 * ------------------------------------------------------------------ */

export type SymbolIndexPhase = 'idle' | 'scanning' | 'ready'

interface ScanState {
  root: string
  phase: SymbolIndexPhase
  index: CsIndex | null
  task: Promise<void> | null
}

/** 按项目根分别记录扫描状态：多项目根并存时互不顶掉（否则另一根的扫描会让当前根退回「解析中」） */
const scans = new Map<string, ScanState>()
let indexReadyNotifier: (root: string) => void = () => undefined

/** 测试 / e2e 用：延迟扫描完成，便于观察「解析中」占位（需求 4.6.4） */
const SCAN_DELAY_MS = (() => {
  const raw = Number(process.env['CODINGDOC_SCAN_DELAY_MS'] ?? '')
  return Number.isFinite(raw) && raw > 0 ? raw : 0
})()

export function setIndexReadyNotifier(notifier: (root: string) => void): void {
  indexReadyNotifier = notifier
}

export function invalidateSymbolIndex(): void {
  scans.clear()
}

export function symbolIndexPhase(root: string): SymbolIndexPhase {
  return scans.get(resolve(root))?.phase ?? 'idle'
}

/** 启动后台扫描（重复调用无副作用）；不返回扫描结果，调用方不该 await */
export function startSymbolScan(root: string): void {
  const abs = resolve(root)
  const existing = scans.get(abs)
  if (existing && existing.phase !== 'idle') return
  const state: ScanState = { root: abs, phase: 'scanning', index: null, task: null }
  scans.set(abs, state)
  state.task = (async () => {
    try {
      if (SCAN_DELAY_MS > 0) {
        await new Promise((resolveDelay) => setTimeout(resolveDelay, SCAN_DELAY_MS))
      }
      const files = await collectCsFiles(abs)
      const index = buildCsIndex(files)
      if (scans.get(abs) !== state) return
      state.index = index
      state.phase = 'ready'
      indexReadyNotifier(abs)
    } catch {
      if (scans.get(abs) === state) state.phase = 'idle'
    }
  })()
}

/** 测试 / 自动化用：等当前扫描完成（生产代码不依赖它） */
export async function whenSymbolScanReady(root: string): Promise<void> {
  const abs = resolve(root)
  const existing = scans.get(abs)
  if (!existing || existing.phase === 'idle') startSymbolScan(abs)
  const state = scans.get(abs)
  if (state?.task) await state.task
}

function readyIndex(root: string): CsIndex | null {
  const state = scans.get(resolve(root))
  return state && state.phase === 'ready' ? state.index : null
}

/** 把相对项目根的路径解析成绝对路径，并拒绝逃出项目根的写法 */
export function resolveInProject(root: string, relPath: string): string | null {
  if (!relPath.trim()) return null
  if (isAbsolute(relPath)) return null
  const abs = resolve(root, relPath)
  const rel = relative(root, abs)
  if (rel.startsWith('..') || isAbsolute(rel)) return null
  return abs
}

/** combo 候选项：C# 静态类 / 枚举与 JS 导出对象（需求 6.3.1）；复用符号表 */
export async function loadCandidates(payload: {
  projectRoot: string | null
  sources: CandidateRequest[]
}): Promise<CandidateResult[]> {
  const root = payload.projectRoot
  const out: CandidateResult[] = []
  for (const source of payload.sources) {
    if (!root) {
      out.push({ name: source.name, ok: false, values: [], message: '尚未确定项目根目录' })
      continue
    }
    if (source.lang === 'c#') {
      const index = readyIndex(root)
      if (!index) {
        startSymbolScan(root)
        out.push({ name: source.name, ok: false, values: [], pending: true, message: 'C# 符号表扫描中' })
        continue
      }
      const entry = index.entries.get(source.name)
      if (!entry) {
        out.push({ name: source.name, ok: false, values: [], message: `找不到类型：${source.name}` })
        continue
      }
      try {
        const file = await readTextFile(entry.filePath)
        const type = findCsType(parseCsFile(file.content), entry.typeName)
        if (!type) {
          out.push({ name: source.name, ok: false, values: [], message: `找不到类型：${source.name}` })
          continue
        }
        const values: string[] = []
        if (type.kind === 'enum') {
          const body = file.content.slice(type.bodyStart, type.bodyEnd)
          for (const match of body.matchAll(/\b([A-Za-z_]\w*)\s*(?:=\s*[^,\{\}]+)?(?=,|\s|$)/g)) {
            values.push(match[1])
          }
        } else {
          for (const member of type.members) {
            if (member.literal.kind === 'string') {
              values.push(unquoteLiteral(member.literal.raw))
            }
          }
        }
        out.push({
          name: source.name,
          ok: true,
          values: Array.from(new Set(values)).filter(Boolean)
        })
      } catch (error) {
        out.push({ name: source.name, ok: false, values: [], message: (error as Error).message })
      }
      continue
    }

    if (!source.path) {
      out.push({ name: source.name, ok: false, values: [], message: 'JS 候选项来源缺少 sourcepath' })
      continue
    }
    const abs = resolveInProject(root, source.path)
    if (!abs) {
      out.push({ name: source.name, ok: false, values: [], message: `sourcepath 越出项目根：${source.path}` })
      continue
    }
    try {
      const file = await readTextFile(abs)
      const module = parseJsModule(file.content)
      const binding = module.bindings.get(source.name)
      if (!binding) {
        out.push({ name: source.name, ok: false, values: [], message: `找不到导出：${source.name}` })
        continue
      }
      const values: string[] = []
      const walk = (member: JsMember): void => {
        if (member.literal?.kind === 'string') values.push(unquoteLiteral(member.literal.raw))
        for (const nested of member.nested?.values() ?? []) walk(nested)
      }
      if (binding.literal?.kind === 'string') values.push(unquoteLiteral(binding.literal.raw))
      for (const member of binding.members?.values() ?? []) walk(member)
      out.push({ name: source.name, ok: true, values: Array.from(new Set(values)).filter(Boolean) })
    } catch (error) {
      out.push({ name: source.name, ok: false, values: [], message: (error as Error).message })
    }
  }
  return out
}

function errorResult(key: string, code: LinkErrorCode, message: string, detail?: string): LinkResult {
  const result: LinkResult = { key, ok: false, code, message }
  if (detail) result.detail = detail
  return result
}

function literalToResult(
  request: LinkRequest,
  args: {
    resolvedPath: string
    resolvedName: string
    mtimeMs: number
    literal: LiteralInfo
    /** C# 字段 / 属性的声明类型 */
    declaredType?: string
  }
): FieldLinkResult {
  const { literal } = args
  const editable = literal.kind !== 'expression'
  const value =
    literal.kind === 'string' ? unquoteLiteral(literal.raw) : literal.raw

  const result: FieldLinkResult = {
    key: request.key,
    kind: 'field',
    ok: true,
    value,
    literalKind: literal.kind,
    mtimeMs: args.mtimeMs,
    resolvedPath: args.resolvedPath,
    resolvedName: args.resolvedName,
    editable
  }
  if (literal.quote) result.quote = literal.quote
  if (args.declaredType) result.declaredType = args.declaredType
  if (!editable) {
    result.note = '初始值是表达式 / 方法调用 / 多行对象，请在 IDE 中修改（需求 4.6.3）'
  }
  return result
}

async function loadFileLink(request: LinkRequest, projectRoot: string): Promise<LinkResult> {
  if (!request.path) {
    return errorResult(request.key, 'bad-attributes', '<linkfile> 缺少 path 属性', '需求 5.5：path 必填，相对项目根目录')
  }
  const abs = resolveInProject(projectRoot, request.path)
  if (!abs) {
    return errorResult(request.key, 'bad-attributes', `path 越出项目根目录：${request.path}`, undefined)
  }
  try {
    const file = await readTextFile(abs)
    return {
      key: request.key,
      kind: 'file',
      ok: true,
      content: file.content,
      mtimeMs: file.mtimeMs,
      resolvedPath: abs
    }
  } catch {
    return errorResult(request.key, 'file-not-found', `文件不存在：${request.path}`, abs)
  }
}

/** 扫描未就绪时的占位结果（不算错误，需求 4.6.4 / 7.5） */
function pendingResult(request: LinkRequest): PendingLinkResult {
  return {
    key: request.key,
    kind: 'pending',
    ok: true,
    tag: request.tag,
    name: request.name ?? '',
    message: '后台扫描 C# 符号表，暂时只读；扫描完成后自动刷新（需求 4.6.4）'
  }
}

type CodeSymbolKind = 'class' | 'struct' | 'enum'
const TAG_SYMBOL: Record<'linkclass' | 'linkstruct' | 'linkenum', CodeSymbolKind> = {
  linkclass: 'class',
  linkstruct: 'struct',
  linkenum: 'enum'
}
const CODE_KIND: Record<CodeSymbolKind, string[]> = {
  class: ['class', 'record'],
  struct: ['struct'],
  enum: ['enum']
}

/** linkclass / linkstruct / linkenum：读取符号定义区间（需求 5.6~5.8 / 7.3） */
async function loadCodeLink(
  request: LinkRequest,
  projectRoot: string
): Promise<LinkResult> {
  if (isJsLang(request.lang)) {
    if (request.tag !== 'linkclass') {
      return errorResult(
        request.key,
        'bad-attributes',
        `JS/TS 没有 struct / enum：<${request.tag}> 仅用于 C#（需求 4.6.1）`
      )
    }
    if (!request.path) {
      return errorResult(
        request.key,
        'bad-attributes',
        '<linkclass> 在 JS/TS 下缺少 path 属性',
        '需求 4.6.1：JS/TS 用 path + name，path 必填'
      )
    }
    if (!request.name) {
      return errorResult(request.key, 'bad-attributes', '<linkclass> 缺少 name 属性', 'JS/TS 写导出名；导出默认类写 default')
    }
    const abs = resolveInProject(projectRoot, request.path)
    if (!abs) {
      return errorResult(request.key, 'bad-attributes', `path 越出项目根目录：${request.path}`)
    }
    let file
    try {
      file = await readTextFile(abs)
    } catch {
      return errorResult(request.key, 'file-not-found', `文件不存在：${request.path}`, abs)
    }
    const located = locateJsClass(parseJsModule(file.content), request.name)
    if (!located) {
      return errorResult(
        request.key,
        'symbol-not-found',
        `找不到导出的类：${request.name}`,
        'JS/TS 用 path 定位文件、name 定位导出名；export default 写 name="default"（需求 4.6.1）'
      )
    }
    return {
      key: request.key,
      kind: 'code',
      ok: true,
      code: file.content.slice(located.start, located.end),
      symbolKind: 'class',
      lang: request.lang,
      mtimeMs: file.mtimeMs,
      resolvedPath: abs,
      resolvedName: located.name
    }
  }

  if (request.lang !== 'c#') {
    return errorResult(request.key, 'bad-attributes', `<${request.tag}> 缺少合法的 lang 属性`, 'lang 只能是 js / ts / c#')
  }
  if (!request.name) {
    return errorResult(request.key, 'bad-attributes', `<${request.tag}> 缺少 name 属性`, 'C# 写类型全限定名，如 MyProject.Player')
  }

  const index = readyIndex(projectRoot)
  if (!index) {
    startSymbolScan(projectRoot)
    return pendingResult(request)
  }
  const typeName = request.name.trim()
  const entry = index.entries.get(typeName)
  if (!entry) {
    return errorResult(
      request.key,
      'symbol-not-found',
      `找不到类型：${typeName}`,
      'C# 按全限定名在项目内 .cs 文件中查找（需求 7.5）'
    )
  }
  let file
  try {
    file = await readTextFile(entry.filePath)
  } catch {
    return errorResult(request.key, 'file-not-found', `源文件读取失败：${entry.filePath}`)
  }
  const type = findCsType(parseCsFile(file.content), entry.typeName)
  if (!type) {
    return errorResult(request.key, 'symbol-not-found', `找不到类型：${typeName}`, entry.filePath)
  }
  const symbolKind = TAG_SYMBOL[request.tag as keyof typeof TAG_SYMBOL]
  const allowed = CODE_KIND[symbolKind]
  if (!allowed.includes(type.kind)) {
    return errorResult(
      request.key,
      'kind-mismatch',
      `目标符号 ${type.fullName} 是 ${type.kind}，不能用 <${request.tag}> 关联`,
      `请改用 ${type.kind === 'enum' ? 'linkenum' : type.kind === 'struct' ? 'linkstruct' : 'linkclass'}（需求 5.6~5.8 / 7.5）`
    )
  }
  return {
    key: request.key,
    kind: 'code',
    ok: true,
    code: file.content.slice(type.start, type.end),
    symbolKind,
    lang: 'c#',
    mtimeMs: file.mtimeMs,
    resolvedPath: entry.filePath,
    resolvedName: type.fullName
  }
}

async function loadFieldLink(request: LinkRequest, projectRoot: string): Promise<LinkResult> {
  if (!request.name) {
    return errorResult(
      request.key,
      'bad-attributes',
      '<linkfield> 缺少 name 属性',
      'C# 写全限定名（如 MyProject.GameConfig.MaxHp）；JS/TS 写导出对象名.成员名'
    )
  }
  if (!request.lang) {
    return errorResult(request.key, 'bad-attributes', '<linkfield> 缺少 lang 属性', 'lang 只能是 js / ts / c#')
  }

  if (request.lang === 'c#') {
    const index = readyIndex(projectRoot)
    if (!index) {
      // 未就绪：占位 + 只读 + 不写回，扫描完成后自动刷新（需求 4.6.4）
      startSymbolScan(projectRoot)
      return pendingResult(request)
    }
    const target = findCsFieldTarget(index, request.name)
    if (!target) {
      return errorResult(
        request.key,
        'symbol-not-found',
        `找不到符号：${request.name}`,
        'C# 按全限定名（命名空间 + 类型 + 成员）在项目内 .cs 文件中查找'
      )
    }

    let file
    try {
      file = await readTextFile(target.filePath)
    } catch {
      return errorResult(request.key, 'file-not-found', `源文件读取失败：${target.filePath}`)
    }

    const located = locateCsFieldInFile(file.content, target.typeName, target.memberName)
    if (!located.ok) {
      return errorResult(
        request.key,
        'symbol-not-found',
        located.reason === 'type-not-found'
          ? `找不到类型：${target.typeName}`
          : `找不到字段 / 属性的初始值：${request.name}`,
        located.reason === 'member-not-found'
          ? '无初始值（由构造函数赋值）或声明形态超出轻量解析能力的字段不支持文档内改值（需求 4.6.3）'
          : undefined
      )
    }

    return literalToResult(request, {
      resolvedPath: target.filePath,
      resolvedName: `${target.typeName}.${target.memberName}`,
      mtimeMs: file.mtimeMs,
      literal: located.member.literal,
      declaredType: located.member.typeText
    })
  }

  // JS / TS：path + name（需求 4.6.1 / DECISIONS #153）
  if (!request.path) {
    return errorResult(request.key, 'bad-attributes', 'JS/TS 关联必须写 path 属性', '需求 4.6.1：用 path 定位模块文件，path 必填')
  }
  const abs = resolveInProject(projectRoot, request.path)
  if (!abs) {
    return errorResult(request.key, 'bad-attributes', `path 越出项目根目录：${request.path}`)
  }
  let file
  try {
    file = await readTextFile(abs)
  } catch {
    return errorResult(request.key, 'file-not-found', `文件不存在：${request.path}`, abs)
  }
  const module = parseJsModule(file.content)
  const located = locateJsField(module, request.name)
  if (!located) {
    return errorResult(
      request.key,
      'symbol-not-found',
      `找不到导出符号：${request.name}`,
      'JS/TS 的 name 是「导出对象名.成员名」，也支持直接写 export const 的名字'
    )
  }
  return literalToResult(request, {
    resolvedPath: abs,
    resolvedName: located.owner,
    mtimeMs: file.mtimeMs,
    literal: located.literal,
    declaredType: located.declaredType
  })
}

export async function loadLinks(payload: {
  docPath: string
  projectRoot: string | null
  requests: LinkRequest[]
}): Promise<LinkResult[]> {
  const root = payload.projectRoot
  const results: LinkResult[] = []
  for (const request of payload.requests) {
    if (!root) {
      results.push(errorResult(request.key, 'no-project-root', '尚未确定项目根目录，无法解析相对路径'))
      continue
    }
    if (request.tag === 'linkfile') {
      results.push(await loadFileLink(request, root))
      continue
    }
    if (request.tag === 'linkfield') {
      results.push(await loadFieldLink(request, root))
      continue
    }
    if (request.tag === 'linkclass' || request.tag === 'linkstruct' || request.tag === 'linkenum') {
      results.push(await loadCodeLink(request, root))
      continue
    }
    results.push(
      errorResult(request.key, 'unsupported-tag', `未知关联标签：<${request.tag}>`)
    )
  }
  return results
}

export async function applySync(payload: ApplyPayload): Promise<ApplyResult> {
  const items: ApplyItemResult[] = []
  const errors: string[] = []
  const root = resolve(payload.projectRoot)

  const fail = (key: string, code: ApplyItemResult['code'], message: string) => {
    items.push({ key, ok: false, code, message })
    errors.push(message)
  }

  // 1) linkfile：整文件覆盖（需求 7.3）
  for (const op of payload.files) {
    const abs = resolveInProject(root, op.path)
    if (!abs) {
      fail(op.key, 'io-error', `path 越出项目根目录：${op.path}`)
      continue
    }
    try {
      const current = await readTextFile(abs)
      if (op.expectedMtimeMs && current.mtimeMs !== op.expectedMtimeMs) {
        fail(op.key, 'conflict', `文件在编辑期间被外部修改，已跳过写回：${op.path}（需求 7.4）`)
        continue
      }
      const mtimeMs = await writeTextFileAtomic(abs, op.content)
      items.push({ key: op.key, ok: true, mtimeMs })
    } catch (error) {
      fail(op.key, 'io-error', `写回失败：${op.path}（${(error as Error).message}）`)
    }
  }

  // 2) linkclass / linkstruct / linkenum：只替换符号定义区间（需求 5.6~5.8 / 7.3）
  for (const op of payload.codes ?? []) {
    try {
      if (!op.content.trim()) {
        fail(op.key, 'type-invalid', `代码块不能为空：${op.name}`)
        continue
      }
      if (isJsLang(op.lang)) {
        if (op.symbolKind !== 'class') {
          fail(op.key, 'kind-mismatch', `JS/TS 没有 ${op.symbolKind}：${op.name}`)
          continue
        }
        if (!op.path) {
          fail(op.key, 'io-error', `JS/TS 关联缺少 path：${op.name}`)
          continue
        }
        const abs = resolveInProject(root, op.path)
        if (!abs) {
          fail(op.key, 'io-error', `path 越出项目根目录：${op.path}`)
          continue
        }
        const current = await readTextFile(abs)
        if (op.expectedMtimeMs && current.mtimeMs !== op.expectedMtimeMs) {
          fail(op.key, 'conflict', `源文件在编辑期间被外部修改，已跳过写回：${op.path}（需求 7.4）`)
          continue
        }
        const located = locateJsClass(parseJsModule(current.content), op.name)
        if (!located) {
          fail(op.key, 'symbol-not-found', `找不到导出的类：${op.name}`)
          continue
        }
        const next =
          current.content.slice(0, located.start) + op.content + current.content.slice(located.end)
        const mtimeMs = await writeTextFileAtomic(abs, next)
        items.push({ key: op.key, ok: true, mtimeMs })
        continue
      }

      const index = readyIndex(root)
      if (!index) {
        fail(op.key, 'not-ready', `符号表尚未就绪，已跳过写回：${op.name}（需求 4.6.4）`)
        continue
      }
      const entry = index.entries.get(op.name)
      if (!entry) {
        fail(op.key, 'symbol-not-found', `找不到类型：${op.name}`)
        continue
      }
      const current = await readTextFile(entry.filePath)
      if (op.expectedMtimeMs && current.mtimeMs !== op.expectedMtimeMs) {
        fail(op.key, 'conflict', `源文件在编辑期间被外部修改，已跳过写回：${op.name}（需求 7.4）`)
        continue
      }
      const type = findCsType(parseCsFile(current.content), entry.typeName)
      if (!type) {
        fail(op.key, 'symbol-not-found', `找不到类型：${op.name}`)
        continue
      }
      const allowed = CODE_KIND[op.symbolKind]
      if (!allowed.includes(type.kind)) {
        fail(op.key, 'kind-mismatch', `目标符号 ${type.fullName} 是 ${type.kind}，与 ${op.symbolKind} 不符`)
        continue
      }
      const next = current.content.slice(0, type.start) + op.content + current.content.slice(type.end)
      const mtimeMs = await writeTextFileAtomic(entry.filePath, next)
      items.push({ key: op.key, ok: true, mtimeMs })
    } catch (error) {
      fail(op.key, 'io-error', `写回失败：${op.name}（${(error as Error).message}）`)
    }
  }
  // 写回只改内容不改符号名：符号表保持 ready，避免保存后整屏闪「解析中」

  // 3) linkfield：只替换初始值字面量（需求 4.6.3）
  for (const op of payload.fields) {
    try {
      if (op.lang === 'c#') {
        const index = readyIndex(root)
        if (!index) {
          fail(op.key, 'not-ready', `符号表尚未就绪，已跳过写回：${op.name}（需求 4.6.4）`)
          continue
        }
        const target = findCsFieldTarget(index, op.name)
        if (!target) {
          fail(op.key, 'symbol-not-found', `找不到符号：${op.name}`)
          continue
        }

        const current = await readTextFile(target.filePath)
        if (op.expectedMtimeMs && current.mtimeMs !== op.expectedMtimeMs) {
          fail(op.key, 'conflict', `源文件在编辑期间被外部修改，已跳过写回：${op.name}（需求 7.4）`)
          continue
        }
        const located = locateCsFieldInFile(current.content, target.typeName, target.memberName)
        if (!located.ok) {
          fail(op.key, 'symbol-not-found', `找不到字段 / 属性的初始值：${op.name}`)
          continue
        }
        const rewritten = rewriteLiteral(
          current.content,
          located.member.literal,
          op.literalKind,
          op.rawValue,
          op.quote,
          { declaredType: op.declaredType ?? located.member.typeText }
        )
        if (!rewritten.ok) {
          fail(op.key, 'type-invalid', `${op.name}：${rewritten.message}`)
          continue
        }
        const mtimeMs = await writeTextFileAtomic(target.filePath, rewritten.content)
        items.push({ key: op.key, ok: true, mtimeMs })
        continue
      }

      if (!op.path) {
        fail(op.key, 'io-error', `JS/TS 关联缺少 path：${op.name}`)
        continue
      }
      const abs = resolveInProject(root, op.path)
      if (!abs) {
        fail(op.key, 'io-error', `path 越出项目根目录：${op.path}`)
        continue
      }
      const current = await readTextFile(abs)
      if (op.expectedMtimeMs && current.mtimeMs !== op.expectedMtimeMs) {
        fail(op.key, 'conflict', `源文件在编辑期间被外部修改，已跳过写回：${op.path}（需求 7.4）`)
        continue
      }
      const module = parseJsModule(current.content)
      const located = locateJsField(module, op.name)
      if (!located) {
        fail(op.key, 'symbol-not-found', `找不到导出符号：${op.name}`)
        continue
      }
      const rewritten = rewriteLiteral(
        current.content,
        located.literal,
        op.literalKind,
        op.rawValue,
        op.quote,
        { allowKindChange: true }
      )
      if (!rewritten.ok) {
        fail(op.key, 'type-invalid', `${op.name}：${rewritten.message}`)
        continue
      }
      const mtimeMs = await writeTextFileAtomic(abs, rewritten.content)
      items.push({ key: op.key, ok: true, mtimeMs })
    } catch (error) {
      fail(op.key, 'io-error', `写回失败：${op.name}（${(error as Error).message}）`)
    }
  }

  return { ok: errors.length === 0, items, errors }
}

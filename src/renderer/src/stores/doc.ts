/**
 * 单个 .codingdoc 的会话状态（从原来的单文档 session 抽出来，供多标签复用）
 *
 * 关键点（任务书四）：
 * - 手动保存：编辑只进内存待写区，用户点保存才写盘；
 * - readwrite="r" 一律不产生写回；
 * - 读取永远从真实文件来（文件 → 文档），文档不复制代码。
 */
import { computed, reactive, ref, watch, type ComputedRef, type Ref } from 'vue'
import { parseDocument } from '@shared/doc/parser'
import { collectLinkRequests } from '@shared/doc/links'
import {
  applyInlineStyle as applyInlineStyleEdit,
  insertSkeleton as insertSkeletonEdit,
  insertText as insertTextEdit,
  setBlockAsCode as setBlockAsCodeEdit,
  setBlockRuns as setBlockRunsEdit,
  setBlockTag as setBlockTagEdit,
  setElementAttrs as setElementAttrsEdit,
  removeEmptyBlock as removeEmptyBlockEdit,
  mergeWithPrevBlock as mergeWithPrevBlockEdit,
  indentListItem as indentListItemEdit,
  insertTableRow as insertTableRowEdit,
  insertTableColumn as insertTableColumnEdit,
  removeTableRow as removeTableRowEdit,
  removeTableColumn as removeTableColumnEdit,
  insertTableRowAt as insertTableRowAtEdit,
  insertTableColumnAt as insertTableColumnAtEdit,
  moveTableRow as moveTableRowEdit,
  moveTableColumn as moveTableColumnEdit,
  removeTableRowAt as removeTableRowAtEdit,
  removeTableColumnAt as removeTableColumnAtEdit,
  removeTable as removeTableEdit,
  removeElement as removeElementEdit,
  setElementRaw as setElementRawEdit,
  setInlineCode as setInlineCodeEdit,
  splitBlock as splitBlockEdit,
  toggleList as toggleListEdit,
  type EditOutcome,
  type InlineRun,
  type TxtStyle
} from '@shared/doc/edit'
import {
  classifyInputLiteral,
  validateForCsType,
  validateLiteralValue,
  type InputLiteralValidation
} from '@shared/code/literal'
import type {
  CodeLang,
  LinkRequest,
  LinkResult,
  LiteralKind,
  ParsedDoc,
  RootState
} from '@shared/types'

/** 三种模式（需求 4.1）：源代码 / 编辑 / 阅读 */
export type EditorMode = 'source' | 'edit' | 'read'

/** 表格右键菜单的 11 种操作（DECISIONS #94） */
export type TableAction =
  | 'insertRowAbove' | 'insertRowBelow'
  | 'insertColLeft' | 'insertColRight'
  | 'moveRowUp' | 'moveRowDown'
  | 'moveColLeft' | 'moveColRight'
  | 'removeRow' | 'removeCol' | 'removeTable'

/** 编辑模式要求把光标放到某个块内（结构变化后由渲染层执行） */
export interface CaretRequest {
  nodeStart: number
  from: number
  to: number
  token: number
}

export interface FieldEdit {
  key: string
  name: string
  path?: string
  lang: CodeLang
  literalKind: LiteralKind
  quote?: string
  /** C# 声明类型；JS 为空（类型由输入推导） */
  declaredType?: string
  /** 写回时用的规范值（字符串不含引号） */
  value: string
  /** 胶囊输入框里显示的原样文本（JS 需要保留用户输入的引号） */
  display?: string
  mtimeMs: number
  error?: string
}

export interface FileEdit {
  key: string
  path: string
  content: string
  mtimeMs: number
}

/** 类 / 结构体 / 枚举的待写回代码块（需求 7.3：局部替换） */
export interface CodeEdit {
  key: string
  path?: string
  name: string
  lang: CodeLang
  symbolKind: 'class' | 'struct' | 'enum'
  content: string
  mtimeMs: number
}

export interface DocState {
  path: string
  name: string
  source: string
  savedSource: string
  mode: EditorMode
  status: 'loading' | 'ready' | 'error'
  error: string
  rootPath: string | null
  rootIsFallback: boolean
  rootResolved: boolean
  links: Record<string, LinkResult>
  fieldEdits: Record<string, FieldEdit>
  fileEdits: Record<string, FileEdit>
  codeEdits: Record<string, CodeEdit>
  problems: string[]
  loadingLinks: boolean
  toast: string
  /** 导出产物与文档版本是否一致（需求 6.7.4） */
  exportStale: boolean
  exportStaleMessage: string
}

export interface DocSession {
  state: DocState
  parsed: ComputedRef<ParsedDoc>
  requests: ComputedRef<LinkRequest[]>
  requestMap: ComputedRef<Record<string, LinkRequest>>
  dirty: ComputedRef<boolean>
  pendingCount: ComputedRef<number>
  /** 编辑模式才允许改文本 / 结构 / 数值（需求 4.1 / 4.9） */
  editing: ComputedRef<boolean>
  canUndo: ComputedRef<boolean>
  canRedo: ComputedRef<boolean>
  caret: Ref<CaretRequest | null>
  loadContent(): Promise<boolean>
  /** 只用缓存里的项目根（不弹窗），供重启恢复时把资源管理器根收拢 */
  primeRoot(): Promise<boolean>
  /** 关联读取过就跳过；恢复出来的标签第一次激活时补读 */
  ensureLinks(): Promise<void>
  loadRoot(): Promise<void>
  applyRoot(root: RootState): void
  reloadLinks(): Promise<void>
  save(): Promise<boolean>
  refreshExportStale(): Promise<void>
  changeRoot(): Promise<void>
  setSource(value: string): void
  setMode(mode: EditorMode): void
  setFieldValue(key: string, value: string): void
  setFileContent(key: string, content: string): void
  /** 类 / 结构体 / 枚举代码块的待写回内容（需求 7.3 局部替换） */
  setCodeContent(key: string, content: string): void

  /* ---- 编辑模式（需求 4.9）：全部先改 AST 再序列化回源码 ---- */
  setBlockRuns(nodeStart: number, runs: InlineRun[]): EditOutcome | null
  styleSelection(nodeStart: number, from: number, to: number, patch: TxtStyle): EditOutcome | null
  setBlockTag(nodeStart: number, tag: string): EditOutcome | null
  setBlockCode(nodeStart: number, lang?: string): EditOutcome | null
  toggleList(nodeStart: number, kind: 'ul' | 'ol'): EditOutcome | null
  splitBlock(nodeStart: number, offset: number): EditOutcome | null
  /** 空行按 Backspace：删掉该空块，光标回上一块末尾 */
  removeEmptyBlock(nodeStart: number): EditOutcome | null
  /** 非空块块首按 Backspace：并入紧邻的上一块，光标落接缝处 */
  mergeWithPrevBlock(nodeStart: number): EditOutcome | null
  /** 列表项 Tab：缩进成上一个兄弟项的子列表（DECISIONS #118） */
  indentListItem(nodeStart: number): EditOutcome | null
  /** 表格按索引增删行列的底层方法（DECISIONS #92）；UI 入口是右键菜单的 tableAction（#94） */
  insertTableRow(nodeStart: number): EditOutcome | null
  insertTableColumn(nodeStart: number): EditOutcome | null
  removeTableRow(nodeStart: number, rowIndex: number): EditOutcome | null
  removeTableColumn(nodeStart: number, colIndex: number): EditOutcome | null
  /** 表格右键菜单操作（DECISIONS #94）：cellStart 是右键单元格的偏移 */
  tableAction(cellStart: number, action: TableAction): EditOutcome | null
  /** datadef / datatable 的正文（DSL / XML 表格）整段写回，只替换该节点 raw 区间 */
  setElementRaw(nodeStart: number, raw: string): EditOutcome | null
  /** 删除整个元素（datatable 右键「删除该表格」，DECISIONS #142） */
  removeElement(nodeStart: number): EditOutcome | null
  setInlineCode(nodeStart: number, from: number, to: number): EditOutcome | null
  /** 悬浮卡里改 linkfield 的 name / path / lang / readwrite：写回文档标签属性并立即重新定位 */
  updateLinkfieldAttrs(nodeStart: number, patch: Record<string, string | null>): Promise<boolean>
  /** linkfile 头部改 path / lang：写回文档标签属性、丢弃旧目标的待写、立即重新定位 */
  updateLinkAttrs(nodeStart: number, patch: Record<string, string | null>): Promise<boolean>
  /** 通用标签属性写回（datadef / datatable 的 lang / locked 等） */
  updateElementAttrs(nodeStart: number, patch: Record<string, string | null>): Promise<boolean>
  insertText(nodeStart: number, offset: number, text: string): EditOutcome | null
  insertSnippet(
    snippet: string,
    target: { nodeStart: number; offset: number } | null,
    inline?: boolean
  ): EditOutcome | null
  undo(): boolean
  redo(): boolean
  requestCaret(nodeStart: number, from: number, to?: number): void

  dispose(): void
}

const api = () => window.codingdoc

export function baseName(path: string): string {
  const parts = path.split(/[\\/]/)
  return parts[parts.length - 1] || path
}

export function createDocSession(path: string): DocSession {
  const state = reactive<DocState>({
    path,
    name: baseName(path),
    source: '',
    savedSource: '',
    mode: 'read',
    status: 'loading',
    error: '',
    rootPath: null,
    rootIsFallback: false,
    rootResolved: false,
    links: {},
    fieldEdits: {},
    fileEdits: {},
    codeEdits: {},
    problems: [],
    loadingLinks: false,
    toast: '',
    exportStale: false,
    exportStaleMessage: ''
  })

  const parsed = computed(() => parseDocument(state.source))
  const requests = computed(() => collectLinkRequests(parsed.value))
  const requestMap = computed(() => {
    const map: Record<string, LinkRequest> = {}
    for (const request of requests.value) map[request.key] = request
    return map
  })
  const pendingCount = computed(
    () =>
      Object.keys(state.fieldEdits).length +
      Object.keys(state.fileEdits).length +
      Object.keys(state.codeEdits).length
  )
  const dirty = computed(
    () => state.status === 'ready' && (state.source !== state.savedSource || pendingCount.value > 0)
  )
  const editing = computed(() => state.mode === 'edit')

  /* ---- 撤销 / 重做：只记录源码快照，编辑模式内部使用（需求 4.9.1） ---- */
  interface HistoryEntry {
    source: string
    kind: 'text' | 'struct'
    at: number
  }
  const history = reactive<{ entries: HistoryEntry[]; index: number }>({ entries: [], index: -1 })
  const canUndo = computed(() => history.index > 0)
  const canRedo = computed(() => history.index >= 0 && history.index < history.entries.length - 1)

  const caret = ref<CaretRequest | null>(null)
  let caretToken = 0

  function resetHistory(source: string): void {
    history.entries = source === '' ? [] : [{ source, kind: 'struct', at: 0 }]
    history.index = history.entries.length - 1
  }

  function pushHistory(source: string, kind: 'text' | 'struct'): void {
    const last = history.entries[history.index]
    const now = Date.now()
    // 连续输入合并成一次撤销，避免一键一字
    if (
      kind === 'text' &&
      last?.kind === 'text' &&
      now - last.at < 900 &&
      history.index === history.entries.length - 1
    ) {
      last.source = source
      last.at = now
      return
    }
    history.entries = history.entries.slice(0, history.index + 1)
    history.entries.push({ source, kind, at: now })
    if (history.entries.length > 200) history.entries.shift()
    history.index = history.entries.length - 1
  }

  /** 关联请求的「身份」：不含 key（key 是节点起始偏移，前面文本一变就会变） */
  function requestSig(request: LinkRequest): string {
    return `${request.tag}:${request.path ?? ''}:${request.name ?? ''}:${request.lang ?? ''}:${request.readwrite}`
  }

  /**
   * 源码变了但关联标签本身没变时，把已读到的结果 / 待写区从旧节点偏移迁到新偏移。
   * 否则在前面段落里输入一个字，后面 linkfile 的 key 就取不到值，Monaco 会先卸载再挂载（闪烁）。
   */
  function remapLinkKeys(before: Array<{ key: string; sig: string }>): void {
    if (before.length === 0) return
    const after = requests.value
    if (after.length === 0) return
    const used = new Set<number>()
    const map = new Map<string, string>()
    for (const next of after) {
      const index = before.findIndex((item, i) => !used.has(i) && item.sig === requestSig(next))
      if (index < 0) continue
      used.add(index)
      if (before[index].key !== next.key) map.set(before[index].key, next.key)
    }
    if (map.size === 0) return
    const move = <T>(record: Record<string, T>): void => {
      for (const [oldKey, value] of Object.entries(record)) {
        const nextKey = map.get(oldKey)
        if (!nextKey) continue
        delete record[oldKey]
        record[nextKey] = value
      }
    }
    move(state.links)
    move(state.fieldEdits)
    move(state.fileEdits)
    move(state.codeEdits)
  }

  /** 源码赋值统一入口：先记旧 key，赋值后立刻迁移，组件渲染时不会看到「关联丢失」的瞬间 */
  function assignSource(next: string): void {
    if (next === state.source) return
    const before = requests.value.map((request) => ({ key: request.key, sig: requestSig(request) }))
    state.source = next
    remapLinkKeys(before)
  }

  function commit(outcome: EditOutcome | null, kind: 'text' | 'struct'): EditOutcome | null {
    if (!outcome) return null
    if (!outcome.changed) return outcome
    // 会话可能没有走 loadContent（测试 / 恢复中的标签），这里补一个基线快照
    if (history.entries.length === 0) {
      history.entries = [{ source: state.source, kind: 'struct', at: 0 }]
      history.index = 0
    }
    pushHistory(outcome.source, kind)
    assignSource(outcome.source)
    return outcome
  }

  function requestCaret(nodeStart: number, from: number, to = from): void {
    caret.value = { nodeStart, from, to, token: ++caretToken }
  }

  let lastSignature = ''
  let reloadTimer: number | undefined
  let disposed = false
  let linksLoaded = false

  function pruneEdits(): number {
    let dropped = 0
    for (const key of Object.keys(state.fieldEdits)) {
      const result = state.links[key]
      if (!result || !result.ok || result.kind !== 'field') {
        delete state.fieldEdits[key]
        dropped++
        continue
      }
      const edit = state.fieldEdits[key]
      // 值相同且类型也相同才算「改回原样」（JS 允许换类型，值相同也要保留）
      if (!edit.error && edit.value === result.value && edit.literalKind === result.literalKind) {
        delete state.fieldEdits[key]
        continue
      }
      if (!edit.error) edit.mtimeMs = result.mtimeMs
    }
    for (const key of Object.keys(state.fileEdits)) {
      const result = state.links[key]
      if (!result || !result.ok || result.kind !== 'file') {
        delete state.fileEdits[key]
        dropped++
        continue
      }
      if (state.fileEdits[key].content === result.content) delete state.fileEdits[key]
    }
    for (const key of Object.keys(state.codeEdits)) {
      const result = state.links[key]
      if (!result || !result.ok || result.kind !== 'code') {
        delete state.codeEdits[key]
        dropped++
        continue
      }
      if (state.codeEdits[key].content === result.code) delete state.codeEdits[key]
    }
    return dropped
  }

  async function reloadLinks(): Promise<void> {
    if (disposed) return
    if (!state.rootResolved) return
    const reqs = requests.value
    state.loadingLinks = true
    try {
      const results =
        reqs.length === 0
          ? []
          : await api().loadLinks({
              docPath: state.path,
              projectRoot: state.rootPath,
              requests: reqs
            })
      const map: Record<string, LinkResult> = {}
      for (const result of results) map[result.key] = result
      state.links = map
      linksLoaded = true
      const dropped = pruneEdits()
      if (dropped > 0) {
        state.problems = [`文档结构已变化，${dropped} 处未保存的关联改动被丢弃，请重新编辑`]
      }
    } catch (error) {
      state.problems = [`读取关联失败：${(error as Error).message}`]
    } finally {
      state.loadingLinks = false
    }
  }

  function applyRoot(root: RootState): void {
    state.rootPath = root.rootPath
    state.rootIsFallback = root.isFallback
    state.rootResolved = true
    if (root.isFallback) {
      state.toast = '未选择项目根目录，已使用文档所在目录兜底（可在「项目 → 修改项目根目录」更改）'
    } else if (root.reason) {
      state.toast = root.reason
    }
  }

  async function loadContent(): Promise<boolean> {
    state.status = 'loading'
    state.error = ''
    try {
      const doc = await api().readDocument(state.path)
      state.source = doc.content
      state.savedSource = doc.content
      state.status = 'ready'
      resetHistory(doc.content)
      return true
    } catch (error) {
      state.status = 'error'
      state.error = `读取失败：${(error as Error).message}`
      return false
    }
  }

  /** 只查缓存，不弹窗：重启恢复时先收拢资源管理器根，真正打开时再走弹窗 */
  async function primeRoot(): Promise<boolean> {
    if (disposed) return false
    try {
      const root = await api().resolveRoot(state.path)
      if (root.needsConfirm) return false
      applyRoot(root)
      return true
    } catch {
      return false
    }
  }

  /** 项目根：缓存命中直接用；未命中就弹「选择项目根目录」（需求 4.3） */
  async function loadRoot(): Promise<void> {
    if (disposed) return
    const root = await api().resolveRoot(state.path)
    if (root.needsConfirm) {
      const confirmed = await api().showRootDialog(state.path, root.suggested)
      applyRoot(confirmed)
    } else {
      applyRoot(root)
    }
    await reloadLinks()
  }

  async function ensureLinks(): Promise<void> {
    if (linksLoaded || !state.rootResolved) return
    await reloadLinks()
  }

  async function refreshExportStale(): Promise<void> {
    if (!state.rootPath || state.status !== 'ready') return
    const result = await api().checkExportStale({
      docPath: state.path,
      projectRoot: state.rootPath,
      content: state.source
    })
    state.exportStale = result.stale
    state.exportStaleMessage = result.message ?? ''
  }

  async function save(): Promise<boolean> {
    if (state.status !== 'ready') return false
    state.problems = []
    const invalid = Object.values(state.fieldEdits).filter((edit) => edit.error)
    if (invalid.length > 0) {
      state.problems = invalid.map((edit) => `${edit.name}：${edit.error}`)
      return false
    }

    const hasWrites = pendingCount.value > 0
    if (hasWrites && !state.rootPath) {
      state.problems = ['尚未确定项目根目录，无法同步写回']
      return false
    }

    if (state.source !== state.savedSource) {
      const saved = await api().saveDocument(state.path, state.source)
      if (!saved.ok) {
        state.problems = [`保存文档失败：${saved.message ?? '未知错误'}`]
        return false
      }
      state.savedSource = state.source
      if (saved.exportErrors?.length) state.problems.push(...saved.exportErrors.map((item) => `导出失败：${item}`))
      if (saved.exportedFiles?.length) state.toast = `已保存并导出 ${saved.exportedFiles.join('、')}`
    }

    let linksReloaded = false
    if (hasWrites && state.rootPath) {
      const fields = Object.values(state.fieldEdits).map((edit) => ({
        key: edit.key,
        path: edit.path,
        name: edit.name,
        lang: edit.lang,
        literalKind: edit.literalKind,
        rawValue: edit.value,
        quote: edit.quote,
        declaredType: edit.declaredType,
        expectedMtimeMs: edit.mtimeMs
      }))
      const files = Object.values(state.fileEdits).map((edit) => ({
        key: edit.key,
        path: edit.path,
        content: edit.content,
        expectedMtimeMs: edit.mtimeMs
      }))
      const codes = Object.values(state.codeEdits).map((edit) => ({
        key: edit.key,
        path: edit.path,
        name: edit.name,
        lang: edit.lang,
        symbolKind: edit.symbolKind,
        content: edit.content,
        expectedMtimeMs: edit.mtimeMs
      }))

      const result = await api().applySync({
        docPath: state.path,
        projectRoot: state.rootPath,
        fields,
        files,
        codes
      })
      if (!result.ok) state.problems = result.errors
      // 先 reloadLinks 刷新 links，再清待写区：否则中间态会让 Monaco 的值回退到旧内容并重置光标到 1:1（DECISIONS #137）
      await reloadLinks()
      linksReloaded = true
      for (const item of result.items) {
        if (!item.ok) continue
        delete state.fieldEdits[item.key]
        delete state.fileEdits[item.key]
        delete state.codeEdits[item.key]
      }
    }

    if (!linksReloaded) await reloadLinks()
    await refreshExportStale()
    if (state.problems.length === 0) {
      state.toast = `已保存 ${new Date().toLocaleTimeString('zh-CN', { hour12: false })}`
    }
    return state.problems.length === 0
  }

  async function changeRoot(): Promise<void> {
    const next = await api().changeRoot(state.path)
    if (!next) return
    applyRoot(next)
    await reloadLinks()
    state.toast = `项目根已更新：${next.rootPath ?? ''}`
  }

  function setSource(value: string): void {
    if (value === state.source) return
    // 源代码模式改文本也算一步：入栈而不是清空，保证「切模式不清栈、只有重新加载才清」
    if (history.entries.length === 0) {
      history.entries = [{ source: state.source, kind: 'struct', at: 0 }]
      history.index = 0
    }
    pushHistory(value, 'text')
    assignSource(value)
  }

  function setMode(mode: EditorMode): void {
    state.mode = mode
  }

  function setFieldValue(key: string, value: string): void {
    const result = state.links[key]
    const request = requestMap.value[key]
    if (!result || !result.ok || result.kind !== 'field') return
    if (!request || !request.lang) return
    if (!result.editable) return

    // C# 按字段声明类型校验；JS 由输入推导类型（需求 5.9.1）
    const validation: InputLiteralValidation =
      request.lang === 'c#'
        ? result.declaredType
          ? validateForCsType(result.declaredType, value)
          : validateLiteralValue(result.literalKind, value)
        : classifyInputLiteral(value)
    const edit: FieldEdit = {
      key,
      name: result.resolvedName,
      path: request.path,
      lang: request.lang,
      literalKind: validation.kind ?? result.literalKind,
      quote: validation.quote ?? result.quote,
      declaredType: result.declaredType,
      value: validation.value ?? value,
      // C# 的字符串字段在胶囊里显示纯文本；JS 要保留用户输入的引号（否则打着打着引号就没了）
      display: request.lang === 'c#' ? (validation.value ?? value) : value,
      mtimeMs: result.mtimeMs
    }
    if (!validation.ok) {
      edit.error = validation.message
      edit.value = value
      edit.display = value
      state.fieldEdits[key] = edit
      return
    }
    if (edit.value === result.value && edit.literalKind === result.literalKind) {
      delete state.fieldEdits[key]
      return
    }
    state.fieldEdits[key] = edit
  }

  function setCodeContent(key: string, content: string): void {
    const result = state.links[key]
    const request = requestMap.value[key]
    if (!result || !result.ok || result.kind !== 'code') return
    if (!request || !request.lang) return
    if (content === result.code) {
      delete state.codeEdits[key]
      return
    }
    state.codeEdits[key] = {
      key,
      path: request.path,
      name: request.name ?? '',
      lang: request.lang,
      symbolKind: result.symbolKind,
      content,
      mtimeMs: result.mtimeMs
    }
  }

  function setFileContent(key: string, content: string): void {
    const result = state.links[key]
    const request = requestMap.value[key]
    if (!result || !result.ok || result.kind !== 'file') return
    if (!request || !request.path) return
    if (content === result.content) {
      delete state.fileEdits[key]
      return
    }
    state.fileEdits[key] = { key, path: request.path, content, mtimeMs: result.mtimeMs }
  }

  /* ------------------------------------------------------------------ *
   * 编辑模式（需求 4.9）：一律「先改 AST，再序列化回源码」
   * 只读模式 / 源代码模式下这些方法不会被调用（UI 已做门禁）。
   * ------------------------------------------------------------------ */

  function guardEdit(): boolean {
    return state.status === 'ready' && state.mode === 'edit'
  }

  function setBlockRuns(nodeStart: number, runs: InlineRun[]): EditOutcome | null {
    if (!guardEdit()) return null
    return commit(setBlockRunsEdit(state.source, parsed.value, nodeStart, runs), 'text')
  }

  function styleSelection(
    nodeStart: number,
    from: number,
    to: number,
    patch: TxtStyle
  ): EditOutcome | null {
    if (!guardEdit()) return null
    return commit(applyInlineStyleEdit(state.source, parsed.value, nodeStart, from, to, patch), 'struct')
  }

  function setBlockTag(nodeStart: number, tag: string): EditOutcome | null {
    if (!guardEdit()) return null
    return commit(setBlockTagEdit(state.source, parsed.value, nodeStart, tag), 'struct')
  }

  function setBlockCode(nodeStart: number, lang = 'text'): EditOutcome | null {
    if (!guardEdit()) return null
    return commit(setBlockAsCodeEdit(state.source, parsed.value, nodeStart, lang), 'struct')
  }

  function toggleList(nodeStart: number, kind: 'ul' | 'ol'): EditOutcome | null {
    if (!guardEdit()) return null
    return commit(toggleListEdit(state.source, parsed.value, nodeStart, kind), 'struct')
  }

  function splitBlock(nodeStart: number, offset: number): EditOutcome | null {
    if (!guardEdit()) return null
    return commit(splitBlockEdit(state.source, parsed.value, nodeStart, offset), 'struct')
  }

  function removeEmptyBlock(nodeStart: number): EditOutcome | null {
    if (!guardEdit()) return null
    return commit(removeEmptyBlockEdit(state.source, parsed.value, nodeStart), 'struct')
  }

  function mergeWithPrevBlock(nodeStart: number): EditOutcome | null {
    if (!guardEdit()) return null
    return commit(mergeWithPrevBlockEdit(state.source, parsed.value, nodeStart), 'struct')
  }

  function indentListItem(nodeStart: number): EditOutcome | null {
    if (!guardEdit()) return null
    return commit(indentListItemEdit(state.source, parsed.value, nodeStart), 'struct')
  }

  function insertTableRow(nodeStart: number): EditOutcome | null {
    if (!guardEdit()) return null
    return commit(insertTableRowEdit(state.source, parsed.value, nodeStart), 'struct')
  }

  function insertTableColumn(nodeStart: number): EditOutcome | null {
    if (!guardEdit()) return null
    return commit(insertTableColumnEdit(state.source, parsed.value, nodeStart), 'struct')
  }

  function removeTableRow(nodeStart: number, rowIndex: number): EditOutcome | null {
    if (!guardEdit()) return null
    return commit(removeTableRowEdit(state.source, parsed.value, nodeStart, rowIndex), 'struct')
  }

  function removeTableColumn(nodeStart: number, colIndex: number): EditOutcome | null {
    if (!guardEdit()) return null
    return commit(removeTableColumnEdit(state.source, parsed.value, nodeStart, colIndex), 'struct')
  }

  /** 表格右键菜单统一入口：按 cellStart 定位行列后分发到具体结构化操作 */
  function tableAction(cellStart: number, action: TableAction): EditOutcome | null {
    if (!guardEdit()) return null
    const src = state.source
    const p = parsed.value
    let outcome: EditOutcome
    switch (action) {
      case 'insertRowAbove': outcome = insertTableRowAtEdit(src, p, cellStart, 'above'); break
      case 'insertRowBelow': outcome = insertTableRowAtEdit(src, p, cellStart, 'below'); break
      case 'insertColLeft': outcome = insertTableColumnAtEdit(src, p, cellStart, 'left'); break
      case 'insertColRight': outcome = insertTableColumnAtEdit(src, p, cellStart, 'right'); break
      case 'moveRowUp': outcome = moveTableRowEdit(src, p, cellStart, 'up'); break
      case 'moveRowDown': outcome = moveTableRowEdit(src, p, cellStart, 'down'); break
      case 'moveColLeft': outcome = moveTableColumnEdit(src, p, cellStart, 'left'); break
      case 'moveColRight': outcome = moveTableColumnEdit(src, p, cellStart, 'right'); break
      case 'removeRow': outcome = removeTableRowAtEdit(src, p, cellStart); break
      case 'removeCol': outcome = removeTableColumnAtEdit(src, p, cellStart); break
      case 'removeTable': outcome = removeTableEdit(src, p, cellStart); break
    }
    return commit(outcome, 'struct')
  }

  function setElementRaw(nodeStart: number, raw: string): EditOutcome | null {
    if (!guardEdit()) return null
    return commit(setElementRawEdit(state.source, parsed.value, nodeStart, raw), 'struct')
  }

  function removeElement(nodeStart: number): EditOutcome | null {
    if (!guardEdit()) return null
    return commit(removeElementEdit(state.source, parsed.value, nodeStart), 'struct')
  }

  function setInlineCode(nodeStart: number, from: number, to: number): EditOutcome | null {
    if (!guardEdit()) return null
    return commit(setInlineCodeEdit(state.source, parsed.value, nodeStart, from, to), 'struct')
  }

  async function updateLinkfieldAttrs(
    nodeStart: number,
    patch: Record<string, string | null>
  ): Promise<boolean> {
    if (!guardEdit()) return false
    const outcome = commit(setElementAttrsEdit(state.source, parsed.value, nodeStart, patch), 'struct')
    if (!outcome?.changed) return false
    // 属性变了要立刻重定位关联；先刷新签名，避免防抖 watcher 再重复读一次
    lastSignature = linkSignature()
    await reloadLinks()
    return true
  }

  /**
   * linkfile：改 path / lang 等**关联目标的定位属性**。
   * 与 linkfield 悬浮卡分开实现，因为指向的文件一换，旧文件内容若还留在待写区，
   * 保存时就会把旧内容写进新文件 —— 必须先丢掉，再重新定位。
   */
  async function updateLinkAttrs(
    nodeStart: number,
    patch: Record<string, string | null>
  ): Promise<boolean> {
    if (!guardEdit()) return false
    const outcome = commit(setElementAttrsEdit(state.source, parsed.value, nodeStart, patch), 'struct')
    if (!outcome?.changed) return false
    const key = String(nodeStart)
    if ('path' in patch || 'name' in patch || 'lang' in patch) {
      delete state.fileEdits[key]
      delete state.fieldEdits[key]
      delete state.codeEdits[key]
    }
    lastSignature = linkSignature()
    await reloadLinks()
    return true
  }

  function insertText(nodeStart: number, offset: number, text: string): EditOutcome | null {
    if (!guardEdit()) return null
    return commit(insertTextEdit(state.source, parsed.value, nodeStart, offset, text), 'text')
  }

  function insertSnippet(
    snippet: string,
    target: { nodeStart: number; offset: number } | null,
    inline = false
  ): EditOutcome | null {
    if (!guardEdit()) return null
    return commit(insertSkeletonEdit(state.source, parsed.value, snippet, target, inline), 'struct')
  }

  function undo(): boolean {
    if (history.index <= 0) return false
    history.index -= 1
    assignSource(history.entries[history.index].source)
    return true
  }

  function redo(): boolean {
    if (history.index >= history.entries.length - 1) return false
    history.index += 1
    assignSource(history.entries[history.index].source)
    return true
  }

  function linkSignature(): string {
    // 不含 key：单纯在前面段落里打字只改变节点偏移，关联目标并没变，不需要重读
    return requests.value.map(requestSig).join('|')
  }

  // 源代码模式里改了标签结构时，关联请求会变；防抖后重新读一遍（文件 → 文档）
  const stopWatch = watch(
    linkSignature,
    (signature) => {
      if (signature === lastSignature || disposed) return
      lastSignature = signature
      if (!state.rootResolved) return
      window.clearTimeout(reloadTimer)
      reloadTimer = window.setTimeout(() => {
        void reloadLinks()
      }, 350)
    }
  )

  function dispose(): void {
    disposed = true
    window.clearTimeout(reloadTimer)
    stopWatch()
  }

  return {
    state,
    parsed,
    requests,
    requestMap,
    dirty,
    pendingCount,
    editing,
    canUndo,
    canRedo,
    caret,
    loadContent,
    primeRoot,
    ensureLinks,
    loadRoot,
    applyRoot,
    reloadLinks,
    save,
    refreshExportStale,
    changeRoot,
    setSource,
    setMode,
    setFieldValue,
    setFileContent,
    setCodeContent,
    setBlockRuns,
    styleSelection,
    setBlockTag,
    setBlockCode,
    toggleList,
    splitBlock,
    setElementRaw,
    removeElement,
    removeEmptyBlock,
    mergeWithPrevBlock,
    indentListItem,
    insertTableRow,
    insertTableColumn,
    removeTableRow,
    removeTableColumn,
    tableAction,
    setInlineCode,
    updateLinkfieldAttrs,
    updateLinkAttrs,
    updateElementAttrs: updateLinkAttrs,
    insertText,
    insertSnippet,
    undo,
    redo,
    requestCaret,
    dispose
  }
}

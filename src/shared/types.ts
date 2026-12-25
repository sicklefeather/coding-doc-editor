import type { ExternalAppsConfig } from './external'
import type { ThemeConfig } from './theme'
export type { ThemeConfig } from './theme'
/**
 * 共享核心引擎的公共类型定义。
 * 这些类型同时被主进程（Node）与渲染进程（Chromium）引用。
 */
import type {
  ExplorerTreeResult,
  PersistedUiState,
  WorkspaceSettings
} from './workspace/types'

/* ------------------------------------------------------------------ *
 * 文档模型（需求 5.0：标签树 + 文本节点）
 * ------------------------------------------------------------------ */

export interface DocAttr {
  name: string
  value: string
  /** 属性值在源文本中的起止偏移（不含引号）；布尔属性两者相等 */
  valueStart: number
  valueEnd: number
  /** 属性值是否带引号 */
  quoted: boolean
}

export interface DocTextNode {
  type: 'text'
  text: string
  start: number
  end: number
}

export interface DocElement {
  type: 'element'
  tag: string
  attrs: DocAttr[]
  selfClosing: boolean
  children: DocNode[]
  /** '<' 的位置 */
  start: number
  /** 整个元素结束后的位置 */
  end: number
  /** 开始标签 '>' 之后的位置 */
  openEnd: number
  /** raw-text 元素（code / exportscript）的原文内容 */
  raw?: string
  /** raw 内容在源文本中的起止偏移 */
  rawStart?: number
  rawEnd?: number
  /** raw 是否用 <![CDATA[ ... ]]> 包裹 */
  cdata?: boolean
}

export type DocNode = DocTextNode | DocElement

export interface DocDiagnostic {
  severity: 'error' | 'warning'
  message: string
  start: number
  end: number
}

export interface ParsedDoc {
  nodes: DocNode[]
  diagnostics: DocDiagnostic[]
}

/* ------------------------------------------------------------------ *
 * 代码语言与字面量（需求 4.6.3）
 * ------------------------------------------------------------------ */

/** 语言标识：文档里写 `c#`，引擎内部统一用它 */
export type CodeLang = 'js' | 'c#'

export type ReadWrite = 'r' | 'rw'

/**
 * 字段初始值的形态。
 * 只有 number / bool / string / ref 四类可写回；expression 一律只读（需求 4.6.3 边界）。
 */
export type LiteralKind = 'number' | 'bool' | 'string' | 'ref' | 'expression'

export interface CodeToken {
  kind: 'ident' | 'number' | 'string' | 'char' | 'punct'
  text: string
  start: number
  end: number
}

/* ------------------------------------------------------------------ *
 * 关联标签（需求 5.5 / 5.9）
 * ------------------------------------------------------------------ */

export type LinkTag = 'linkfile' | 'linkclass' | 'linkstruct' | 'linkenum' | 'linkfield'

/** 渲染进程从文档里提取出的一个关联请求 */
export interface LinkRequest {
  /** 渲染进程用于索引的稳定键（= 标签在文档中的起始偏移） */
  key: string
  tag: LinkTag
  lang: CodeLang | null
  readwrite: ReadWrite
  path?: string
  name?: string
}

export interface FileLinkResult {
  key: string
  kind: 'file'
  ok: true
  content: string
  /** 读取时的文件修改时间，用于保存前的冲突检测（需求 7.4） */
  mtimeMs: number
  resolvedPath: string
}

export interface FieldLinkResult {
  key: string
  kind: 'field'
  ok: true
  /** 源码中当前的初始值文本（字符串不含引号） */
  value: string
  literalKind: LiteralKind
  /** 字符串字面量使用的引号字符 */
  quote?: string
  mtimeMs: number
  resolvedPath: string
  /** 解析到的符号（C# 全限定名 / JS path+name） */
  resolvedName: string
  /** false 表示初始值是表达式等不可写回的情况 */
  editable: boolean
  /** 不可编辑时的原因提示 */
  note?: string
  /** C# 字段 / 属性的声明类型（如 int / string / DamageType）；JS 不返回，类型由输入推导 */
  declaredType?: string
}

export interface LinkErrorResult {
  key: string
  ok: false
  code: LinkErrorCode
  message: string
  detail?: string
}

/** 类 / 结构体 / 枚举的代码块关联（需求 5.6~5.8 / 7.3） */
export interface CodeLinkResult {
  key: string
  kind: 'code'
  ok: true
  /** 符号定义区间的原文（类 / 结构体 / 枚举） */
  code: string
  symbolKind: 'class' | 'struct' | 'enum'
  lang: CodeLang
  mtimeMs: number
  resolvedPath: string
  resolvedName: string
}

/**
 * 后台扫描未就绪（需求 4.6.4）：临时加载态，不算错误。
 * 渲染层显示 name 占位 + 「解析中」，一律只读、不参与写回。
 */
export interface PendingLinkResult {
  key: string
  kind: 'pending'
  ok: true
  tag: LinkTag
  name: string
  message: string
}

export type LinkErrorCode =
  | 'file-not-found'
  | 'symbol-not-found'
  | 'bad-attributes'
  | 'unsupported-tag'
  | 'no-project-root'
  | 'read-failed'
  /** 符号存在但种类不符（如把 struct 写成 linkclass） */
  | 'kind-mismatch'
  /** C# 符号表还没扫完就要写回（需求 4.6.4） */
  | 'not-ready'

export type LinkResult =
  | FileLinkResult
  | FieldLinkResult
  | CodeLinkResult
  | PendingLinkResult
  | LinkErrorResult

/* ------------------------------------------------------------------ *
 * 保存时的同步写回（需求 7.3）
 * ------------------------------------------------------------------ */

export interface FieldWriteOp {
  key: string
  /** 仅 JS 使用；C# 靠全限定名定位 */
  path?: string
  name: string
  lang: CodeLang
  literalKind: LiteralKind
  /** 新值原文（字符串不含引号） */
  rawValue: string
  quote?: string
  /** C# 声明类型（按类型校验用户输入，避免把 int 写成字符串） */
  declaredType?: string
  /** 读到该值时的文件 mtime，用于冲突检测 */
  expectedMtimeMs: number
}

export interface FileWriteOp {
  key: string
  path: string
  content: string
  expectedMtimeMs: number
}

export interface CodeWriteOp {
  key: string
  /** 仅 JS 必填；C# 由符号表按全限定名定位 */
  path?: string
  name: string
  lang: CodeLang
  symbolKind: 'class' | 'struct' | 'enum'
  /** 新的符号区间文本（类 / 结构体 / 枚举的完整代码块） */
  content: string
  expectedMtimeMs: number
}

export interface ApplyPayload {
  docPath: string
  projectRoot: string
  fields: FieldWriteOp[]
  files: FileWriteOp[]
  /** 类 / 结构体 / 枚举的局部写回（需求 7.3） */
  codes?: CodeWriteOp[]
}

export interface ApplyItemResult {
  key: string
  ok: boolean
  code?:
    | 'conflict'
    | 'symbol-not-found'
    | 'type-invalid'
    | 'write-failed'
    | 'io-error'
    | 'kind-mismatch'
    | 'not-ready'
  message?: string
  /** 写入成功后的新 mtime */
  mtimeMs?: number
}

export interface ApplyResult {
  ok: boolean
  items: ApplyItemResult[]
  /** 汇总后的错误文案，供状态栏显示 */
  errors: string[]
}

/* ------------------------------------------------------------------ *
 * 项目根（需求 4.3）
 * ------------------------------------------------------------------ */

export type RootSource = 'cache' | 'confirmed' | 'fallback' | 'manual' | 'pending'

export interface RootState {
  docPath: string
  /** null 表示还需要用户确认（needsConfirm=true） */
  rootPath: string | null
  /** 是否用的是「文档所在目录」兜底 */
  isFallback: boolean
  /** true = 需要弹出「选择项目根目录」窗口 */
  needsConfirm: boolean
  /** 探测得到的建议路径（可能为 null） */
  suggested: string | null
  source: RootSource
  /** 附加说明（如缓存失效原因），用于状态栏提示 */
  reason?: string
}

export interface OpenDocumentResult {
  path: string
  content: string
  mtimeMs: number
}

/** 新建文档的结果（任务书 6.1：先选路径、立即落盘） */
export type CreateDocumentResult =
  | { ok: true; path: string; overwritten: boolean }
  | { ok: false; canceled: boolean; message?: string }

/* ------------------------------------------------------------------ *
 * preload 暴露给渲染进程的 API 形状
 * ------------------------------------------------------------------ */

export type MenuAction =
  | 'new'
  | 'open'
  | 'open-folder'
  | 'save'
  | 'close-doc'
  | 'mode-source'
  | 'mode-edit'
  | 'mode-read'
  | 'change-root'
  | 'reload-links'

/* ------------------------------------------------------------------ *
 * combo 候选项来源（需求 6.3.1 / 6.3.2）
 * ------------------------------------------------------------------ */

export interface CandidateRequest {
  /** C# 全限定名 / JS 导出名（可带 .成员） */
  name: string
  lang: CodeLang
  /** JS 来源模块路径（sourcepath） */
  path?: string
}

export interface CandidateResult {
  name: string
  ok: boolean
  values: string[]
  /** C# 符号表未就绪：等 links:index-ready 后刷新 */
  pending?: boolean
  message?: string
}

/* ------------------------------------------------------------------ *
 * 数据导出（需求 6.7）
 * ------------------------------------------------------------------ */

export interface ExportRequest {
  docPath: string
  projectRoot: string
  /** 编辑器保存时传当前源码；命令行导出从磁盘读取 */
  content?: string
}

export interface ExportResult {
  ok: boolean
  files: string[]
  errors: string[]
}

export interface ExportStaleRequest {
  docPath: string
  projectRoot: string
  content?: string
}

export interface ResourcePickRequest {
  projectRoot: string
  base?: string
  keepExt?: boolean
  /** 对话框标题（缺省「选择资源文件」），插入媒体时按类型定制 */
  title?: string
  /** 文件类型过滤（扩展名，不含点），如插入图片时限定 png/jpg/... */
  extensions?: string[]
  /** 对话框默认打开的相对路径（更换文件时定位到当前文件所在目录） */
  defaultPath?: string
}

export interface ResourcePickResult {
  ok: boolean
  canceled?: boolean
  /** 相对项目根的完整路径（编辑期记住，含后缀） */
  fullPath?: string
  /** 相对基准路径、按 keepExt 处理后的显示值（与导出一致） */
  value?: string
  /** 媒体导入：文件原本在项目外、已复制进 images/ 时为 true */
  copied?: boolean
  warning?: string
  message?: string
}

/** 外部程序打开与资源定位（需求 8.1） */
export interface ResourceTarget {
  projectRoot: string
  /** 资源字段的 base（相对项目根），可省略 */
  base?: string
  /** 字段值 / 标签 path */
  value: string
}

export interface ResourceInfoResult {
  exists: boolean
  absolutePath?: string
  /** file:// URL，渲染层只用它展示，不碰 fs */
  url?: string
  mtimeMs?: number
  size?: number
  isDrawio?: boolean
  message?: string
}

export interface OpenExternalPayload extends ResourceTarget {
  /** 应用 id；省略或 system 时用系统默认打开 */
  appId?: string
}

export interface OpenExternalResult {
  ok: boolean
  message?: string
}

export interface MarkdownImportResult {
  ok: boolean
  canceled?: boolean
  text?: string
  message?: string
}

export interface CodingDocApi {
  /**
   * 新建文档：不传路径时弹系统保存对话框（菜单入口的用法）。
   * 传入路径时直接在该路径创建（自动化测试 / 命令行场景用），仍然遵守覆盖二次确认。
   */
  createDocument(path?: string): Promise<CreateDocumentResult>
  openDocument(): Promise<OpenDocumentResult | null>
  /** 打开文件夹（需求 4.8.2）：返回用户选中的目录，取消返回 null */
  openFolder(): Promise<string | null>
  readDocument(path: string): Promise<OpenDocumentResult>
  saveDocument(path: string, content: string): Promise<{
    ok: boolean
    mtimeMs?: number
    message?: string
    exportErrors?: string[]
    exportedFiles?: string[]
  }>

  resolveRoot(docPath: string): Promise<RootState>
  showRootDialog(docPath: string, suggested: string | null): Promise<RootState>
  changeRoot(docPath: string): Promise<RootState | null>

  loadLinks(payload: { docPath: string; projectRoot: string | null; requests: LinkRequest[] }): Promise<LinkResult[]>
  loadCandidates(payload: { projectRoot: string | null; sources: CandidateRequest[] }): Promise<CandidateResult[]>
  exportDoc(payload: ExportRequest): Promise<ExportResult>
  checkExportStale(payload: ExportStaleRequest): Promise<{ stale: boolean; message?: string }>
  pickResource(payload: ResourcePickRequest): Promise<ResourcePickResult>
  /** 插入 / 更换媒体：选任意位置文件，项目外的复制进项目（DECISIONS #104） */
  pickMedia(payload: ResourcePickRequest): Promise<ResourcePickResult>
  getExternalApps(): Promise<ExternalAppsConfig>
  saveExternalApps(config: ExternalAppsConfig): Promise<ExternalAppsConfig>
  resourceInfo(target: ResourceTarget): Promise<ResourceInfoResult>
  openExternal(payload: OpenExternalPayload): Promise<OpenExternalResult>
  readMarkdownFile(): Promise<MarkdownImportResult>
  applySync(payload: ApplyPayload): Promise<ApplyResult>

  setDirty(dirty: boolean): void
  /** count > 1 时汇总提示「共 N 个文档未保存」（需求 4.8.4 关闭窗口） */
  askUnsaved(count?: number): Promise<'save' | 'discard' | 'cancel'>
  closeConfirmed(): void

  // 工作区（需求 4.8）：目录扫描、编辑器级设置、UI 状态、命令行打开
  getWorkspaceTree(payload: { roots: string[]; projectRoots: string[] }): Promise<ExplorerTreeResult>
  /** 移动 / 重命名文件或文件夹，并同步改写工作区 .codingdoc 里的相对路径（DECISIONS #123） */
  renameResource(payload: {
    source: string
    target: string
    roots: string[]
  }): Promise<{
    ok: boolean
    source: string
    target: string
    updatedDocs: string[]
    snapshots: Array<{ path: string; content: string }>
    errors: string[]
    message?: string
  }>
  /** 撤销最近一次移动 / 重命名（DECISIONS #124） */
  undoRenameResource(payload: {
    source: string
    target: string
    snapshots: Array<{ path: string; content: string }>
    roots: string[]
  }): Promise<{
    ok: boolean
    source: string
    target: string
    updatedDocs: string[]
    snapshots: Array<{ path: string; content: string }>
    errors: string[]
    message?: string
  }>
  /** 弹目录选择框，返回「移动到…」的目标文件夹；取消返回 null */
  pickMoveTarget(source: string): Promise<string | null>
  /** 显式打开的文件夹自身是否是项目根（不写项目根缓存） */
  isProjectRootFolder(folder: string): Promise<boolean>
  getWorkspaceSettings(): Promise<WorkspaceSettings>
  saveWorkspaceSettings(settings: WorkspaceSettings): Promise<WorkspaceSettings>
  getUiState(): Promise<PersistedUiState | null>
  saveUiState(state: PersistedUiState | null): void
  getTheme(): Promise<ThemeConfig>
  saveTheme(theme: ThemeConfig): Promise<ThemeConfig>
  /** 主进程把命令行 / 关联启动传来的文件路径推给渲染进程 */
  onOpenPaths(cb: (paths: string[]) => void): () => void
  /** C# 符号表扫描完成（需求 4.6.4：自动刷新，无需手动重读） */
  onIndexReady(cb: (root: string) => void): () => void

  onMenuAction(cb: (action: MenuAction) => void): () => void
  onCloseRequested(cb: () => void): () => void

  dialog: {
    getParams(): Promise<{ docPath: string; suggested: string | null }>
    browse(defaultPath: string | null): Promise<string | null>
    /** 保存文件对话框：路径相对项目根 */
    saveFile(defaultPath: string | null): Promise<string | null>
    confirm(rootPath: string | null): Promise<void>
  }
}

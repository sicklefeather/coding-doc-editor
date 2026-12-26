/**
 * 工作区状态：编辑器标签 / 组、侧边栏、资源管理器、大纲、持久化（需求 4.8）
 *
 * 所有「文档内容 / 关联读写」逻辑在 doc.ts 的 DocSession 里；
 * 这里只管工作区外形：哪些标签、怎么分屏、侧边栏显示什么、UI 状态存哪。
 */
import { computed, markRaw, reactive, watch } from 'vue'
import { createDocSession, baseName, type DocSession, type EditorMode } from './doc'
import {
  activateTab as layoutActivate,
  createLayout,
  findTab,
  getActiveTab,
  insertTab,
  moveTabToGroup,
  removeTab,
  reorderTab,
  sanitizeLayout,
  splitTabToNewGroup,
  tabId,
  type SplitSide
} from '@shared/workspace/layout'
import { extractOutline, type OutlineItem } from '@shared/doc/outline'
import { mediaKindOf, type MediaKind } from '@shared/doc/snippets'
import { basename, isSubPathOrEqual, parentDir, relativePath, samePath } from '@shared/workspace/paths'
import {
  DEFAULT_SIDEBAR,
  DEFAULT_WORKSPACE_SETTINGS,
  type ExplorerTreeNode,
  type LayoutState,
  type OpenedFolder,
  type PersistedUiState,
  type SidebarState,
  type SidebarView,
  type TabRef,
  type WorkspaceSettings
} from '@shared/workspace/types'
import type { CodingDocApi, MenuAction } from '@shared/types'

export interface CodeFileState {
  path: string
  name: string
  content: string
  status: 'loading' | 'ready' | 'error'
  error: string
  /** 媒体文件预览用；命中时 CodeFileView 不再以文本展示（DECISIONS #138） */
  mediaKind?: MediaKind
  url?: string
}

export type DropTarget =
  | { kind: 'index'; groupId: string; index: number }
  | { kind: 'split'; groupId: string; side: SplitSide }

interface DragState {
  tabId: string
  fromGroupId: string
  fromIndex: number
}

interface WorkspaceState {
  docs: Record<string, DocSession>
  code: Record<string, CodeFileState>
  layout: LayoutState
  sidebar: SidebarState
  settings: WorkspaceSettings
  /** 用户通过「打开文件夹」显式加入的顶层节点（需求 4.8.2） */
  openedFolders: OpenedFolder[]
  tree: ExplorerTreeNode[]
  treeLoading: boolean
  treeTruncated: boolean
  treeError: string
  expandedDirs: Record<string, boolean>
  outlineCollapsed: Record<string, boolean>
  activeHeading: Record<string, number>
  drag: DragState | null
  dropTarget: DropTarget | null
  /** 资源管理器右键菜单（移动 / 重命名，DECISIONS #123） */
  treeMenu: { x: number; y: number; path: string; name: string; isRoot: boolean } | null
  treeEditing: string | null
  treeEditValue: string
  treeDrag: string | null
  treeDropTarget: string | null
  /** 会话级文件移动 / 重命名撤销栈（DECISIONS #124） */
  fileOpHistory: Array<{
    source: string
    target: string
    snapshots: Array<{ path: string; content: string }>
  }>
  jump: { docPath: string; start: number; line: number; token: number } | null
  toast: string
  busy: boolean
  initialized: boolean
}

const api = () => window.codingdoc

/** 统一 key：路径小写 + `/` 分隔（Windows 大小写不敏感） */
export function pathKey(path: string): string {
  return path.replace(/\\/g, '/').toLowerCase()
}

let groupCounter = 1
function nextGroupId(): string {
  groupCounter += 1
  return `g${groupCounter}`
}

const state = reactive<WorkspaceState>({
  docs: {},
  code: {},
  layout: createLayout('g1'),
  sidebar: { ...DEFAULT_SIDEBAR },
  settings: { ...DEFAULT_WORKSPACE_SETTINGS },
  openedFolders: [],
  tree: [],
  treeLoading: false,
  treeTruncated: false,
  treeError: '',
  expandedDirs: {},
  outlineCollapsed: {},
  activeHeading: {},
  drag: null,
  dropTarget: null,
  treeMenu: null,
  treeEditing: null,
  treeEditValue: '',
  treeDrag: null,
  treeDropTarget: null,
  fileOpHistory: [],
  jump: null,
  toast: '',
  busy: false,
  initialized: false
})

/* ------------------------------- 派生状态 ------------------------------- */

const activeTab = computed<TabRef | null>(() => getActiveTab(state.layout))

const activeDoc = computed<DocSession | null>(() => {
  const tab = activeTab.value
  if (!tab || tab.kind !== 'doc') return null
  return state.docs[pathKey(tab.path)] ?? null
})

const activeCode = computed<CodeFileState | null>(() => {
  const tab = activeTab.value
  if (!tab || tab.kind !== 'code') return null
  return state.code[pathKey(tab.path)] ?? null
})

const dirtyDocs = computed<DocSession[]>(() =>
  Object.values(state.docs).filter((session) => session.dirty.value)
)

const anyDirty = computed(() => dirtyDocs.value.length > 0)

const outline = computed<OutlineItem[]>(() => {
  const session = activeDoc.value
  if (!session || session.state.status !== 'ready') return []
  return extractOutline(session.state.source)
})

const treeRoots = computed(() => state.tree)

/* ------------------------------- 文档会话 ------------------------------- */

function ensureDoc(path: string): DocSession {
  const key = pathKey(path)
  let session = state.docs[key]
  if (!session) {
    // markRaw：会话外壳不需要被代理，否则 reactive 会把里面的 computed 解包，
    // 组件里再取 .dirty.value 就拿到 undefined
    session = markRaw(createDocSession(path))
    state.docs[key] = session
  }
  return session
}

/** 走主进程 app://resource 协议生成媒体预览 URL，不把二进制按 UTF-8 文本读进来 */
async function mediaUrlFor(path: string): Promise<string> {
  const { roots } = computeRoots()
  const root =
    roots.filter((item) => isSubPathOrEqual(path, item)).sort((a, b) => b.length - a.length)[0] ??
    parentDir(path)
  const value = relativePath(path, root) ?? basename(path)
  const info = await api().resourceInfo({ projectRoot: root, value })
  if (!info.exists || !info.url) throw new Error(info.message || '媒体文件不存在')
  return info.url
}

/** 强制重读同一路径时只采纳最后一次请求的结果，避免并发刷新互相覆盖 */
const codeReadSeq: Record<string, number> = {}

async function ensureCode(path: string, force = false): Promise<CodeFileState> {
  const key = pathKey(path)
  const existing = state.code[key]
  if (!force && existing?.status === 'ready') return existing

  const seq = (codeReadSeq[key] ?? 0) + 1
  codeReadSeq[key] = seq
  const mediaKind = mediaKindOf(path) ?? undefined
  if (!existing) {
    state.code[key] = {
      path,
      name: baseName(path),
      content: '',
      status: 'loading',
      error: '',
      mediaKind,
      url: undefined
    }
  }
  // 已有 ready 内容时保持原状态后台重读，避免切标签 / 聚焦时闪「读取中…」
  const commit = (next: CodeFileState): CodeFileState => {
    if (codeReadSeq[key] !== seq) return state.code[key]
    if (
      existing?.status === 'ready' &&
      existing.content === next.content &&
      existing.url === next.url &&
      next.status === 'ready'
    ) return existing
    state.code[key] = next
    return next
  }
  const make = (extra: Partial<CodeFileState>): CodeFileState => ({
    path, name: baseName(path), content: '', status: 'loading', error: '', mediaKind, url: undefined, ...extra
  })
  if (mediaKind) {
    try {
      const url = await mediaUrlFor(path)
      return commit(make({ status: 'ready', url }))
    } catch (error) {
      return commit(make({ status: 'error', error: `读取失败：${(error as Error).message}`, url: existing?.url }))
    }
  }
  try {
    const file = await api().readDocument(path)
    return commit(make({ content: file.content, status: 'ready', url: existing?.url }))
  } catch (error) {
    return commit(make({ status: 'error', error: `读取失败：${(error as Error).message}`, url: existing?.url }))
  }
}

/** 强制重读所有已打开的代码 / 媒体标签：窗口重新聚焦与文档保存写回后调用 */
async function refreshCodeTabs(): Promise<void> {
  const paths = Object.values(state.code).map((item) => item.path)
  await Promise.all(paths.map((path) => ensureCode(path, true)))
}

/* ------------------------------- 标签与组 ------------------------------- */

async function activateTabById(id: string): Promise<void> {
  const found = findTab(state.layout, id)
  if (!found) return
  state.layout = layoutActivate(state.layout, id)
  await ensureTabLoaded(found.group.tabs[found.index])
}

async function ensureTabLoaded(tab: TabRef | null): Promise<void> {
  if (!tab) return
  if (tab.kind === 'doc') {
    const session = ensureDoc(tab.path)
    if (session.state.status !== 'ready') {
      const ok = await session.loadContent()
      if (!ok) return
    }
    if (!session.state.rootResolved) await session.loadRoot()
    else await session.ensureLinks()
    return
  }
  await ensureCode(tab.path, true)
}

async function openPath(path: string, kind: 'doc' | 'code' = 'doc'): Promise<void> {
  state.layout = insertTab(state.layout, { kind, path })
  await activateTabById(tabId({ kind, path }))
  void refreshTree()
}

async function openDocumentDialog(): Promise<boolean> {
  const doc = await api().openDocument()
  if (!doc) return false
  await openPath(doc.path, 'doc')
  return true
}

/**
 * 打开文件夹：目录按磁盘原样逐级展示，普通文件夹不会被当成项目根；
 * 只有该文件夹自身探测出工程文件 / .git 才在项目根颜色标识（需求 4.8.2）。
 */
async function openFolderDialog(): Promise<boolean> {
  const folder = await api().openFolder()
  if (!folder) return false
  if (state.openedFolders.some((item) => samePath(item.path, folder))) {
    state.toast = '该文件夹已在资源管理器中'
    return false
  }
  const isProjectRoot = await api().isProjectRootFolder(folder)
  state.openedFolders.push({ path: folder, isProjectRoot })
  await refreshTree()
  return true
}

/**
 * 关闭文件夹：只把顶层节点从资源管理器移除，不动已打开的文档 / 代码标签。
 * 若该文件夹同时由某个文档的项目根推导出来，关闭后仍会作为项目根显示——这是预期行为。
 */
async function closeFolder(path: string): Promise<boolean> {
  const key = pathKey(path)
  const before = state.openedFolders.length
  state.openedFolders = state.openedFolders.filter((item) => pathKey(item.path) !== key)
  if (state.openedFolders.length === before) return false

  // 清掉该目录下的展开状态，下次重新打开时是干净的初始状态
  for (const expandedKey of Object.keys(state.expandedDirs)) {
    if (isSubPathOrEqual(expandedKey, path)) delete state.expandedDirs[expandedKey]
  }
  state.toast = `已关闭文件夹：${basename(path)}`
  await refreshTree()
  return true
}

async function newDocument(): Promise<boolean> {
  const created = await api().createDocument()
  if (!created.ok) {
    if (!created.canceled) state.toast = created.message ?? '新建文档失败'
    return false
  }
  await openPath(created.path, 'doc')
  state.toast = created.overwritten ? `已覆盖并打开：${created.path}` : `已新建：${created.path}`
  return true
}

async function closeTab(id: string): Promise<boolean> {
  const found = findTab(state.layout, id)
  if (!found) return false
  const tab = found.group.tabs[found.index]

  if (tab.kind === 'doc') {
    const session = state.docs[pathKey(tab.path)]
    if (session?.dirty.value) {
      const choice = await api().askUnsaved(1)
      if (choice === 'cancel') return false
      if (choice === 'save' && !(await session.save())) return false
    }
    session?.dispose()
    delete state.docs[pathKey(tab.path)]
  } else {
    delete state.code[pathKey(tab.path)]
  }

  state.layout = removeTab(state.layout, id)
  await ensureTabLoaded(activeTab.value)
  void refreshTree()
  return true
}

async function saveActive(): Promise<boolean> {
  const session = activeDoc.value
  if (!session) return false
  state.busy = true
  try {
    const ok = await session.save()
    await refreshCodeTabs()
    return ok
  } finally {
    state.busy = false
  }
}

async function saveAll(): Promise<boolean> {
  state.busy = true
  let ok = true
  try {
    for (const session of dirtyDocs.value) {
      if (!(await session.save())) ok = false
    }
    await refreshCodeTabs()
    return ok
  } finally {
    state.busy = false
  }
}

function setMode(mode: EditorMode): void {
  activeDoc.value?.setMode(mode)
}

/* ------------------------------- 拖拽 ------------------------------- */

function beginDrag(tab: string, fromGroupId: string, fromIndex: number): void {
  state.drag = { tabId: tab, fromGroupId, fromIndex }
  state.dropTarget = null
}

function setDropTarget(target: DropTarget | null): void {
  state.dropTarget = target
}

function endDrag(): void {
  state.drag = null
  state.dropTarget = null
}

function performDrop(): boolean {
  const drag = state.drag
  const target = state.dropTarget
  if (!drag || !target) {
    endDrag()
    return false
  }

  if (target.kind === 'split') {
    const result = splitTabToNewGroup(state.layout, drag.tabId, target.side, nextGroupId())
    if (!result) {
      state.toast = drag.fromIndex === 0 ? '最多 2 个编辑器组' : '无法拆分：最多 2 个编辑器组'
    } else {
      state.layout = result
    }
    endDrag()
    return true
  }

  if (drag.fromGroupId === target.groupId) {
    state.layout = reorderTab(state.layout, target.groupId, drag.fromIndex, target.index)
  } else {
    state.layout = moveTabToGroup(state.layout, drag.tabId, target.groupId, target.index)
  }
  endDrag()
  return true
}

/* ------------------------------- 侧边栏 / 资源管理器 ------------------------------- */

function setSidebarView(view: SidebarView): void {
  if (state.sidebar.view === view && !state.sidebar.collapsed) {
    state.sidebar.collapsed = true
    return
  }
  state.sidebar.view = view
  state.sidebar.collapsed = false
}

function toggleSidebar(): void {
  state.sidebar.collapsed = !state.sidebar.collapsed
}

function setSidebarWidth(width: number): void {
  state.sidebar.width = Math.max(180, Math.min(520, Math.round(width)))
}

function isDirExpanded(path: string): boolean {
  const key = pathKey(path)
  if (key in state.expandedDirs) return state.expandedDirs[key]
  // 顶层根默认展开
  return state.tree.some((node) => samePath(node.path, path))
}

function toggleDir(path: string): void {
  const key = pathKey(path)
  state.expandedDirs[key] = !isDirExpanded(path)
}

/** 顶层节点 = 显式打开的文件夹 + 已确认的项目根 + 文档 / 代码文件所在目录（需求 4.8.2） */
function computeRoots(): { roots: string[]; projectRoots: string[] } {
  const roots: string[] = []
  const projectRoots: string[] = []
  const addRoot = (path: string) => {
    if (!path) return
    // 已有父目录作顶层节点时，子目录会被递归扫到，不再单独占一个顶层节点
    if (roots.some((item) => samePath(item, path) || isSubPathOrEqual(path, item))) return
    roots.push(path)
  }
  const addProjectRoot = (path: string) => {
    if (!path) return
    if (projectRoots.some((item) => samePath(item, path))) return
    projectRoots.push(path)
  }

  for (const folder of state.openedFolders) {
    addRoot(folder.path)
    if (folder.isProjectRoot) addProjectRoot(folder.path)
  }

  for (const session of Object.values(state.docs)) {
    const doc = session.state
    const hasUsableRoot =
      doc.rootResolved &&
      !!doc.rootPath &&
      !doc.rootIsFallback &&
      isSubPathOrEqual(doc.path, doc.rootPath)
    if (hasUsableRoot && doc.rootPath) {
      addRoot(doc.rootPath)
      addProjectRoot(doc.rootPath)
    } else {
      addRoot(parentDir(doc.path))
    }
  }

  for (const file of Object.values(state.code)) {
    if (roots.some((root) => isSubPathOrEqual(file.path, root))) continue
    addRoot(parentDir(file.path))
  }

  return { roots, projectRoots }
}

async function refreshTree(): Promise<void> {
  if (!window.codingdoc) return
  const { roots, projectRoots } = computeRoots()
  if (roots.length === 0) {
    state.tree = []
    state.treeError = ''
    state.treeTruncated = false
    return
  }
  state.treeLoading = true
  try {
    const result = await api().getWorkspaceTree({ roots, projectRoots })
    state.tree = result.roots
    state.treeTruncated = result.truncated
    state.treeError = ''
  } catch (error) {
    state.tree = []
    state.treeError = `读取目录失败：${(error as Error).message}`
  } finally {
    state.treeLoading = false
  }
}

async function updateSettings(next: WorkspaceSettings): Promise<void> {
  state.settings = await api().saveWorkspaceSettings(next)
  await refreshTree()
}

/* ------------------------------- 资源管理器：移动 / 重命名（DECISIONS #123） ------------------------------- */

function openTreeMenu(payload: NonNullable<WorkspaceState['treeMenu']>): void {
  state.treeMenu = payload
}

function closeTreeMenu(): void {
  state.treeMenu = null
}

function beginTreeRename(path: string, name: string): void {
  state.treeMenu = null
  state.treeEditing = path
  state.treeEditValue = name
}

function cancelTreeRename(): void {
  state.treeEditing = null
  state.treeEditValue = ''
}

function beginTreeDrag(path: string): void {
  state.treeDrag = path
  state.treeDropTarget = null
}

function setTreeDropTarget(path: string | null): void {
  state.treeDropTarget = path
}

function endTreeDrag(): void {
  state.treeDrag = null
  state.treeDropTarget = null
}

function remapPath(path: string, source: string, target: string): string {
  if (!isSubPathOrEqual(path, source)) return path
  return `${target}${path.slice(source.length)}`
}

function remapLayout(layout: LayoutState, source: string, target: string): LayoutState {
  const next = plain(layout)
  const idMap = new Map<string, string>()
  for (const group of next.groups) {
    for (const tab of group.tabs) {
      const newPath = remapPath(tab.path, source, target)
      if (newPath === tab.path) continue
      idMap.set(tabId(tab), tabId({ kind: tab.kind, path: newPath }))
      tab.path = newPath
    }
    if (group.activeTabId && idMap.has(group.activeTabId)) {
      group.activeTabId = idMap.get(group.activeTabId)!
    }
  }
  if (next.activeTabId && idMap.has(next.activeTabId)) {
    next.activeTabId = idMap.get(next.activeTabId)!
  }
  return next
}

async function applyRename(source: string, target: string): Promise<boolean> {
  closeTreeMenu()
  cancelTreeRename()
  endTreeDrag()
  if (!samePath(source, target) && !(await saveAll())) return false

  const { roots } = computeRoots()
  let result: Awaited<ReturnType<NonNullable<CodingDocApi['renameResource']>>>
  try {
    result = await api().renameResource({ source, target, roots })
  } catch (error) {
    state.toast = `操作失败：${(error as Error).message}`
    return false
  }
  if (!result.ok) {
    state.toast = result.message ?? '操作失败'
    return false
  }

  state.fileOpHistory.push({ source, target, snapshots: result.snapshots })
  await syncAfterPathChange(source, target, result.updatedDocs)
  const verb = samePath(parentDir(source), parentDir(target)) ? '重命名' : '移动'
  state.toast = `已${verb}：${basename(target)}${result.updatedDocs.length ? `，同步更新 ${result.updatedDocs.length} 个文档` : ''}`
  return true
}

/** 路径变化后同步工作区外形、已打开标签与被改写的文档内存态 */
async function syncAfterPathChange(
  source: string,
  target: string,
  updatedDocs: string[]
): Promise<void> {
  const remap = (path: string) => remapPath(path, source, target)
  state.openedFolders = state.openedFolders.map((folder) => ({ ...folder, path: remap(folder.path) }))
  const expanded: Record<string, boolean> = {}
  for (const [key, value] of Object.entries(state.expandedDirs)) {
    expanded[pathKey(remap(key))] = value
  }
  state.expandedDirs = expanded
  state.layout = remapLayout(state.layout, source, target)

  for (const [key, file] of Object.entries(state.code)) {
    const next = remap(file.path)
    if (next === file.path) continue
    delete state.code[key]
    state.code[pathKey(next)] = {
      ...file, path: next, name: basename(next),
      url: undefined, status: 'loading'
    }
  }

  const movedDocs: Array<{ oldPath: string; newPath: string; session: DocSession }> = []
  for (const session of Object.values(state.docs)) {
    const next = remap(session.state.path)
    if (next !== session.state.path) movedDocs.push({ oldPath: session.state.path, newPath: next, session })
  }
  for (const item of movedDocs) {
    delete state.docs[pathKey(item.oldPath)]
    item.session.dispose()
    const session = ensureDoc(item.newPath)
    await session.loadContent()
    await session.primeRoot()
  }
  // 路径被同步改写的其它已打开文档：重载内存源码，避免旧内容覆盖磁盘
  for (const docPath of updatedDocs) {
    if (movedDocs.some((item) => samePath(item.newPath, docPath))) continue
    await state.docs[pathKey(docPath)]?.loadContent()
  }
  await refreshTree()
}

/** Ctrl+Z 撤销最近一次文件移动 / 重命名（DECISIONS #124） */
async function undoFileOp(): Promise<boolean> {
  const record = state.fileOpHistory[state.fileOpHistory.length - 1]
  if (!record) {
    state.toast = '没有可撤销的文件操作'
    return false
  }
  const saved = await saveAll()
  if (!saved) return false

  const { roots } = computeRoots()
  let result: Awaited<ReturnType<NonNullable<CodingDocApi['undoRenameResource']>>>
  try {
    // 撤销栈里的对象被 Vue reactive 包成 Proxy，Electron IPC 结构化克隆无法直接传，先转纯对象
    result = await api().undoRenameResource(plain({ source: record.source, target: record.target, snapshots: record.snapshots, roots }))
  } catch (error) {
    state.toast = `撤销失败：${(error as Error).message}`
    return false
  }
  if (!result.ok) {
    state.toast = result.message ?? '撤销失败'
    return false
  }
  state.fileOpHistory.pop()
  await syncAfterPathChange(record.target, record.source, result.updatedDocs)
  state.toast = `已撤销：${basename(record.source)}`
  return true
}

/** 注册 Ctrl+Z 撤销文件操作的全局监听，返回解绑函数（由 App 生命周期管理） */
function bindFileOpUndoShortcut(): () => void {
  // 捕获阶段：焦点在资源管理器等非编辑区时优先撤销文件操作；
  // 编辑区（contenteditable / 输入框 / Monaco）仍交给文档自身的撤销栈
  const handler = (event: KeyboardEvent) => {
    if (state.fileOpHistory.length === 0) return
    if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return
    if (event.key.toLowerCase() !== 'z') return
    const el = event.target instanceof HTMLElement ? event.target : null
    if (el?.closest('input, textarea, select, [contenteditable], .monaco-editor')) return
    event.preventDefault()
    event.stopPropagation()
    void undoFileOp()
  }
  window.addEventListener('keydown', handler, true)
  return () => window.removeEventListener('keydown', handler, true)
}

async function commitTreeRename(): Promise<boolean> {
  const path = state.treeEditing
  if (!path) return false
  const name = state.treeEditValue.trim()
  if (!name || name === '.' || name === '..' || /[/\\]/.test(name)) {
    state.toast = '名称不能为空或包含路径分隔符'
    cancelTreeRename()
    return false
  }
  const target = `${parentDir(path)}/${name}`
  if (samePath(path, target)) {
    cancelTreeRename()
    return false
  }
  return applyRename(path, target)
}

async function moveTreePath(source: string, targetDir: string): Promise<boolean> {
  const target = `${targetDir.replace(/\/+$/, '')}/${basename(source)}`
  if (isSubPathOrEqual(target, source) || samePath(source, target)) {
    state.toast = '不能把文件夹移动到自身内部'
    return false
  }
  return applyRename(source, target)
}

/* ------------------------------- 大纲跳转 ------------------------------- */

function jumpTo(item: OutlineItem): void {
  const session = activeDoc.value
  if (!session) return
  state.jump = {
    docPath: session.state.path,
    start: item.start,
    line: item.line,
    token: Date.now()
  }
}

function setActiveHeading(docPath: string, start: number): void {
  state.activeHeading[pathKey(docPath)] = start
}

function toggleOutlineCollapse(start: number): void {
  const key = String(start)
  state.outlineCollapsed[key] = !state.outlineCollapsed[key]
}

function isOutlineCollapsed(start: number): boolean {
  return Boolean(state.outlineCollapsed[String(start)])
}

/* ------------------------------- 菜单 / 关闭 ------------------------------- */

async function handleMenuAction(action: MenuAction): Promise<void> {
  switch (action) {
    case 'new':
      await newDocument()
      break
    case 'open':
      await openDocumentDialog()
      break
    case 'open-folder':
      await openFolderDialog()
      break
    case 'save':
      await saveActive()
      break
    case 'close-doc':
      if (state.layout.activeTabId) await closeTab(state.layout.activeTabId)
      break
    case 'mode-source':
      setMode('source')
      break
    case 'mode-edit':
      setMode('edit')
      break
    case 'mode-read':
      setMode('read')
      break
    case 'change-root':
      await activeDoc.value?.changeRoot()
      break
    case 'reload-links':
      await activeDoc.value?.reloadLinks()
      break
  }
}

/** C# 符号表扫描完成：自动刷新受影响文档的关联（需求 4.6.4） */
async function handleIndexReady(root: string): Promise<void> {
  const targets = Object.values(state.docs).filter(
    (session) =>
      session.state.rootResolved &&
      Boolean(session.state.rootPath) &&
      samePath(session.state.rootPath as string, root)
  )
  for (const session of targets) {
    await session.reloadLinks()
  }
  if (targets.length > 0) state.toast = 'C# 符号表已就绪，关联已刷新'
}

/** 主进程收到关闭请求：所有未保存文档汇总成一次提醒（需求 4.8.4） */
async function handleCloseRequest(): Promise<void> {
  persistNow()
  const dirty = dirtyDocs.value
  if (dirty.length === 0) {
    api().closeConfirmed()
    return
  }
  const choice = await api().askUnsaved(dirty.length)
  if (choice === 'cancel') return
  if (choice === 'discard') {
    api().closeConfirmed()
    return
  }
  if (await saveAll()) api().closeConfirmed()
}

/* ------------------------------- 持久化 ------------------------------- */

function plain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

let persistTimer: number | undefined

function persistNow(): void {
  window.clearTimeout(persistTimer)
  const payload: PersistedUiState = {
    version: 1,
    layout: plain(state.layout),
    sidebar: plain(state.sidebar),
    openedFolders: plain(state.openedFolders)
  }
  window.codingdoc?.saveUiState(payload)
}

function schedulePersist(): void {
  window.clearTimeout(persistTimer)
  persistTimer = window.setTimeout(persistNow, 300)
}

watch(
  () =>
    JSON.stringify({
      layout: state.layout,
      sidebar: state.sidebar,
      openedFolders: state.openedFolders
    }),
  () => schedulePersist()
)

// 标签集合 / 项目根变化时刷新资源管理器（防抖）
let treeTimer: number | undefined
watch(
  () =>
    JSON.stringify({
      tabs: Object.values(state.docs).map((session) => [
        session.state.path,
        session.state.rootPath,
        session.state.rootResolved,
        session.state.rootIsFallback
      ]),
      code: Object.keys(state.code),
      openedFolders: state.openedFolders
    }),
  () => {
    window.clearTimeout(treeTimer)
    treeTimer = window.setTimeout(() => {
      void refreshTree()
    }, 250)
  }
)

watch(anyDirty, (value) => window.codingdoc?.setDirty(value), { immediate: true })

/* ------------------------------- 启动恢复 ------------------------------- */

function sanitizeSidebar(input: unknown): SidebarState {
  const raw = (input ?? {}) as Partial<SidebarState>
  const view: SidebarView = raw.view === 'outline' ? 'outline' : 'explorer'
  const width =
    typeof raw.width === 'number' && Number.isFinite(raw.width)
      ? Math.max(180, Math.min(520, raw.width))
      : DEFAULT_SIDEBAR.width
  return { view, width, collapsed: Boolean(raw.collapsed) }
}

function sanitizeOpenedFolders(input: unknown): OpenedFolder[] {
  if (!Array.isArray(input)) return []
  const seen = new Set<string>()
  const result: OpenedFolder[] = []
  for (const item of input) {
    const path = typeof (item as OpenedFolder)?.path === 'string' ? (item as OpenedFolder).path : ''
    if (!path) continue
    const key = pathKey(path)
    if (seen.has(key)) continue
    seen.add(key)
    result.push({ path, isProjectRoot: Boolean((item as OpenedFolder).isProjectRoot) })
  }
  return result
}

async function restoreTabs(): Promise<void> {
  const missing: string[] = []
  for (const group of state.layout.groups) {
    for (const tab of group.tabs) {
      if (tab.kind === 'doc') {
        const session = ensureDoc(tab.path)
        const ok = await session.loadContent()
        if (!ok) missing.push(tabId(tab))
        else await session.primeRoot()
      } else {
        const file = await ensureCode(tab.path)
        if (file.status === 'error') missing.push(tabId(tab))
      }
    }
  }
  for (const id of missing) state.layout = removeTab(state.layout, id)
  if (missing.length > 0) {
    state.toast = `${missing.length} 个文件已不存在，相关标签未恢复`
  }
}

async function init(): Promise<void> {
  if (state.initialized) return
  state.initialized = true

  try {
    state.settings = await api().getWorkspaceSettings()
  } catch {
    state.settings = { ...DEFAULT_WORKSPACE_SETTINGS }
  }

  let saved: PersistedUiState | null = null
  try {
    saved = await api().getUiState()
  } catch {
    saved = null
  }

  if (saved) {
    const layout = sanitizeLayout(saved.layout)
    state.openedFolders = sanitizeOpenedFolders(saved.openedFolders)
    if (layout) {
      state.layout = layout
      state.sidebar = sanitizeSidebar(saved.sidebar)
      await restoreTabs()
    }
  }

  await ensureTabLoaded(activeTab.value)
  await refreshTree()
}

export function useWorkspace() {
  return {
    state,
    activeTab,
    activeDoc,
    activeCode,
    activeCodeName: computed(() => activeCode.value?.name ?? ''),
    dirtyDocs,
    anyDirty,
    outline,
    treeRoots,
    init,
    openPath,
    openDocumentDialog,
    openFolderDialog,
    closeFolder,
    newDocument,
    activateTabById,
    closeTab,
    saveActive,
    saveAll,
    setMode,
    beginDrag,
    setDropTarget,
    endDrag,
    performDrop,
    setSidebarView,
    toggleSidebar,
    setSidebarWidth,
    isDirExpanded,
    toggleDir,
    refreshTree,
    refreshCodeTabs,
    updateSettings,
    openTreeMenu,
    closeTreeMenu,
    beginTreeRename,
    cancelTreeRename,
    commitTreeRename,
    beginTreeDrag,
    setTreeDropTarget,
    endTreeDrag,
    moveTreePath,
    undoFileOp,
    bindFileOpUndoShortcut,
    jumpTo,
    setActiveHeading,
    toggleOutlineCollapse,
    isOutlineCollapsed,
    handleMenuAction,
    handleIndexReady,
    handleCloseRequest,
    persistNow,
    basename: pathBasename
  }
}

function pathBasename(path: string): string {
  return basename(path)
}

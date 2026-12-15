/**
 * 新建文档（任务书 6.1）
 *
 * 约定「先选路径再创建」：选好路径就立刻把模板写到磁盘，然后按打开流程加载它，
 * 不引入「未命名草稿 / 内存文档」状态，也不做「另存为」。
 *
 * 覆盖要先确认；写入用原子写（临时文件 + rename），所以失败不会留下空文件或半成品，
 * 已存在的旧文件也会在覆盖失败时保持原样。
 */
import { dirname, extname, resolve } from 'node:path'
import { isDirectory, pathExists, writeTextFileAtomic } from './fsx'
import blankTemplate from './templates/blank.codingdoc?raw'

/** 基础模板（随应用打包的静态资源，见 6.1） */
export const BLANK_TEMPLATE: string = blankTemplate

export const DOC_EXTENSION = '.codingdoc'
export const DEFAULT_DOC_NAME = `未命名${DOC_EXTENSION}`

/**
 * 补全文档后缀：`notes` → `notes.codingdoc`，`v1.2` → `v1.2.codingdoc`。
 * 已经是 `.codingdoc` 的原样返回。
 */
export function ensureDocExtension(filePath: string): string {
  const abs = resolve(filePath)
  if (extname(abs).toLowerCase() === DOC_EXTENSION) return abs
  return `${abs}${DOC_EXTENSION}`
}

export type CreateDocumentOutcome =
  | { ok: true; path: string; overwritten: boolean }
  | { ok: false; canceled: boolean; message?: string }

export interface CreateDocumentDeps {
  fileExists?: (path: string) => Promise<boolean>
  directoryExists?: (path: string) => Promise<boolean>
  /** 目标已存在时的二次确认；返回 false 表示用户取消 */
  confirmOverwrite?: (path: string) => Promise<boolean>
  writeFile?: (path: string, content: string) => Promise<number>
}

export async function createDocumentAt(
  targetPath: string,
  deps: CreateDocumentDeps = {}
): Promise<CreateDocumentOutcome> {
  const fileExists = deps.fileExists ?? pathExists
  const directoryExists = deps.directoryExists ?? isDirectory
  const confirmOverwrite = deps.confirmOverwrite ?? (async () => false)
  const writeFile = deps.writeFile ?? writeTextFileAtomic

  if (!targetPath.trim()) {
    return { ok: false, canceled: false, message: '未指定文档路径' }
  }

  const path = ensureDocExtension(targetPath)
  if (!(await directoryExists(dirname(path)))) {
    return { ok: false, canceled: false, message: `目录不存在：${dirname(path)}` }
  }

  // 覆盖前二次确认（6.1）；取消则整个新建流程中止，磁盘上什么都不动
  let overwritten = false
  if (await fileExists(path)) {
    if (!(await confirmOverwrite(path))) return { ok: false, canceled: true }
    overwritten = true
  }

  try {
    await writeFile(path, BLANK_TEMPLATE)
  } catch (error) {
    return { ok: false, canceled: false, message: `写入失败：${(error as Error).message}` }
  }

  return { ok: true, path, overwritten }
}

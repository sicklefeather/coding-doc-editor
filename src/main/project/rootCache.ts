/**
 * 「文档 → 项目根」本地缓存（需求 4.3.2 / 4.3.5）
 *
 * 缓存在编辑器应用数据目录（electron-store），**不写进 .codingdoc、不放进项目目录**，
 * 因此不随 Git 提交；别人拉下同一个项目首次打开仍需重新确认。
 *
 * 这里只定义接口 + 内存实现（供单元测试），Electron 实现见 electronRootCache.ts。
 */
import { resolve } from 'node:path'

export interface RootCacheEntry {
  /** 项目根绝对路径 */
  rootPath: string
  /** 是否由「文档所在目录」兜底而来（需求 4.3.3） */
  isFallback: boolean
  updatedAt: string
}

export interface RootCache {
  get(docPath: string): RootCacheEntry | undefined
  set(docPath: string, entry: RootCacheEntry): void
  remove(docPath: string): void
  clear(): void
  all(): Record<string, RootCacheEntry>
}

/**
 * 缓存键 = 文档绝对路径。
 * Windows 路径大小写不敏感，统一小写，避免同一文档产生两条映射。
 */
export function docCacheKey(docPath: string): string {
  const abs = resolve(docPath)
  return process.platform === 'win32' ? abs.toLowerCase() : abs
}

export class MemoryRootCache implements RootCache {
  private readonly map = new Map<string, RootCacheEntry>()

  get(docPath: string): RootCacheEntry | undefined {
    return this.map.get(docCacheKey(docPath))
  }

  set(docPath: string, entry: RootCacheEntry): void {
    this.map.set(docCacheKey(docPath), entry)
  }

  remove(docPath: string): void {
    this.map.delete(docCacheKey(docPath))
  }

  clear(): void {
    this.map.clear()
  }

  all(): Record<string, RootCacheEntry> {
    return Object.fromEntries(this.map)
  }
}

/**
 * electron-store 实现的「文档 → 项目根」缓存（需求 4.3.2）
 *
 * 数据落在应用数据目录，不写进文档、不放进项目目录、不随 Git 提交。
 * 底层使用 store.ts 里的单例，避免同一文件被多个实例互相覆盖。
 */
import { docCacheKey, type RootCache, type RootCacheEntry } from './rootCache'
import { store } from '../store'

function readAll(): Record<string, RootCacheEntry> {
  return store.get('projectRoots') ?? {}
}

export const electronRootCache: RootCache = {
  get(docPath: string): RootCacheEntry | undefined {
    return readAll()[docCacheKey(docPath)]
  },
  set(docPath: string, entry: RootCacheEntry): void {
    store.set('projectRoots', { ...readAll(), [docCacheKey(docPath)]: entry })
  },
  remove(docPath: string): void {
    const all = { ...readAll() }
    delete all[docCacheKey(docPath)]
    store.set('projectRoots', all)
  },
  clear(): void {
    store.set('projectRoots', {})
  },
  all(): Record<string, RootCacheEntry> {
    return readAll()
  }
}

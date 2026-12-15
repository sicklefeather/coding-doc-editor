/**
 * 项目根服务（需求 4.3.1 ~ 4.3.5）
 *
 * 每次打开文档只做一件事：校验「缓存键是否对得上 + 记录的项目根是否还有效」，
 * 未命中或失效就重新探测并要求用户确认，确认后覆盖旧映射。
 * 因此不需要单独判断「文档移动 / 项目移动 / 两者都移动」（需求 4.3.5）。
 */
import { dirname, resolve } from 'node:path'
import type { RootState } from '../../shared/types'
import { probeProjectRoot, type ProbeResult } from './probe'
import { isDirectory } from '../fsx'
import type { RootCache } from './rootCache'

export interface RootServiceDeps {
  cache: RootCache
  probe?: (docPath: string) => Promise<ProbeResult>
  directoryExists?: (path: string) => Promise<boolean>
  now?: () => Date
}

export interface RootService {
  resolve(docPath: string): Promise<RootState>
  confirm(docPath: string, rootPath: string, source?: 'confirmed' | 'manual'): Promise<RootState>
  useFallback(docPath: string): Promise<RootState>
  suggestion(docPath: string): Promise<ProbeResult>
}

export function createRootService(deps: RootServiceDeps): RootService {
  const probe = deps.probe ?? probeProjectRoot
  const directoryExists = deps.directoryExists ?? isDirectory
  const now = deps.now ?? (() => new Date())

  const remember = (docPath: string, rootPath: string, isFallback: boolean) => {
    deps.cache.set(docPath, {
      rootPath: resolve(rootPath),
      isFallback,
      updatedAt: now().toISOString()
    })
  }

  return {
    async resolve(docPath: string): Promise<RootState> {
      const abs = resolve(docPath)
      const cached = deps.cache.get(abs)

      if (cached) {
        if (await directoryExists(cached.rootPath)) {
          return {
            docPath: abs,
            rootPath: cached.rootPath,
            isFallback: cached.isFallback,
            needsConfirm: false,
            suggested: null,
            source: 'cache'
          }
        }
        // 缓存路径已失效（目录被删 / 移动 / 盘符变化）
        deps.cache.remove(abs)
        const result = await probe(abs)
        return {
          docPath: abs,
          rootPath: null,
          isFallback: false,
          needsConfirm: true,
          suggested: result.suggested,
          source: 'pending',
          reason: '上次记录的项目根已失效，需要重新确认'
        }
      }

      const result = await probe(abs)
      return {
        docPath: abs,
        rootPath: null,
        isFallback: false,
        needsConfirm: true,
        suggested: result.suggested,
        source: 'pending'
      }
    },

    async confirm(docPath: string, rootPath: string, source: 'confirmed' | 'manual' = 'confirmed'): Promise<RootState> {
      const abs = resolve(docPath)
      const target = resolve(rootPath)
      if (!(await directoryExists(target))) {
        throw new Error(`目录不存在或不可访问：${target}`)
      }
      remember(abs, target, false)
      return {
        docPath: abs,
        rootPath: target,
        isFallback: false,
        needsConfirm: false,
        suggested: null,
        source
      }
    },

    async useFallback(docPath: string): Promise<RootState> {
      const abs = resolve(docPath)
      const fallback = dirname(abs)
      remember(abs, fallback, true)
      return {
        docPath: abs,
        rootPath: fallback,
        isFallback: true,
        needsConfirm: false,
        suggested: null,
        source: 'fallback',
        reason: '未选择项目根，已使用文档所在目录兜底'
      }
    },

    suggestion(docPath: string): Promise<ProbeResult> {
      return probe(resolve(docPath))
    }
  }
}

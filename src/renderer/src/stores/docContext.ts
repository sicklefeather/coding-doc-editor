/**
 * 文档上下文注入：一个标签内的阅读视图 / 关联块共享同一个 DocSession。
 * 组件不自己去查全局状态，避免多组分屏时渲染到别的文档。
 */
import { inject, provide, type InjectionKey } from 'vue'
import type { DocSession } from './doc'

export const DOC_SESSION: InjectionKey<DocSession> = Symbol('codingdoc-doc-session')

export function provideDocSession(session: DocSession): void {
  provide(DOC_SESSION, session)
}

export function useDocSession(): DocSession {
  const session = inject(DOC_SESSION)
  if (!session) throw new Error('DocSession 未提供：关联块必须渲染在 DocumentView 内')
  return session
}

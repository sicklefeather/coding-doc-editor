/**
 * Monaco 初始化（任务书二：代码编辑器用 Monaco，不自造编辑器）
 *
 * 只需要 Monaco 的高亮 / 括号匹配 / 自动缩进 / 行号等主线程能力，
 * 语言服务（TS 诊断等）一律不用——CodingDoc 的解析与校验由核心引擎负责。
 * 因此这里优先创建真实 worker，创建失败时退回一个空 worker，
 * 保证开发环境（http）与生产环境（app://）都不会因为 worker 加载失败而崩。
 */
import * as monaco from 'monaco-editor'
import EditorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker'
import { DSL_TOKENIZER } from '@shared/doc/dsl'

function createFallbackWorker(): Worker {
  const source = 'self.onmessage = function () {};'
  return new Worker(URL.createObjectURL(new Blob([source], { type: 'text/javascript' })))
}

window.MonacoEnvironment = {
  getWorker() {
    try {
      return new EditorWorker()
    } catch {
      return createFallbackWorker()
    }
  }
}

monaco.editor.setTheme('vs')

export function monacoLanguage(lang: string): string {
  const value = (lang || '').trim().toLowerCase()
  if (value === 'js' || value === 'javascript') return 'javascript'
  if (value === 'ts' || value === 'typescript') return 'typescript'
  if (value === 'c#' || value === 'cs' || value === 'csharp') return 'csharp'
  if (!value) return 'plaintext'
  return value
}

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/** 只读代码块的语法高亮（不创建编辑器实例） */
export async function highlightCode(code: string, lang: string): Promise<string> {
  if (!code.trim()) return ''
  try {
    return await monaco.editor.colorize(code, monacoLanguage(lang), { tabSize: 2 })
  } catch {
    return escapeHtml(code)
  }
}

export { monaco }

let dslLanguageReady = false

/** 注册 DSL 的轻量语法高亮（规则是 @shared/doc/dsl 里的可测纯数据；测试桩会安全跳过） */
export function ensureDslLanguage(): void {
  if (dslLanguageReady) return
  const api = monaco as unknown as {
    languages?: {
      register?: (id: { id: string }) => void
      setMonarchTokensProvider?: (id: string, provider: unknown) => void
    }
  }
  if (!api.languages?.register || !api.languages.setMonarchTokensProvider) return
  api.languages.register({ id: 'codingdoc-dsl' })
  // 不要在这里内联正则：历史上 `\b` 被脚本转义成退格字符，导致类型完全不高亮（DECISIONS #83）
  api.languages.setMonarchTokensProvider('codingdoc-dsl', DSL_TOKENIZER)
  dslLanguageReady = true
}

/** 测试用的 Monaco 桩：UI 测试不需要真正的编辑器，只需要不抛错 */
export function monacoLanguage(lang: string): string {
  return lang || 'plaintext'
}

export function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

export async function highlightCode(code: string): Promise<string> {
  return escapeHtml(code)
}

export const monaco = {
  editor: {
    setTheme() {},
    setModelLanguage() {},
    create() {
      return {
        getValue: () => '',
        setValue() {},
        onDidChangeModelContent() {},
        updateOptions() {},
        getModel: () => null,
        revealLineInCenter() {},
        setPosition() {},
        focus() {},
        dispose() {}
      }
    },
    colorize: async (text: string) => escapeHtml(text)
  }
}

export function ensureDslLanguage(): void {
  // 测试桩：不需要注册 Monaco 语言
}

/** 测试用的 monaco-editor 桩（组件只在 onMounted 里用到它） */
export const editor = {
  setTheme() {},
  setModelLanguage() {},
  colorize: async (text: string) => text,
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
  }
}

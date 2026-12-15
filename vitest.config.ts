import { defineConfig } from 'vitest/config'
import vue from '@vitejs/plugin-vue'
import { resolve } from 'node:path'

export default defineConfig({
  plugins: [vue()],
  resolve: {
    alias: [
      { find: /^@shared\//, replacement: `${resolve('src/shared')}/` },
      { find: /^@renderer\/monaco$/, replacement: resolve('tests/mocks/monaco.ts') },
      { find: /^monaco-editor$/, replacement: resolve('tests/mocks/monaco-editor.ts') },
      { find: /^@vue-flow\/core$/, replacement: resolve('tests/mocks/vue-flow.ts') },
      { find: /^@renderer\//, replacement: `${resolve('src/renderer/src')}/` }
    ]
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts']
  }
})

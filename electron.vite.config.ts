import { resolve } from 'node:path'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import vue from '@vitejs/plugin-vue'

const shared = { '@shared': resolve('src/shared') }

export default defineConfig({
  // 主进程（Node）：文件读写、项目根探测与弹窗、同步写回、本地缓存
  main: {
    plugins: [externalizeDepsPlugin()],
    resolve: { alias: shared },
    build: {
      rollupOptions: { input: { index: resolve('src/main/index.ts') } }
    }
  },
  // preload：只暴露最小 API（contextBridge），不开 nodeIntegration
  preload: {
    plugins: [externalizeDepsPlugin()],
    resolve: { alias: shared },
    build: {
      rollupOptions: { input: { index: resolve('src/preload/index.ts') } }
    }
  },
  // 渲染进程（Chromium + Vue 3）：双模式视图、标签渲染、Monaco
  renderer: {
    resolve: {
      alias: { '@renderer': resolve('src/renderer/src'), ...shared }
    },
    plugins: [vue()],
    build: {
      rollupOptions: {
        input: {
          index: resolve('src/renderer/index.html'),
          'root-dialog': resolve('src/renderer/root-dialog.html')
        }
      }
    }
  }
})

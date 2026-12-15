#!/usr/bin/env node
/**
 * codingdoc export <文档路径> [项目根]
 * 构建前强制导出：复用编辑器主进程的导出器，不重复实现解析 / 序列化。
 */
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { existsSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const args = process.argv.slice(2)
if (args[0] !== 'export' || !args[1]) {
  console.error('usage: codingdoc export <document.codingdoc> [project-root]')
  process.exit(2)
}
const doc = resolve(args[1])
if (!existsSync(doc)) {
  console.error(`error: document not found: ${doc}`)
  process.exit(1)
}
const root = args[2] ? resolve(args[2]) : dirname(doc)
let electronPath
try {
  const electron = require('electron')
  electronPath = typeof electron === 'string' ? electron : electron.default ?? electron
} catch {
  console.error('error: electron runtime is not installed')
  process.exit(1)
}
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
const appDir = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const result = spawnSync(electronPath, [appDir, '--export', doc, root], {
  stdio: 'inherit',
  env
})
process.exit(result.status ?? 1)

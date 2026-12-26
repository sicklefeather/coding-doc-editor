/**
 * 主进程入口（Node 侧）
 *
 * 架构约定（任务书三）：主进程负责读写 .codingdoc 与源文件、项目根探测与弹窗、
 * 同步写回、本地缓存；渲染进程只通过 preload 暴露的最小 API 发请求，不碰 fs。
 *
 * 生产环境用自定义 `app://` 协议加载前端（而不是 file://）：
 * 这样页面有一个正常的 origin，Monaco 的 worker chunk、fetch 等才不会因 file:// 被拦截。
 */
import { app, BrowserWindow, protocol } from 'electron'
import { promises as fsp } from 'node:fs'
import { extname, join, normalize, relative, isAbsolute, resolve } from 'node:path'
import { registerIpc, type AppRuntimeState } from './ipc'
import { registerRootDialogIpc } from './rootDialog'
import { buildAppMenu } from './menu'
import { exportDocument } from './export/service'

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'app',
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true }
  }
])

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.ts': 'text/typescript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.avif': 'image/avif',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.flac': 'audio/flac',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.ogv': 'video/ogg',
  '.mov': 'video/quicktime',
  '.mkv': 'video/x-matroska',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.map': 'application/json; charset=utf-8'
}

const runtimeState: AppRuntimeState = { isDirty: false, allowClose: false }

function dirnamePathCompat(path: string): string {
  const normalized = path.replace(/\\/g, '/')
  return normalized.slice(0, normalized.lastIndexOf('/')) || '.'
}

let mainWindow: BrowserWindow | null = null

/** 命令行 / 关联启动传来的文件（`codingdoc.exe a.codingdoc b.codingdoc`） */
const STARTUP_FILE_RE = /\.(codingdoc|js|cs|json)$/i

function collectStartupPaths(argv: string[]): string[] {
  const paths: string[] = []
  for (const arg of argv.slice(1)) {
    if (!arg || arg.startsWith('-')) continue
    if (!STARTUP_FILE_RE.test(arg)) continue
    const abs = resolve(arg)
    if (paths.some((item) => item.toLowerCase() === abs.toLowerCase())) continue
    paths.push(abs)
  }
  return paths
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1320,
    height: 880,
    minWidth: 980,
    minHeight: 620,
    show: false,
    backgroundColor: '#f7f8fa',
    title: `CodingDoc v${app.getVersion()}`,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  })

  mainWindow.once('ready-to-show', () => mainWindow?.show())

  // 冒烟检查钩子：CODINGDOC_SMOKE=1 时记录渲染进程的错误，加载完成后自动退出。
  // 仅用于「能启动 / 前端能加载」的自动验证，不影响正常使用。
  if (process.env['CODINGDOC_SMOKE'] === '1') {
    const errors: string[] = []
    mainWindow.webContents.on('console-message', (...args: unknown[]) => {
      const message = args[2] as string
      const level = args[1] as number
      if (level >= 2) errors.push(message)
      console.log(`[renderer:${level}] ${message}`)
    })
    mainWindow.webContents.once('did-finish-load', () => {
      setTimeout(() => {
        console.log(`[smoke] renderer-errors=${errors.length}`)
        app.exit(errors.length > 0 ? 1 : 0)
      }, 2500)
    })
  }

  // 未保存提醒（需求 8）：有改动时先拦下关闭，交给渲染进程询问用户
  mainWindow.on('close', (event) => {
    if (runtimeState.allowClose || !runtimeState.isDirty) return
    event.preventDefault()
    mainWindow?.webContents.send('app:close-requested')
  })

  mainWindow.on('closed', () => {
    mainWindow = null
  })

  const devUrl = process.env['ELECTRON_RENDERER_URL']
  if (devUrl) void mainWindow.loadURL(devUrl)
  else void mainWindow.loadURL('app://local/index.html')

  // 页面就绪后再把命令行传入的文件推给渲染进程（否则渲染进程还没订阅）
  const startupPaths = collectStartupPaths(process.argv)
  if (startupPaths.length > 0) {
    mainWindow.webContents.once('did-finish-load', () => {
      mainWindow?.webContents.send('workspace:open-paths', startupPaths)
    })
  }
}

function registerAppProtocol(): void {
  const rendererDir = normalize(join(__dirname, '../renderer'))

  protocol.handle('app', async (request) => {
    try {
      const url = new URL(request.url)
      // 媒体资源：app://resource/<base64url 项目根>/<相对路径>，不让渲染进程碰 file://
      if (url.hostname === 'resource') {
        const parts = url.pathname.split('/').filter(Boolean)
        const projectRoot = Buffer.from(parts.shift() ?? '', 'base64url').toString('utf8')
        const relPath = parts.map((part) => decodeURIComponent(part)).join('/')
        const abs = resolve(projectRoot, relPath)
        const inside = relative(projectRoot, abs)
        if (!projectRoot || !relPath || inside.startsWith('..') || isAbsolute(inside)) {
          return new Response('Forbidden', { status: 403 })
        }
        const data = await fsp.readFile(abs)
        return new Response(new Uint8Array(data), {
          headers: {
            'content-type': MIME_TYPES[extname(abs).toLowerCase()] ?? 'application/octet-stream',
            'cache-control': 'no-store'
          }
        })
      }
      const filePath = normalize(join(rendererDir, decodeURIComponent(url.pathname)))
      const rel = relative(rendererDir, filePath)
      if (rel.startsWith('..') || isAbsolute(rel)) {
        return new Response('Forbidden', { status: 403 })
      }
      const data = await fsp.readFile(filePath)
      const mime = MIME_TYPES[extname(filePath).toLowerCase()] ?? 'application/octet-stream'
      return new Response(new Uint8Array(data), { headers: { 'content-type': mime } })
    } catch {
      return new Response('Not Found', { status: 404 })
    }
  })
}

app.whenReady().then(async () => {
  // 命令行导出：codingdoc export <文档> [项目根]，构建前强制导出（需求 6.7.4）
  const exportArg = process.argv.indexOf('--export')
  if (exportArg >= 0) {
    const docPath = resolve(process.argv[exportArg + 1] ?? '')
    const projectRoot = resolve(process.argv[exportArg + 2] ?? dirnamePathCompat(docPath))
    try {
      const result = await exportDocument(docPath, projectRoot)
      for (const file of result.files) console.log(`exported: ${file}`)
      for (const error of result.errors) console.error(`error: ${error}`)
      app.exit(result.ok ? 0 : 1)
    } catch (error) {
      console.error(`error: ${(error as Error).message}`)
      app.exit(1)
    }
    return
  }

  registerAppProtocol()
  registerRootDialogIpc()
  registerIpc(() => mainWindow, runtimeState)
  buildAppMenu(() => mainWindow)
  createWindow()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

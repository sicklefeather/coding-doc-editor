/** 外部程序打开与 drawio 识别的共享数据（需求 8.1），纯逻辑、不碰 fs / shell */

export interface ExternalApp {
  id: string
  /** 菜单里显示的名称 */
  name: string
  /** 可执行路径或命令 */
  command: string
  /** 启动参数模板，{path} 替换为文件绝对路径 */
  args: string
  /** 适用扩展名（含点，小写），如 .png / .drawio */
  extensions: string[]
}

export interface ExternalAppsConfig {
  apps: ExternalApp[]
}

export const DEFAULT_EXTERNAL_APPS: ExternalAppsConfig = {
  apps: []
}

export function normalizeExternalApps(input: unknown): ExternalAppsConfig {
  const raw = (input ?? {}) as Partial<ExternalAppsConfig>
  if (!Array.isArray(raw.apps)) return { apps: [] }
  const seen = new Set<string>()
  const apps: ExternalApp[] = []
  for (const item of raw.apps) {
    if (!item || typeof item !== 'object') continue
    const app = item as Partial<ExternalApp>
    const name = String(app.name ?? '').trim()
    const command = String(app.command ?? '').trim()
    if (!name || !command) continue
    const extensions = Array.isArray(app.extensions)
      ? Array.from(
          new Set(
            app.extensions
              .map((ext) => String(ext).trim().toLowerCase())
              .filter((ext) => /^\.[a-z0-9]+$/.test(ext))
          )
        )
      : []
    const id = String(app.id ?? `${name}-${command}`).trim() || `${name}-${command}`
    if (seen.has(id)) continue
    seen.add(id)
    apps.push({ id, name, command, args: String(app.args ?? '{path}'), extensions })
  }
  return { apps }
}

export function extensionOf(path: string): string {
  const name = path.split(/[\\/]/).pop() ?? ''
  const dot = name.lastIndexOf('.')
  return dot < 0 ? '' : name.slice(dot).toLowerCase()
}

/** 按扩展名匹配外部程序；同一扩展名可有多个，顺序即菜单顺序 */
export function appsForExtension(config: ExternalAppsConfig, path: string): ExternalApp[] {
  const ext = extensionOf(path)
  if (!ext) return []
  return config.apps.filter((app) => app.extensions.includes(ext))
}

/** 用文件绝对路径替换 {path}；没有占位符时把路径作为最后一个参数 */
export function renderArgs(template: string | undefined, absolutePath: string): string[] {
  const raw = String(template ?? '').trim()
  if (!raw) return [absolutePath]
  if (raw.includes('{path}')) {
    return raw
      .split(/\s+/)
      .map((part) => part.replace(/"\{path\}"/g, absolutePath).replace(/\{path\}/g, `"${absolutePath}"`))
  }
  return [...raw.split(/\s+/), `"${absolutePath}"`]
}

/** drawio 在 PNG tEXt / zTXt 与 SVG content / <diagram> 里留下的特征 */
export function drawioFeatures(text: string): boolean {
  return /mxfile|mxGraphModel|<diagram[\s>]/i.test(text)
}

function ascii(text: string): string {
  let out = ''
  for (let i = 0; i < text.length; i++) out += String.fromCharCode(text.charCodeAt(i) & 0xff)
  return out
}

/**
 * 识别 PNG 文本块（tEXt / zTXt）里的 drawio 数据。
 * zTXt 的解压由调用方注入（主进程用 node:zlib），避免共享层依赖 Node。
 */
export function detectDrawioPng(
  bytes: Uint8Array,
  inflate?: (data: Uint8Array) => Uint8Array
): boolean {
  const signature = [137, 80, 78, 71, 13, 10, 26, 10]
  if (bytes.length < signature.length || signature.some((byte, index) => bytes[index] !== byte)) return false
  let offset = 8
  while (offset + 12 <= bytes.length) {
    const length = ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0
    const type = ascii(String.fromCharCode(...bytes.slice(offset + 4, offset + 8)))
    const dataStart = offset + 8
    if (length > bytes.length - dataStart - 4) return false
    const data = bytes.slice(dataStart, dataStart + length)
    if (type === 'tEXt' || type === 'zTXt') {
      const zero = data.indexOf(0)
      if (zero >= 0) {
        const keyword = ascii(String.fromCharCode(...data.slice(0, zero)))
        let payload = ascii(String.fromCharCode(...data.slice(zero + 1)))
        if (type === 'zTXt') {
          if (!inflate) return false
          try {
            payload = ascii(String.fromCharCode(...inflate(data.slice(zero + 2))))
          } catch {
            return false
          }
          if (drawioFeatures(payload)) return true
          offset = dataStart + length + 4
          continue
        }
        if (drawioFeatures(keyword) || drawioFeatures(payload)) return true
      }
    }
    offset = dataStart + length + 4
  }
  return false
}

/** SVG 直接按文本特征判断；任意读取失败由调用方静默降级 */
export function detectDrawioSvg(text: string): boolean {
  return drawioFeatures(text)
}

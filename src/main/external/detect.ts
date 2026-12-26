/**
 * 内置程序安装位置探测（DECISIONS #136）：枚举本机盘符并浅层扫描常见软件目录，
 * 使装在 D 盘等非系统盘的程序也能免配置出现在「打开方式」里。
 * 只碰 fs，不含业务判断；候选 exe 的拼装与匹配留在 @shared/external 的纯函数里。
 */
import { existsSync, readdirSync } from 'node:fs'

const CONTAINER_NAMES = [
  'Program Files', 'Program Files (x86)', 'Application', 'Apps', 'Software', 'Programs', 'Tools'
]
const TARGET = /krita|draw\.?io/i

/** 枚举本机存在的盘符 C..Z */
export function localDriveRoots(exists: (path: string) => boolean = existsSync): string[] {
  const out: string[] = []
  for (let code = 67; code <= 90; code++) {
    const root = `${String.fromCharCode(code)}:/`
    if (exists(root)) out.push(root)
  }
  return out
}

function safeList(dir: string): string[] {
  try {
    return readdirSync(dir)
  } catch {
    return []
  }
}

/** 盘根及其常见软件容器下，名字含 krita / drawio 的一级目录（不做全盘递归） */
export function findInstallDirs(
  exists: (path: string) => boolean = existsSync,
  list: (dir: string) => string[] = safeList
): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  const add = (dir: string) => {
    const norm = dir.replace(/\\/g, '/').replace(/\/+$/, '')
    if (!seen.has(norm)) {
      seen.add(norm)
      out.push(norm)
    }
  }
  for (const root of localDriveRoots(exists)) {
    for (const parent of [root, ...CONTAINER_NAMES.map((name) => `${root}${name}`)]) {
      if (!exists(parent)) continue
      for (const name of list(parent)) {
        if (TARGET.test(name)) add(`${parent}/${name}`)
      }
    }
  }
  return out
}

let cached: string[] | null = null

/** 安装位置在运行期不变，进程内缓存一次即可 */
export function detectedInstallDirs(): string[] {
  if (cached === null) cached = findInstallDirs()
  return cached
}

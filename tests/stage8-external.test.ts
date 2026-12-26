/** 阶段 8：外部程序匹配、drawio 识别与资源信息（需求 8.1） */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, readFile, rm, writeFile, utimes } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { deflateSync, inflateSync } from 'node:zlib'
import { spawn } from 'node:child_process'
import { shell } from 'electron'
import {
  appsForExtension,
  detectBuiltinApps,
  detectDrawioCommand,
  detectDrawioPng,
  detectDrawioSvg,
  drawioCandidates,
  DRAWIO_APP_ID,
  drawioFeatures,
  KRITA_APP_ID,
  kritaCandidates,
  normalizeExternalApps,
  renderArgs
} from '@shared/external'
import { locateResource, resourceInfo } from '../src/main/external/resource'
import { openExternal } from '../src/main/external/service'
import { findInstallDirs, localDriveRoots } from '../src/main/external/detect'

vi.mock('electron', () => ({ shell: { openPath: vi.fn(async () => '') } }))
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>()
  return { ...actual, spawn: vi.fn(() => ({ unref: vi.fn() })) }
})
vi.mock('../src/main/store', () => ({ readExternalApps: () => ({ apps: [] }) }))
// 单测不依赖本机实际装了什么程序；纯函数 findInstallDirs 仍走真实实现
vi.mock('../src/main/external/detect', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/main/external/detect')>()
  return { ...actual, detectedInstallDirs: () => [] }
})

let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'codingdoc-external-'))
  await mkdir(join(root, 'Images'), { recursive: true })
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

function pngWithText(keyword: string, text: string): Uint8Array {
  const chunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(8)
    head.writeUInt32BE(data.length, 0)
    head.write(type, 4, 'ascii')
    const body = Buffer.concat([head, data, Buffer.alloc(4)])
    return body
  }
  const ihdr = chunk('IHDR', Buffer.alloc(13))
  const payload = Buffer.concat([Buffer.from(keyword, 'latin1'), Buffer.from([0]), Buffer.from(text, 'latin1')])
  return new Uint8Array(
    Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), ihdr, chunk('tEXt', payload), chunk('IEND', Buffer.alloc(0))])
  )
}

describe('外部程序配置（需求 8.1.3）', () => {
  it('按扩展名匹配，多程序收敛到打开方式子菜单', () => {
    const config = normalizeExternalApps({
      apps: [
        { id: 'a', name: 'Photoshop', command: 'ps.exe', args: '{path}', extensions: ['.PNG', '.psd'] },
        { id: 'b', name: 'drawio', command: 'drawio.exe', args: '{path}', extensions: ['.png'] },
        { id: 'c', name: '其他', command: 'x.exe', args: '{path}', extensions: ['.js'] }
      ]
    })
    expect(appsForExtension(config, 'Images/hero.png').map((app) => app.name)).toEqual(['Photoshop', 'drawio'])
    expect(appsForExtension(config, 'Scripts/a.js').map((app) => app.name)).toEqual(['其他'])
  })

  it('{path} 参数替换；无占位时把路径放最后', () => {
    expect(renderArgs('"{path}" --edit', 'C:\\项目\\a.png')).toEqual(['C:\\项目\\a.png', '--edit'])
    expect(renderArgs(undefined, '/tmp/a.png')).toEqual(['/tmp/a.png'])
    expect(renderArgs('--open', '/tmp/a.png')).toEqual(['--open', '"/tmp/a.png"'])
  })

  it('配置清洗：去空、去重、限扩展名格式', () => {
    const config = normalizeExternalApps({
      apps: [
        { name: 'A', command: 'a.exe', extensions: ['.PNG', 'png', '.png'] },
        { name: '', command: 'b.exe', extensions: ['.png'] }
      ]
    })
    expect(config.apps).toHaveLength(1)
    expect(config.apps[0].extensions).toEqual(['.png'])
  })

  it('资源按 base 定位且拒绝越出项目根', () => {
    expect(locateResource({ projectRoot: root, base: 'Assets/Resources', value: 'Icons/a.png' })).toBe(
      join(root, 'Assets', 'Resources', 'Icons', 'a.png')
    )
    expect(locateResource({ projectRoot: root, base: 'Assets/Resources', value: 'Assets/Resources/Icons/a.png' })).toBe(
      join(root, 'Assets', 'Resources', 'Icons', 'a.png')
    )
    expect(() => locateResource({ projectRoot: root, value: '../escape.png' })).toThrow()
  })
})

describe('drawio 特征识别（需求 8.1.4）', () => {
  it('PNG tEXt / zTXt 与 SVG 能识别；普通图片静默降级', () => {
    expect(detectDrawioPng(pngWithText('mxfile', 'compressed data'))).toBe(true)
    const compressed = pngWithText('mxfile', '')
    expect(detectDrawioSvg('<svg><g content="&lt;mxfile&gt;..."></g></svg>')).toBe(true)
    expect(detectDrawioSvg('<svg><circle /></svg>')).toBe(false)
    expect(detectDrawioPng(new Uint8Array([1, 2, 3]))).toBe(false)
    expect(drawioFeatures('<diagram id="1">')).toBe(true)
    expect(compressed.length).toBeGreaterThan(0)
  })

  it('zTXt 走注入的 inflate，解压失败不影响其它来源', () => {
    const raw = Buffer.from('mxfile host=drawio', 'utf8')
    const ztx = (() => {
      const keyword = Buffer.concat([Buffer.from('mxfile', 'latin1'), Buffer.from([0, 0]), deflateSync(raw)])
      const head = Buffer.alloc(8)
      head.writeUInt32BE(keyword.length, 0)
      head.write('zTXt', 4, 'ascii')
      return Buffer.concat([head, keyword, Buffer.alloc(4)])
    })()
    const ihdr = Buffer.alloc(25)
    ihdr.writeUInt32BE(13, 0)
    ihdr.write('IHDR', 4, 'ascii')
    const png = new Uint8Array(
      Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), ihdr, ztx])
    )
    expect(detectDrawioPng(png, (data) => new Uint8Array(inflateSync(data)))).toBe(true)
    expect(detectDrawioPng(png, () => { throw new Error('bad') })).toBe(false)
  })
})

describe('打开后同步：mtime 变化（需求 8.1.5）', () => {
  it('资源信息带 URL 与 mtime；文件改写后 mtime 更新', async () => {
    const file = join(root, 'Images', 'hero.png')
    await writeFile(file, 'one', 'utf8')
    const first = await resourceInfo({ projectRoot: root, value: 'Images/hero.png' })
    expect(first.exists).toBe(true)
    expect(first.url).toContain('app://resource/')
    expect(first.mtimeMs).toBeGreaterThan(0)

    await utimes(file, new Date(2020, 0, 1), new Date(2020, 0, 1))
    const second = await resourceInfo({ projectRoot: root, value: 'Images/hero.png' })
    expect(second.mtimeMs).not.toBe(first.mtimeMs)
    expect(second.url).not.toBe(first.url)
  })

  it('文件不存在时返回 exists=false，不抛错', async () => {
    const result = await resourceInfo({ projectRoot: root, value: 'Images/missing.png' })
    expect(result.exists).toBe(false)
    expect(await readFile(join(root, 'Images', 'hero.png'), 'utf8').catch(() => null)).toBeNull()
  })

  it('候选扩展名可按 base + 无后缀值反查真实图片（DECISIONS #148）', async () => {
    await mkdir(join(root, 'Assets', 'Resources'), { recursive: true })
    await writeFile(join(root, 'Assets', 'Resources', 'wood.png'), 'png', 'utf8')
    const result = await resourceInfo({
      projectRoot: root,
      base: 'Assets/Resources',
      value: 'wood',
      extensions: ['png', 'jpg', 'webp']
    })
    expect(result.exists).toBe(true)
    expect(result.url).toContain('app://resource/')
    expect(result.url).toContain('Resources/wood.png')
  })
})

describe('「使用 drawio 打开」显式启动 drawio（DECISIONS #131）', () => {
  const savedLocalAppData = process.env.LOCALAPPDATA
  const savedProgramFiles = process.env.PROGRAMFILES
  let fakeLocal = ''

  beforeEach(() => {
    vi.clearAllMocks()
    fakeLocal = join(root, 'fake-local')
    process.env.LOCALAPPDATA = fakeLocal
    process.env.PROGRAMFILES = savedProgramFiles
  })

  afterEach(() => {
    if (savedLocalAppData === undefined) delete process.env.LOCALAPPDATA
    else process.env.LOCALAPPDATA = savedLocalAppData
    if (savedProgramFiles === undefined) delete process.env.PROGRAMFILES
    else process.env.PROGRAMFILES = savedProgramFiles
  })

  it('按常见安装位置探测 draw.io 可执行文件', () => {
    const env = { LOCALAPPDATA: 'C:/Users/u/AppData/Local', PROGRAMFILES: 'C:/Program Files' }
    const candidates = drawioCandidates(env)
    expect(candidates).toContain('C:/Users/u/AppData/Local/Programs/draw.io/draw.io.exe')
    expect(detectDrawioCommand(env, (p) => p.includes('Program Files'))).toBe(
      'C:/Program Files/Programs/draw.io/draw.io.exe'
    )
    expect(detectDrawioCommand(env, () => false)).toBeNull()
  })

  it('未配置外部程序时启动探测到的 drawio，不调用系统默认打开', async () => {
    const file = join(root, 'Images', '未命名绘图.drawio.png')
    await writeFile(file, 'x', 'utf8')
    const exe = join(fakeLocal, 'Programs', 'draw.io', 'draw.io.exe')
    await mkdir(dirname(exe), { recursive: true })
    await writeFile(exe, '', 'utf8')

    const result = await openExternal({
      projectRoot: root,
      value: 'Images/未命名绘图.drawio.png',
      appId: DRAWIO_APP_ID
    })
    expect(result.ok).toBe(true)
    expect(spawn).toHaveBeenCalledWith(exe.replace(/\\/g, '/'), [`"${file}"`], expect.objectContaining({ shell: true }))
    expect(shell.openPath).not.toHaveBeenCalled()
  })

  it('drawio 路径含空格时给命令加引号（Program Files）', async () => {
    const file = join(root, 'Images', '未命名绘图.drawio.png')
    await writeFile(file, 'x', 'utf8')
    const programFiles = join(root, 'Program Files')
    const exe = join(programFiles, 'draw.io', 'draw.io.exe')
    await mkdir(dirname(exe), { recursive: true })
    await writeFile(exe, '', 'utf8')
    delete process.env.LOCALAPPDATA
    process.env.PROGRAMFILES = programFiles

    const result = await openExternal({
      projectRoot: root,
      value: 'Images/未命名绘图.drawio.png',
      appId: DRAWIO_APP_ID
    })
    expect(result.ok).toBe(true)
    expect(spawn).toHaveBeenCalledWith(`"${exe.replace(/\\/g, '/')}"`, [`"${file}"`], expect.objectContaining({ shell: true }))
    expect(shell.openPath).not.toHaveBeenCalled()
  })

  it('找不到 drawio 时给明确提示，绝不退回 Windows 图片查看器', async () => {
    const file = join(root, 'Images', '未命名绘图.drawio.png')
    await writeFile(file, 'x', 'utf8')

    const result = await openExternal({
      projectRoot: root,
      value: 'Images/未命名绘图.drawio.png',
      appId: DRAWIO_APP_ID
    })
    expect(result.ok).toBe(false)
    expect(result.message).toContain('设置 → 外部程序')
    expect(shell.openPath).not.toHaveBeenCalled()
    expect(spawn).not.toHaveBeenCalled()
  })

  it('系统默认打开仍走 shell.openPath', async () => {
    const file = join(root, 'Images', '未命名绘图.drawio.png')
    await writeFile(file, 'x', 'utf8')
    const result = await openExternal({ projectRoot: root, value: 'Images/未命名绘图.drawio.png', appId: 'system' })
    expect(result.ok).toBe(true)
    expect(shell.openPath).toHaveBeenCalledWith(file)
  })
})

describe('Krita 免配置自动探测（DECISIONS #135）', () => {
  const savedProgramFiles = process.env.PROGRAMFILES
  let programFiles = ''

  beforeEach(() => {
    vi.clearAllMocks()
    programFiles = join(root, 'Program Files')
    process.env.PROGRAMFILES = programFiles
    delete process.env.LOCALAPPDATA
  })

  afterEach(() => {
    if (savedProgramFiles === undefined) delete process.env.PROGRAMFILES
    else process.env.PROGRAMFILES = savedProgramFiles
  })

  it('按 Krita 默认安装位置探测并生成内置项', () => {
    const env = { PROGRAMFILES: 'C:/Program Files', LOCALAPPDATA: 'C:/Users/u/AppData/Local' }
    const candidates = kritaCandidates(env)
    expect(candidates).toContain('C:/Program Files/Krita (x64)/bin/krita.exe')
    expect(candidates).toContain('C:/Program Files/Krita/bin/krita.exe')
    expect(detectBuiltinApps(env, (p) => p.includes('Krita (x64)'))).toEqual([
      expect.objectContaining({ id: KRITA_APP_ID, name: 'Krita', args: '' })
    ])
    expect(detectBuiltinApps(env, () => false)).toEqual([])
  })

  it('未配置外部程序时启动探测到的 Krita，不调用系统默认打开', async () => {
    const file = join(root, 'Images', 'hero.png')
    await writeFile(file, 'x', 'utf8')
    const exe = join(programFiles, 'Krita (x64)', 'bin', 'krita.exe')
    await mkdir(dirname(exe), { recursive: true })
    await writeFile(exe, '', 'utf8')

    const result = await openExternal({ projectRoot: root, value: 'Images/hero.png', appId: KRITA_APP_ID })
    expect(result.ok).toBe(true)
    expect(spawn).toHaveBeenCalledWith(`"${exe.replace(/\\/g, '/')}"`, [`"${file}"`], expect.objectContaining({ shell: true }))
    expect(shell.openPath).not.toHaveBeenCalled()
  })

  it('找不到 Krita 时给明确提示，绝不退回系统默认打开', async () => {
    const file = join(root, 'Images', 'hero.png')
    await writeFile(file, 'x', 'utf8')
    const result = await openExternal({ projectRoot: root, value: 'Images/hero.png', appId: KRITA_APP_ID })
    expect(result.ok).toBe(false)
    expect(result.message).toContain('Krita')
    expect(shell.openPath).not.toHaveBeenCalled()
    expect(spawn).not.toHaveBeenCalled()
  })
})

describe('非系统盘安装目录探测（DECISIONS #136）', () => {
  it('枚举存在的盘符，浅层扫描常见软件容器', () => {
    const exists = (p: string) => ['C:/', 'D:/', 'D:/Application', 'D:/Application/Krita'].includes(p)
    const list = (dir: string) =>
      dir === 'D:/' ? ['Application', '1.png']
      : dir === 'D:/Application' ? ['Krita', 'drawio', 'Typora']
      : []
    expect(localDriveRoots(exists)).toEqual(['C:/', 'D:/'])
    expect(findInstallDirs(exists, list)).toEqual(['D:/Application/Krita', 'D:/Application/drawio'])
  })

  it('D 盘自定义安装目录也能命中内置 Krita 与 drawio', () => {
    const env = { PROGRAMFILES: 'C:/Program Files', LOCALAPPDATA: 'C:/Users/u/AppData/Local' }
    const extra = ['D:/Application/Krita', 'D:/Application/drawio']
    const files = new Set([
      'D:/Application/Krita/bin/krita.exe',
      'D:/Application/drawio/draw.io.exe'
    ])
    const exists = (p: string) => files.has(p)
    expect(kritaCandidates(env, extra)).toContain('D:/Application/Krita/bin/krita.exe')
    expect(detectDrawioCommand(env, exists, extra)).toBe('D:/Application/drawio/draw.io.exe')
    expect(detectBuiltinApps(env, exists, extra)).toEqual([
      expect.objectContaining({ id: KRITA_APP_ID, name: 'Krita', command: 'D:/Application/Krita/bin/krita.exe' })
    ])
  })
})

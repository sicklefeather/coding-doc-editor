/**
 * 媒体导入：项目外文件复制进项目（DECISIONS #104）
 */
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { importMediaFile, isInsideRoot, uniqueImportName } from '../src/main/resourceImport'

const dirs: string[] = []
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'codingdoc-media-'))
  dirs.push(dir)
  return dir
}

describe('媒体导入路径判定', () => {
  it('项目内文件直接返回相对路径，不复制', () => {
    const root = 'D:/proj/game'
    expect(isInsideRoot(root, 'D:/proj/game/Assets/hero.png')).toBe(true)
    expect(isInsideRoot(root, 'D:/proj/other/hero.png')).toBe(false)
  })

  it('Windows 跨盘符不算项目内', () => {
    expect(isInsideRoot('D:/proj/game', 'C:/Users/me/Downloads/hero.png')).toBe(false)
  })

  it('同名冲突加 -2 / -3', () => {
    expect(uniqueImportName([], 'hero.png')).toBe('hero.png')
    expect(uniqueImportName(['hero.png'], 'hero.png')).toBe('hero-2.png')
    expect(uniqueImportName(['hero.png', 'hero-2.png'], 'hero.png')).toBe('hero-3.png')
  })
})

describe('importMediaFile', () => {
  it('项目内文件返回相对路径、copied=false', async () => {
    const base = await tempDir()
    const root = join(base, 'proj')
    const { mkdir } = await import('node:fs/promises')
    await mkdir(root, { recursive: true })
    await writeFile(join(root, 'hero.png'), 'x')
    const result = await importMediaFile(root, join(root, 'hero.png'))
    expect(result).toEqual({ fullPath: 'hero.png', copied: false })
  })

  it('项目外文件复制进 images/、copied=true，且内容一致', async () => {
    const base = await tempDir()
    const root = join(base, 'proj')
    const outside = join(base, 'outside')
    const { mkdir } = await import('node:fs/promises')
    await mkdir(root, { recursive: true })
    await mkdir(outside, { recursive: true })
    await writeFile(join(outside, 'hero.png'), 'PNGDATA')
    const result = await importMediaFile(root, join(outside, 'hero.png'))
    expect(result.copied).toBe(true)
    expect(result.fullPath).toBe('images/hero.png')
    expect(await readFile(join(root, 'images', 'hero.png'), 'utf8')).toBe('PNGDATA')
  })

  it('可指定自定义导入目录（DECISIONS #110）', async () => {
    const base = await tempDir()
    const root = join(base, 'proj')
    const outside = join(base, 'outside')
    const { mkdir } = await import('node:fs/promises')
    await mkdir(root, { recursive: true })
    await mkdir(outside, { recursive: true })
    await writeFile(join(outside, 'hero.png'), 'PNG')
    const result = await importMediaFile(root, join(outside, 'hero.png'), 'Assets/Textures')
    expect(result).toEqual({ fullPath: 'Assets/Textures/hero.png', copied: true })
    expect(await readFile(join(root, 'Assets', 'Textures', 'hero.png'), 'utf8')).toBe('PNG')
  })

  it('导入目录越出项目根时抛错', async () => {
    const base = await tempDir()
    const root = join(base, 'proj')
    const outside = join(base, 'outside')
    const { mkdir } = await import('node:fs/promises')
    await mkdir(root, { recursive: true })
    await mkdir(outside, { recursive: true })
    await writeFile(join(outside, 'hero.png'), 'PNG')
    await expect(importMediaFile(root, join(outside, 'hero.png'), '../escape')).rejects.toThrow('越出项目根')
  })

  it('重复的外部文件名去重', async () => {
    const base = await tempDir()
    const root = join(base, 'proj')
    const outside = join(base, 'outside')
    const { mkdir } = await import('node:fs/promises')
    await mkdir(join(root, 'images'), { recursive: true })
    await mkdir(outside, { recursive: true })
    await writeFile(join(root, 'images', 'hero.png'), 'old')
    await writeFile(join(outside, 'hero.png'), 'new')
    const result = await importMediaFile(root, join(outside, 'hero.png'))
    expect(result.fullPath).toBe('images/hero-2.png')
    expect(await readFile(join(root, 'images', 'hero-2.png'), 'utf8')).toBe('new')
  })
})

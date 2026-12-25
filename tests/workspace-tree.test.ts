/**
 * 资源管理器目录扫描（需求 4.8.2）：白名单、排除目录、排序、项目根标记、截断
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { scanWorkspace } from '../src/main/workspace/tree'
import { DEFAULT_WORKSPACE_SETTINGS, type ExplorerTreeNode } from '@shared/workspace/types'

let root = ''

async function touch(...relative: string[]): Promise<void> {
  const full = join(root, ...relative)
  await mkdir(join(full, '..'), { recursive: true }).catch(() => undefined)
  await writeFile(full, 'x', 'utf8')
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'codingdoc-tree-'))
  await writeFile(join(root, 'a.codingdoc'), '<p>a</p>', 'utf8')
  await writeFile(join(root, 'readme.md'), 'md', 'utf8')
  await touch('Scripts', 'Player.js')
  await touch('Scripts', 'notes.txt')
  await touch('Scripts', 'Sub', 'Deep.cs')
  await touch('Data', 'items.json')
  await touch('node_modules', 'lib', 'x.js')
  await touch('.git', 'HEAD')
  await mkdir(join(root, 'Assets'), { recursive: true })
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

function names(nodes: ExplorerTreeNode[] | undefined): string[] {
  return (nodes ?? []).map((node) => node.name)
}

function findNode(nodes: ExplorerTreeNode[] | undefined, name: string): ExplorerTreeNode | undefined {
  return (nodes ?? []).find((node) => node.name === name)
}

describe('目录扫描', () => {
  it('只显示 .codingdoc 与白名单文件，目录在前、文件在后', async () => {
    const result = await scanWorkspace([root], { settings: DEFAULT_WORKSPACE_SETTINGS })
    expect(result.roots).toHaveLength(1)

    const tree = result.roots[0]
    expect(names(tree.children)).toEqual(['Assets', 'Data', 'Scripts', 'a.codingdoc'])
    // md / txt 不在白名单
    expect(names(tree.children)).not.toContain('readme.md')
    expect(names(tree.children)).not.toContain('notes.txt')
    // 空目录也显示（DECISIONS #125）
    expect(findNode(tree.children, 'Assets')?.type).toBe('dir')
    expect(names(findNode(tree.children, 'Assets')?.children)).toEqual([])
  })

  it('排除目录不进入树', async () => {
    const result = await scanWorkspace([root], { settings: DEFAULT_WORKSPACE_SETTINGS })
    const tree = result.roots[0]
    expect(names(tree.children)).not.toContain('node_modules')
    expect(names(tree.children)).not.toContain('.git')
  })

  it('嵌套目录与文件都在，且排序正确', async () => {
    const result = await scanWorkspace([root], { settings: DEFAULT_WORKSPACE_SETTINGS })
    const scripts = findNode(result.roots[0].children, 'Scripts')
    expect(scripts?.type).toBe('dir')
    expect(names(scripts?.children)).toEqual(['Sub', 'Player.js'])

    const sub = findNode(scripts?.children, 'Sub')
    expect(names(sub?.children)).toEqual(['Deep.cs'])
  })

  it('所有 .codingdoc 一定显示，即使白名单里没有它', async () => {
    const result = await scanWorkspace([root], {
      settings: { includeGlobs: ['*.json'], excludeDirs: [] }
    })
    const tree = result.roots[0]
    expect(names(tree.children)).toContain('a.codingdoc')
    expect(names(findNode(tree.children, 'Data')?.children)).toEqual(['items.json'])
    // js / cs 不在本次白名单里，但目录仍保留（空目录可见，DECISIONS #125）
    expect(names(tree.children)).toContain('Scripts')
    expect(names(findNode(tree.children, 'Scripts')?.children)).toEqual(['Sub'])
    expect(names(findNode(findNode(tree.children, 'Scripts')?.children, 'Sub')?.children)).toEqual([])
  })

  it('排除目录可自定义', async () => {
    const result = await scanWorkspace([root], {
      settings: { ...DEFAULT_WORKSPACE_SETTINGS, excludeDirs: ['Scripts'] }
    })
    expect(names(result.roots[0].children)).not.toContain('Scripts')
  })

  it('顶层节点按传入的项目根标记，其它目录不标记', async () => {
    const marked = await scanWorkspace([root], {
      settings: DEFAULT_WORKSPACE_SETTINGS,
      projectRoots: [root]
    })
    expect(marked.roots[0].isProjectRoot).toBe(true)

    const notMarked = await scanWorkspace([root], {
      settings: DEFAULT_WORKSPACE_SETTINGS,
      projectRoots: ['C:/some/other']
    })
    expect(notMarked.roots[0].isProjectRoot).toBeUndefined()
    // 嵌套目录从不标记（需求 4.8.2：避免与层级混淆）
    const scripts = findNode(notMarked.roots[0].children, 'Scripts')
    expect(scripts?.isProjectRoot).toBeUndefined()
  })

  it('多个根按传入顺序返回并去重', async () => {
    const other = await mkdtemp(join(tmpdir(), 'codingdoc-tree2-'))
    await writeFile(join(other, 'b.codingdoc'), '<p>b</p>', 'utf8')
    try {
      const result = await scanWorkspace([root, other, root.toUpperCase()], {
        settings: DEFAULT_WORKSPACE_SETTINGS
      })
      expect(result.roots).toHaveLength(2)
      expect(result.roots[0].path).toBe(root)
      expect(result.roots[1].path).toBe(other)
    } finally {
      await rm(other, { recursive: true, force: true })
    }
  })

  it('文件过多时截断并给出标记', async () => {
    const result = await scanWorkspace([root], {
      settings: DEFAULT_WORKSPACE_SETTINGS,
      maxFiles: 1
    })
    expect(result.truncated).toBe(true)
    expect(result.scannedFiles).toBe(1)
  })

  it('默认显示文档支持的图片 / 视频 / 音频，并跳过 .vs 目录（DECISIONS #128）', async () => {
    await touch('Assets', 'icon.png')
    await touch('Assets', 'intro.mp4')
    await touch('Assets', 'bgm.mp3')
    await touch('Assets', 'notes.txt')
    await touch('.vs', 'MyProject.suo')
    const result = await scanWorkspace([root], { settings: DEFAULT_WORKSPACE_SETTINGS })
    const tree = result.roots[0]
    expect(names(tree.children)).not.toContain('.vs')
    expect(names(findNode(tree.children, 'Assets')?.children)).toEqual([
      'bgm.mp3', 'icon.png', 'intro.mp4'
    ])
  })

  it('嵌套空目录也按层级展示（DECISIONS #125）', async () => {
    await mkdir(join(root, 'Assets/Empty/Nested'), { recursive: true })
    const result = await scanWorkspace([root], { settings: DEFAULT_WORKSPACE_SETTINGS })
    const assets = findNode(result.roots[0].children, 'Assets')
    const empty = findNode(assets?.children, 'Empty')
    expect(empty?.type).toBe('dir')
    expect(names(findNode(empty?.children, 'Nested')?.children)).toEqual([])
  })

  it('目录过多时截断并标记', async () => {
    await mkdir(join(root, 'D1/S1'), { recursive: true })
    await mkdir(join(root, 'D2/S2'), { recursive: true })
    const result = await scanWorkspace([root], {
      settings: DEFAULT_WORKSPACE_SETTINGS,
      maxDirs: 2
    })
    expect(result.truncated).toBe(true)
  })

  it('不存在的根被跳过', async () => {
    const result = await scanWorkspace([join(root, 'no-such-dir')], {
      settings: DEFAULT_WORKSPACE_SETTINGS
    })
    expect(result.roots).toEqual([])
  })
})

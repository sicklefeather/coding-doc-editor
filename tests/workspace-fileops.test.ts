/**
 * 资源管理器移动 / 重命名 + 文档路径同步（DECISIONS #123，主进程集成）
 */
import { mkdtemp, mkdir, writeFile, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { collectDocFiles, renameResource, undoRenameResource, validateRename } from '../src/main/workspace/fileOps'

const dirs: string[] = []
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

async function tempProject(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'codingdoc-fileops-'))
  dirs.push(dir)
  return dir
}

describe('validateRename', () => {
  it('拒绝源不存在 / 目标已存在 / 移入自身 / 相同路径', async () => {
    const root = await tempProject()
    await mkdir(join(root, 'Images/sub'), { recursive: true })
    await writeFile(join(root, 'Images/a.png'), 'x')
    await writeFile(join(root, 'Images/b.png'), 'y')

    expect(await validateRename(join(root, 'missing.png'), join(root, 'new.png'))).toContain('源不存在')
    expect(await validateRename(join(root, 'Images/a.png'), join(root, 'Images/b.png'))).toContain('目标已存在')
    expect(await validateRename(join(root, 'Images'), join(root, 'Images/sub/nested'))).toContain('不能把文件夹移动到自身内部')
    expect(await validateRename(join(root, 'Images/a.png'), join(root, 'Images/a.png'))).toBe('源和目标相同')
    expect(await validateRename(join(root, 'Images/a.png'), join(root, 'Images/c.png'))).toBe(null)
  })
})

describe('renameResource 同步改写文档路径', () => {
  it('重命名文件：磁盘移动成功，文档 path 同步，正文不误改', async () => {
    const root = await tempProject()
    await mkdir(join(root, 'Images'), { recursive: true })
    await writeFile(join(root, 'Images/hero.png'), 'png')
    const doc = join(root, 'doc.codingdoc')
    await writeFile(
      doc,
      '<p>提到 Images/hero.png 的正文</p>\n<img path="Images/hero.png" width="320" />\n'
    )

    const result = await renameResource({
      source: join(root, 'Images/hero.png'),
      target: join(root, 'Images/main.png'),
      roots: [root]
    })
    expect(result.ok).toBe(true)
    expect(result.updatedDocs).toEqual([doc])
    expect(result.errors).toEqual([])
    expect((await stat(join(root, 'Images/main.png'))).isFile()).toBe(true)
    await expect(stat(join(root, 'Images/hero.png'))).rejects.toThrow()

    const after = await readFile(doc, 'utf8')
    expect(after).toContain('<p>提到 Images/hero.png 的正文</p>')
    expect(after).toContain('<img path="Images/main.png" width="320" />')
  })

  it('移动目录：多个文档里的子路径递归改写', async () => {
    const root = await tempProject()
    await mkdir(join(root, 'Images/sub'), { recursive: true })
    await mkdir(join(root, 'Assets'), { recursive: true })
    await writeFile(join(root, 'Images/hero.png'), 'a')
    await writeFile(join(root, 'Images/sub/icon.png'), 'b')
    const doc1 = join(root, 'a.codingdoc')
    const doc2 = join(root, 'b.codingdoc')
    await writeFile(doc1, '<img path="Images/hero.png" />\n<img path="Images/sub/icon.png" />')
    await writeFile(doc2, '<img path="Images/hero.png" />\n<linkfile path="Scripts/Game.js" lang="js" />')

    const result = await renameResource({
      source: join(root, 'Images'),
      target: join(root, 'Assets/Pics'),
      roots: [root]
    })
    expect(result.ok).toBe(true)
    expect(result.updatedDocs.sort()).toEqual([doc1, doc2].sort())
    expect(await readFile(doc1, 'utf8')).toBe(
      '<img path="Assets/Pics/hero.png" />\n<img path="Assets/Pics/sub/icon.png" />'
    )
    expect(await readFile(doc2, 'utf8')).toBe(
      '<img path="Assets/Pics/hero.png" />\n<linkfile path="Scripts/Game.js" lang="js" />'
    )
    expect((await stat(join(root, 'Assets/Pics/sub/icon.png'))).isFile()).toBe(true)
  })

  it('跳过排除目录，且不重复扫描重叠的 roots', async () => {
    const root = await tempProject()
    await mkdir(join(root, 'node_modules'), { recursive: true })
    await mkdir(join(root, 'Images'), { recursive: true })
    await writeFile(join(root, 'Images/a.png'), 'a')
    await writeFile(join(root, 'doc.codingdoc'), '<img path="Images/a.png" />')
    await writeFile(join(root, 'node_modules/ignored.codingdoc'), '<img path="Images/a.png" />')

    const docs = await collectDocFiles([root, root], ['node_modules'])
    expect(docs).toEqual([join(root, 'doc.codingdoc')])

    const result = await renameResource({
      source: join(root, 'Images/a.png'),
      target: join(root, 'Images/b.png'),
      roots: [root, root],
      excludeDirs: ['node_modules']
    })
    expect(result.updatedDocs).toEqual([join(root, 'doc.codingdoc')])
    expect(await readFile(join(root, 'node_modules/ignored.codingdoc'), 'utf8')).toContain('Images/a.png')
  })

  it('校验失败时不移动文件也不改文档', async () => {
    const root = await tempProject()
    await mkdir(join(root, 'Images'), { recursive: true })
    await writeFile(join(root, 'Images/a.png'), 'a')
    await writeFile(join(root, 'Images/b.png'), 'b')
    const doc = join(root, 'doc.codingdoc')
    await writeFile(doc, '<img path="Images/a.png" />')

    const result = await renameResource({
      source: join(root, 'Images/a.png'),
      target: join(root, 'Images/b.png'),
      roots: [root]
    })
    expect(result.ok).toBe(false)
    expect(result.message).toContain('目标已存在')
    expect(await readFile(doc, 'utf8')).toContain('Images/a.png')
  })
})

describe('undoRenameResource 撤销移动 / 重命名（DECISIONS #124）', () => {
  it('还原磁盘路径与快照文档内容', async () => {
    const root = await tempProject()
    await mkdir(join(root, 'Images'), { recursive: true })
    await writeFile(join(root, 'Images/hero.png'), 'png')
    const doc = join(root, 'doc.codingdoc')
    const original = '<p>提到 Images/hero.png</p>\n<img path="Images/hero.png" />'
    await writeFile(doc, original)

    const renamed = await renameResource({
      source: join(root, 'Images/hero.png'),
      target: join(root, 'Images/main.png'),
      roots: [root]
    })
    expect(renamed.ok).toBe(true)
    expect(renamed.snapshots).toEqual([{ path: doc, content: original }])
    expect(await readFile(doc, 'utf8')).toContain('Images/main.png')

    const undone = await undoRenameResource({
      source: renamed.source,
      target: renamed.target,
      snapshots: renamed.snapshots,
      roots: [root]
    })
    expect(undone.ok).toBe(true)
    expect(undone.updatedDocs).toEqual([doc])
    expect((await stat(join(root, 'Images/hero.png'))).isFile()).toBe(true)
    await expect(stat(join(root, 'Images/main.png'))).rejects.toThrow()
    expect(await readFile(doc, 'utf8')).toBe(original)
  })

  it('旧路径已被占用时拒绝撤销，不覆盖任何文件', async () => {
    const root = await tempProject()
    await mkdir(join(root, 'Images'), { recursive: true })
    await writeFile(join(root, 'Images/a.png'), 'a')
    await writeFile(join(root, 'Images/b.png'), 'b')
    const doc = join(root, 'doc.codingdoc')
    await writeFile(doc, '<img path="Images/a.png" />')

    const renamed = await renameResource({
      source: join(root, 'Images/a.png'),
      target: join(root, 'Images/c.png'),
      roots: [root]
    })
    expect(renamed.ok).toBe(true)
    // 撤销前旧路径又被重新创建
    await writeFile(join(root, 'Images/a.png'), 'new-a')

    const undone = await undoRenameResource({
      source: renamed.source,
      target: renamed.target,
      snapshots: renamed.snapshots,
      roots: [root]
    })
    expect(undone.ok).toBe(false)
    expect(undone.message).toContain('目标已存在')
    expect(await readFile(join(root, 'Images/a.png'), 'utf8')).toBe('new-a')
    expect((await stat(join(root, 'Images/c.png'))).isFile()).toBe(true)
    expect(await readFile(doc, 'utf8')).toContain('Images/c.png')
  })
})

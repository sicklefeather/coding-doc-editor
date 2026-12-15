import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { probeProjectRoot } from '../src/main/project/probe'
import { createRootService } from '../src/main/project/rootService'
import { MemoryRootCache } from '../src/main/project/rootCache'

let base = ''

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), 'codingdoc-root-'))
})

afterEach(async () => {
  await rm(base, { recursive: true, force: true })
})

describe('项目根探测（需求 4.3.1）', () => {
  it('优先级 1：工程文件所在目录', async () => {
    const project = join(base, 'game')
    await mkdir(join(project, 'docs'), { recursive: true })
    await writeFile(join(project, 'package.json'), '{}', 'utf8')
    const doc = join(project, 'docs', 'a.codingdoc')
    await writeFile(doc, '', 'utf8')

    const result = await probeProjectRoot(doc)
    expect(result.suggested).toBe(project)
    expect(result.hit).toBe('project-file')
  })

  it('优先级 2：只有 .git 时用 .git 所在目录', async () => {
    const project = join(base, 'repo')
    await mkdir(join(project, '.git'), { recursive: true })
    await mkdir(join(project, 'docs'), { recursive: true })
    const doc = join(project, 'docs', 'b.codingdoc')
    await writeFile(doc, '', 'utf8')

    const result = await probeProjectRoot(doc)
    expect(result.suggested).toBe(project)
    expect(result.hit).toBe('git')
  })

  it('工程文件优先于更高层的 .git', async () => {
    await mkdir(join(base, '.git'), { recursive: true })
    const sub = join(base, 'sub')
    await mkdir(join(sub, 'docs'), { recursive: true })
    await writeFile(join(sub, 'Demo.csproj'), '<Project />', 'utf8')

    const result = await probeProjectRoot(join(sub, 'docs', 'c.codingdoc'))
    expect(result.suggested).toBe(sub)
    expect(result.hit).toBe('project-file')
  })

  it('没有候选时 suggested 为 null（不臆造项目根）', async () => {
    const empty = join(base, 'empty')
    await mkdir(empty, { recursive: true })
    const doc = join(empty, 'd.codingdoc')
    await writeFile(doc, '', 'utf8')

    const result = await probeProjectRoot(doc)
    if (result.suggested !== null) {
      // 与测试环境的上级目录无关：至少不能是文档自己所在的目录树内
      expect(result.suggested.startsWith(empty)).toBe(false)
    } else {
      expect(result.hit).toBeNull()
    }
  })
})

describe('项目根确认 / 缓存 / 兜底（需求 4.3.2 ~ 4.3.5）', () => {
  it('未命中缓存 → 需要弹窗确认，确认后写入缓存且不再弹', async () => {
    const project = join(base, 'game')
    await mkdir(join(project, 'docs'), { recursive: true })
    await writeFile(join(project, 'package.json'), '{}', 'utf8')
    const doc = join(project, 'docs', 'a.codingdoc')
    await writeFile(doc, '', 'utf8')

    const service = createRootService({ cache: new MemoryRootCache() })

    const first = await service.resolve(doc)
    expect(first.needsConfirm).toBe(true)
    expect(first.rootPath).toBeNull()
    expect(first.suggested).toBe(project)

    const confirmed = await service.confirm(doc, project)
    expect(confirmed.rootPath).toBe(project)
    expect(confirmed.source).toBe('confirmed')

    const second = await service.resolve(doc)
    expect(second.needsConfirm).toBe(false)
    expect(second.source).toBe('cache')
    expect(second.rootPath).toBe(project)
    expect(second.isFallback).toBe(false)
  })

  it('缓存里的项目根失效 → 重新探测并再次要求确认', async () => {
    const project = join(base, 'game')
    await mkdir(join(project, 'docs'), { recursive: true })
    await writeFile(join(project, 'package.json'), '{}', 'utf8')
    const moved = join(base, 'game-moved')
    const doc = join(project, 'docs', 'a.codingdoc')
    await writeFile(doc, '', 'utf8')

    const service = createRootService({ cache: new MemoryRootCache() })
    await service.confirm(doc, project)

    // 模拟项目整体移动：旧根不存在了
    await rm(project, { recursive: true, force: true })
    await mkdir(moved, { recursive: true })
    await writeFile(join(moved, 'package.json'), '{}', 'utf8')

    const again = await service.resolve(doc)
    expect(again.needsConfirm).toBe(true)
    expect(again.reason).toContain('失效')
  })

  it('取消选择 → 以文档所在目录兜底，并写入缓存', async () => {
    const docs = join(base, 'loose')
    await mkdir(docs, { recursive: true })
    const doc = join(docs, 'e.codingdoc')
    await writeFile(doc, '', 'utf8')

    const cache = new MemoryRootCache()
    const service = createRootService({ cache })
    const state = await service.useFallback(doc)

    expect(state.rootPath).toBe(dirname(doc))
    expect(state.isFallback).toBe(true)
    expect(state.source).toBe('fallback')

    const next = await service.resolve(doc)
    expect(next.needsConfirm).toBe(false)
    expect(next.isFallback).toBe(true)
    expect(next.rootPath).toBe(dirname(doc))
  })

  it('确认一个不存在的目录会被拒绝（不会静默接受）', async () => {
    const doc = join(base, 'f.codingdoc')
    await writeFile(doc, '', 'utf8')

    const service = createRootService({ cache: new MemoryRootCache() })
    await expect(service.confirm(doc, join(base, 'no-such-dir'))).rejects.toThrow('目录不存在')
  })

  it('缓存键按文档路径走：不同文档互不干扰', async () => {
    const one = join(base, 'one')
    const two = join(base, 'two')
    await mkdir(one, { recursive: true })
    await mkdir(two, { recursive: true })
    const docA = join(one, 'a.codingdoc')
    const docB = join(two, 'b.codingdoc')
    await writeFile(docA, '', 'utf8')
    await writeFile(docB, '', 'utf8')

    const service = createRootService({ cache: new MemoryRootCache() })
    await service.confirm(docA, one)

    expect((await service.resolve(docA)).needsConfirm).toBe(false)
    expect((await service.resolve(docB)).needsConfirm).toBe(true)
  })
})

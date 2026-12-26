/**
 * 新建文档（任务书 6.1）：模板内容 + 落盘行为 + 覆盖确认 + 失败不留空文件
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  BLANK_TEMPLATE,
  createDocumentAt,
  DEFAULT_DOC_NAME,
  ensureDocExtension
} from '../src/main/newDocument'
import { pathExists } from '../src/main/fsx'
import { parseDocument, walkNodes } from '@shared/doc/parser'
import { collectLinkRequests } from '@shared/doc/links'
import type { DocElement } from '@shared/types'

let root = ''

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'codingdoc-new-'))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

function elementsByTag(tag: string): DocElement[] {
  const found: DocElement[] = []
  walkNodes(parseDocument(BLANK_TEMPLATE).nodes, (node) => {
    if (node.type === 'element' && node.tag === tag) found.push(node)
  })
  return found
}

function attrOf(element: DocElement, name: string): string | undefined {
  return element.attrs.find((attr) => attr.name === name)?.value
}

describe('基础模板内容（任务书 6.1）', () => {
  it('语法合法：解析无错误', () => {
    const parsed = parseDocument(BLANK_TEMPLATE)
    expect(parsed.diagnostics.filter((item) => item.severity === 'error')).toEqual([])
  })

  it('覆盖 6.1 要求的标签：h1 / p / linkfield（C# + JS）/ datadef / data', () => {
    const parsed = parseDocument(BLANK_TEMPLATE)
    const tags = new Set<string>()
    walkNodes(parsed.nodes, (node) => {
      if (node.type === 'element') tags.add(node.tag)
    })
    for (const tag of ['h1', 'p', 'linkfield', 'datadef', 'datatable']) {
      expect(tags.has(tag), `模板缺少 <${tag}>`).toBe(true)
    }
  })

  it('linkfield 给出 C# 与 JS 两种写法（占位符号、rw）', () => {
    const requests = collectLinkRequests(parseDocument(BLANK_TEMPLATE))
    const cs = requests.find((request) => request.lang === 'c#')
    const js = requests.find((request) => request.lang === 'js')

    expect(cs).toMatchObject({
      tag: 'linkfield',
      readwrite: 'rw',
      name: 'MyProject.GameConfig.MaxHp'
    })
    // C# 不写 path（需求 4.6.1）
    expect(cs?.path).toBeUndefined()

    expect(js).toMatchObject({
      tag: 'linkfield',
      readwrite: 'rw',
      path: 'Scripts/Config.js',
      name: 'Config.MaxHp'
    })
  })

  it('datadef 与 data 是互相呼应的骨架（class 指向结构名）', () => {
    const [datadef] = elementsByTag('datadef')
    const [data] = elementsByTag('datatable')
    expect(attrOf(datadef!, 'name')).toBe('Item')
    expect(attrOf(datadef!, 'lang')).toBe('c#')
    expect(attrOf(data!, 'class')).toBe(attrOf(datadef!, 'name'))
    expect(attrOf(data!, 'name')).toBeTruthy()
    expect(attrOf(data!, 'readwrite')).toBe('rw')
  })

  it('模板里的说明文字提示了可改 name / path', () => {
    expect(BLANK_TEMPLATE).toContain('改成你自己的字段')
    expect(BLANK_TEMPLATE).toContain('path')
    expect(BLANK_TEMPLATE).toContain('找不到符号')
  })
})

describe('新建落盘（任务书 6.1）', () => {
  it('先给路径就直接写出模板，UTF-8、非空、内容与模板一致', async () => {
    const target = join(root, '未命名')
    const result = await createDocumentAt(target)
    expect(result.ok).toBe(true)
    if (!result.ok) return

    expect(result.path).toBe(join(root, DEFAULT_DOC_NAME))
    expect(result.overwritten).toBe(false)

    const content = await readFile(result.path, 'utf8')
    expect(content).toBe(BLANK_TEMPLATE)
    const info = await stat(result.path)
    expect(info.size).toBeGreaterThan(0)
  })

  it('默认文件名为「未命名.codingdoc」', () => {
    expect(DEFAULT_DOC_NAME).toBe('未命名.codingdoc')
  })

  it('自动补 .codingdoc 后缀', () => {
    expect(ensureDocExtension(join(root, 'notes'))).toBe(join(root, 'notes.codingdoc'))
    expect(ensureDocExtension(join(root, 'notes.CODINGDOC'))).toBe(join(root, 'notes.CODINGDOC'))
    expect(ensureDocExtension(join(root, 'v1.2'))).toBe(join(root, 'v1.2.codingdoc'))
  })

  it('目标已存在时，取消确认则一个字节都不动', async () => {
    const target = join(root, 'existing.codingdoc')
    await writeFile(target, 'OLD-CONTENT', 'utf8')

    let asked = ''
    const result = await createDocumentAt(target, {
      confirmOverwrite: async (path) => {
        asked = path
        return false
      }
    })

    expect(asked).toBe(target)
    expect(result).toEqual({ ok: false, canceled: true })
    expect(await readFile(target, 'utf8')).toBe('OLD-CONTENT')
  })

  it('目标已存在且确认覆盖时写入模板', async () => {
    const target = join(root, 'existing.codingdoc')
    await writeFile(target, 'OLD-CONTENT', 'utf8')

    const result = await createDocumentAt(target, { confirmOverwrite: async () => true })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.overwritten).toBe(true)
    expect(await readFile(target, 'utf8')).toBe(BLANK_TEMPLATE)
  })

  it('新路径不需要确认（不应弹覆盖框）', async () => {
    let asked = 0
    const result = await createDocumentAt(join(root, 'fresh.codingdoc'), {
      confirmOverwrite: async () => {
        asked += 1
        return true
      }
    })
    expect(result.ok).toBe(true)
    expect(asked).toBe(0)
  })

  it('写入失败要显式报错，且不留空文件', async () => {
    const target = join(root, 'broken.codingdoc')
    const result = await createDocumentAt(target, {
      writeFile: async () => {
        throw new Error('磁盘已满')
      }
    })

    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.canceled).toBe(false)
    expect(result.message).toContain('写入失败')
    expect(result.message).toContain('磁盘已满')
    expect(await pathExists(target)).toBe(false)
  })

  it('覆盖失败时保留原文件（不破坏已有内容）', async () => {
    const target = join(root, 'keep.codingdoc')
    await writeFile(target, 'IMPORTANT', 'utf8')

    const result = await createDocumentAt(target, {
      confirmOverwrite: async () => true,
      writeFile: async () => {
        throw new Error('只读文件系统')
      }
    })

    expect(result.ok).toBe(false)
    expect(await readFile(target, 'utf8')).toBe('IMPORTANT')
  })

  it('目录不存在时显式报错，不创建任何东西', async () => {
    const target = join(root, 'no-such-dir', 'a.codingdoc')
    const result = await createDocumentAt(target)
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.message).toContain('目录不存在')
    expect(await pathExists(target)).toBe(false)
  })

  it('新建出来的文档能被解析器正常读取（含模板里的占位符号）', async () => {
    await mkdir(join(root, 'docs'), { recursive: true })
    const result = await createDocumentAt(join(root, 'docs', 'demo.codingdoc'))
    expect(result.ok).toBe(true)
    if (!result.ok) return

    const parsed = parseDocument(await readFile(result.path, 'utf8'))
    expect(parsed.diagnostics.filter((item) => item.severity === 'error')).toEqual([])
    expect(collectLinkRequests(parsed).length).toBe(3)
  })
})

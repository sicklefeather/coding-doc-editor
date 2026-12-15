/**
 * 阶段 3：linkclass / linkstruct / linkenum 的读取、局部写回、冲突与后台扫描（需求 5.6~5.8 / 4.6.4 / 7.3~7.5）
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  applySync,
  invalidateSymbolIndex,
  loadLinks,
  symbolIndexPhase,
  whenSymbolScanReady
} from '../src/main/links/service'
import type { LinkRequest } from '@shared/types'

const CS_PATH = 'Scripts/Types.cs'
const JS_PATH = 'Scripts/Entities.js'

const CS = `namespace MyProject
{
    public class Student
    {
        public int Id = 1;

        public void Reset() { }
    }

    public struct ItemDefine
    {
        public int Id;
    }

    public enum StudentType
    {
        Normal,
        VIP
    }
}
`

const JS = `export class Player {
  hp = 100
}

export default class Enemy {
  hp = 50
}
`

let root = ''

function docPath(): string {
  return join(root, 'docs', 'demo.codingdoc')
}

function request(overrides: Partial<LinkRequest>): LinkRequest {
  return { key: 'k', tag: 'linkclass', lang: 'c#', readwrite: 'rw', ...overrides }
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'codingdoc-code-'))
  await mkdir(join(root, 'Scripts'), { recursive: true })
  await mkdir(join(root, 'docs'), { recursive: true })
  await writeFile(join(root, CS_PATH), CS, 'utf8')
  await writeFile(join(root, JS_PATH), JS, 'utf8')
  await writeFile(docPath(), '<h1>demo</h1>\n', 'utf8')
  invalidateSymbolIndex()
  await whenSymbolScanReady(root)
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('C#：类 / 结构体 / 枚举定位', () => {
  it('linkclass 返回类定义区间（含修饰符，到右花括号）', async () => {
    const [link] = await loadLinks({
      docPath: docPath(),
      projectRoot: root,
      requests: [request({ key: 'c1', name: 'MyProject.Student' })]
    })
    if (!link || !link.ok || link.kind !== 'code') throw new Error('应解析为代码块')
    expect(link.symbolKind).toBe('class')
    expect(link.code).toContain('public class Student')
    expect(link.code).toContain('public void Reset() { }')
    expect(link.code.endsWith('}')).toBe(true)
    expect(CS.includes(link.code)).toBe(true)
  })

  it('linkstruct 返回结构体区间', async () => {
    const [link] = await loadLinks({
      docPath: docPath(),
      projectRoot: root,
      requests: [request({ key: 's1', tag: 'linkstruct', name: 'MyProject.ItemDefine' })]
    })
    if (!link || !link.ok || link.kind !== 'code') throw new Error('应解析为代码块')
    expect(link.symbolKind).toBe('struct')
    expect(link.code.startsWith('public struct ItemDefine')).toBe(true)
  })

  it('linkenum 返回枚举区间', async () => {
    const [link] = await loadLinks({
      docPath: docPath(),
      projectRoot: root,
      requests: [request({ key: 'e1', tag: 'linkenum', name: 'MyProject.StudentType' })]
    })
    if (!link || !link.ok || link.kind !== 'code') throw new Error('应解析为代码块')
    expect(link.symbolKind).toBe('enum')
    expect(link.code.startsWith('public enum StudentType')).toBe(true)
  })

  it('种类不符 → kind-mismatch，不静默失败（需求 7.5）', async () => {
    const [wrongTag] = await loadLinks({
      docPath: docPath(),
      projectRoot: root,
      requests: [request({ key: 'e2', tag: 'linkenum', name: 'MyProject.Student' })]
    })
    expect(wrongTag?.ok).toBe(false)
    if (!wrongTag || wrongTag.ok) return
    expect(wrongTag.code).toBe('kind-mismatch')
    expect(wrongTag.message).toContain('class')

    const [notFound] = await loadLinks({
      docPath: docPath(),
      projectRoot: root,
      requests: [request({ key: 'e3', name: 'MyProject.Nope' })]
    })
    expect(notFound?.ok).toBe(false)
    if (!notFound || notFound.ok) return
    expect(notFound.code).toBe('symbol-not-found')
  })
})

describe('JS：linkclass 用 path + name', () => {
  it('具名导出类：返回 export class 区间', async () => {
    const [link] = await loadLinks({
      docPath: docPath(),
      projectRoot: root,
      requests: [
        request({ key: 'j1', lang: 'js', path: JS_PATH, name: 'Player' })
      ]
    })
    if (!link || !link.ok || link.kind !== 'code') throw new Error('应解析为代码块')
    expect(link.symbolKind).toBe('class')
    expect(link.code).toContain('export class Player')
    expect(link.code).not.toContain('Enemy')
  })

  it('export default class 用 name="default"', async () => {
    const [link] = await loadLinks({
      docPath: docPath(),
      projectRoot: root,
      requests: [request({ key: 'j2', lang: 'js', path: JS_PATH, name: 'default' })]
    })
    if (!link || !link.ok || link.kind !== 'code') throw new Error('应解析为代码块')
    expect(link.code).toContain('export default class Enemy')
    expect(link.resolvedName).toBe('default')
  })

  it('JS 不支持 struct / enum', async () => {
    const [link] = await loadLinks({
      docPath: docPath(),
      projectRoot: root,
      requests: [request({ key: 'j3', tag: 'linkstruct', lang: 'js', path: JS_PATH, name: 'Player' })]
    })
    expect(link?.ok).toBe(false)
    if (!link || link.ok) return
    expect(link.code).toBe('bad-attributes')
    expect(link.message).toContain('仅用于 C#')
  })
})

describe('后台扫描：未就绪 → 就绪（需求 4.6.4）', () => {
  it('未就绪返回 pending（占位只读），扫描完成后命中真实数据', async () => {
    invalidateSymbolIndex()
    expect(symbolIndexPhase(root)).toBe('idle')

    const [pendingField, pendingClass] = await loadLinks({
      docPath: docPath(),
      projectRoot: root,
      requests: [
        request({ key: 'p1', tag: 'linkfield', name: 'MyProject.Student.Id' }),
        request({ key: 'p2', name: 'MyProject.Student' })
      ]
    })
    expect(symbolIndexPhase(root)).not.toBe('ready')
    expect(pendingField?.ok && pendingField.kind).toBe('pending')
    expect(pendingClass?.ok && pendingClass.kind).toBe('pending')
    if (!pendingField || !pendingField.ok || pendingField.kind !== 'pending') return
    expect(pendingField.name).toBe('MyProject.Student.Id')

    await whenSymbolScanReady(root)
    expect(symbolIndexPhase(root)).toBe('ready')

    const [field, code] = await loadLinks({
      docPath: docPath(),
      projectRoot: root,
      requests: [
        request({ key: 'p1', tag: 'linkfield', name: 'MyProject.Student.Id' }),
        request({ key: 'p2', name: 'MyProject.Student' })
      ]
    })
    expect(field?.ok && field.kind).toBe('field')
    expect(code?.ok && code.kind).toBe('code')
  })

  it('未就绪时保存不写回（not-ready）', async () => {
    invalidateSymbolIndex()
    const result = await applySync({
      docPath: docPath(),
      projectRoot: root,
      fields: [],
      files: [],
      codes: [
        {
          key: 'n1',
          name: 'MyProject.Student',
          lang: 'c#',
          symbolKind: 'class',
          content: 'public class Student { }',
          expectedMtimeMs: 0
        }
      ]
    })
    expect(result.ok).toBe(false)
    expect(result.items[0]?.code).toBe('not-ready')
    expect(await readFile(join(root, CS_PATH), 'utf8')).toBe(CS)
  })

  it('多个项目根互不影响：另一个根的扫描不会让当前根退回未就绪', async () => {
    const other = await mkdtemp(join(tmpdir(), 'codingdoc-code-other-'))
    await mkdir(join(other, 'Scripts'), { recursive: true })
    await writeFile(join(other, 'Scripts', 'Other.cs'), 'namespace Other { public class Thing { } }\n', 'utf8')
    try {
      expect(symbolIndexPhase(root)).toBe('ready')
      const [pendingOther] = await loadLinks({
        docPath: join(other, 'docs', 'x.codingdoc'),
        projectRoot: other,
        requests: [request({ key: 'o1', name: 'Other.Thing' })]
      })
      expect(pendingOther?.ok && pendingOther.kind).toBe('pending')
      // 当前根仍然是 ready
      expect(symbolIndexPhase(root)).toBe('ready')
      const [stillReady] = await loadLinks({
        docPath: docPath(),
        projectRoot: root,
        requests: [request({ key: 'o2', name: 'MyProject.Student' })]
      })
      expect(stillReady?.ok && stillReady.kind).toBe('code')
      await whenSymbolScanReady(other)
      const [otherReady] = await loadLinks({
        docPath: join(other, 'docs', 'x.codingdoc'),
        projectRoot: other,
        requests: [request({ key: 'o3', name: 'Other.Thing' })]
      })
      expect(otherReady?.ok && otherReady.kind).toBe('code')
    } finally {
      await rm(other, { recursive: true, force: true })
    }
  })
})

describe('局部写回（需求 7.3 / 7.4）', () => {
  it('C# 类块只替换该类区间，结构体 / 枚举与其余字节不动', async () => {
    const [link] = await loadLinks({
      docPath: docPath(),
      projectRoot: root,
      requests: [request({ key: 'w1', name: 'MyProject.Student' })]
    })
    if (!link || !link.ok || link.kind !== 'code') throw new Error('应解析为代码块')
    const next = link.code.replace('public void Reset() { }', 'public void Reset() { /* edited */ }')

    const result = await applySync({
      docPath: docPath(),
      projectRoot: root,
      fields: [],
      files: [],
      codes: [
        {
          key: 'w1',
          name: 'MyProject.Student',
          lang: 'c#',
          symbolKind: 'class',
          content: next,
          expectedMtimeMs: link.mtimeMs
        }
      ]
    })
    expect(result.ok).toBe(true)
    expect(await readFile(join(root, CS_PATH), 'utf8')).toBe(CS.replace(link.code, next))
  })

  it('JS 类块只替换该类区间，默认导出类不受影响', async () => {
    const [link] = await loadLinks({
      docPath: docPath(),
      projectRoot: root,
      requests: [request({ key: 'w2', lang: 'js', path: JS_PATH, name: 'Player' })]
    })
    if (!link || !link.ok || link.kind !== 'code') throw new Error('应解析为代码块')
    const next = link.code.replace('hp = 100', 'hp = 200')

    const result = await applySync({
      docPath: docPath(),
      projectRoot: root,
      fields: [],
      files: [],
      codes: [
        {
          key: 'w2',
          path: JS_PATH,
          name: 'Player',
          lang: 'js',
          symbolKind: 'class',
          content: next,
          expectedMtimeMs: link.mtimeMs
        }
      ]
    })
    expect(result.ok).toBe(true)
    expect(await readFile(join(root, JS_PATH), 'utf8')).toBe(JS.replace(link.code, next))
  })

  it('外部修改 → conflict，不覆盖别人的改动（需求 7.4）', async () => {
    const [link] = await loadLinks({
      docPath: docPath(),
      projectRoot: root,
      requests: [request({ key: 'w3', name: 'MyProject.Student' })]
    })
    if (!link || !link.ok || link.kind !== 'code') throw new Error('应解析为代码块')

    const external = CS.replace('Id = 1;', 'Id = 9;')
    await writeFile(join(root, CS_PATH), external, 'utf8')
    const future = new Date(Date.now() + 5000)
    await utimes(join(root, CS_PATH), future, future)

    const result = await applySync({
      docPath: docPath(),
      projectRoot: root,
      fields: [],
      files: [],
      codes: [
        {
          key: 'w3',
          name: 'MyProject.Student',
          lang: 'c#',
          symbolKind: 'class',
          content: 'public class Student { }',
          expectedMtimeMs: link.mtimeMs
        }
      ]
    })
    expect(result.ok).toBe(false)
    expect(result.items[0]?.code).toBe('conflict')
    expect(await readFile(join(root, CS_PATH), 'utf8')).toBe(external)
  })

  it('种类不符的写回被拒绝（kind-mismatch）', async () => {
    const [link] = await loadLinks({
      docPath: docPath(),
      projectRoot: root,
      requests: [request({ key: 'w4', tag: 'linkstruct', name: 'MyProject.ItemDefine' })]
    })
    if (!link || !link.ok || link.kind !== 'code') throw new Error('应解析为代码块')

    const result = await applySync({
      docPath: docPath(),
      projectRoot: root,
      fields: [],
      files: [],
      codes: [
        {
          key: 'w4',
          name: 'MyProject.Student',
          lang: 'c#',
          symbolKind: 'struct',
          content: 'public struct Student { }',
          expectedMtimeMs: link.mtimeMs
        }
      ]
    })
    expect(result.ok).toBe(false)
    expect(result.items[0]?.code).toBe('kind-mismatch')
    expect(await readFile(join(root, CS_PATH), 'utf8')).toBe(CS)
  })
})

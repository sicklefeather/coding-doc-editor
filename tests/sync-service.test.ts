import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cp, mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  applySync,
  invalidateSymbolIndex,
  loadLinks,
  whenSymbolScanReady
} from '../src/main/links/service'
import { parseDocument } from '@shared/doc/parser'
import { collectLinkRequests } from '@shared/doc/links'
import type { LinkRequest } from '@shared/types'

const CS_PATH = 'Scripts/GameConfig.cs'
const JS_PATH = 'Scripts/Config.js'
const PLAYER_PATH = 'Scripts/Player.js'
const DOC_PATH = 'docs/demo.codingdoc'

const CS = `namespace MyProject
{
    public class GameConfig
    {
        public const int MaxHp = 100;
        public const string Icon = "sword";
        public static bool Enabled = true;
        public static int Doubled = MaxHp * 2;

        public void Reset()
        {
            var s = "} ;";
        }
    }
}
`

const JS = `export const Config = {
  MaxHp: 100,
  Icon: "sword"
};
`

let root = ''

function docPath(): string {
  return join(root, DOC_PATH)
}

function fieldRequest(overrides: Partial<LinkRequest> = {}): LinkRequest {
  return {
    key: 'k1',
    tag: 'linkfield',
    lang: 'c#',
    readwrite: 'rw',
    name: 'MyProject.GameConfig.MaxHp',
    ...overrides
  }
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'codingdoc-sync-'))
  await mkdir(join(root, 'Scripts'), { recursive: true })
  await mkdir(join(root, 'docs'), { recursive: true })
  await writeFile(join(root, CS_PATH), CS, 'utf8')
  await writeFile(join(root, JS_PATH), JS, 'utf8')
  await writeFile(join(root, PLAYER_PATH), 'export class Player {}\n', 'utf8')
  await writeFile(docPath(), '<h1>demo</h1>\n', 'utf8')
  invalidateSymbolIndex()
  // 阶段 3：C# 符号表改为后台扫描，测试里先等它就绪
  await whenSymbolScanReady(root)
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('MVP 同步闭环（linkfield）', () => {
  it('改 C# 常量后源码只变这一处，其余字节不变', async () => {
    const [link] = await loadLinks({ docPath: docPath(), projectRoot: root, requests: [fieldRequest()] })
    expect(link?.ok).toBe(true)
    if (!link || !link.ok || link.kind !== 'field') throw new Error('应解析为字段')
    expect(link.value).toBe('100')
    expect(link.editable).toBe(true)

    const result = await applySync({
      docPath: docPath(),
      projectRoot: root,
      fields: [
        {
          key: link.key,
          name: 'MyProject.GameConfig.MaxHp',
          lang: 'c#',
          literalKind: 'number',
          rawValue: '2500',
          expectedMtimeMs: link.mtimeMs
        }
      ],
      files: []
    })

    expect(result.errors).toEqual([])
    expect(result.ok).toBe(true)
    const after = await readFile(join(root, CS_PATH), 'utf8')
    expect(after).toBe(CS.replace('public const int MaxHp = 100;', 'public const int MaxHp = 2500;'))
  })

  it('改 JS 常量后源码只变这一处', async () => {
    const request = fieldRequest({
      key: 'js1',
      lang: 'js',
      path: JS_PATH,
      name: 'Config.MaxHp'
    })
    const [link] = await loadLinks({ docPath: docPath(), projectRoot: root, requests: [request] })
    if (!link || !link.ok || link.kind !== 'field') throw new Error('应解析为字段')

    const result = await applySync({
      docPath: docPath(),
      projectRoot: root,
      fields: [
        {
          key: 'js1',
          path: JS_PATH,
          name: 'Config.MaxHp',
          lang: 'js',
          literalKind: 'number',
          rawValue: '360',
          expectedMtimeMs: link.mtimeMs
        }
      ],
      files: []
    })

    expect(result.ok).toBe(true)
    expect(await readFile(join(root, JS_PATH), 'utf8')).toBe(JS.replace('MaxHp: 100,', 'MaxHp: 360,'))
  })

  it('表达式初始值只读，写回被拒绝且文件不动', async () => {
    const [link] = await loadLinks({
      docPath: docPath(),
      projectRoot: root,
      requests: [fieldRequest({ key: 'k2', name: 'MyProject.GameConfig.Doubled' })]
    })
    if (!link || !link.ok || link.kind !== 'field') throw new Error('应解析为字段')
    expect(link.editable).toBe(false)
    expect(link.note).toContain('表达式')

    const result = await applySync({
      docPath: docPath(),
      projectRoot: root,
      fields: [
        {
          key: 'k2',
          name: 'MyProject.GameConfig.Doubled',
          lang: 'c#',
          literalKind: 'number',
          rawValue: '5',
          expectedMtimeMs: link.mtimeMs
        }
      ],
      files: []
    })
    expect(result.ok).toBe(false)
    expect(result.items[0]?.code).toBe('type-invalid')
    expect(await readFile(join(root, CS_PATH), 'utf8')).toBe(CS)
  })

  it('源文件被外部修改时提示冲突，不覆盖别人的改动（需求 7.4）', async () => {
    const [link] = await loadLinks({ docPath: docPath(), projectRoot: root, requests: [fieldRequest()] })
    if (!link || !link.ok || link.kind !== 'field') throw new Error('应解析为字段')

    const external = CS.replace('MaxHp = 100;', 'MaxHp = 777;')
    await writeFile(join(root, CS_PATH), external, 'utf8')
    const future = new Date(Date.now() + 5000)
    await utimes(join(root, CS_PATH), future, future)

    const result = await applySync({
      docPath: docPath(),
      projectRoot: root,
      fields: [
        {
          key: link.key,
          name: 'MyProject.GameConfig.MaxHp',
          lang: 'c#',
          literalKind: 'number',
          rawValue: '2500',
          expectedMtimeMs: link.mtimeMs
        }
      ],
      files: []
    })

    expect(result.ok).toBe(false)
    expect(result.items[0]?.code).toBe('conflict')
    expect(await readFile(join(root, CS_PATH), 'utf8')).toBe(external)
  })

  it('符号不存在时给出明确错误，不静默失败（需求 7.5）', async () => {
    const [link] = await loadLinks({
      docPath: docPath(),
      projectRoot: root,
      requests: [fieldRequest({ key: 'k3', name: 'MyProject.GameConfig.NotExist' })]
    })
    expect(link?.ok).toBe(false)
    if (!link || link.ok) return
    expect(link.code).toBe('symbol-not-found')
    expect(link.message).toContain('NotExist')
  })

  it('C# 结果带声明类型；JS 不带（JS 类型由输入推导）', async () => {
    const [cs] = await loadLinks({ docPath: docPath(), projectRoot: root, requests: [fieldRequest()] })
    if (!cs || !cs.ok || cs.kind !== 'field') throw new Error('应解析为字段')
    expect(cs.declaredType).toBe('int')

    const [js] = await loadLinks({
      docPath: docPath(),
      projectRoot: root,
      requests: [fieldRequest({ key: 'js2', lang: 'js', path: JS_PATH, name: 'Config.MaxHp' })]
    })
    if (!js || !js.ok || js.kind !== 'field') throw new Error('应解析为字段')
    expect(js.declaredType).toBeUndefined()
  })

  it('C# string 字段按声明类型写回：输入 42 变成 "42"', async () => {
    const [link] = await loadLinks({
      docPath: docPath(),
      projectRoot: root,
      requests: [fieldRequest({ key: 's1', name: 'MyProject.GameConfig.Icon' })]
    })
    if (!link || !link.ok || link.kind !== 'field') throw new Error('应解析为字段')
    expect(link.declaredType).toBe('string')

    const result = await applySync({
      docPath: docPath(),
      projectRoot: root,
      fields: [
        {
          key: 's1',
          name: 'MyProject.GameConfig.Icon',
          lang: 'c#',
          literalKind: 'string',
          rawValue: '42',
          quote: '"',
          declaredType: 'string',
          expectedMtimeMs: link.mtimeMs
        }
      ],
      files: []
    })
    expect(result.ok).toBe(true)
    expect(await readFile(join(root, CS_PATH), 'utf8')).toContain('public const string Icon = "42";')
  })

  it('C# int 字段拒绝小数（按声明类型校验）', async () => {
    const [link] = await loadLinks({ docPath: docPath(), projectRoot: root, requests: [fieldRequest()] })
    if (!link || !link.ok || link.kind !== 'field') throw new Error('应解析为字段')

    const result = await applySync({
      docPath: docPath(),
      projectRoot: root,
      fields: [
        {
          key: link.key,
          name: 'MyProject.GameConfig.MaxHp',
          lang: 'c#',
          literalKind: 'number',
          rawValue: '4.5',
          declaredType: 'int',
          expectedMtimeMs: link.mtimeMs
        }
      ],
      files: []
    })
    expect(result.ok).toBe(false)
    expect(result.items[0]?.code).toBe('type-invalid')
    expect(await readFile(join(root, CS_PATH), 'utf8')).toBe(CS)
  })

  it('JS 允许换类型：字符串字段可以写成数字', async () => {
    const [link] = await loadLinks({
      docPath: docPath(),
      projectRoot: root,
      requests: [fieldRequest({ key: 'js3', lang: 'js', path: JS_PATH, name: 'Config.Icon' })]
    })
    if (!link || !link.ok || link.kind !== 'field') throw new Error('应解析为字段')
    expect(link.literalKind).toBe('string')

    const result = await applySync({
      docPath: docPath(),
      projectRoot: root,
      fields: [
        {
          key: 'js3',
          path: JS_PATH,
          name: 'Config.Icon',
          lang: 'js',
          literalKind: 'number',
          rawValue: '42',
          expectedMtimeMs: link.mtimeMs
        }
      ],
      files: []
    })
    expect(result.ok).toBe(true)
    expect(await readFile(join(root, JS_PATH), 'utf8')).toContain('Icon: 42')
  })

  it('C# 不写 path；JS 缺 path 时报属性错误（需求 4.6.1）', async () => {
    const [jsLink] = await loadLinks({
      docPath: docPath(),
      projectRoot: root,
      requests: [fieldRequest({ key: 'k4', lang: 'js', name: 'Config.MaxHp' })]
    })
    expect(jsLink?.ok).toBe(false)
    if (!jsLink || jsLink.ok) return
    expect(jsLink.code).toBe('bad-attributes')
    expect(jsLink.message).toContain('path')
  })

  it('path 越出项目根被拒绝', async () => {
    const [link] = await loadLinks({
      docPath: docPath(),
      projectRoot: root,
      requests: [fieldRequest({ key: 'k5', lang: 'js', path: '../outside.js', name: 'Config.MaxHp' })]
    })
    expect(link?.ok).toBe(false)
    if (!link || link.ok) return
    expect(link.code).toBe('bad-attributes')
  })
})

describe('MVP 同步闭环（linkfile）', () => {
  it('rw 时保存整文件覆盖', async () => {
    const [link] = await loadLinks({
      docPath: docPath(),
      projectRoot: root,
      requests: [
        { key: 'f1', tag: 'linkfile', lang: 'js', readwrite: 'rw', path: PLAYER_PATH }
      ]
    })
    if (!link || !link.ok || link.kind !== 'file') throw new Error('应解析为文件')
    expect(link.content).toContain('export class Player')

    const next = 'export class Player {\n  hp = 100\n}\n'
    const result = await applySync({
      docPath: docPath(),
      projectRoot: root,
      fields: [],
      files: [{ key: 'f1', path: PLAYER_PATH, content: next, expectedMtimeMs: link.mtimeMs }]
    })

    expect(result.ok).toBe(true)
    expect(await readFile(join(root, PLAYER_PATH), 'utf8')).toBe(next)
  })

  it('文件不存在时报 file-not-found', async () => {
    const [link] = await loadLinks({
      docPath: docPath(),
      projectRoot: root,
      requests: [{ key: 'f2', tag: 'linkfile', lang: 'js', readwrite: 'r', path: 'Scripts/Nope.js' }]
    })
    expect(link?.ok).toBe(false)
    if (!link || link.ok) return
    expect(link.code).toBe('file-not-found')
  })

  it('linkclass 已实现：返回类定义区间（阶段 3）', async () => {
    const [link] = await loadLinks({
      docPath: docPath(),
      projectRoot: root,
      requests: [{ key: 'c1', tag: 'linkclass', lang: 'c#', readwrite: 'r', name: 'MyProject.GameConfig' }]
    })
    if (!link || !link.ok || link.kind !== 'code') throw new Error('应解析为代码块')
    expect(link.symbolKind).toBe('class')
    expect(link.code.startsWith('public class GameConfig')).toBe(true)
    expect(link.code.endsWith('}')).toBe(true)
  })
})

describe('随仓库提供的演示项目', () => {
  it('samples/demo-project 的 demo.codingdoc 所有关联都能解析', async () => {
    const sample = join(process.cwd(), 'samples', 'demo-project')
    const target = join(root, 'demo')
    await cp(sample, target, { recursive: true })
    const demoDoc = join(target, 'docs', 'demo.codingdoc')

    const text = await readFile(demoDoc, 'utf8')
    const parsed = parseDocument(text)
    expect(parsed.diagnostics.filter((item) => item.severity === 'error')).toEqual([])

    const requests = collectLinkRequests(parsed)
    expect(requests.length).toBeGreaterThan(5)

    await whenSymbolScanReady(target)
    const results = await loadLinks({ docPath: demoDoc, projectRoot: target, requests })
    const failures = results.filter((item) => !item.ok)
    expect(failures).toEqual([])

    // 只读示例：表达式初始值不可写回
    const computed = results.find(
      (item) => item.ok && item.kind === 'field' && item.resolvedName.endsWith('MaxMp')
    )
    expect(computed?.ok && computed.kind === 'field' && computed.editable).toBe(false)
  })
})

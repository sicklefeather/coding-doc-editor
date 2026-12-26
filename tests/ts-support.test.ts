/**
 * TypeScript 支持（DECISIONS #153）：语言归一、类型注解解析、精确写回与 linkfile / linkclass
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { locateJsClass, locateJsField, parseJsModule } from '@shared/code/js'
import { normalizeLang } from '@shared/doc/links'
import { dslLang, typesForLang } from '@shared/doc/dsl'
import { rewriteLiteral } from '@shared/sync/rewrite'
import { applySync, loadLinks } from '../src/main/links/service'
import type { LinkRequest } from '@shared/types'

const TS = `// TypeScript 配置
export interface IConfig {
  MaxHp: number;
  Name: string;
}

export type Extra = { Speed: number };

export const MaxHp: number = 100;
export const Speed = 10 as const;
export const Config: IConfig = {
  MaxHp: 250,
  Name: 'sword' as const
} satisfies IConfig;
export const Names: string[] = ['a', 'b'];
export class Player implements IConfig {
  MaxHp = 1;
  Name = 'p';
}
`

let root = ''
const TS_PATH = 'Scripts/Config.ts'

function request(overrides: Partial<LinkRequest>): LinkRequest {
  return { key: 'k', tag: 'linkfield', lang: 'ts', readwrite: 'rw', path: TS_PATH, ...overrides }
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'codingdoc-ts-'))
  await mkdir(join(root, 'Scripts'), { recursive: true })
  await writeFile(join(root, TS_PATH), TS, 'utf8')
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('TS 语言归一与 DSL 类型集', () => {
  it('ts / typescript 归一为 ts，与 js 共用 DSL 类型集', () => {
    expect(normalizeLang('ts')).toBe('ts')
    expect(normalizeLang(' TypeScript ')).toBe('ts')
    expect(dslLang('ts')).toBe('ts')
    expect(typesForLang('ts')).toEqual(typesForLang('js'))
    expect(typesForLang('ts')).toContain('number')
    expect(typesForLang('ts')).not.toContain('int')
  })
})

describe('TS 轻量解析与声明类型（DECISIONS #153）', () => {
  it('支持类型注解、as const、satisfies，跳过 type / interface 声明', () => {
    const module = parseJsModule(TS)
    expect([...module.bindings.keys()]).toEqual(['MaxHp', 'Speed', 'Config', 'Names', 'Player'])
    expect(module.typeMembers.get('IConfig')).toEqual(new Map([['MaxHp', 'number'], ['Name', 'string']]))

    const maxHp = locateJsField(module, 'MaxHp')!
    expect(maxHp.literal.raw).toBe('100')
    expect(maxHp.declaredType).toBe('number')

    const speed = locateJsField(module, 'Speed')!
    expect(speed.literal.raw).toBe('10')
    expect(speed.declaredType).toBeUndefined()

    const configHp = locateJsField(module, 'Config.MaxHp')!
    expect(configHp.literal.raw).toBe('250')
    expect(configHp.declaredType).toBe('number')
    expect(locateJsField(module, 'Config.Name')?.declaredType).toBe('string')

    const names = locateJsField(module, 'Names')!
    expect(names.literal.kind).toBe('expression')
    expect(names.declaredType).toBe('string[]')
    expect(locateJsClass(module, 'Player')?.name).toBe('Player')
  })

  it('精确替换字面量时保留类型注解、satisfies 与其余字节', () => {
    const module = parseJsModule(TS)
    const located = locateJsField(module, 'Config.MaxHp')!
    const rewritten = rewriteLiteral(TS, located.literal, 'number', '512', undefined, { allowKindChange: true })
    expect(rewritten.ok).toBe(true)
    if (!rewritten.ok) return
    expect(rewritten.content).toContain('export const Config: IConfig = {')
    expect(rewritten.content).toContain('} satisfies IConfig;')
    expect(rewritten.content).toContain('MaxHp: 512,')
    expect(rewritten.content.replace('MaxHp: 512,', 'MaxHp: 250,')).toBe(TS)
  })
})

describe('TS 关联读取与写回（DECISIONS #153）', () => {
  it('linkfield lang="ts" 读取声明类型，写回只改目标字面量', async () => {
    const results = await loadLinks({
      docPath: join(root, 'docs', 'demo.codingdoc'),
      projectRoot: root,
      requests: [
        request({ key: 'top', name: 'MaxHp' }),
        request({ key: 'member', name: 'Config.MaxHp' })
      ]
    })
    expect(results[0]).toMatchObject({ ok: true, value: '100', declaredType: 'number' })
    expect(results[1]).toMatchObject({ ok: true, value: '250', declaredType: 'number' })

    // 同一文件两次顺序写回（每次基于最新 mtime，避开同批次 mtime 冲突检测）
    for (const [key, name, rawValue] of [['top', 'MaxHp', '128'], ['member', 'Config.MaxHp', '512']] as const) {
      const current = await loadLinks({
        docPath: join(root, 'docs', 'demo.codingdoc'),
        projectRoot: root,
        requests: [request({ key, name })]
      })
      expect(current[0]).toMatchObject({ ok: true, declaredType: 'number' })
      if (!current[0].ok || !('mtimeMs' in current[0])) throw new Error('unreachable')
      const applied = await applySync({
        docPath: join(root, 'docs', 'demo.codingdoc'),
        projectRoot: root,
        files: [],
        codes: [],
        fields: [{
          key, lang: 'ts', path: TS_PATH,
          name, literalKind: 'number', rawValue, expectedMtimeMs: current[0].mtimeMs
        }]
      })
      expect(applied.ok).toBe(true)
      expect(applied.errors).toEqual([])
    }
    const next = await readFile(join(root, TS_PATH), 'utf8')
    expect(next).toContain('export const MaxHp: number = 128;')
    expect(next).toContain('export const Config: IConfig = {')
    expect(next).toContain('MaxHp: 512,')
    expect(next).toContain('} satisfies IConfig;')
    expect(next).toContain('export interface IConfig {')
    expect(next).toContain('Name: \'sword\' as const')
  })

  it('linkfile lang="ts" 整文件读写，linkclass lang="ts" 局部写回', async () => {
    const fileResult = await loadLinks({
      docPath: join(root, 'docs', 'demo.codingdoc'),
      projectRoot: root,
      requests: [request({ key: 'file', tag: 'linkfile', name: undefined })]
    })
    expect(fileResult[0]).toMatchObject({ ok: true, kind: 'file', content: TS })

    const codeResults = await loadLinks({
      docPath: join(root, 'docs', 'demo.codingdoc'),
      projectRoot: root,
      requests: [request({ key: 'cls', tag: 'linkclass', name: 'Player' })]
    })
    expect(codeResults[0]).toMatchObject({ ok: true, kind: 'code', lang: 'ts', symbolKind: 'class' })

    const replaced = `export class Player implements IConfig {
  MaxHp = 999;
  Name = 'hero';
}`
    const applied = await applySync({
      docPath: join(root, 'docs', 'demo.codingdoc'),
      projectRoot: root,
      files: [{ key: 'f', path: TS_PATH, content: TS, expectedMtimeMs: 0 }],
      codes: [{
        key: 'c', lang: 'ts', path: TS_PATH,
        name: 'Player', symbolKind: 'class', content: replaced, expectedMtimeMs: 0
      }],
      fields: []
    })
    expect(applied.ok).toBe(true)
    const next = await readFile(join(root, TS_PATH), 'utf8')
    expect(next).toContain(replaced)
    expect(next).toContain('export const MaxHp: number = 100;')
  })
})

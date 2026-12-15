import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  invalidateSymbolIndex,
  loadCandidates,
  whenSymbolScanReady
} from '../src/main/links/service'
import { allCandidates, mergeCandidates, parseSources } from '@shared/doc/candidates'

let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'codingdoc-candidates-'))
  await mkdir(join(root, 'Scripts'), { recursive: true })
  invalidateSymbolIndex()
})

afterEach(async () => {
  invalidateSymbolIndex()
  await rm(root, { recursive: true, force: true })
})

describe('候选项来源解析与合并（需求 6.3.1）', () => {
  it('多来源按标签解析，单来源可省略标签，data: 与代码源分开', () => {
    const refs = parseSources('原版=MyProject.GameConfig.ItemIds, 本Mod=data:items.id, Config.X')
    expect(refs.map((item) => item.kind)).toEqual(['code', 'data', 'code'])
    expect(refs[1].label).toBe('本Mod')
  })

  it('合并后去重、保留顺序，失效来源不影响其它来源', () => {
    const groups = mergeCandidates([
      { label: '原版', values: ['it_1', 'it_2'] },
      { label: '本Mod', values: ['it_2', 'it_3'], failed: true, message: '失效' },
      { label: '内联', values: ['it_3', 'it_4'] }
    ])
    expect(allCandidates(groups)).toEqual(['it_1', 'it_2', 'it_3', 'it_4'])
    expect(groups[2].values).toEqual(['it_4'])
  })
})

describe('代码来源读取（需求 6.3.1 / 6.3.2）', () => {
  it('C# 静态类 / 枚举走阶段 3 符号表；未就绪 pending，就绪后返回常量与枚举成员', async () => {
    await writeFile(
      join(root, 'Scripts', 'Ids.cs'),
      `namespace MyProject {
  public static class ItemIds {
    public const string Wood = "it_wood";
    public static readonly string Iron = "it_iron";
    public const string Skip = Prefix + "x";
  }
  public enum Element { Fire, Ice }
}
`,
      'utf8'
    )
    const pending = await loadCandidates({
      projectRoot: root,
      sources: [
        { name: 'MyProject.ItemIds', lang: 'c#' },
        { name: 'MyProject.Element', lang: 'c#' }
      ]
    })
    expect(pending.every((item) => item.pending === true && item.values.length === 0)).toBe(true)

    await whenSymbolScanReady(root)
    const ready = await loadCandidates({
      projectRoot: root,
      sources: [
        { name: 'MyProject.ItemIds', lang: 'c#' },
        { name: 'MyProject.Element', lang: 'c#' },
        { name: 'MyProject.Missing', lang: 'c#' }
      ]
    })
    expect(ready[0].ok).toBe(true)
    expect(ready[0].values).toEqual(['it_wood', 'it_iron'])
    expect(ready[1].values).toEqual(['Fire', 'Ice'])
    expect(ready[2].ok).toBe(false)
    expect(ready[2].message).toContain('找不到')
  })

  it('JS 导出对象按 sourcepath 读取字符串常量，失败给提示', async () => {
    await writeFile(
      join(root, 'Scripts', 'Ids.js'),
      `export const ItemIds = { Wood: "it_wood", Nested: { Iron: "it_iron" }, Count: 3 };`,
      'utf8'
    )
    const [result, missing] = await loadCandidates({
      projectRoot: root,
      sources: [
        { name: 'ItemIds', lang: 'js', path: 'Scripts/Ids.js' },
        { name: 'ItemIds', lang: 'js', path: 'Scripts/Nope.js' }
      ]
    })
    expect(result.ok).toBe(true)
    expect(result.values).toEqual(['it_wood', 'it_iron'])
    expect(missing.ok).toBe(false)
    expect(missing.ok).toBe(false)
  })
})

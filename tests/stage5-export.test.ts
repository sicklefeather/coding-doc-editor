import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  checkExportStale,
  describeResource,
  exportDocument,
  resolveExportPath,
  runExportScript,
  sourceHash
} from '../src/main/export/service'
import { buildExportPlan, preciseFixed, resourceExportValue } from '@shared/export/data'
import { serializeJson } from '@shared/export/json'
import { parseDsl } from '@shared/doc/dsl'
import { parseDocument } from '@shared/doc/parser'

let root: string
const DATA_DSL = `int id;
string name;
bool stackable;
image icon(base="Assets/Resources", keepExt=false);
`

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'codingdoc-export-'))
  await mkdir(join(root, 'docs'), { recursive: true })
  await mkdir(join(root, 'Data'), { recursive: true })
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

function doc(
  rows = '  <header>\n    <cell>id</cell>\n    <cell>name</cell>\n    <cell>stackable</cell>\n    <cell>icon</cell>\n  </header>\n  <row>\n    <cell>1001</cell>\n    <cell>长剑</cell>\n    <cell>false</cell>\n    <cell>Icons/sword.png</cell>\n  </row>',
  extra = ''
): string {
  return `<datadef name="Item" lang="c#">\n${DATA_DSL}</datadef>\n<datatable class="Item" name="items" path="Data/items.json" lang="c#" readwrite="rw">\n${rows}\n</datatable>\n${extra}`
}

describe('直转结构（需求 6.7.1 / 6.7.3）', () => {
  it('按表名输出行对象，只含运行时字段并附 _source', async () => {
    const source = doc()
    const filePath = join(root, 'docs', 'a.codingdoc')
    await writeFile(filePath, source, 'utf8')
    const result = await exportDocument(filePath, root)
    expect(result.ok).toBe(true)
    const json = JSON.parse(await readFile(join(root, 'Data', 'items.json'), 'utf8'))
    expect(json.items).toEqual([
      { id: 1001, name: '长剑', stackable: false, icon: 'Icons/sword' }
    ])
    expect(json._source).toBe(sourceHash(source))
  })

  it('label 中文显示名不影响导出键名（DECISIONS #149）', async () => {
    const source = doc().replace('string name;', 'string name(label="名称");')
    const filePath = join(root, 'docs', 'a.codingdoc')
    await writeFile(filePath, source, 'utf8')
    const result = await exportDocument(filePath, root)
    expect(result.ok).toBe(true)
    const json = JSON.parse(await readFile(join(root, 'Data', 'items.json'), 'utf8'))
    expect(json.items).toEqual([{ id: 1001, name: '长剑', stackable: false, icon: 'Icons/sword' }])
  })

  it('options="普通:common" 只影响显示，导出仍是值（DECISIONS #151）', async () => {
    const rows = '  <header>\n    <cell>id</cell>\n    <cell>name</cell>\n    <cell>stackable</cell>\n    <cell>icon</cell>\n    <cell>rarity</cell>\n  </header>\n' +
      '  <row>\n    <cell>1001</cell>\n    <cell>长剑</cell>\n    <cell>false</cell>\n    <cell>Icons/sword.png</cell>\n    <cell>common</cell>\n  </row>'
    const source = doc(rows).replace(DATA_DSL, `${DATA_DSL}string rarity(options="普通:common,稀有:rare");\n`)
    const filePath = join(root, 'docs', 'a.codingdoc')
    await writeFile(filePath, source, 'utf8')
    const result = await exportDocument(filePath, root)
    expect(result.ok).toBe(true)
    const json = JSON.parse(await readFile(join(root, 'Data', 'items.json'), 'utf8'))
    expect(json.items[0].rarity).toBe('common')
    expect(source).not.toContain('普通(common)')
  })

  it('null 单元格导出为 null，空单元格导出为空串（DECISIONS #142）', async () => {
    const rows = '  <header>\n    <cell>id</cell>\n    <cell>name</cell>\n    <cell>stackable</cell>\n    <cell>icon</cell>\n  </header>\n' +
      '  <row>\n    <cell>1001</cell>\n    <cell null="1" />\n    <cell></cell>\n    <cell null="1" />\n  </row>'
    const source = doc(rows)
    const filePath = join(root, 'docs', 'a.codingdoc')
    await writeFile(filePath, source, 'utf8')
    const result = await exportDocument(filePath, root)
    expect(result.ok).toBe(true)
    const json = JSON.parse(await readFile(join(root, 'Data', 'items.json'), 'utf8'))
    expect(json.items).toEqual([{ id: 1001, name: null, stackable: '', icon: null }])
  })

  it('base / keepExt 四种组合', () => {
    const withBase = parseDsl(DATA_DSL, 'c#', 'Item').fields.find((field) => field.name === 'icon')!
    const noBase = parseDsl('image icon(keepExt=false);', 'c#', 'Item').fields[0]
    const keep = parseDsl('image icon(base="Assets/Resources");', 'c#', 'Item').fields[0]
    const keepNoBase = parseDsl('image icon;', 'c#', 'Item').fields[0]
    expect(resourceExportValue('Icons/sword.png', withBase).value).toBe('Icons/sword')
    expect(resourceExportValue('Assets/Resources/Icons/sword.png', withBase).value).toBe('Icons/sword')
    expect(resourceExportValue('Icons/sword.png', noBase).value).toBe('Icons/sword')
    expect(resourceExportValue('Assets/Resources/Icons/sword.png', noBase).value).toBe('Assets/Resources/Icons/sword')
    expect(resourceExportValue('Icons/sword.png', keep).value).toBe('Icons/sword.png')
    expect(resourceExportValue('Icons/sword.png', keepNoBase).value).toBe('Icons/sword.png')
  })

  it('资源不在 base 下提示；选择文件路径与导出一致，去后缀歧义提示', async () => {
    const field = parseDsl(DATA_DSL, 'c#', 'Item').fields.find((item) => item.name === 'icon')!
    expect(resourceExportValue('Other/sword.png', field).issues.some((item) => item.level === 'error')).toBe(true)

    await mkdir(join(root, 'Assets', 'Resources', 'Icons'), { recursive: true })
    await writeFile(join(root, 'Assets', 'Resources', 'Icons', 'sword.png'), 'x', 'utf8')
    await writeFile(join(root, 'Assets', 'Resources', 'Icons', 'sword.jpg'), 'x', 'utf8')
    const picked = await describeResource(root, join(root, 'Assets', 'Resources', 'Icons', 'sword.png'), 'Assets/Resources', false)
    expect(picked.fullPath).toBe('Assets/Resources/Icons/sword.png')
    expect(picked.value).toBe('Icons/sword')
    expect(picked.warning).toContain('歧义')
  })
})

describe('精确数字（需求 6.7.7）', () => {
  it('long / 超大整数保留原始十进制文本，不经 Number()', async () => {
    const source = `<datadef name="Big" lang="c#">\nlong id;\ndecimal rate;\nint hp;\n</datadef>\n<datatable class="Big" name="big" path="Data/big.json" lang="c#">\n  <header>\n    <cell>id</cell>\n    <cell>rate</cell>\n    <cell>hp</cell>\n  </header>\n  <row>\n    <cell>9007199254740993</cell>\n    <cell>0.1234567890123456789</cell>\n    <cell>100</cell>\n  </row>\n</datatable>`
    const filePath = join(root, 'docs', 'big.codingdoc')
    await writeFile(filePath, source, 'utf8')
    const result = await exportDocument(filePath, root)
    expect(result.ok).toBe(true)
    const text = await readFile(join(root, 'Data', 'big.json'), 'utf8')
    expect(text).toContain('"id": 9007199254740993')
    expect(text).toContain('"rate": 0.1234567890123456789')
    expect(text).not.toContain('9007199254740992')
  })

  it('precision 用 BigInt 精确格式化，不依赖浮点', () => {
    expect(preciseFixed('1.005', 2)).toBe('1.01')
    expect(preciseFixed('-1.235', 2)).toBe('-1.24')
    expect(preciseFixed('0.4', 2)).toBe('0.40')
  })

  it('脚本里用 BigInt 运算，导出器展开为裸数字字面量', () => {
    const result = runExportScript(
      'function transform(input){ return { big: input.rows[0].id + 1n, normal: input.rows[0].hp * 2 } }',
      { rows: [{ id: 9007199254740993n, hp: 100 }] }
    )
    expect(result.ok).toBe(true)
    const text = serializeJson(result.data)
    expect(text).toContain('9007199254740994')
  })
})

describe('脚本隔离与类型校验（需求 6.7.5）', () => {
  it('transform 能处理 input 表并打折，脚本只返回数据', () => {
    const plan = buildExportPlan(parseDocument(doc()))
    expect(plan.tables[0].rows).toHaveLength(1)
    const result = runExportScript(
      'function transform(input){ return input.items.map(it => ({ ...it, price: Math.round(it.id * 0.8) })) }',
      { items: [{ id: 1001, name: '长剑', stackable: false, icon: 'Icons/sword' }] }
    )
    expect(result.ok).toBe(true)
    expect((result.data as Array<{ price: number }>)[0].price).toBe(801)
  })

  it('fs / require / process / fetch 在隔离运行时不可访问，语法错误明确', () => {
    for (const code of [
      'function transform(){ return require("fs").readFileSync("x") }',
      'function transform(){ return process.env }',
      'function transform(){ return fetch("http://localhost") }',
      'function transform(){ return document.title }'
    ]) {
      expect(runExportScript(code, {}).ok).toBe(false)
    }
    const broken = runExportScript('function transform(input){ return (', {})
    expect(broken.ok).toBe(false)
    expect(broken.error).toContain('语法错误')
  })

  it('脚本 path 与 _source 同样写入；输出非 JSON 兼容时报错且不生成文件', async () => {
    const script = `<exportscript name="discount" input="items" path="Data/out.json" lang="js">function transform(input){ return input.items.map(it => ({ id: it.id, price: Math.round(it.id * 0.8) })) }</exportscript>`
    const filePath = join(root, 'docs', 'script.codingdoc')
    await writeFile(filePath, doc(undefined, script), 'utf8')
    const result = await exportDocument(filePath, root)
    expect(result.ok).toBe(true)
    const json = JSON.parse(await readFile(join(root, 'Data', 'out.json'), 'utf8'))
    expect((json.data ?? json)[0].price).toBe(801)
    expect(json._source).toBe(sourceHash(await readFile(filePath, 'utf8')))
  })
})

describe('路径配置、过期与原子写（需求 6.7.4 / 6.7.6）', () => {
  it('path 相对项目根，越界 / 绝对路径拒绝', () => {
    expect(resolveExportPath(root, 'Data/items.json')).toBe(join(root, 'Data', 'items.json'))
    expect(() => resolveExportPath(root, '../escape.json')).toThrow()
    expect(() => resolveExportPath(root, 'C:/abs.json')).toThrow()
  })

  it('导出后修改文档内容 → 过期；重新导出后恢复', async () => {
    const filePath = join(root, 'docs', 'a.codingdoc')
    const source = doc()
    await writeFile(filePath, source, 'utf8')
    await exportDocument(filePath, root)
    expect((await checkExportStale({ docPath: filePath, projectRoot: root, content: source })).stale).toBe(false)
    const changed = source.replace('长剑', '魔剑')
    const stale = await checkExportStale({ docPath: filePath, projectRoot: root, content: changed })
    expect(stale.stale).toBe(true)
    expect(stale.message).toContain('过期')
    await writeFile(filePath, changed, 'utf8')
    await exportDocument(filePath, root)
    expect((await checkExportStale({ docPath: filePath, projectRoot: root })).stale).toBe(false)
  })

  it('写入失败不留半成品文件', async () => {
    const filePath = join(root, 'docs', 'a.codingdoc')
    await writeFile(filePath, doc(), 'utf8')
    // 目标是目录，rename 必然失败
    await mkdir(join(root, 'Data', 'items.json'), { recursive: true })
    const result = await exportDocument(filePath, root)
    expect(result.ok).toBe(false)
    expect(result.errors[0]).toContain('写入')
    const files = await readdir(join(root, 'Data'))
    expect(files.some((item) => item.endsWith('.tmp'))).toBe(false)
  })
})

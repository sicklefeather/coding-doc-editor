import { describe, expect, it } from 'vitest'
import { parseDocument } from '@shared/doc/parser'
import { setElementRaw } from '@shared/doc/edit'
import {
  langSwitchIssues,
  parseDsl,
  typeSupported,
  typesForLang
} from '@shared/doc/dsl'
import {
  findDataDefElement,
  findDataElement,
  parseTable,
  serializeTable,
  tableColumnValues,
  tableHeaderIssues
} from '@shared/doc/table'

const CS_DSL = `// 技能数据结构
string name;                           // 技能名
int damage;
enum:ElementType element(control="select");
image icon(base="Assets/Resources", keepExt=false);
`

describe('raw-text 解析（需求 6.4 / 6.5，DECISIONS #19）', () => {
  it('datadef 里的 // 注释与 List<int> 不再被当成标签', () => {
    const src = '<datadef name="A" lang="c#">\n// List<int> ids;\nstring name;\n</datadef>'
    const parsed = parseDocument(src)
    expect(parsed.diagnostics.filter((item) => item.severity === 'error')).toHaveLength(0)
    const node = parsed.nodes[0]
    expect(node.type === 'element' && node.raw).toContain('List<int>')
  })

  it('data 里的竖线表格原文保留，字段可以按 name 找到', () => {
    const src = '<data class="A" name="items" lang="c#">\n| id |\n| -- |\n| 1 |\n</data>'
    const parsed = parseDocument(src)
    expect(parsed.diagnostics.filter((item) => item.severity === 'error')).toHaveLength(0)
    expect(findDataElement(parsed, 'items')?.raw).toContain('| 1 |')
  })
})

describe('DSL 解析器（需求 6.4 / 6.2）', () => {
  it('解析类型 / 字段名 / 选项 / 注释，行号可用于定位', () => {
    const result = parseDsl(CS_DSL, 'c#', 'Skill')
    expect(result.fields).toHaveLength(4)
    expect(result.fields[0]).toMatchObject({ type: 'string', name: 'name', comment: '技能名', line: 2 })
    expect(result.fields[2].type).toBe('enum:ElementType')
    expect(result.fields[3].options).toEqual({ base: 'Assets/Resources', keepExt: 'false' })
    expect(result.diagnostics).toHaveLength(0)
  })

  it('按 lang 裁剪类型：JS 不允许 int / enum:X，C# 不允许 number；嵌套与数组可声明', () => {
    expect(typesForLang('js')).toContain('number')
    expect(typesForLang('js')).not.toContain('int')
    expect(typesForLang('c#')).toContain('decimal')
    const js = parseDsl('int hp;\nenum:E e;\nstring[] tags;\nItemStats stats;\n', 'js', 'A')
    expect(js.diagnostics.filter((item) => item.message.includes('不属于'))).toHaveLength(2)
    expect(js.fields[2].array).toBe(true)
    expect(js.fields[3].nested).toBe(true)
    expect(typeSupported('string[]', 'js')).toBe(true)
    expect(typeSupported('number', 'c#')).toBe(false)
  })

  it('重复字段名与非法 / 不完整选项明确报错', () => {
    const result = parseDsl('string a;\nint a;\nstring b(control="select", allowCustom=yes);\nstring c(source="x);\n', 'c#', 'A')
    expect(result.diagnostics.some((item) => item.message.includes('字段名重复'))).toBe(true)
    expect(result.diagnostics.some((item) => item.message.includes('只能是 true / false'))).toBe(true)
    expect(result.diagnostics.some((item) => item.message.includes('缺少结束引号'))).toBe(true)
  })

  it('切 lang 时给出转换建议（int → number、enum:X → string）', () => {
    const fields = parseDsl('int hp;\nenum:E element;\nstring name;\n', 'c#', 'A').fields
    const issues = langSwitchIssues(fields, 'js')
    expect(issues).toHaveLength(2)
    expect(issues[0]).toMatchObject({ field: 'hp', from: 'int', to: 'number' })
    expect(issues[1]).toMatchObject({ field: 'element', from: 'enum:E', to: 'string' })
    expect(langSwitchIssues(fields, 'c#')).toHaveLength(0)
  })
})

describe('表格与 raw 区间写回（需求 6.5 / 4.9.3）', () => {
  const SOURCE =
    '<h1>标题</h1>\n' +
    '<datadef name="A" lang="c#">\nstring name;\nstring id;\nList<int> ignores;\n</datadef>\n' +
    '<data class="A" name="items" lang="c#">\n' +
    '| name | id   |\n' +
    '| ---- | ---- |\n' +
    '| 木剑 | it_1 |\n' +
    '</data>\n'

  it('表头与可填字段一一对应；数组 / 嵌套列不参与校验', () => {
    const parsed = parseDocument(SOURCE)
    const fields = parseDsl(findDataDefElement(parsed, 'A')?.raw ?? '', 'c#', 'A').fields
    const table = parseTable(findDataElement(parsed, 'items')?.raw ?? '', 'items', 'A')
    expect(tableHeaderIssues(table, fields)).toEqual({ missing: [], extra: [] })
  })

  it('缺失 / 多余表头给出提示', () => {
    const table = parseTable('| name | extra |\n| ---- | ----- |\n| a | b |', 'items', 'A')
    const fields = parseDsl('string name;\nstring id;', 'c#', 'A').fields
    expect(tableHeaderIssues(table, fields)).toEqual({ missing: ['id'], extra: ['extra'] })
  })

  it('表格序列化保留列宽，data: 列候选项随内容取值并去重', () => {
    const table = parseTable('| name | id   |\n| ---- | ---- |\n| 木剑 | it_1 |\n| 铁剑 | it_1 |\n', 'items', 'A')
    expect(serializeTable(table)).toContain('| 木剑 | it_1 |')
    const parsed = parseDocument(SOURCE)
    expect(tableColumnValues(parsed, 'items', 'id')).toEqual(['it_1'])
  })

  it('setElementRaw 只替换目标 raw 区间，其余字节原样', () => {
    const parsed = parseDocument(SOURCE)
    const data = findDataElement(parsed, 'items')
    const next = '| name | id   |\n| ---- | ---- |\n| 木剑 | it_2 |'
    const outcome = setElementRaw(SOURCE, parsed, data!.start, next)
    expect(outcome.changed).toBe(true)
    expect(outcome.source).toContain('| 木剑 | it_2 |')
    expect(outcome.source.startsWith('<h1>标题</h1>\n<datadef name="A" lang="c#">')).toBe(true)
    expect(outcome.source).not.toContain('| 木剑 | it_1 |')
  })

  it('CDATA 包裹的 raw 元素写回后仍保留 CDATA', () => {
    const src = '<code lang="js"><![CDATA[const a = 1;]]></code>'
    const parsed = parseDocument(src)
    const outcome = setElementRaw(src, parsed, 0, 'const a = 2;')
    expect(outcome.source).toBe('<code lang="js"><![CDATA[const a = 2;]]></code>')
  })
})

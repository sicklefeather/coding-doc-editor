import { describe, expect, it } from 'vitest'
import { parseDocument } from '@shared/doc/parser'
import { checkScriptSemantics, collectScriptTables } from '@shared/export/scriptCheck'

const SOURCE = `<datadef name="Item" lang="c#">\nint price;\nstring name;\n</datadef>\n<datatable class="Item" name="items" path="Data/items.json" lang="c#" readwrite="rw">\n  <header>\n    <cell>price</cell>\n    <cell>name</cell>\n  </header>\n  <row>\n    <cell>100</cell>\n    <cell>长剑</cell>\n  </row>\n</datatable>\n<exportscript name="s" input="items" path="Data/out.json">\n// script\n</exportscript>\n`

function tables(input = ['items']) {
  return collectScriptTables(parseDocument(SOURCE), input)
}

describe('脚本语义校验（需求 4.5.3）', () => {
  it('从 data + datadef 收集表名与字段清单', () => {
    expect(tables()).toEqual([{ name: 'items', fields: ['price', 'name'] }])
    expect(collectScriptTables(parseDocument(SOURCE), ['skills'])).toEqual([])
  })

  it('input 引用未声明 / 不存在的表名标红到对应行', () => {
    const code = 'function transform(input) {\n  return input.nope\n}'
    const errors = checkScriptSemantics(code, ['items'], tables())
    expect(errors.some((item) => item.line === 2 && item.message.includes('未声明数据表：nope'))).toBe(true)
  })

  it('字段名拼写错误标红，合法字段与数组方法不误报', () => {
    const bad = 'function transform(input) {\n  const rows = input.items\n  return rows.map(function(it) { return it.pric })\n}'
    const errors = checkScriptSemantics(bad, ['items'], tables())
    expect(errors.some((item) => item.line === 3 && item.message.includes('不存在字段：pric'))).toBe(true)

    const good = 'function transform(input) {\n  return input.items.map(it => ({ p: it.price, n: input.items[0].name }))\n}'
    expect(checkScriptSemantics(good, ['items'], tables())).toHaveLength(0)
  })

  it('字段诊断带精确 offset，可用于定位', () => {
    const code = 'function transform(input){ return input.items[0].missing }'
    const error = checkScriptSemantics(code, ['items'], tables())[0]
    expect(error.message).toContain('missing')
    expect(code.slice(error.start, error.end)).toBe('missing')
  })
})

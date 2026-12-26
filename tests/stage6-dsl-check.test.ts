// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { CONTROL_NAMES, DSL_TOKENIZER, fieldLabel, OPTION_NAMES, parseDsl, typesForLang } from '@shared/doc/dsl'
import { useTheme } from '@renderer/stores/theme'
import { nextTick } from 'vue'
import { mount } from '@vue/test-utils'
import DocumentView from '@renderer/components/DocumentView.vue'
import DataDefBlock from '@renderer/components/DataDefBlock.vue'
import MonacoEditor from '@renderer/components/MonacoEditor.vue'
import ExportScriptBlock from '@renderer/components/ExportScriptBlock.vue'
import { createDocSession } from '@renderer/stores/doc'
import { installFakeBridge } from './helpers/fakeBridge'

const SOURCE = `<datadef name="Item" lang="c#">\nint hp;\nstring name;\nimage icon(base="Assets/Resources", keepExt=false);\n</datadef>\n<datatable class="Item" name="items" lang="c#" readwrite="rw">\n  <header>\n    <cell>hp</cell>\n    <cell>name</cell>\n    <cell>icon</cell>\n  </header>\n  <row>\n    <cell>1</cell>\n    <cell>a</cell>\n    <cell>Icons/a.png</cell>\n  </row>\n</datatable>\n<exportscript name="s" input="items" path="Data/out.json">\n// script\n</exportscript>\n`

function session(source = SOURCE) {
  installFakeBridge()
  const doc = createDocSession('/proj/docs/a.codingdoc')
  Object.assign(doc.state, {
    source,
    savedSource: source,
    mode: 'edit',
    status: 'ready',
    rootResolved: true,
    rootPath: '/proj',
    links: {},
    fieldEdits: {},
    fileEdits: {},
    codeEdits: {}
  })
  return doc
}

describe('DSL 四类补全与三类诊断查漏（需求 4.5.3 / 6.4）', () => {
  it('补全含按 lang 裁剪的类型、选项名、字段名、data:表.列', async () => {
    const wrapper = mount(DocumentView, { props: { session: session() } })
    await nextTick()
    const block = wrapper.findComponent(DataDefBlock)
    const editor = block.findComponent(MonacoEditor)
    const labels = (editor.props('completions') ?? []).map((item: { label: string }) => item.label)

    expect(labels).toContain('int')
    expect(labels).not.toContain('number')
    expect(labels).toContain('control')
    expect(labels).toContain('keepExt')
    expect(labels).toContain('shownode')
    expect(labels).toContain('showinspector')
    expect(labels).toContain('hp')
    expect(labels).toContain('data:items.hp')
  })

  it('三类诊断：类型不属于 lang / 重复字段 / 非法或不完整选项', () => {
    const parsed = parseDsl('number hp;\nint hp;\nstring name(control="nope", keepExt=maybe);\nstring x(source="oops);', 'c#', 'X')
    const messages = parsed.diagnostics.map((item) => item.message)
    expect(messages.some((item) => item.includes('不属于 lang'))).toBe(true)
    expect(messages.some((item) => item.includes('字段名重复'))).toBe(true)
    expect(messages.some((item) => item.includes('未知控件'))).toBe(true)
    expect(messages.some((item) => item.includes('只能是 true / false'))).toBe(true)
    expect(messages.some((item) => item.includes('缺少结束引号'))).toBe(true)
  })

  it('JS 侧类型裁剪与选项名清单齐全', () => {
    expect(typesForLang('js')).toContain('number')
    expect(typesForLang('js')).not.toContain('int')
    for (const option of OPTION_NAMES) {
      expect(option.length).toBeGreaterThan(0)
    }
    for (const control of CONTROL_NAMES) {
      expect(control.length).toBeGreaterThan(0)
    }
  })
})

describe('color / bg 在两模式共用映射', () => {
  it('阅读模式 <txt> 使用主题变量色，切深色后即时变化', async () => {
    const theme = useTheme()
    await theme.setMode('light')
    const source = '<p><txt color="$danger" bg="$warn">警告</txt></p>'
    const wrapper = mount(DocumentView, { props: { session: session(source) } })
    await nextTick()
    const txt = wrapper.find('span[style*="color"]')
    const lightColor = (txt.element as HTMLElement).style.color
    expect(lightColor).toBeTruthy()

    await theme.setMode('dark')
    await nextTick()
    const after = (wrapper.find('span[style*="color"]').element as HTMLElement).style.color
    expect(after).not.toBe(lightColor)
  })

  it('编辑模式 span 也按当前主题生成 CSS', async () => {
    const theme = useTheme()
    await theme.setMode('light')
    const source = '<p><txt color="$danger">警告</txt></p>'
    const wrapper = mount(DocumentView, { props: { session: session(source) } })
    await nextTick()
    const editable = wrapper.find('.doc-editable')
    const light = editable.html()
    await theme.setMode('dark')
    await nextTick()
    expect(editable.html()).not.toBe(light)
  })
})

describe('脚本语义错误复用 markers 通道并可跳行', () => {
  it('不存在字段标红，点击错误跳到对应行', async () => {
    const source = SOURCE.replace('// script', 'function transform(input) { return input.items[0].nope }')
    const wrapper = mount(DocumentView, { props: { session: session(source) } })
    await nextTick()
    const block = wrapper.findComponent(ExportScriptBlock)
    expect(block.find('.script-error').text()).toContain('不存在字段：nope')
    const markers = block.findComponent(MonacoEditor).props('markers') as Array<{ message: string; line: number }>
    expect(markers.some((item) => item.message.includes('不存在字段：nope'))).toBe(true)
    await block.find('.script-error button').trigger('click')
    expect(Number(block.findComponent(MonacoEditor).props('revealLine'))).toBeGreaterThan(0)
  })
})

describe('datadef DSL 语法高亮（DECISIONS #83）', () => {
  const rules = DSL_TOKENIZER.tokenizer.root as Array<[RegExp, string]>

  function tokenize(line: string): Array<{ text: string; token: string }> {
    const out: Array<{ text: string; token: string }> = []
    let pos = 0
    while (pos < line.length) {
      if (/\s/.test(line[pos])) {
        pos++
        continue
      }
      let matched = false
      for (const [regex, token] of rules) {
        const sticky = new RegExp(regex.source, 'y')
        sticky.lastIndex = pos
        const hit = sticky.exec(line)
        if (hit && hit[0].length > 0) {
          out.push({ text: hit[0], token })
          pos += hit[0].length
          matched = true
          break
        }
      }
      if (!matched) {
        out.push({ text: line[pos], token: '' })
        pos++
      }
    }
    return out
  }

  it('分词规则里没有控制字符，单词边界仍是 \\b 两个字符', () => {
    for (const [regex] of rules) {
      expect(/[\x00-\x08\x0B\x0C\x0E-\x1F]/.test(regex.source)).toBe(false)
    }
    expect(rules.some(([regex]) => regex.source.includes('\\b'))).toBe(true)
  })

  it('C# 基础类型 string / int 识别为 type', () => {
    expect(tokenize('string name;')[0]).toEqual({ text: 'string', token: 'type' })
    expect(tokenize('int hp;')[0]).toEqual({ text: 'int', token: 'type' })
  })

  it('泛型、自定义结构与 enum: 类型也高亮', () => {
    const list = tokenize('List<int> ids;')
    expect(list).toContainEqual({ text: 'List', token: 'type' })
    expect(list).toContainEqual({ text: 'int', token: 'type' })
    expect(tokenize('ItemStats stats;')[0]).toEqual({ text: 'ItemStats', token: 'type' })

    const enumLine = tokenize('enum:ElementType kind;')
    expect(enumLine[0]).toEqual({ text: 'enum', token: 'type' })
    expect(enumLine).toContainEqual({ text: 'ElementType', token: 'type' })
  })

  it('选项名、布尔值、字符串和注释各归其类', () => {
    const tokens = tokenize('image icon(base="Assets/Resources", keepExt=false); // 图标')
    expect(tokens).toContainEqual({ text: 'base', token: 'attribute.name' })
    expect(tokens).toContainEqual({ text: '"Assets/Resources"', token: 'string' })
    expect(tokens).toContainEqual({ text: 'keepExt', token: 'attribute.name' })
    expect(tokens).toContainEqual({ text: 'false', token: 'keyword' })
    expect(tokens.some((item) => item.token === 'comment')).toBe(true)
  })
})

describe('datadef 字段中文显示名 label（DECISIONS #84/#149/#150）', () => {
  it('label 解析为显示名（带英文原名括号），不报未知选项，高亮与补全清单自动带出', () => {
    expect(OPTION_NAMES).toContain('label')
    const parsed = parseDsl('string name(label="名称");\nint hp;', 'c#', 'Item')
    expect(parsed.diagnostics).toEqual([])
    expect(parsed.fields[0].label).toBe('名称')
    expect(fieldLabel(parsed.fields[0])).toBe('名称(name)')
    expect(fieldLabel(parsed.fields[1])).toBe('hp')
    const rules = DSL_TOKENIZER.tokenizer.root as Array<[RegExp, string]>
    expect(rules.some(([re, token]) => token === 'attribute.name' && re.test('label='))).toBe(true)
  })

  it('数据表表头显示「中文名(字段名)」+ 类型，无 label 时只显示字段名，源码表头仍是英文', async () => {
    const src = '<datadef name="Item" lang="c#">\nstring name(label="名称");\nint hp;\n</datadef>\n' +
      '<datatable class="Item" name="items" lang="c#" readwrite="rw">\n' +
      '  <header>\n    <cell>name</cell>\n    <cell>hp</cell>\n  </header>\n' +
      '  <row>\n    <cell>木剑</cell>\n    <cell>1</cell>\n  </row>\n</datatable>'
    const doc = session(src)
    const wrapper = mount(DocumentView, { props: { session: doc } })
    await nextTick()
    const headers = wrapper.findAll('.data-table thead th')
    expect(headers[0].text()).toContain('名称(name)')
    expect(headers[0].text()).toContain('string')
    expect(headers[0].attributes('title')).toBeUndefined()
    expect(headers[1].text()).toContain('hp')
    expect(headers[1].text()).toContain('int')
    expect(headers[1].attributes('title')).toBeUndefined()
    expect(doc.state.source).toContain('<cell>name</cell>')
    expect(doc.state.source).not.toContain('名称</cell>')
    wrapper.unmount()
  })

  it('options="普通:common,稀有:rare" 下拉与阅读模式显示「普通(common)」，写入与源码仍是值（DECISIONS #151）', async () => {
    const src = '<datadef name="Item" lang="c#">\nstring rarity(options="普通:common,稀有:rare");\n</datadef>\n' +
      '<datatable class="Item" name="items" lang="c#" readwrite="rw">\n' +
      '  <header>\n    <cell>rarity</cell>\n  </header>\n' +
      '  <row>\n    <cell>common</cell>\n  </row>\n</datatable>'
    const doc = session(src)
    const wrapper = mount(DocumentView, { props: { session: doc } })
    await nextTick()
    const select = wrapper.find('.data-table tbody select')
    expect(select.exists()).toBe(true)
    expect(select.findAll('option').map((o) => [o.attributes('value'), o.text()])).toEqual([
      ['', ''], ['common', '普通(common)'], ['rare', '稀有(rare)']
    ])
    expect((select.element as HTMLSelectElement).value).toBe('common')
    doc.state.mode = 'read'
    await nextTick()
    expect(wrapper.find('.data-table tbody td').text()).toContain('普通(common)')
    expect(doc.state.source).toContain('<cell>common</cell>')
    expect(doc.state.source).not.toContain('普通(common)')
    wrapper.unmount()
  })
})

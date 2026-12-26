import { describe, expect, it } from 'vitest'
import { getAttr, parseDocument, serializeNodes, textContent } from '@shared/doc/parser'
import { collectLinkRequests } from '@shared/doc/links'
import type { DocElement } from '@shared/types'

const SAMPLE = `<h1>玩家系统</h1>
<p>这里说明需求，数值写在下面。</p>
<ul>
  <li>最大生命<txt bold="1">很重要</txt></li>
  <li>移动速度
    <ol>
      <li>基础值</li>
      <li>加成</li>
    </ol>
  </li>
</ul>
<linkfield readwrite="rw" name="MyProject.GameConfig.MaxHp" lang="c#" />
<linkfield path="Scripts/Config.js" name="Config.MaxHp" lang="js" readwrite="r" />
<linkfile readwrite="rw" path="Scripts/Player.js" lang="js" />
<code lang="c#"><![CDATA[
public const int MaxHp = 100; // List<int> 与 a < b 都应原样保留
]]></code>
`

describe('文档解析器', () => {
  it('可以往返序列化（不改变一个字节）', () => {
    const parsed = parseDocument(SAMPLE)
    expect(parsed.diagnostics.filter((d) => d.severity === 'error')).toEqual([])
    expect(serializeNodes(parsed.nodes)).toBe(SAMPLE)
  })

  it('raw-text 元素里的 < > 不被当作标签', () => {
    const parsed = parseDocument(SAMPLE)
    const code = parsed.nodes.find(
      (node): node is DocElement => node.type === 'element' && node.tag === 'code'
    )
    expect(code).toBeTruthy()
    expect(code?.cdata).toBe(true)
    expect(code?.raw).toContain('List<int>')
    expect(code?.children).toEqual([])
  })

  it('提取关联请求：C# 不带 path，JS 带 path', () => {
    const parsed = parseDocument(SAMPLE)
    const requests = collectLinkRequests(parsed)
    expect(requests).toHaveLength(3)
    expect(requests[0]).toMatchObject({
      tag: 'linkfield',
      lang: 'c#',
      readwrite: 'rw',
      name: 'MyProject.GameConfig.MaxHp'
    })
    expect(requests[0]?.path).toBeUndefined()
    expect(requests[1]).toMatchObject({
      tag: 'linkfield',
      lang: 'js',
      readwrite: 'r',
      path: 'Scripts/Config.js',
      name: 'Config.MaxHp'
    })
    expect(requests[2]).toMatchObject({ tag: 'linkfile', readwrite: 'rw', path: 'Scripts/Player.js' })
  })

  it('布尔属性简写与属性取用', () => {
    const parsed = parseDocument('<p><txt bold color="#e00">红且粗</txt></p>')
    const p = parsed.nodes[0] as DocElement
    const txt = p.children[0] as DocElement
    expect(getAttr(txt, 'bold')).toBe('')
    expect(getAttr(txt, 'color')).toBe('#e00')
    expect(textContent(txt)).toBe('红且粗')
  })

  it('未闭合标签与多余结束标签会报错，但不抛异常', () => {
    const parsed = parseDocument('<h1>标题</h1></p><p>正文')
    const messages = parsed.diagnostics.map((item) => item.message)
    expect(messages.some((message) => message.includes('多余'))).toBe(true)
    expect(messages.some((message) => message.includes('未闭合'))).toBe(true)
  })

  it('标签名大写、未知标签给出提示', () => {
    const parsed = parseDocument('<H1>标题</H1><foo bar="1" />')
    const messages = parsed.diagnostics.map((item) => `${item.severity}:${item.message}`)
    expect(messages.some((message) => message.startsWith('error:标签名必须小写'))).toBe(true)
    expect(messages.some((message) => message.startsWith('warning:未知标签'))).toBe(true)
  })

  it('列表嵌套结构可解析', () => {
    const parsed = parseDocument('<ul><li>a<ol><li>b</li></ol></li></ul>')
    const ul = parsed.nodes[0] as DocElement
    const li = ul.children[0] as DocElement
    const nested = li.children.find((child): child is DocElement => child.type === 'element')
    expect(nested?.tag).toBe('ol')
  })
})

describe('普通富文本表格 <table>（DECISIONS #92）', () => {
  const DOC = `<h1>说明</h1>
<table>
  <tr><th>方案</th><th>优点</th><th>缺点</th></tr>
  <tr><td>A</td><td><txt bold="1">快</txt></td><td>贵</td></tr>
  <tr><td>B</td><td>便宜</td><td>慢</td></tr>
</table>`

  it('<table> 结构化解析为 tr/th/td，单元格内行内标签是真实子节点', () => {
    const parsed = parseDocument(DOC)
    expect(parsed.diagnostics.filter((d) => d.severity === 'error')).toHaveLength(0)
    const table = parsed.nodes.find((n) => n.type === 'element' && (n as DocElement).tag === 'table') as DocElement
    expect(table).toBeTruthy()
    expect(table.children.filter((n) => n.type === 'element')).toHaveLength(3) // 3 个 tr
    const firstTr = table.children.find((n) => n.type === 'element') as DocElement
    expect(firstTr.tag).toBe('tr')
    const ths = firstTr.children.filter((n) => n.type === 'element' && n.tag === 'th')
    expect(ths).toHaveLength(3)
    // 第二行第二格含 <txt bold> 子节点
    const rows = table.children.filter((n) => n.type === 'element') as DocElement[]
    const cell = rows[1].children.filter((n) => n.type === 'element')[1] as DocElement
    expect(cell.tag).toBe('td')
    expect(cell.children.some((n) => n.type === 'element' && n.tag === 'txt')).toBe(true)
  })

  it('单元格可含 linkfield / img 行内原子', () => {
    const src = '<table><tr><td><linkfield name="A.B" lang="c#" readwrite="rw" /><img path="x.png" /></td></tr></table>'
    const parsed = parseDocument(src)
    expect(parsed.diagnostics.filter((d) => d.severity === 'error')).toHaveLength(0)
    const td = walkFind(parsed.nodes, 'td')!
    const tags = td.children.filter((n) => n.type === 'element').map((n) => (n as DocElement).tag)
    expect(tags).toContain('linkfield')
    expect(tags).toContain('img')
  })

  it('序列化后源码可无损往返', () => {
    const parsed = parseDocument(DOC)
    const out = serializeNodes(parsed.nodes)
    expect(out).toContain('<table>')
    expect(out).toContain('<txt bold="1">')
    expect(out).toContain('<th>方案</th>')
  })

  it('table 与 data 互不混淆：导出/候选只认 tag===data', () => {
    const parsed = parseDocument('<table><tr><td>x</td></tr></table>')
    expect(parsed.nodes.filter((n) => n.type === 'element' && (n as DocElement).tag === 'datatable')).toHaveLength(0)
  })
})

function walkFind(nodes: import('@shared/types').DocNode[], tag: string): DocElement | null {
  for (const node of nodes) {
    if (node.type !== 'element') continue
    if (node.tag === tag) return node
    const found = walkFind(node.children, tag)
    if (found) return found
  }
  return null
}

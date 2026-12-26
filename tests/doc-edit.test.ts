/**
 * 编辑模式引擎单测（需求 4.9 / 任务书 6.3）
 * 全部在纯字符串 / AST 上做，不依赖 DOM。
 */
import { describe, expect, it } from 'vitest'
import { parseDocument } from '@shared/doc/parser'
import { parseTable, tableHeaderIssues } from '@shared/doc/table'
import { parseDsl } from '@shared/doc/dsl'
import type { DocElement, DocNode } from '@shared/types'
import {
  applyInlineStyle,
  insertSkeleton,
  insertText,
  isInlineContent,
  locateElement,
  runsFromElement,
  listItemChildStart,
  runsToMarkup,
  setBlockAsCode,
  removeEmptyBlock,
  mergeWithPrevBlock,
  indentListItem,
  insertTableRow,
  insertTableColumn,
  removeTableRow,
  removeTableColumn,
  insertTableRowAt,
  insertTableColumnAt,
  moveTableRow,
  moveTableColumn,
  removeTableRowAt,
  removeTableColumnAt,
  removeTable,
  setBlockRuns,
  setBlockTag,
  setElementAttrs,
  setInlineCode,
  splitBlock,
  toggleList
} from '@shared/doc/edit'
import {
  snippetFor, datatableSnippetForDoc, mediaSnippetFor, MEDIA_PICK,
  SNIPPET_GROUPS, type SnippetKind
} from '@shared/doc/snippets'

function el(source: string, needle: string) {
  const parsed = parseDocument(source)
  const index = source.indexOf(needle)
  expect(index).toBeGreaterThanOrEqual(0)
  const found = locateElement(parsed.nodes, index)
  if (!found) throw new Error(`找不到节点：${needle}`)
  return { parsed, found, source }
}

describe('行内内容模型', () => {
  it('文本 / txt / 行内 code 摊平成 runs，并合并同样式相邻片段', () => {
    const source = '<p>普通<txt bold="1">加粗</txt><txt bold="1">再加粗</txt></p>'
    const { found } = el(source, '<p>')
    const runs = runsFromElement(found.element)
    expect(runs.map((run) => [run.kind, run.text, run.style.bold ?? false])).toEqual([
      ['text', '普通', false],
      ['text', '加粗再加粗', true]
    ])
  })

  it('内层 <txt> 覆盖外层同名属性（需求 5.3.1）', () => {
    const source = '<p><txt bold="1">粗<txt bold="0" color="red">红</txt></txt></p>'
    const { found } = el(source, '<p>')
    const runs = runsFromElement(found.element)
    expect(runs).toHaveLength(2)
    expect(runs[0].style).toMatchObject({ bold: true })
    expect(runs[1].style).toMatchObject({ bold: false, color: 'red' })
  })

  it('linkfield 作为行内原子参与可编辑块，编辑不丢标签（DECISIONS #86）', () => {
    const source = '<p>最大生命：<linkfield name="A.B" lang="c#" readwrite="rw" />点</p>'
    const { found } = el(source, '<p>')
    expect(isInlineContent(found.element)).toBe(true)
    const runs = runsFromElement(found.element)
    expect(runs.map((run) => run.kind)).toEqual(['text', 'linkfield', 'text'])
    expect(runs[1].linkMarkup).toBe('<linkfield name="A.B" lang="c#" readwrite="rw" />')
    // 往返序列化：文字可改，linkfield 标签原样保留
    const next = runsToMarkup([
      { kind: 'text', text: '生命：', style: {} },
      runs[1],
      { kind: 'text', text: '值', style: {} }
    ])
    const reparsed = parseDocument(`<p>${next}</p>`)
    const errors = reparsed.diagnostics.filter((item) => item.severity === 'error')
    expect(errors).toHaveLength(0)
    expect(next).toContain('<linkfield name="A.B" lang="c#" readwrite="rw" />')
    expect(next).toBe('生命：<linkfield name="A.B" lang="c#" readwrite="rw" />值')
  })

  it('runsToMarkup 按 <txt> 语义序列化，布尔属性写全 1', () => {
    const markup = runsToMarkup([
      { kind: 'text', text: '普通', style: {} },
      { kind: 'text', text: '粗', style: { bold: true } },
      { kind: 'text', text: '彩', style: { color: '#e5484d', size: '16' } }
    ])
    expect(markup).toBe('普通<txt bold="1">粗</txt><txt color="#e5484d" size="16">彩</txt>')
  })
})

describe('工具栏：行内样式（需求 4.9.1）', () => {
  it('选中文字加粗 → 源码出现 <txt bold="1">，且其它块一个字节不变', () => {
    const before = '<h1>标题</h1>\n<p>说明文字</p>\n<p>另一段</p>\n'
    const parsed = parseDocument(before)
    const paragraphStart = before.indexOf('<p>说明文字</p>')
    const outcome = applyInlineStyle(before, parsed, paragraphStart, 2, 4, { bold: true })
    expect(outcome.changed).toBe(true)
    expect(outcome.source).toBe('<h1>标题</h1>\n<p>说明<txt bold="1">文字</txt></p>\n<p>另一段</p>\n')
  })

  it('再次对同一段加粗 → 去掉样式（开关语义）', () => {
    const before = '<p>说明<txt bold="1">文字</txt></p>'
    const { parsed } = el(before, '<p>')
    const outcome = applyInlineStyle(before, parsed, 0, 2, 4, { bold: true })
    expect(outcome.source).toBe('<p>说明文字</p>')
  })

  it('颜色 / 字号写入同名属性，嵌套文本仍保留外层样式', () => {
    const before = '<p><txt bold="1">整段加粗</txt></p>'
    const { parsed } = el(before, '<p>')
    const outcome = applyInlineStyle(before, parsed, 0, 2, 4, { color: '#e5484d', size: '16' })
    expect(outcome.source).toBe(
      '<p><txt bold="1">整段</txt><txt bold="1" color="#e5484d" size="16">加粗</txt></p>'
    )
  })

  it('选区跨块时调用方只传第一块，引擎不会碰到第二块', () => {
    const before = '<p>第一段</p>\n<p>第二段</p>'
    const parsed = parseDocument(before)
    const outcome = applyInlineStyle(before, parsed, 0, 0, 3, { italic: true })
    expect(outcome.source).toBe('<p><txt italic="1">第一段</txt></p>\n<p>第二段</p>')
  })

  it('空选区不产生改动', () => {
    const before = '<p>文字</p>'
    const { parsed } = el(before, '<p>')
    const outcome = applyInlineStyle(before, parsed, 0, 1, 1, { bold: true })
    expect(outcome.changed).toBe(false)
    expect(outcome.source).toBe(before)
  })
})

describe('文本输入 / 粘贴', () => {
  it('在块内插入纯文本，继承相邻样式，只改目标块', () => {
    const before = '<p>AB</p>\n<p>不变</p>'
    const { parsed } = el(before, '<p>')
    const outcome = insertText(before, parsed, 0, 1, 'X')
    expect(outcome.source).toBe('<p>AXB</p>\n<p>不变</p>')
  })

  it('整块替换只动该块的内部区间', () => {
    const before = '<h2>标题</h2>\n<p>旧</p>\n<ul><li>项</li></ul>'
    const { parsed } = el(before, '<p>旧')
    const pStart = before.indexOf('<p>旧')
    const outcome = setBlockRuns(before, parsed, pStart, [
      { kind: 'text', text: '新文本', style: {} }
    ])
    expect(outcome.source).toBe('<h2>标题</h2>\n<p>新文本</p>\n<ul><li>项</li></ul>')
  })

  it('文本里的 & 与 < 会被转义，避免被当成标签', () => {
    const before = '<p>x</p>'
    const { parsed } = el(before, '<p>')
    const outcome = setBlockRuns(before, parsed, 0, [
      { kind: 'text', text: 'a & b < c', style: {} }
    ])
    expect(outcome.source).toBe('<p>a &amp; b &lt; c</p>')
    expect(parseDocument(outcome.source).diagnostics.filter((d) => d.severity === 'error')).toHaveLength(0)
  })
})

describe('回车分段（需求 4.9.3）', () => {
  it('段落按光标位置拆成两段', () => {
    const before = '<p>前半后半</p>'
    const { parsed } = el(before, '<p>')
    const outcome = splitBlock(before, parsed, 0, 2)
    expect(outcome.source).toBe('<p>前半</p>\n<p>后半</p>')
    expect(outcome.focusStart).toBe('<p>前半</p>\n'.length)
  })

  it('标题分段后仍是同级标题；列表项分段后仍是列表项', () => {
    const h = '<h2>甲乙</h2>'
    const hParsed = parseDocument(h)
    expect(splitBlock(h, hParsed, 0, 1).source).toBe('<h2>甲</h2>\n<h2>乙</h2>')

    const li = '<ul>\n<li>甲乙</li>\n</ul>'
    const liParsed = parseDocument(li)
    const liStart = li.indexOf('<li>')
    expect(splitBlock(li, liParsed, liStart, 1).source).toBe('<ul>\n<li>甲</li>\n<li>乙</li>\n</ul>')
  })

  it('分段时保留段内行内样式', () => {
    const before = '<p><txt bold="1">甲乙</txt></p>'
    const parsed = parseDocument(before)
    expect(splitBlock(before, parsed, 0, 1).source).toBe(
      '<p><txt bold="1">甲</txt></p>\n<p><txt bold="1">乙</txt></p>'
    )
  })

  it('块级操作作用在含 linkfield 原子的段落上，且不丢标签（DECISIONS #86）', () => {
    const before = '<p>链接：<linkfield name="A.B" lang="c#" />末尾</p>'
    const parsed = parseDocument(before)
    // 在胶囊右侧分段（偏移 4）：linkfield 留在第一段
    const split = splitBlock(before, parsed, 0, 4)
    expect(split.changed).toBe(true)
    expect(split.source).toBe(
      '<p>链接：<linkfield name="A.B" lang="c#" /></p>\n<p>末尾</p>'
    )
    expect(parseDocument(split.source).diagnostics.filter((i) => i.severity === 'error')).toHaveLength(0)
    // 换块级标签只换开闭标签，胶囊保留
    const tagged = setBlockTag(before, parsed, 0, 'h2')
    expect(tagged.changed).toBe(true)
    expect(tagged.source).toBe('<h2>链接：<linkfield name="A.B" lang="c#" />末尾</h2>')
  })

  it('回车分段落点按光标在胶囊左 / 右侧区分（DECISIONS #87）', () => {
    const before = '<p>ABC<linkfield name="A.B" lang="c#" />DEF</p>'
    const parsed = parseDocument(before)
    // ABC=0..3，原子=3..4，DEF=4..7
    // 光标在 C 右边（胶囊左，偏移 3）→ ABC / linkfieldDEF
    const leftSide = splitBlock(before, parsed, 0, 3)
    expect(leftSide.source).toBe(
      '<p>ABC</p>\n<p><linkfield name="A.B" lang="c#" />DEF</p>'
    )
    // 光标在胶囊右（偏移 4）→ ABClinkfield / DEF
    const rightSide = splitBlock(before, parsed, 0, 4)
    expect(rightSide.source).toBe(
      '<p>ABC<linkfield name="A.B" lang="c#" /></p>\n<p>DEF</p>'
    )
    // 两段都语法合法，无标签丢失
    for (const outcome of [leftSide, rightSide]) {
      const fields = parseDocument(outcome.source).nodes
      expect(JSON.stringify(fields)).toContain('linkfield')
      expect(parseDocument(outcome.source).diagnostics.filter((i) => i.severity === 'error')).toHaveLength(0)
    }
  })
})

describe('富文本表格增删行列（DECISIONS #92）', () => {
  const TABLE = '<table>\n  <tr><th>方案</th><th>优点</th></tr>\n  <tr><td>A</td><td>快</td></tr>\n  <tr><td>B</td><td>慢</td></tr>\n</table>'
  const start = 0

  it('新增行：复制列数、插在末行后', () => {
    const parsed = parseDocument(TABLE)
    const outcome = insertTableRow(TABLE, parsed, start)
    expect(outcome.changed).toBe(true)
    expect(outcome.source).toContain('<tr><td>内容</td><td>内容</td></tr>')
    expect(parseDocument(outcome.source).diagnostics.filter((d) => d.severity === 'error')).toHaveLength(0)
  })

  it('新增列：每个 tr 都追加一个单元格', () => {
    const parsed = parseDocument(TABLE)
    const outcome = insertTableColumn(TABLE, parsed, start)
    expect(outcome.changed).toBe(true)
    expect(outcome.source).toContain('<th>内容</th>')
    expect((outcome.source.match(/<td>内容<\/td>/g) ?? []).length).toBe(2)
  })

  it('删除行：只删目标行', () => {
    const parsed = parseDocument(TABLE)
    const outcome = removeTableRow(TABLE, parsed, start, 1)
    expect(outcome.changed).toBe(true)
    expect(outcome.source).not.toContain('<td>A</td>')
    expect(outcome.source).toContain('<td>B</td>')
  })

  it('删除列：每个 tr 都删对应单元格', () => {
    const parsed = parseDocument(TABLE)
    const outcome = removeTableColumn(TABLE, parsed, start, 0)
    expect(outcome.changed).toBe(true)
    expect(outcome.source).not.toContain('<th>方案</th>')
    expect(outcome.source).not.toContain('<td>A</td>')
    expect(outcome.source).toContain('<td>快</td>')
  })
})

describe('表格右键菜单操作（DECISIONS #94）', () => {
  const TABLE = '<table>\n  <tr><th>方案</th><th>优点</th></tr>\n  <tr><td>A</td><td>快</td></tr>\n  <tr><td>B</td><td>慢</td></tr>\n</table>'
  // 右键「快」单元格（第 2 行第 2 列）
  const cell = TABLE.indexOf('<td>快</td>')
  const cellB = TABLE.indexOf('<td>B</td>')

  it('上方 / 下方插入行：位置正确且可解析', () => {
    const parsed = parseDocument(TABLE)
    const above = insertTableRowAt(TABLE, parsed, cell, 'above')
    expect(above.changed).toBe(true)
    const rowsA = above.source.split('<tr>').length - 1
    expect(rowsA).toBe(4)
    // 新行插在「快」所在行之前：A 行前多一行
    expect(above.source.indexOf('<tr><td>内容')).toBeLessThan(TABLE.indexOf('<td>A</td>'))

    const below = insertTableRowAt(TABLE, parsed, cell, 'below')
    expect(below.changed).toBe(true)
    expect(below.source.split('<tr>').length - 1).toBe(4)
    expect(parseDocument(below.source).diagnostics.filter((d) => d.severity === 'error')).toHaveLength(0)
  })

  it('左侧 / 右侧插入列：每行都多一个单元格', () => {
    const parsed = parseDocument(TABLE)
    const left = insertTableColumnAt(TABLE, parsed, cell, 'left')
    expect(left.changed).toBe(true)
    // cell 在第 2 列（优点），左插在它前面 → 表头 方案/内容/优点
    expect(left.source).toContain('<th>方案</th><th>内容</th><th>优点</th>')
    expect(parseDocument(left.source).diagnostics.filter((d) => d.severity === 'error')).toHaveLength(0)

    const right = insertTableColumnAt(TABLE, parsed, cell, 'right')
    expect(right.changed).toBe(true)
    expect(right.source).toContain('<td>快</td><td>内容</td>')
  })

  it('上移 / 下移行：两行内容交换', () => {
    const parsed = parseDocument(TABLE)
    // cell 在第 2 行（A/快），上移与表头行交换 → A/快 行跑到最前
    const up = moveTableRow(TABLE, parsed, cell, 'up')
    expect(up.changed).toBe(true)
    expect(up.source.indexOf('<td>A</td>')).toBeLessThan(up.source.indexOf('<th>方案</th>'))
    expect(parseDocument(up.source).diagnostics.filter((d) => d.severity === 'error')).toHaveLength(0)

    // 下移：A/快 行与 B/慢 行交换 → B 跑到 A 之前
    const down = moveTableRow(TABLE, parsed, cell, 'down')
    expect(down.changed).toBe(true)
    expect(down.source.indexOf('<td>B</td>')).toBeLessThan(down.source.indexOf('<td>A</td>'))
  })

  it('左移 / 右移列：每行两列内容交换', () => {
    const parsed = parseDocument(TABLE)
    const left = moveTableColumn(TABLE, parsed, cell, 'left')
    expect(left.changed).toBe(true)
    expect(left.source).toContain('<th>优点</th><th>方案</th>')
    expect(left.source).toContain('<td>快</td><td>A</td>')

    const right = moveTableColumn(TABLE, parsed, TABLE.indexOf('<td>A</td>'), 'right')
    expect(right.changed).toBe(true)
    expect(right.source).toContain('<td>快</td><td>A</td>')
  })

  it('删除该行 / 该列 / 该表格', () => {
    const parsed = parseDocument(TABLE)
    const delRow = removeTableRowAt(TABLE, parsed, cell)
    expect(delRow.changed).toBe(true)
    // cell 在 A/快 行，整行删除 → A 与快都没了，保留 B 行
    expect(delRow.source).not.toContain('<td>快</td>')
    expect(delRow.source).not.toContain('<td>A</td>')
    expect(delRow.source).toContain('<td>B</td>')

    const delCol = removeTableColumnAt(TABLE, parsed, cell)
    expect(delCol.changed).toBe(true)
    // cell 在第 2 列（优点/快/慢），整列删除 → 这些都没了，保留第 1 列（方案/A/B）
    expect(delCol.source).not.toContain('<th>优点</th>')
    expect(delCol.source).not.toContain('<td>慢</td>')
    expect(delCol.source).toContain('<th>方案</th>')
    expect(delCol.source).toContain('<td>A</td>')

    const delTable = removeTable(TABLE, parsed, cell)
    expect(delTable.changed).toBe(true)
    expect(delTable.source).not.toContain('<table>')
    expect(delTable.source).not.toContain('<td>快</td>')
  })

  it('边界：首行上移 / 首列左移 / 末行下移不变', () => {
    const parsed = parseDocument(TABLE)
    expect(moveTableRow(TABLE, parsed, TABLE.indexOf('<th>方案</th>'), 'up').changed).toBe(false)
    expect(moveTableColumn(TABLE, parsed, TABLE.indexOf('<th>方案</th>'), 'left').changed).toBe(false)
    expect(moveTableRow(TABLE, parsed, cellB, 'down').changed).toBe(false)
  })
})

describe('块首 Backspace 合并到上一块（DECISIONS #89）', () => {
  it('光标在段落块首 → 并入上一段，光标落接缝处', () => {
    const before = '<p>ABC</p>\n<p>DEF</p>'
    const parsed = parseDocument(before)
    const second = before.indexOf('<p>DEF')
    const outcome = mergeWithPrevBlock(before, parsed, second)
    expect(outcome.changed).toBe(true)
    expect(outcome.source).toBe('<p>ABCDEF</p>')
    expect(outcome.focusStart).toBe(0)
    expect(outcome.focusOffset).toBe(3)
  })

  it('光标在 linkfield 独占块的块首 → 并入上一段，胶囊不丢', () => {
    const before = '<p>ABC</p>\n<p><linkfield name="A.B" lang="c#" /></p>\n<p>DEF</p>'
    const parsed = parseDocument(before)
    const lfBlock = before.indexOf('<p><linkfield')
    const outcome = mergeWithPrevBlock(before, parsed, lfBlock)
    expect(outcome.changed).toBe(true)
    expect(outcome.source).toBe('<p>ABC<linkfield name="A.B" lang="c#" /></p>\n<p>DEF</p>')
    expect(outcome.focusOffset).toBe(3)
    expect(parseDocument(outcome.source).diagnostics.filter((i) => i.severity === 'error')).toHaveLength(0)
  })

  it('上一块不是相邻可编辑块时不合并', () => {
    const before = '<h1>标题</h1>\n<ul>\n<li><linkfield name="A.B" lang="c#" /></li>\n</ul>'
    const parsed = parseDocument(before)
    const li = before.indexOf('<li>')
    const outcome = mergeWithPrevBlock(before, parsed, li)
    // li 的前一个可编辑块不存在（h1 与 li 之间有 ul），保守不合并
    expect(outcome.changed).toBe(false)
  })

  it('第一块块首不合并', () => {
    const before = '<p>ABC</p>\n<p>DEF</p>'
    expect(mergeWithPrevBlock(before, parseDocument(before), 0).changed).toBe(false)
  })
})

describe('块级操作（需求 4.9.1）', () => {
  it('段落 → 三级标题，只换开闭标签', () => {
    const before = '<p>正文</p>'
    const parsed = parseDocument(before)
    expect(setBlockTag(before, parsed, 0, 'h3').source).toBe('<h3>正文</h3>')
  })

  it('标题 → 段落', () => {
    const before = '<h1>标题</h1>\n<p>正文</p>'
    const parsed = parseDocument(before)
    expect(setBlockTag(before, parsed, 0, 'p').source).toBe('<p>标题</p>\n<p>正文</p>')
  })

  it('段落 → 无序列表（单项），再切回段落', () => {
    const before = '<p>第一项</p>'
    const parsed = parseDocument(before)
    const wrapped = toggleList(before, parsed, 0, 'ul')
    expect(wrapped.source).toBe('<ul>\n<li>第一项</li>\n</ul>')

    const parsed2 = parseDocument(wrapped.source)
    const liStart = wrapped.source.indexOf('<li>')
    const unwrapped = toggleList(wrapped.source, parsed2, liStart, 'ul')
    expect(unwrapped.source).toBe('<p>第一项</p>')
  })

  it('多列表项里退出中间那项：拆成「列表 / 段落 / 列表」', () => {
    const before = '<ul>\n<li>一</li>\n<li>二</li>\n<li>三</li>\n</ul>'
    const parsed = parseDocument(before)
    const middle = before.indexOf('<li>二')
    const outcome = toggleList(before, parsed, middle, 'ul')
    expect(outcome.source).toBe(
      '<ul>\n<li>一</li>\n</ul>\n<p>二</p>\n<ul>\n<li>三</li>\n</ul>'
    )
  })

  it('无序列表项切有序：只换父列表标签', () => {
    const before = '<ul>\n<li>一</li>\n<li>二</li>\n</ul>'
    const parsed = parseDocument(before)
    const liStart = before.indexOf('<li>')
    const outcome = toggleList(before, parsed, liStart, 'ol')
    expect(outcome.source).toBe('<ol>\n<li>一</li>\n<li>二</li>\n</ol>')
  })

  it('段落 → 代码块：内容转纯文本并放进 CDATA', () => {
    const before = '<p>const a = 1</p>'
    const parsed = parseDocument(before)
    const outcome = setBlockAsCode(before, parsed, 0, 'js')
    expect(outcome.source).toBe('<code lang="js"><![CDATA[const a = 1]]></code>')
    expect(parseDocument(outcome.source).diagnostics).toHaveLength(0)
  })
})

describe('插入菜单骨架（需求 4.9.2）', () => {
  const kinds = SNIPPET_GROUPS.flatMap((group) => group.items.map((item) => item.kind))

  it('datatable 骨架按已有 datadef 字段生成，数组 / 嵌套字段跳过（DECISIONS #97/#142）', () => {
    const src = `<datadef name="Item" lang="c#">
string id;
string name;
int price;
string rarity(control="select", options="common,rare,epic");
image icon(base="Assets/Resources", keepExt=false);
string[] tags;
ItemStats stats;
</datadef>`
    const snippet = datatableSnippetForDoc(parseDocument(src))
    expect(snippet).toContain('<datatable class="Item"')
    expect(snippet).toContain('<cell>id</cell>')
    expect(snippet).toContain('<cell>icon</cell>')
    expect(snippet).not.toContain('tags')
    expect(snippet).not.toContain('stats')
    // 生成的骨架本身语法合法、表头与 datadef 无缺失
    const parsed = parseDocument(snippet!)
    expect(parsed.diagnostics.filter((d) => d.severity === 'error')).toHaveLength(0)
    const dataEl = parsed.nodes[0] as DocElement
    const table = parseTable(dataEl.raw ?? '', 'items', 'Item')
    expect(tableHeaderIssues(table, parseDsl(src.split('\n').slice(1, -1).join('\n'), 'c#', 'Item').fields).missing).toHaveLength(0)
  })

  it('文档没有 datadef 时 datatable 骨架返回 null（插入时提示先建 datadef）', () => {
    expect(datatableSnippetForDoc(parseDocument('<h1>无结构定义</h1>'))).toBeNull()
  })

  it('媒体骨架用选中路径，按类型带控件与扩展名过滤（DECISIONS #103）', () => {
    expect(mediaSnippetFor('img', 'Images/hero.png')).toBe('<img path="Images/hero.png" align="center" />')
    expect(mediaSnippetFor('audio', 'audio/bgm.mp3')).toBe('<audio path="audio/bgm.mp3" controls="1" align="center" />')
    expect(mediaSnippetFor('video', 'video/a b.mp4')).toContain('path="video/a b.mp4"')
    // 引号 & 转义
    expect(mediaSnippetFor('img', 'a&b.png')).toBe('<img path="a&amp;b.png" align="center" />')
    expect(MEDIA_PICK.img.extensions).toContain('png')
    expect(MEDIA_PICK.video.title).toContain('选择视频')
  })

  it('每个骨架都语法合法、无解析错误', () => {
    for (const kind of kinds) {
      const parsed = parseDocument(snippetFor(kind))
      const errors = parsed.diagnostics.filter((item) => item.severity === 'error')
      expect(errors, `${kind} 的骨架不合法：${JSON.stringify(errors)}`).toHaveLength(0)
    }
  })

  it('关联标签骨架带 lang / readwrite；linkfield 不预填 name/path（DECISIONS #115）', () => {
    expect(snippetFor('linkfield')).not.toMatch(/\b(name|path)=/)
    expect(snippetFor('linkfield')).toContain('lang="c#"')
    expect(snippetFor('linkfile')).toContain('path="Scripts/Config.js"')
    expect(snippetFor('linkfile')).toContain('lang="js"')
    expect(snippetFor('flow')).toContain('<flow')
    expect(snippetFor('exportscript')).toContain('<exportscript>')
  })

  it('在光标处插入行内骨架：linkfield 与前后文字留在同一段', () => {
    const before = '<p>段落内容</p>'
    const parsed = parseDocument(before)
    const outcome = insertSkeleton(
      before,
      parsed,
      snippetFor('linkfield'),
      { nodeStart: 0, offset: 2 },
      true
    )
    expect(outcome.source).toBe(
      '<p>段落<linkfield lang="c#" readwrite="rw" />内容</p>'
    )
    const errors = parseDocument(outcome.source).diagnostics.filter((item) => item.severity === 'error')
    expect(errors).toHaveLength(0)
  })

  it('行内代码也混排，块级骨架仍然拆段', () => {
    const before = '<p>AAAABBBB</p>'
    const parsed = parseDocument(before)
    const code = insertSkeleton(
      before,
      parsed,
      snippetFor('inlinecode'),
      { nodeStart: 0, offset: 4 },
      true
    )
    expect(code.source).toBe('<p>AAAA<code inline="1">代码</code>BBBB</p>')

    const img = insertSkeleton(before, parsed, snippetFor('img'), { nodeStart: 0, offset: 4 })
    expect(img.source).toBe('<p>AAAA</p>\n<img path="images/icon.png" align="center" />\n<p>BBBB</p>')
  })

  it('没有光标时插入到文末', () => {
    const before = '<h1>标题</h1>'
    const parsed = parseDocument(before)
    const outcome = insertSkeleton(before, parsed, snippetFor('img'), null)
    expect(outcome.source).toBe('<h1>标题</h1>\n<img path="images/icon.png" align="center" />\n')
    expect(parseDocument(outcome.source).diagnostics).toHaveLength(0)
  })

  it('插入顺序覆盖排版 / 关联 / 数据 / 媒体 / 其他五类', () => {
    expect(SNIPPET_GROUPS.map((group) => group.label)).toEqual(['排版', '关联', '数据', '媒体', '其他'])
    const kinds = new Set<SnippetKind>(SNIPPET_GROUPS.flatMap((g) => g.items.map((i) => i.kind)))
    for (const required of [
      'h1',
      'ul',
      'ol',
      'p',
      'code',
      'linkfile',
      'linkclass',
      'linkstruct',
      'linkenum',
      'linkfield',
      'datadef',
      'datatable',
      'img',
      'audio',
      'video',
      'flow',
      'exportscript'
    ] as SnippetKind[]) {
      expect(kinds.has(required)).toBe(true)
    }
  })
})

describe('标签属性写回（需求 5.9.1 悬浮卡）', () => {
  const BEFORE =
    '<p>最大生命：<linkfield readwrite="rw" name="MyProject.GameConfig.MaxHp" lang="c#" /> 后文</p>\n' +
    '<p>另一段不动</p>'

  it('改 readwrite：只动该标签的开标签，其余字节不变', () => {
    const parsed = parseDocument(BEFORE)
    const start = BEFORE.indexOf('<linkfield')
    const outcome = setElementAttrs(BEFORE, parsed, start, { readwrite: 'r' })
    expect(outcome.changed).toBe(true)
    expect(outcome.source).toBe(
      '<p>最大生命：<linkfield readwrite="r" name="MyProject.GameConfig.MaxHp" lang="c#" /> 后文</p>\n' +
        '<p>另一段不动</p>'
    )
  })

  it('改 name / lang，并补一个原本没有的属性', () => {
    const parsed = parseDocument(BEFORE)
    const start = BEFORE.indexOf('<linkfield')
    const outcome = setElementAttrs(BEFORE, parsed, start, {
      name: 'MyProject.GameConfig.StartGold',
      lang: 'js',
      path: 'Scripts/Config.js'
    })
    expect(outcome.source).toContain(
      '<linkfield readwrite="rw" name="MyProject.GameConfig.StartGold" lang="js" path="Scripts/Config.js" />'
    )
  })

  it('value 传 null 删除属性', () => {
    const parsed = parseDocument(BEFORE)
    const start = BEFORE.indexOf('<linkfield')
    const outcome = setElementAttrs(BEFORE, parsed, start, { readwrite: null })
    expect(outcome.source).toContain('<linkfield name="MyProject.GameConfig.MaxHp" lang="c#" />')
  })

  it('值没变时不产生改动（不污染撤销栈）', () => {
    const parsed = parseDocument(BEFORE)
    const start = BEFORE.indexOf('<linkfield')
    const outcome = setElementAttrs(BEFORE, parsed, start, { readwrite: 'rw' })
    expect(outcome.changed).toBe(false)
    expect(outcome.source).toBe(BEFORE)
  })
})

describe('行内代码（需求 5.4.1）', () => {
  it('选中文本 → 包裹为 <code inline="1">，其它块不动', () => {
    const before = '<h1>标题</h1>\n<p>改 Scripts/Config.js 即可</p>\n<p>尾巴</p>'
    const parsed = parseDocument(before)
    const pStart = before.indexOf('<p>改')
    const from = before.indexOf('Scripts')
    const to = from + 'Scripts/Config.js'.length
    const outcome = setInlineCode(before, parsed, pStart, from - (pStart + 3), to - (pStart + 3))
    expect(outcome.source).toBe(
      '<h1>标题</h1>\n<p>改 <code inline="1">Scripts/Config.js</code> 即可</p>\n<p>尾巴</p>'
    )
    expect(parseDocument(outcome.source).diagnostics.filter((d) => d.severity === 'error')).toHaveLength(0)
  })

  it('再点一次行内代码 → 还原成普通文本', () => {
    const before = '<p>改 <code inline="1">MaxHp</code> 即可</p>'
    const parsed = parseDocument(before)
    const outcome = setInlineCode(before, parsed, 0, 2, 7)
    expect(outcome.source).toBe('<p>改 MaxHp 即可</p>')
  })

  it('内容按原文处理：内部 < > 不被当成标签', () => {
    const before = '<p>判断 a < b 时</p>'
    const parsed = parseDocument(before)
    const outcome = setInlineCode(before, parsed, 0, 3, 8)
    // 行内代码是 raw-text：内容按原文保留，< > 不转义也不会被解析成标签
    expect(outcome.source).toContain('<code inline="1">a < b</code>')
    expect(parseDocument(outcome.source).diagnostics.filter((d) => d.severity === 'error')).toHaveLength(0)
  })

  it('插入菜单里的行内代码骨架语法合法且是行内形态', () => {
    const snippet = snippetFor('inlinecode')
    expect(snippet).toBe('<code inline="1">代码</code>')
    expect(parseDocument(snippet).diagnostics).toHaveLength(0)
  })

  it('编辑后已有行内代码仍保持 inline="1" 形态（不会被降级成块级）', () => {
    const before = '<p><code inline="1">MaxHp</code> 与文字</p>'
    const parsed = parseDocument(before)
    const outcome = insertText(before, parsed, 0, 5, '!')
    expect(outcome.source).toBe('<p><code inline="1">MaxHp</code>! 与文字</p>')
  })
})


describe('空行按 Backspace 删除该块', () => {
  it('删掉中间空行：只移除该块与分隔换行，其余字节不动，光标回上一块末尾', () => {
    const before = '<p>第一段</p>\n<p></p>\n<p>第三段</p>'
    const parsed = parseDocument(before)
    const outcome = removeEmptyBlock(before, parsed, before.indexOf('<p></p>'))
    expect(outcome.changed).toBe(true)
    expect(outcome.source).toBe('<p>第一段</p>\n<p>第三段</p>')
    expect(outcome.focusStart).toBe(0)
    expect(outcome.focusOffset).toBe(3)
  })

  it('空块在文末时吃掉块前的换行，不留空行', () => {
    const before = '<p>第一段</p>\n<p></p>'
    const parsed = parseDocument(before)
    const outcome = removeEmptyBlock(before, parsed, before.indexOf('<p></p>'))
    expect(outcome.source).toBe('<p>第一段</p>')
    expect(outcome.focusOffset).toBe(3)
  })

  it('空块在开头时吃掉块后的换行，光标落在文首', () => {
    const before = '<p></p>\n<p>后段</p>'
    const parsed = parseDocument(before)
    const outcome = removeEmptyBlock(before, parsed, 0)
    expect(outcome.source).toBe('<p>后段</p>')
    expect(outcome.focusStart).toBe(0)
    expect(outcome.focusOffset).toBe(0)
  })

  it('标题 / 列表项空块也能删', () => {
    const before = '<ul>\n  <li>甲</li>\n  <li></li>\n</ul>'
    const parsed = parseDocument(before)
    const outcome = removeEmptyBlock(before, parsed, before.indexOf('<li></li>'))
    expect(outcome.source).toBe('<ul>\n  <li>甲</li>\n</ul>')
    expect(outcome.focusOffset).toBe(1)
  })

  it('非空块与含子标签的块不会被误删', () => {
    const one = '<p>有字</p>\n<p></p>'
    expect(removeEmptyBlock(one, parseDocument(one), 0).changed).toBe(false)
    const two = '<p><txt bold="1"></txt></p>\n<p>后</p>'
    expect(removeEmptyBlock(two, parseDocument(two), 0).changed).toBe(false)
  })
})

describe('列表项 Tab 缩进（DECISIONS #118）', () => {
  function lastTopLiestart(src: string): number {
    const parsed = parseDocument(src)
    const list = parsed.nodes.find((n) => n.type === 'element' && (n.tag === 'ul' || n.tag === 'ol')) as DocElement
    const lis = list.children.filter((n) => n.type === 'element' && n.tag === 'li')
    return lis[lis.length - 1].start
  }

  it('空列表项缩进成父项的子列表', () => {
    const src = '<ul>\n  <li>父</li>\n  <li></li>\n</ul>'
    const parsed = parseDocument(src)
    const start = lastTopLiestart(src)
    const out = indentListItem(src, parsed, start)
    expect(out.changed).toBe(true)
    expect(out.source).toBe('<ul>\n  <li>父<ul><li></li></ul></li>\n</ul>')
    expect(parseDocument(out.source).diagnostics).toHaveLength(0)
  })

  it('非空列表项也能缩进，子列表沿用父列表标签（ol）', () => {
    const src = '<ol>\n  <li>父</li>\n  <li>子</li>\n</ol>'
    const parsed = parseDocument(src)
    const out = indentListItem(src, parsed, lastTopLiestart(src))
    expect(out.changed).toBe(true)
    expect(out.source).toBe('<ol>\n  <li>父<ol><li>子</li></ol></li>\n</ol>')
    expect(parseDocument(out.source).diagnostics).toHaveLength(0)
  })

  it('前一个 li 已有子列表时，追加到子列表末尾而非新建', () => {
    const src = '<ul>\n  <li>父<ul><li>子1</li></ul></li>\n  <li>子2</li>\n</ul>'
    const parsed = parseDocument(src)
    const out = indentListItem(src, parsed, lastTopLiestart(src))
    expect(out.changed).toBe(true)
    expect(out.source).toBe('<ul>\n  <li>父<ul><li>子1</li><li>子2</li></ul></li>\n</ul>')
    expect(parseDocument(out.source).diagnostics).toHaveLength(0)
  })

  it('首项 / 非列表项 / 不在列表里的 li 不缩进', () => {
    const first = '<ul>\n  <li>首</li>\n  <li>次</li>\n</ul>'
    const parsed = parseDocument(first)
    const firstLi = (parsed.nodes[0] as DocElement).children[1] as DocElement
    expect(indentListItem(first, parsed, firstLi.start).changed).toBe(false)

    const para = '<p>文字</p>'
    expect(indentListItem(para, parseDocument(para), 0).changed).toBe(false)
  })
})

describe('嵌套列表项只编辑文字（Typora 式，DECISIONS #119）', () => {
  const NESTED = '<ul>\n  <li>父文字<ul>\n    <li>子文字</li>\n  </ul></li>\n</ul>'

  function parentLiStart(): number {
    const parsed = parseDocument(NESTED)
    const list = parsed.nodes[0] as DocElement
    return (list.children.find((n) => n.type === 'element' && n.tag === 'li') as DocElement).start
  }

  it('textOnly runs 只含父项自己的文字，不含子列表文字', () => {
    const parsed = parseDocument(NESTED)
    const li = (parsed.nodes[0] as DocElement).children.find((n) => n.type === 'element' && n.tag === 'li') as DocElement
    const runs = runsFromElement(li, {}, true)
    const text = runs.map((r) => r.text).join('')
    expect(text).toBe('父文字')
    expect(text).not.toContain('子文字')
  })

  it('listItemChildStart 指向子列表起点', () => {
    const parsed = parseDocument(NESTED)
    const li = (parsed.nodes[0] as DocElement).children.find((n) => n.type === 'element' && n.tag === 'li') as DocElement
    const start = listItemChildStart(li)
    expect(start).not.toBeNull()
    expect(NESTED.slice(start!, start! + 3)).toBe('<ul')
  })

  it('改父项文字不破坏子列表源码', () => {
    const parsed = parseDocument(NESTED)
    const out = setBlockRuns(NESTED, parsed, parentLiStart(), [
      { kind: 'text', text: '改过的父文字', style: {} }
    ])
    expect(out.changed).toBe(true)
    expect(out.source).toContain('<li>改过的父文字<ul>')
    expect(out.source).toContain('<li>子文字</li>')
    expect(parseDocument(out.source).diagnostics).toHaveLength(0)
  })

  it('每级列表项都能单独被 setBlockRuns 改（多级嵌套）', () => {
    const src = '<ul>\n  <li>A<ul>\n    <li>B<ul>\n      <li>C</li>\n    </ul></li>\n  </ul></li>\n</ul>'
    const parsed = parseDocument(src)
    const collect = (nodes: DocNode[]): DocElement[] => {
      const out: DocElement[] = []
      for (const n of nodes) {
        if (n.type !== 'element') continue
        if (n.tag === 'li') out.push(n)
        out.push(...collect(n.children))
      }
      return out
    }
    const lis = collect(parsed.nodes)
    expect(lis).toHaveLength(3)
    let doc = src
    for (const [idx, label] of ['A2', 'B2', 'C2'].entries()) {
      const p = parseDocument(doc)
      const again = collect(p.nodes)
      const out = setBlockRuns(doc, p, again[idx].start, [{ kind: 'text', text: label, style: {} }])
      doc = out.source
    }
    expect(doc).toContain('<li>A2<ul>')
    expect(doc).toContain('<li>B2<ul>')
    expect(doc).toContain('<li>C2</li>')
    expect(parseDocument(doc).diagnostics).toHaveLength(0)
  })
})

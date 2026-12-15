import { describe, expect, it } from 'vitest'
import { extractOutline, flattenOutline } from '@shared/doc/outline'

const DOC = `<h1>玩家系统</h1>
<p>说明</p>
<h2>属性</h2>
<p>正文</p>
<h3>生命值</h3>
<h4>基础值</h4>
<h2>技能</h2>
<txt bold="1">不是标题</txt>
<h1>玩家系统</h1>
`

describe('大纲提取（需求 4.8.3）', () => {
  it('按 h1~h6 建层级树', () => {
    const outline = extractOutline(DOC)
    // 首尾两个同名 h1 都保留（重复标题不去重）
    expect(outline.map((item) => item.text)).toEqual(['玩家系统', '玩家系统'])
    const first = outline[0]
    expect(first.level).toBe(1)
    expect(first.children.map((item) => item.text)).toEqual(['属性', '技能'])
    expect(first.children[0].children.map((item) => item.text)).toEqual(['生命值'])
    expect(first.children[0].children[0].children.map((item) => item.text)).toEqual(['基础值'])
  })

  it('重复标题按出现顺序全部保留（不去重）', () => {
    const outline = extractOutline('<h1>A</h1><h1>A</h1>')
    expect(outline).toHaveLength(2)
    expect(outline.map((item) => item.text)).toEqual(['A', 'A'])
  })

  it('标题文本取纯文本，行内标签被剥掉', () => {
    const outline = extractOutline('<h2>前 <txt bold="1">重点</txt> 后</h2>')
    expect(outline[0].text).toBe('前 重点 后')
  })

  it('记录了源码偏移与行号（用于跳转）', () => {
    const outline = extractOutline(DOC)
    const skill = outline[0].children[1]
    expect(DOC.slice(skill.start, skill.start + 4)).toBe('<h2>')
    expect(skill.line).toBe(7)
  })

  it('没有标题时返回空数组', () => {
    expect(extractOutline('<p>只有正文</p>')).toEqual([])
    expect(extractOutline('')).toEqual([])
  })

  it('跳级标题（h1 → h3）按层级挂在最近的上级下', () => {
    const outline = extractOutline('<h1>A</h1><h3>B</h3><h2>C</h2>')
    expect(outline).toHaveLength(1)
    expect(outline[0].children.map((item) => item.text)).toEqual(['B', 'C'])
  })
})

describe('大纲折叠压平', () => {
  it('默认全部展开', () => {
    const outline = extractOutline('<h1>A</h1><h2>B</h2><h3>C</h3>')
    const flat = flattenOutline(outline, new Set())
    expect(flat.map((entry) => `${entry.depth}:${entry.item.text}`)).toEqual([
      '0:A',
      '1:B',
      '2:C'
    ])
    expect(flat[0].hasChildren).toBe(true)
  })

  it('折叠某个标题后不再展开其子项', () => {
    const outline = extractOutline('<h1>A</h1><h2>B</h2><h3>C</h3>')
    const flat = flattenOutline(outline, new Set([outline[0].start]))
    expect(flat.map((entry) => entry.item.text)).toEqual(['A'])
    expect(flat[0].collapsed).toBe(true)
  })
})

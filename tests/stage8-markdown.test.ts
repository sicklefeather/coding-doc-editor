/** 阶段 8：Markdown → 统一标签（需求 5.0.4） */
import { describe, expect, it } from 'vitest'
import { looksLikeMarkdown, markdownToTags } from '@shared/doc/markdown'
import { parseDocument } from '@shared/doc/parser'

describe('Markdown 输入转换（需求 5.0.4）', () => {
  it('标题 / 加粗 / 斜体 / 行内代码 / 链接 / 图片', () => {
    const md = '# 一级\n## 二级\n正文 **粗体** *斜体* _斜体_ `代码` [站点](https://example.com)\n![主角](Images/hero.png)'
    const tags = markdownToTags(md)
    expect(tags).toContain('<h1>一级</h1>')
    expect(tags).toContain('<h2>二级</h2>')
    expect(tags).toContain('<txt bold="1">粗体</txt>')
    expect(tags).toContain('<txt italic="1">斜体</txt>')
    expect(tags).toContain('<code inline="1">代码</code>')
    expect(tags).toContain('<a href="https://example.com">站点</a>')
    expect(tags).toContain('<img path="Images/hero.png" caption="主角" />')
  })

  it('列表（无序 / 有序）与引用', () => {
    const tags = markdownToTags('- 甲\n- 乙\n\n1. 一\n2. 二\n\n> 备注')
    expect(tags).toContain('<ul>\n  <li>甲</li>\n  <li>乙</li>\n</ul>')
    expect(tags).toContain('<ol>\n  <li>一</li>\n  <li>二</li>\n</ol>')
    expect(tags).toContain('<quote>备注</quote>')
  })

  it('代码块用 CDATA 保留原文', () => {
    const tags = markdownToTags('```js\nconst x = 1 < 2\n```')
    expect(tags).toContain('<code lang="js"><![CDATA[')
    expect(tags).toContain('const x = 1 < 2')
    expect(tags).toContain(']]>')
  })

  it('普通文本不误判为 Markdown；转换结果可被解析器识别', () => {
    expect(looksLikeMarkdown('今天天气不错')).toBe(false)
    expect(looksLikeMarkdown('# 标题\n正文')).toBe(true)
    expect(looksLikeMarkdown('**重点**')).toBe(true)
    const tags = markdownToTags('# 标题\n**粗体**')
    const parsed = parseDocument(tags)
    expect(parsed.diagnostics.filter((item) => item.severity === 'error')).toHaveLength(0)
    expect(parsed.nodes.some((node) => node.type === 'element' && node.tag === 'h1')).toBe(true)
  })

  it('文本与属性做 XML 转义，不把用户输入当标签', () => {
    const tags = markdownToTags('**a & b** [x](f?a=1&b=2)')
    expect(tags).toContain('a &amp; b')
    expect(tags).toContain('href="f?a=1&amp;b=2"')
  })
})

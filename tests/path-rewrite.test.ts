/**
 * 文档内路径重写（DECISIONS #123）
 */
import { describe, expect, it } from 'vitest'
import { parseDocument } from '@shared/doc/parser'
import { buildPathMappings, rewriteDocPaths, rewritePathValue } from '@shared/workspace/pathRewrite'

describe('rewritePathValue', () => {
  it('精确匹配文件重命名', () => {
    const map = [{ from: 'Images/hero.png', to: 'Images/main.png' }]
    expect(rewritePathValue('Images/hero.png', map)).toBe('Images/main.png')
    expect(rewritePathValue('Images/other.png', map)).toBe('Images/other.png')
  })

  it('目录移动时递归改写所有子路径', () => {
    const map = [{ from: 'Images', to: 'Assets/Pics' }]
    expect(rewritePathValue('Images/hero.png', map)).toBe('Assets/Pics/hero.png')
    expect(rewritePathValue('Images/sub/a.png', map)).toBe('Assets/Pics/sub/a.png')
    expect(rewritePathValue('Images2/hero.png', map)).toBe('Images2/hero.png')
  })

  it('长前缀优先，避免 Images 与 Images2 冲突', () => {
    const map = [
      { from: 'Images', to: 'Assets' },
      { from: 'Images2', to: 'Assets/Two' }
    ]
    expect(rewritePathValue('Images2/a.png', map)).toBe('Assets/Two/a.png')
    expect(rewritePathValue('Images/a.png', map)).toBe('Assets/a.png')
  })

  it('大小写不敏感，保留 ./ 前缀、反斜杠与尾斜杠', () => {
    const map = [{ from: 'images', to: 'Pictures' }]
    expect(rewritePathValue('./images/hero.png', map)).toBe('./Pictures/hero.png')
    expect(rewritePathValue('images\\sub\\a.png', map)).toBe('Pictures/sub/a.png')
    expect(rewritePathValue('images/', map)).toBe('Pictures/')
  })
})

describe('buildPathMappings', () => {
  it('按项目根换算相对路径，跳过不在根下的情况', () => {
    const roots = ['D:/proj/game', 'D:/other']
    expect(buildPathMappings('D:/proj/game/Images/a.png', 'D:/proj/game/Assets/a.png', roots)).toEqual([
      { from: 'Images/a.png', to: 'Assets/a.png' }
    ])
    expect(buildPathMappings('D:/proj/game/Images/a.png', 'D:/outside/a.png', roots)).toEqual([])
    expect(buildPathMappings('D:/tmp/a.png', 'D:/proj/game/a.png', roots)).toEqual([])
  })

  it('同一项目根下多个根重叠时去重', () => {
    expect(buildPathMappings('D:/proj/Images', 'D:/proj/Assets', ['D:/proj', 'D:/proj'])).toEqual([
      { from: 'Images', to: 'Assets' }
    ])
  })
})

describe('rewriteDocPaths', () => {
  const DOC = [
    '<p>正文提到 Images/hero.png 不该被改</p>',
    '<img path="Images/hero.png" width="320" />',
    '<audio path="Images/bgm.mp3" controls="1" />',
    '<video path=\'Images/intro.mp4\' />',
    '<linkfile path="Scripts/Config.js" lang="js" />',
    '<linkfield path="Scripts/Config.js" name="Config.MaxHp" lang="js" />',
    '<datatable path="Exports/table.json" name="T" class="D" />',
    '<flow path="Data/flow.json" name="F" />',
    '<exportscript path="Exports/out.js" />',
    '<code path="Images/hero.png"><![CDATA[var p = "Images/hero.png";]]></code>'
  ].join('\n')

  it('只改标签 path 属性，正文与 raw-text 内部不动', () => {
    const map = [{ from: 'Images', to: 'Assets/Pics' }]
    const out = rewriteDocPaths(DOC, map)
    expect(out.changed).toBe(true)
    expect(out.content).toContain('<p>正文提到 Images/hero.png 不该被改</p>')
    expect(out.content).toContain('<img path="Assets/Pics/hero.png" width="320" />')
    expect(out.content).toContain('<audio path="Assets/Pics/bgm.mp3" controls="1" />')
    expect(out.content).toContain("<video path='Assets/Pics/intro.mp4' />")
    expect(out.content).toContain('var p = "Images/hero.png";')
    expect(parseStillValid(out.content)).toBe(true)
  })

  it('脚本文件与导出目标也能同步改写', () => {
    const out = rewriteDocPaths(DOC, [
      { from: 'Scripts/Config.js', to: 'Source/Config.js' },
      { from: 'Exports', to: 'Out' },
      { from: 'Data/flow.json', to: 'Graphs/flow.json' }
    ])
    expect(out.content).toContain('<linkfile path="Source/Config.js" lang="js" />')
    expect(out.content).toContain('<linkfield path="Source/Config.js" name="Config.MaxHp" lang="js" />')
    expect(out.content).toContain('<datatable path="Out/table.json"')
    expect(out.content).toContain('<flow path="Graphs/flow.json"')
    expect(out.content).toContain('<exportscript path="Out/out.js" />')
    expect(parseStillValid(out.content)).toBe(true)
  })

  it('没有匹配项时不改变内容', () => {
    const out = rewriteDocPaths(DOC, [{ from: 'NotHere', to: 'Elsewhere' }])
    expect(out.changed).toBe(false)
    expect(out.content).toBe(DOC)
  })
})

function parseStillValid(content: string): boolean {
  return parseDocument(content).diagnostics.length === 0
}

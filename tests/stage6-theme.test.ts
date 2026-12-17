import { describe, expect, it } from 'vitest'
import {
  DARK_THEME,
  DEFAULT_THEME,
  FALLBACK_COLOR,
  LIGHT_THEME,
  normalizeTheme,
  resolveThemeColor,
  THEME_VARIABLES
} from '@shared/theme'
import { styleToCss } from '@shared/doc/edit'
import { parseDocument } from '@shared/doc/parser'
import { collectLinkRequests } from '@shared/doc/links'

describe('主题变量解析与优先级（需求 5.3.2）', () => {
  it('内置语义变量覆盖危险 / 警告 / 成功 / 提示 / 强调', () => {
    for (const name of THEME_VARIABLES) {
      expect(LIGHT_THEME[name]).toBeTruthy()
      expect(DARK_THEME[name]).toBeTruthy()
    }
  })

  it('$变量优先，命名色与色值行为不变', () => {
    expect(resolveThemeColor('$danger', DEFAULT_THEME)?.color).toBe(LIGHT_THEME.danger)
    expect(resolveThemeColor('red', DEFAULT_THEME)?.color).toBe('red')
    expect(resolveThemeColor('#e5484d', DEFAULT_THEME)?.color).toBe('#e5484d')
  })

  it('未定义 $变量回退中性色并给出提示，不抛错', () => {
    const result = resolveThemeColor('$nope', DEFAULT_THEME)
    expect(result?.color).toBe(FALLBACK_COLOR)
    expect(result?.warning).toContain('$nope')
    expect(() => resolveThemeColor('$nope', DEFAULT_THEME)).not.toThrow()
  })

  it('浅色 / 深色是两套不同调色板；旧自定义配置回退浅色（DECISIONS #121）', () => {
    expect(DARK_THEME.danger).not.toBe(LIGHT_THEME.danger)
    // 自定义主题已移除：旧配置 mode=custom 归一为浅色
    expect(normalizeTheme({ mode: 'custom' }).mode).toBe('light')
    expect(normalizeTheme({ mode: 'nonsense' }).mode).toBe('light')
    expect(normalizeTheme({ mode: 'dark' }).mode).toBe('dark')
    expect(resolveThemeColor('$danger', normalizeTheme({ mode: 'custom' }))?.color).toBe(LIGHT_THEME.danger)
    expect(resolveThemeColor('$danger', normalizeTheme({ mode: 'dark' }))?.color).toBe(DARK_THEME.danger)
  })

  it('styleToCss 共用映射：color / bg 都可解析变量并标出警告', () => {
    const light = styleToCss({ color: '$danger', bg: '$warn' }, DEFAULT_THEME)
    const dark = styleToCss({ color: '$danger', bg: '$warn' }, normalizeTheme({ mode: 'dark' }))
    expect(light.css).toContain(`color:${LIGHT_THEME.danger}`)
    expect(light.css).toContain(`background:${LIGHT_THEME.warn}`)
    expect(dark.css).toContain(`color:${DARK_THEME.danger}`)
    expect(dark.css).not.toBe(light.css)
    const bad = styleToCss({ color: '$ghost' }, DEFAULT_THEME)
    expect(bad.css).toContain(FALLBACK_COLOR)
    expect(bad.warnings[0]).toContain('$ghost')
  })

  it('主题变量不写进文档正文：源码与关联请求不含主题定义', () => {
    const source = '<p><txt color="$danger" bg="red">警告</txt></p>'
    const parsed = parseDocument(source)
    expect(parsed.nodes[0].type === 'element' && parsed.nodes[0].raw).toBeUndefined()
    expect(collectLinkRequests(parsed)).toHaveLength(0)
  })
})

/**
 * 输入类型推导（需求 5.9.1）：
 * - JS：任意字面量，按输入推导 number / string / bool / ref，并做语法校验；
 * - C#：按字段声明类型校验（int 只整数、string 补引号等）。
 */
import { describe, expect, it } from 'vitest'
import {
  classifyInputLiteral,
  validateForCsType
} from '@shared/code/literal'
import { rewriteLiteral } from '@shared/sync/rewrite'

describe('JS：按输入推导类型', () => {
  it('整数 / 小数 / 负数都是 number', () => {
    for (const input of ['23', '23.3', '-5', '+1.5', '1e3', '0x10']) {
      const result = classifyInputLiteral(input)
      expect(result.ok, input).toBe(true)
      expect(result.kind, input).toBe('number')
    }
  })

  it('带引号的是 string，并保留引号与去引号后的值', () => {
    const double = classifyInputLiteral('"sdfs"')
    expect(double).toMatchObject({ ok: true, kind: 'string', value: 'sdfs', quote: '"' })
    const single = classifyInputLiteral("'SDF'")
    expect(single).toMatchObject({ ok: true, kind: 'string', value: 'SDF', quote: "'" })
  })

  it('true / false 是 bool；标识符链是 ref', () => {
    expect(classifyInputLiteral('true')).toMatchObject({ ok: true, kind: 'bool', value: 'true' })
    expect(classifyInputLiteral('DamageType.Fire')).toMatchObject({
      ok: true,
      kind: 'ref',
      value: 'DamageType.Fire'
    })
    expect(classifyInputLiteral('MaxHp')).toMatchObject({ ok: true, kind: 'ref' })
  })

  it('引号不配对 / 后面有残留 → 语法错误', () => {
    expect(classifyInputLiteral('"ds').ok).toBe(false)
    expect(classifyInputLiteral('"ds').message).toContain('结束引号')
    expect(classifyInputLiteral('"ds" 加').ok).toBe(false)
    expect(classifyInputLiteral('"ds" 加').message).toContain('后面还有内容')
  })

  it('单个标识符按 ref；带空格 / 模板字符串不合法', () => {
    expect(classifyInputLiteral('sdfsd').ok).toBe(true) // 标识符 → ref
    expect(classifyInputLiteral('sdf sd').ok).toBe(false)
    expect(classifyInputLiteral('23 33').ok).toBe(false)
    expect(classifyInputLiteral('`abc`').ok).toBe(false)
    expect(classifyInputLiteral('   ').ok).toBe(false)
  })

  it('JS 换类型：字符串字面量可以写成数字', () => {
    const source = 'export const Config = {\n  Icon: "sword"\n}\n'
    const literal = {
      kind: 'string' as const,
      start: source.indexOf('"sword"'),
      end: source.indexOf('"sword"') + '"sword"'.length,
      raw: '"sword"',
      quote: '"'
    }
    const outcome = rewriteLiteral(source, literal, 'number', '42', undefined, {
      allowKindChange: true
    })
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    expect(outcome.content).toContain('Icon: 42')
    expect(outcome.literalText).toBe('42')
  })

  it('JS 换类型：数字字面量可以写成字符串（补引号）', () => {
    const source = 'export const Config = { MaxHp: 100 }'
    const literal = {
      kind: 'number' as const,
      start: source.indexOf('100'),
      end: source.indexOf('100') + 3,
      raw: '100'
    }
    const outcome = rewriteLiteral(source, literal, 'string', 'sdfs', '"', {
      allowKindChange: true
    })
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    expect(outcome.content).toBe('export const Config = { MaxHp: "sdfs" }')
  })
})

describe('C#：按声明类型校验', () => {
  it('int / long 只能整数', () => {
    expect(validateForCsType('int', '42')).toMatchObject({ ok: true, kind: 'number', value: '42' })
    expect(validateForCsType('int', '4.5').ok).toBe(false)
    expect(validateForCsType('long', 'abc').ok).toBe(false)
    expect(validateForCsType('int', '4.5').message).toContain('整数')
  })

  it('double / decimal 允许小数', () => {
    expect(validateForCsType('double', '4.5')).toMatchObject({ ok: true, kind: 'number' })
    expect(validateForCsType('decimal', '4.5').ok).toBe(true)
    expect(validateForCsType('float', 'abc').ok).toBe(false)
  })

  it('bool 只接受 true / false（大小写不敏感）', () => {
    expect(validateForCsType('bool', 'TRUE')).toMatchObject({ ok: true, kind: 'bool', value: 'true' })
    expect(validateForCsType('bool', '1').ok).toBe(false)
  })

  it('string 接受任意文本，可带引号；写回会补双引号', () => {
    expect(validateForCsType('string', 'sdfs')).toMatchObject({
      ok: true,
      kind: 'string',
      value: 'sdfs',
      quote: '"'
    })
    expect(validateForCsType('string', "'SDF'")).toMatchObject({
      ok: true,
      kind: 'string',
      value: 'SDF',
      quote: '"'
    })
    expect(validateForCsType('string', '"ds').ok).toBe(false)
  })

  it('char 只能一个字符，写回用单引号', () => {
    expect(validateForCsType('char', 'a')).toMatchObject({
      ok: true,
      kind: 'string',
      value: 'a',
      quote: "'"
    })
    expect(validateForCsType('char', "'b'").ok).toBe(true)
    expect(validateForCsType('char', 'ab').ok).toBe(false)
  })

  it('枚举 / 自定义类型按符号引用', () => {
    expect(validateForCsType('DamageType', 'DamageType.Fire')).toMatchObject({
      ok: true,
      kind: 'ref'
    })
    expect(validateForCsType('MyProject.DamageType', 'DamageType.Ice').ok).toBe(true)
    expect(validateForCsType('DamageType', '1').ok).toBe(false)
  })

  it('可空类型按基础类型；集合 / 数组不支持', () => {
    expect(validateForCsType('int?', '5')).toMatchObject({ ok: true, kind: 'number' })
    expect(validateForCsType('List<int>', '1').ok).toBe(false)
    expect(validateForCsType('int[]', '1').ok).toBe(false)
  })

  it('写回时按声明类型补引号：string 字段输入 42 变成 "42"', () => {
    const source = 'class A { const string Icon = "sword"; }'
    const literal = {
      kind: 'string' as const,
      start: source.indexOf('"sword"'),
      end: source.indexOf('"sword"') + '"sword"'.length,
      raw: '"sword"',
      quote: '"'
    }
    const outcome = rewriteLiteral(source, literal, 'string', '42', '"', { declaredType: 'string' })
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    expect(outcome.content).toBe('class A { const string Icon = "42"; }')
  })

  it('写回时按声明类型拒绝类型不符（int 字段填小数）', () => {
    const source = 'class A { const int MaxHp = 100; }'
    const literal = {
      kind: 'number' as const,
      start: source.indexOf('100'),
      end: source.indexOf('100') + 3,
      raw: '100'
    }
    const outcome = rewriteLiteral(source, literal, 'number', '4.5', undefined, { declaredType: 'int' })
    expect(outcome.ok).toBe(false)
    if (outcome.ok) return
    expect(outcome.message).toContain('整数')
  })
})

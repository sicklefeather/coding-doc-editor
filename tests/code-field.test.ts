import { describe, expect, it } from 'vitest'
import { parseCsFile } from '@shared/code/cs'
import { buildCsIndex, findCsFieldTarget, locateCsFieldInFile } from '@shared/code/csIndex'
import { locateJsField, parseJsModule } from '@shared/code/js'
import { rewriteLiteral } from '@shared/sync/rewrite'

const CS = `using System;

namespace MyProject
{
    // 玩家配置：只改初始值
    public class GameConfig
    {
        public const int MaxHp = 100;                  // 最大生命
        public static bool Enabled = true;
        public const string Icon = "sword";
        private static int _counter = 0, _reset = 1;

        public static int Computed = 1 + 2;

        public int Level { get; set; } = 3;

        public DamageType Type = DamageType.Fire;

        public void Reset()
        {
            var text = "brace } and semicolon ;";
            // 注释里的 } 和 ; 不应影响解析
            _counter = 0;
        }
    }
}
`

function member(typeName: string, memberName: string) {
  const located = locateCsFieldInFile(CS, typeName, memberName)
  expect(located.ok).toBe(true)
  if (!located.ok) throw new Error('unreachable')
  return located.member
}

describe('C# 字段定位（需求 4.6.1 / 4.6.3）', () => {
  it('按全限定名定位常量、静态字段、字符串字段', () => {
    expect(member('MyProject.GameConfig', 'MaxHp').literal).toMatchObject({
      kind: 'number',
      raw: '100'
    })
    expect(member('MyProject.GameConfig', 'Enabled').literal).toMatchObject({
      kind: 'bool',
      raw: 'true'
    })
    expect(member('MyProject.GameConfig', 'Icon').literal).toMatchObject({
      kind: 'string',
      raw: '"sword"',
      quote: '"'
    })
  })

  it('同一行声明多个字段时精确落到目标字面量', () => {
    expect(member('MyProject.GameConfig', '_counter').literal.raw).toBe('0')
    expect(member('MyProject.GameConfig', '_reset').literal.raw).toBe('1')
  })

  it('表达式初始值标为 expression（只读）', () => {
    expect(member('MyProject.GameConfig', 'Computed').literal.kind).toBe('expression')
  })

  it('带初始化器的属性可定位', () => {
    const level = member('MyProject.GameConfig', 'Level')
    expect(level.kind).toBe('property')
    expect(level.literal.raw).toBe('3')
  })

  it('枚举成员 / 常量引用识别为 ref', () => {
    expect(member('MyProject.GameConfig', 'Type').literal).toMatchObject({
      kind: 'ref',
      raw: 'DamageType.Fire'
    })
  })

  it('只替换字面量，其余字节完全不变', () => {
    const maxHp = member('MyProject.GameConfig', 'MaxHp')
    const result = rewriteLiteral(CS, maxHp.literal, 'number', '2500')
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.content).toBe(
      CS.replace('public const int MaxHp = 100;', 'public const int MaxHp = 2500;')
    )
    expect(result.content.length).toBe(CS.length + 1)
  })

  it('字符串写回保留原引号并转义', () => {
    const icon = member('MyProject.GameConfig', 'Icon')
    const result = rewriteLiteral(CS, icon.literal, 'string', 'blade "x"')
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.content).toContain('public const string Icon = "blade \\"x\\"";')
  })

  it('布尔写回', () => {
    const enabled = member('MyProject.GameConfig', 'Enabled')
    const result = rewriteLiteral(CS, enabled.literal, 'bool', 'false')
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.content).toContain('public static bool Enabled = false;')
  })

  it('表达式拒绝写回', () => {
    const computed = member('MyProject.GameConfig', 'Computed')
    const result = rewriteLiteral(CS, computed.literal, 'number', '5')
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.message).toContain('表达式')
  })

  it('多字段行只改目标字段', () => {
    const reset = member('MyProject.GameConfig', '_reset')
    const result = rewriteLiteral(CS, reset.literal, 'number', '9')
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.content).toContain('private static int _counter = 0, _reset = 9;')
  })

  it('支持嵌套类的全限定名', () => {
    const nested = `namespace A.B
{
    public class Outer
    {
        public class Inner
        {
            public const int Value = 7;
        }
    }
}
`
    const located = locateCsFieldInFile(nested, 'A.B.Outer.Inner', 'Value')
    expect(located.ok).toBe(true)
  })

  it('全局命名空间下类名即全限定名', () => {
    const file = parseCsFile('class Bare { public const int X = 1; }')
    expect(file.types[0]?.fullName).toBe('Bare')
  })

  it('符号表按全限定名映射到文件，并支持嵌套名前缀匹配', () => {
    const index = buildCsIndex([
      { path: '/p/A.cs', content: CS },
      { path: '/p/B.cs', content: 'namespace MyProject { public class Other { public const int V = 1; } }' }
    ])
    expect(findCsFieldTarget(index, 'MyProject.GameConfig.MaxHp')).toMatchObject({
      typeName: 'MyProject.GameConfig',
      memberName: 'MaxHp',
      filePath: '/p/A.cs'
    })
    expect(findCsFieldTarget(index, 'MyProject.Other.V')?.filePath).toBe('/p/B.cs')
    expect(findCsFieldTarget(index, 'MyProject.Nope.V')).toBeNull()
  })
})

const JS = `// 玩家配置
export const Config = {
  MaxHp: 100,          // 最大生命
  Enabled: true,
  Icon: "sword",
  Title: 'hero',
  Nested: { Deep: 3 },
  Computed: 100 * 2
};

export const MAX_SPEED = 5;

export default {
  Name: 'hero'
};
`

function jsModule() {
  return parseJsModule(JS)
}

describe('JS 字段定位（需求 4.6.1）', () => {
  it('导出对象成员可定位', () => {
    const located = locateJsField(jsModule(), 'Config.MaxHp')
    expect(located?.literal).toMatchObject({ kind: 'number', raw: '100' })
  })

  it('嵌套对象成员可定位', () => {
    const located = locateJsField(jsModule(), 'Config.Nested.Deep')
    expect(located?.literal.raw).toBe('3')
  })

  it('顶层 export const 可定位', () => {
    expect(locateJsField(jsModule(), 'MAX_SPEED')?.literal.raw).toBe('5')
  })

  it('export default 用 default 定位', () => {
    expect(locateJsField(jsModule(), 'default.Name')?.literal).toMatchObject({
      kind: 'string',
      raw: "'hero'"
    })
  })

  it('表达式成员标为 expression', () => {
    expect(locateJsField(jsModule(), 'Config.Computed')?.literal.kind).toBe('expression')
  })

  it('单引号字符串写回保留单引号', () => {
    const located = locateJsField(jsModule(), 'Config.Title')
    expect(located).toBeTruthy()
    if (!located) return
    const result = rewriteLiteral(JS, located.literal, 'string', 'mage')
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.content).toContain("Title: 'mage',")
  })

  it('数字写回只改目标字面量', () => {
    const located = locateJsField(jsModule(), 'Config.MaxHp')
    if (!located) throw new Error('未定位')
    const result = rewriteLiteral(JS, located.literal, 'number', '360')
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.content).toBe(JS.replace('MaxHp: 100,', 'MaxHp: 360,'))
  })

  it('找不到的符号返回 null（不猜测）', () => {
    expect(locateJsField(jsModule(), 'Config.Missing')).toBeNull()
    expect(locateJsField(jsModule(), 'NoSuchBinding.X')).toBeNull()
  })
})

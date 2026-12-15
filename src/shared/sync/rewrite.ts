/**
 * 字段级精确写回的纯函数部分（需求 4.6.3 / 7.3）
 *
 * 只替换 `=` 右侧字面量占的那一小段，其余字节（其他成员、方法体、注释、空格换行）原样保留。
 */
import {
  formatLiteral,
  validateForCsType,
  validateLiteralValue,
  type LiteralInfo
} from '../code/literal'
import type { LiteralKind } from '../types'

export type RewriteResult =
  | { ok: true; content: string; literalText: string }
  | { ok: false; code: 'type-invalid'; message: string }

export interface RewriteOptions {
  /** JS：允许把字面量换成另一种类型（如 "sword" → 42），需求 5.9.1 */
  allowKindChange?: boolean
  /** C#：按字段声明类型校验（int 只能整数、string 补引号等） */
  declaredType?: string
}

export function rewriteLiteral(
  content: string,
  literal: LiteralInfo,
  kind: LiteralKind,
  rawValue: string,
  quote?: string,
  options: RewriteOptions = {}
): RewriteResult {
  if (literal.kind === 'expression') {
    return {
      ok: false,
      code: 'type-invalid',
      message: '初始值是表达式 / 方法调用 / 多行对象，请在 IDE 中修改（需求 4.6.3）'
    }
  }
  // C#：以声明类型为准（与源码里当前字面量形态无关，类型由字段决定）
  if (options.declaredType) {
    const validation = validateForCsType(options.declaredType, rawValue)
    if (!validation.ok || validation.value === undefined) {
      return { ok: false, code: 'type-invalid', message: validation.message ?? '值不合法' }
    }
    const finalKind = validation.kind ?? kind
    const finalQuote = validation.quote ?? quote ?? literal.quote ?? '"'
    const literalText = formatLiteral(finalKind, validation.value, finalQuote)
    return {
      ok: true,
      literalText,
      content: content.slice(0, literal.start) + literalText + content.slice(literal.end)
    }
  }

  // JS：用户输入本身决定类型，允许换类型；不允许换类型时仍要求与源码一致
  if (literal.kind !== kind && !options.allowKindChange) {
    return {
      ok: false,
      code: 'type-invalid',
      message: '源码中的字面量形态与文档记录不一致，请刷新后重试'
    }
  }
  const validation = validateLiteralValue(kind, rawValue)
  if (!validation.ok || validation.value === undefined) {
    return { ok: false, code: 'type-invalid', message: validation.message ?? '值不合法' }
  }

  const literalText = formatLiteral(kind, validation.value, quote ?? literal.quote ?? '"')
  return {
    ok: true,
    literalText,
    content: content.slice(0, literal.start) + literalText + content.slice(literal.end)
  }
}

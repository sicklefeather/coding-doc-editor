/**
 * 精确数字 JSON 序列化（需求 6.7.7 / 6.7.7.1）
 *
 * 普通 JSON.stringify 会 Number() 化整数、且不能序列化 BigInt。这里用唯一占位符把
 * 原始十进制文本 / BigInt 先替成字符串，JSON.stringify 后再把带引号的占位符替换回裸数字字面量。
 * 占位符带随机 token，避免与用户字符串碰撞。
 */
import { randomBytes } from 'node:crypto'
import { RawNumber } from './raw'

export { RawNumber }

export interface JsonSerializeOptions {
  /** 额外写入顶层 _source 标记 */
  source?: string
}

/** 递归把 RawNumber / BigInt 换成占位字符串 */
function replaceExactly(value: unknown, token: string, raw: Map<string, string>): unknown {
  if (value instanceof RawNumber || typeof value === 'bigint') {
    const key = `__CODINGDOC_RAW_${token}_${raw.size}__`
    raw.set(key, String(value instanceof RawNumber ? value.text : value))
    return key
  }
  if (Array.isArray(value)) return value.map((item) => replaceExactly(item, token, raw))
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(value)) {
      if (item === undefined || typeof item === 'function' || typeof item === 'symbol') continue
      out[key] = replaceExactly(item, token, raw)
    }
    return out
  }
  return value
}

/** 校验脚本返回值必须是 JSON 兼容数据（BigInt / RawNumber 除外） */
function assertJsonCompatible(value: unknown, seen = new Set<unknown>()): void {
  if (value === null || typeof value === 'string' || typeof value === 'boolean' ||
      typeof value === 'number' || typeof value === 'bigint' || value instanceof RawNumber) return
  if (typeof value !== 'object') throw new Error(`导出数据包含不支持的类型：${typeof value}`)
  if (seen.has(value)) throw new Error('导出数据包含循环引用')
  seen.add(value)
  if (Array.isArray(value)) {
    for (const item of value) assertJsonCompatible(item, seen)
    return
  }
  for (const [key, item] of Object.entries(value)) {
    if (!key) throw new Error('导出数据包含空字段名')
    assertJsonCompatible(item, seen)
  }
}

export function serializeJson(value: unknown, options: JsonSerializeOptions = {}): string {
  assertJsonCompatible(value)
  const token = randomBytes(6).toString('hex')
  const raw = new Map<string, string>()
  let payload: unknown = replaceExactly(value, token, raw)
  if (options.source && payload && typeof payload === 'object' && !Array.isArray(payload)) {
    payload = { ...(payload as Record<string, unknown>), _source: options.source }
  } else if (options.source) {
    payload = { data: payload, _source: options.source }
  }
  let text = JSON.stringify(payload, null, 2)
  for (const [placeholder, number] of raw) {
    text = text.split(JSON.stringify(placeholder)).join(number)
  }
  return text + '\n'
}

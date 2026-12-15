/**
 * 文档文本的转义 / 解转义（需求 5.0.1：严格 XML 风格）
 *
 * 编辑模式把用户输入的文本写回文档时，必须把 `&` 与 `<` 转义，
 * 否则形如 `x <y>` 的输入会被解析器当成标签。渲染时再做一次最小解转义，
 * 保证「输入 → 源码 → 渲染」的文本完全一致。
 */

export function escapeText(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;')
}

/** 只认编辑器自己写出的三种实体，避免把用户写的 `&nbsp;` 等意外解码 */
export function decodeText(text: string): string {
  return text.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
}

export function escapeAttrValue(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;')
}

export function decodeAttrValue(value: string): string {
  return value.replace(/&quot;/g, '"').replace(/&amp;/g, '&')
}

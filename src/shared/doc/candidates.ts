/** combo 候选项来源解析与合并、options 内联显示名（需求 6.3.1 / 6.3.2，DECISIONS #151） */

export interface SourceRef {
  label: string
  kind: 'code' | 'data' | 'invalid'
  value: string
  message?: string
}

export interface OptionEntry {
  /** 界面显示名（无冒号写法时与 value 相同） */
  label: string
  /** 实际写入文档与导出的值 */
  value: string
}

export interface CandidateGroup {
  label: string
  values: string[]
  /** 来源失效：跳过但不阻塞其它来源 */
  failed?: boolean
  message?: string
  /** C# 符号表未就绪，等 links:index-ready 后刷新 */
  pending?: boolean
}

/** 解析 source="原版=Foo.Bar, 本Mod=data:items.id"，忽略引号与逗号空白 */
export function parseSources(source: string | undefined): SourceRef[] {
  if (!source?.trim()) return []
  return source.split(',').map((item) => {
    const text = item.trim()
    const eq = text.indexOf('=')
    const label = eq >= 0 ? text.slice(0, eq).trim() : ''
    const value = (eq >= 0 ? text.slice(eq + 1) : text).trim()
    if (!value) return { label, kind: 'invalid', value, message: `空的候选项来源：${text}` }
    if (value.startsWith('data:')) {
      const parts = value.slice(5).split('.')
      if (parts.length !== 2 || !parts[0] || !parts[1]) {
        return { label, kind: 'invalid', value, message: `data: 来源应写成 data:表名.列名：${value}` }
      }
      return { label: label || `data:${parts[0]}`, kind: 'data', value }
    }
    return { label: label || value.split('.').pop() || value, kind: 'code', value }
  })
}

/** 合并候选项：按来源标签分组、全局去重、保留首次出现顺序 */
export function mergeCandidates(groups: CandidateGroup[]): CandidateGroup[] {
  const seen = new Set<string>()
  return groups.map((group) => {
    const values = group.values.filter((value) => {
      if (!value || seen.has(value)) return false
      seen.add(value)
      return true
    })
    return { ...group, values }
  })
}

export function allCandidates(groups: CandidateGroup[]): string[] {
  return mergeCandidates(groups).flatMap((group) => group.values)
}

/** 选项显示文本：有独立 label 时显示「中文名(值)」，否则显示原值 */
export function optionDisplay(entry: OptionEntry): string {
  return entry.label === entry.value ? entry.value : `${entry.label}(${entry.value})`
}

/**
 * 解析 options="普通:common,稀有:rare"：冒号左为显示名、右为实际值；
 * 无冒号时显示名即值；含 :// 的值（如 URL）按无显示名处理；按值去重。
 */
export function parseOptionEntries(options: string | undefined): OptionEntry[] {
  if (!options?.trim()) return []
  const seen = new Set<string>()
  const entries: OptionEntry[] = []
  for (const item of options.split(',')) {
    const text = item.trim()
    if (!text) continue
    const colon = text.indexOf(':')
    let label = text
    let value = text
    if (colon > 0 && colon < text.length - 1 && !text.includes('://')) {
      const left = text.slice(0, colon).trim()
      const right = text.slice(colon + 1).trim()
      if (left && right) {
        label = left
        value = right
      }
    }
    if (seen.has(value)) continue
    seen.add(value)
    entries.push({ label, value })
  }
  return entries
}

/** options="a,b,c" 直接列入的候选项（值列表） */
export function parseInlineOptions(options: string | undefined): string[] {
  return parseOptionEntries(options).map((entry) => entry.value)
}

/** 内联 options 的「值 → 显示文本」映射，供 select / datalist / 只读单元格共用 */
export function optionDisplayMap(entries: OptionEntry[]): Map<string, string> {
  return new Map(entries.map((entry) => [entry.value, optionDisplay(entry)]))
}

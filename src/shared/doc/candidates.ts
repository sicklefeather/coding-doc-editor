/** combo 候选项来源解析与合并（需求 6.3.1 / 6.3.2） */

export interface SourceRef {
  label: string
  kind: 'code' | 'data' | 'invalid'
  value: string
  message?: string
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

/** options="a,b,c" 直接列入的候选项 */
export function parseInlineOptions(options: string | undefined): string[] {
  if (!options?.trim()) return []
  return Array.from(new Set(options.split(',').map((item) => item.trim()).filter(Boolean)))
}

/**
 * C# 符号表（需求 4.6.1 / 4.6.4）
 *
 * 扫描项目内 .cs 文件，建立「全限定名 → 文件」的映射。
 * 全限定名在程序集内天然唯一，所以文档里不写 path；文件移动 / 重命名只要命名空间与类名不变，
 * 全限定名就不变，文档无需修改。
 *
 * 注意：本模块只做纯计算（不碰 fs），扫描由主进程负责，便于单测。
 */
import { findCsType, parseCsFile, type CsMember, type CsType } from './cs'

export interface CsIndexEntry {
  typeName: string
  filePath: string
}

export interface CsIndex {
  entries: Map<string, CsIndexEntry>
  /** 建表时的文件数，仅用于状态展示 */
  fileCount: number
}

export function buildCsIndex(files: Array<{ path: string; content: string }>): CsIndex {
  const entries = new Map<string, CsIndexEntry>()
  for (const file of files) {
    const parsed = parseCsFile(file.content)
    for (const type of parsed.types) {
      if (!entries.has(type.fullName)) {
        entries.set(type.fullName, { typeName: type.fullName, filePath: file.path })
      }
    }
  }
  return { entries, fileCount: files.length }
}

export interface CsFieldTarget {
  typeName: string
  memberName: string
  filePath: string
}

/**
 * 把 `MyProject.GameConfig.MaxHp` 拆成「类型全限定名 + 成员名」，并找到所在文件。
 * 从最长前缀开始匹配，因此 `MyProject.Outer.Inner.MAX` 这类嵌套类型也能命中。
 */
export function findCsFieldTarget(index: CsIndex, fullName: string): CsFieldTarget | null {
  const parts = fullName.split('.').filter(Boolean)
  for (let i = parts.length - 1; i >= 1; i--) {
    const typeName = parts.slice(0, i).join('.')
    const entry = index.entries.get(typeName)
    if (entry) {
      return {
        typeName: entry.typeName,
        memberName: parts.slice(i).join('.'),
        filePath: entry.filePath
      }
    }
  }
  return null
}

export type CsFieldLookup =
  | { ok: true; type: CsType; member: CsMember }
  | { ok: false; reason: 'type-not-found' | 'member-not-found'; typeName?: string; memberName?: string }

/** 在给定的（新鲜读到的）文件内容里定位字段 / 属性，返回字面量区间 */
export function locateCsFieldInFile(source: string, typeName: string, memberName: string): CsFieldLookup {
  const file = parseCsFile(source)
  const type = findCsType(file, typeName)
  if (!type) return { ok: false, reason: 'type-not-found', typeName }
  const member = type.members.find((item) => item.name === memberName)
  if (!member) return { ok: false, reason: 'member-not-found', typeName, memberName }
  return { ok: true, type, member }
}

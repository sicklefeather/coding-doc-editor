/**
 * 插入菜单的标签骨架（需求 4.9.2）
 *
 * 每条骨架都必须「语法合法 + 带最小合法属性 + 占位值」，插入后用户再补全属性。
 * 占位符号（MyProject.*、Scripts/Config.js）找不到时按 7.5 提示，不阻塞编辑。
 */
import type { CodeLang, DocElement, ParsedDoc } from '../types'
import { getAttr } from './parser'
import { parseDsl, isFillable } from './dsl'
import { escapeAttrValue, escapeText } from './text'

export type MediaKind = 'img' | 'audio' | 'video'

/** 插入媒体时文件选择框的类型过滤与标题（DECISIONS #103） */
export const MEDIA_PICK: Record<MediaKind, { title: string; extensions: string[] }> = {
  img: { title: '选择图片', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'avif'] },
  audio: { title: '选择音频', extensions: ['mp3', 'wav', 'ogg', 'm4a', 'aac', 'flac'] },
  video: { title: '选择视频', extensions: ['mp4', 'webm', 'ogv', 'mov', 'mkv'] }
}

/** 按扩展名判断文件是否为文档支持的媒体（用于资源管理器预览，DECISIONS #138） */
export function mediaKindOf(path: string): MediaKind | null {
  const dot = path.lastIndexOf('.')
  if (dot < 0) return null
  const ext = path.slice(dot + 1).toLowerCase()
  for (const kind of ['img', 'audio', 'video'] as const) {
    if (MEDIA_PICK[kind].extensions.includes(ext)) return kind
  }
  return null
}

/** 按选中的相对路径生成媒体骨架（DECISIONS #103） */
export function mediaSnippetFor(kind: MediaKind, path: string): string {
  const p = escapeAttrValue(path.trim())
  // 默认居中对齐（DECISIONS #109）
  if (kind === 'img') return `<img path="${p}" align="center" />`
  if (kind === 'audio') return `<audio path="${p}" controls="1" align="center" />`
  return `<video path="${p}" controls="1" align="center" />`
}

export type SnippetKind =
  | 'h1'
  | 'h2'
  | 'h3'
  | 'p'
  | 'ul'
  | 'ol'
  | 'code'
  | 'inlinecode'
  | 'linkfile'
  | 'linkclass'
  | 'linkstruct'
  | 'linkenum'
  | 'linkfield'
  | 'datadef'
  | 'datatable'
  | 'table'
  | 'img'
  | 'audio'
  | 'video'
  | 'flow'
  | 'exportscript'

export interface SnippetItem {
  kind: SnippetKind
  label: string
}

export interface SnippetGroup {
  label: string
  items: SnippetItem[]
}

/** 插入菜单的分组与顺序（需求 4.9.2） */
export const SNIPPET_GROUPS: SnippetGroup[] = [
  {
    label: '排版',
    items: [
      { kind: 'h1', label: '一级标题' },
      { kind: 'h2', label: '二级标题' },
      { kind: 'h3', label: '三级标题' },
      { kind: 'p', label: '普通段落' },
      { kind: 'ul', label: '无序列表' },
      { kind: 'ol', label: '有序列表' },
      { kind: 'code', label: '代码块' },
      { kind: 'inlinecode', label: '行内代码' }
    ]
  },
  {
    label: '关联',
    items: [
      { kind: 'linkfile', label: 'linkfile 关联文件' },
      { kind: 'linkclass', label: 'linkclass 关联类' },
      { kind: 'linkstruct', label: 'linkstruct 关联结构' },
      { kind: 'linkenum', label: 'linkenum 关联枚举' },
      { kind: 'linkfield', label: 'linkfield 关联字段' }
    ]
  },
  {
    label: '数据',
    items: [
      { kind: 'datadef', label: 'datadef 结构定义' },
      { kind: 'datatable', label: 'datatable 数据表' },
      { kind: 'table', label: '普通表格（静态）' }
    ]
  },
  {
    label: '媒体',
    items: [
      { kind: 'img', label: 'img 图片' },
      { kind: 'audio', label: 'audio 音频' },
      { kind: 'video', label: 'video 视频' }
    ]
  },
  {
    label: '其他',
    items: [
      { kind: 'flow', label: 'flow 流程图' },
      { kind: 'exportscript', label: 'exportscript 导出脚本' }
    ]
  }
]

const SNIPPETS: Record<SnippetKind, string> = {
  h1: '<h1>新标题</h1>',
  h2: '<h2>新标题</h2>',
  h3: '<h3>新标题</h3>',
  p: '<p>新段落</p>',
  ul: '<ul>\n  <li>列表项</li>\n</ul>',
  ol: '<ol>\n  <li>列表项</li>\n</ol>',
  code: '<code lang="js"><![CDATA[\n// 代码\n]]></code>',
  inlinecode: '<code inline="1">代码</code>',
  linkfile: '<linkfile path="Scripts/Config.js" lang="js" readwrite="rw" />',
  linkclass: '<linkclass name="MyProject.Player" lang="c#" readwrite="r" />',
  linkstruct: '<linkstruct name="Todo.Item" lang="c#" />',
  linkenum: '<linkenum name="MyProject.Direction" lang="c#" />',
  // 插入时不预填 name/path：避免与真实值混淆，用户填完再用（DECISIONS #115）
  linkfield: '<linkfield lang="c#" readwrite="rw" />',
  datadef: '<datadef name="Item" lang="c#">\n  // 字段声明（类型 名称;），详见需求 6.4\n  string id;\n  string name;\n</datadef>',
  datatable: `<datatable class="Item" name="items" lang="c#" readwrite="rw">
  <header>
    <cell>id</cell>
    <cell>name</cell>
  </header>
  <row>
    <cell></cell>
    <cell></cell>
  </row>
</datatable>`,
  table: '<table>\n  <tr><th>列1</th><th>列2</th></tr>\n  <tr><td>内容</td><td>内容</td></tr>\n</table>',
  img: '<img path="images/icon.png" align="center" />',
  audio: '<audio path="audio/bgm.mp3" />',
  video: '<video path="video/intro.mp4" />',
  flow: `<flow name="Flow1" nodetype="Node" path="Data/flow.json" lang="c#">
{
  "nodes": [],
  "edges": []
}
</flow>`,
  exportscript: '<exportscript>\n// 导出脚本\n</exportscript>'
}

export function snippetFor(kind: SnippetKind): string {
  return SNIPPETS[kind]
}

/** 列出文档里已有的 datadef（供插入 datatable 时选择） */
export function dataDefNames(parsed: ParsedDoc): string[] {
  return parsed.nodes
    .filter((node): node is DocElement => node.type === 'element' && node.tag === 'datadef')
    .map((node) => getAttr(node, 'name') ?? '')
    .filter(Boolean)
}

/** 按表头生成 XML 数据表骨架 */
export function datatableXml(headers: string[], className: string, lang: CodeLang): string {
  const cell = (value: string) => `    <cell>${escapeText(value)}</cell>`
  return [
    `<datatable class="${escapeAttrValue(className)}" name="items" lang="${lang}" readwrite="rw">`,
    '  <header>',
    ...headers.map(cell),
    '  </header>',
    '  <row>',
    ...headers.map(() => '    <cell></cell>'),
    '  </row>',
    '</datatable>'
  ].join('\n')
}

/**
 * 按选定的 datadef 生成 `<datatable>` 骨架（DECISIONS #97/#142）。
 * 数组 / 嵌套字段跳过（与 tableHeaderIssues 一致）；文档里找不到指定 datadef 时返回 null。
 */
export function datatableSnippetForDoc(parsed: ParsedDoc, defName?: string): string | null {
  const defs = parsed.nodes.filter(
    (node): node is DocElement => node.type === 'element' && node.tag === 'datadef'
  )
  const def = defName
    ? defs.find((node) => getAttr(node, 'name') === defName)
    : defs[0]
  if (!def) return null
  const className = getAttr(def, 'name') ?? 'Item'
  const lang = (getAttr(def, 'lang') ?? 'c#') as CodeLang
  const headers = parseDsl(def.raw ?? '', lang, className).fields.filter(isFillable).map((field) => field.name)
  if (headers.length === 0) return null
  return datatableXml(headers, className, lang)
}

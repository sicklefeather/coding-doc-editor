/** 阶段 7 引擎：flow raw-text、schema 映射、显示开关、导出结构（需求 8.2） */
import { describe, expect, it } from 'vitest'
import { getAttr, parseDocument } from '@shared/doc/parser'
import type { DocElement } from '@shared/types'
import { setElementRaw } from '@shared/doc/edit'
import {
  addFlowEdge,
  addFlowNode,
  edgeText,
  flowExportData,
  flowSchema,
  inspectorFields,
  nodeText,
  parseFlow,
  serializeFlow,
  shownFields
} from '@shared/doc/flow'
import { parseDsl } from '@shared/doc/dsl'
import { buildExportPlan } from '@shared/export/data'

const DOC = `<h1>对话</h1>
<datadef name="DialogueNode" lang="c#">
string speaker(control="text", shownode=true);
string text(control="textarea", shownode=false);
string[] choices(control="list", shownode=true);
string secret(control="text", shownode=false, showinspector=false);
</datadef>
<datadef name="DialogueEdge" lang="c#">
string label(control="text", shownode=true);
string condition(control="text", shownode=false);
</datadef>
<flow name="quest1" nodetype="DialogueNode" edgetype="DialogueEdge" path="Data/dialogues.json" lang="c#">
{
  "nodes": [
    { "id": "n1", "x": 100, "y": 50, "speaker": "村长", "text": "愿意帮忙吗？", "choices": ["愿意", "再想想"], "secret": "内部" },
    { "id": "n2", "x": 300, "y": 50, "speaker": "村长", "text": "谢谢你！", "choices": [] }
  ],
  "edges": [
    { "id": "e1", "from": "n1", "to": "n2", "label": "愿意", "condition": "quest==1" }
  ]
}
</flow>
<p>结尾</p>`

describe('flow raw-text 解析与区间写回（需求 8.2.3 / 8.2.4）', () => {
  it('内嵌 JSON 里的 // 与 < > 不当标签解析', () => {
    const parsed = parseDocument(DOC)
    expect(parsed.diagnostics.filter((item) => item.severity === 'error')).toHaveLength(0)
    const flow = parsed.nodes.find((node) => node.type === 'element' && node.tag === 'flow')
    expect(flow?.type === 'element' && flow.raw).toContain('"condition": "quest==1"')
    const nested = parseDocument('<flow name="f">{"nodes":[{"id":"n","text":"// <txt> 1 < 2"}]}</flow>')
    expect(nested.diagnostics.filter((item) => item.severity === 'error')).toHaveLength(0)
  })

  it('setElementRaw 只替换 flow 节点正文，开闭标签与其它节点不动', () => {
    const parsed = parseDocument(DOC)
    const flow = parsed.nodes.find((node) => node.type === 'element' && node.tag === 'flow')
    expect(flow?.type === 'element').toBe(true)
    const next = '{ "nodes": [], "edges": [] }'
    const outcome = setElementRaw(DOC, parsed, (flow as { start: number }).start, next)
    expect(outcome.changed).toBe(true)
    expect(outcome.source).toContain('<flow name="quest1" nodetype="DialogueNode"')
    expect(outcome.source).toContain(`</flow>\n<p>结尾</p>`)
    expect(outcome.source).not.toContain('quest==1')
    expect(outcome.source.slice(0, outcome.source.indexOf('<flow'))).toBe(DOC.slice(0, DOC.indexOf('<flow')))
  })

  it('容错解析：非法 JSON / 重复 id 不崩溃并给出提示', () => {
    expect(parseFlow('{oops').issues[0]).toContain('合法 JSON')
    const dup = parseFlow('{"nodes":[{"id":"n","x":1,"y":2},{"id":"n"}],"edges":[]}')
    expect(dup.issues.some((item) => item.includes('重复'))).toBe(true)
    expect(dup.graph.nodes[1].id).not.toBe('n')
  })

  it('序列化可回读，坐标与字段保持', () => {
    const graph = parseFlow(DOC).graph
    expect(parseFlow(serializeFlow(graph)).graph).toEqual(graph)
  })
})

describe('schema 与显示开关（需求 8.2.2 / 8.2.3）', () => {
  it('nodetype / edgetype 指向 datadef，字段与注释来自 dsl.ts', () => {
    const parsed = parseDocument(DOC)
    const flow = parsed.nodes.find((node) => node.type === 'element' && node.tag === 'flow')!
    const schema = flowSchema(parsed, flow as DocElement)
    expect(schema.nodeFields.map((field) => field.name)).toEqual(['speaker', 'text', 'choices', 'secret'])
    expect(schema.edgeFields.map((field) => field.name)).toEqual(['label', 'condition'])
    expect(schema.nodeFields[2].array).toBe(true)
    expect(schema.issues).toEqual([])
  })

  it('shownode 默认 false、showinspector 默认 true；两开关都关仍进导出', () => {
    const parsed = parseDocument(DOC)
    const flow = parsed.nodes.find((node) => node.type === 'element' && node.tag === 'flow') as DocElement
    const schema = flowSchema(parsed, flow!)
    expect(shownFields(schema.nodeFields).map((field) => field.name)).toEqual(['speaker', 'choices'])
    expect(inspectorFields(schema.nodeFields).map((field) => field.name)).toEqual(['speaker', 'text', 'choices'])
    expect(nodeText(parseFlow(flow?.raw).graph.nodes[0], schema.nodeFields)).toBe('村长 · 愿意、再想想')
    expect(edgeText(parseFlow(flow?.raw).graph.edges[0], schema.edgeFields)).toBe('愿意')

    const issues: import('@shared/export/data').ExportIssue[] = []
    const data = flowExportData(parsed, flow!, issues)
    expect((data.nodes[0] as Record<string, unknown>).secret).toBe('内部')
    expect((data.edges[0] as Record<string, unknown>).condition).toBe('quest==1')
  })

  it('edgetype 省略时退化为默认 label 单字段', () => {
    const src = DOC.replace(' edgetype="DialogueEdge"', '')
    const parsed = parseDocument(src)
    const flow = parsed.nodes.find((node) => node.type === 'element' && node.tag === 'flow')!
    const schema = flowSchema(parsed, flow as DocElement)
    expect(schema.edgeFields.map((field) => field.name)).toEqual(['label'])
    expect(schema.edgeType).toBe('')
  })

  it('新增节点 / 连线按 schema 初始化字段', () => {
    const parsed = parseDocument(DOC)
    const flow = parsed.nodes.find((node) => node.type === 'element' && node.tag === 'flow')!
    const schema = flowSchema(parsed, flow as DocElement)
    const graph = parseFlow((flow as DocElement).raw).graph
    const node = addFlowNode(graph, schema, 200, 300)
    expect(node).toMatchObject({ x: 200, y: 300, speaker: '', text: '', choices: [], secret: '' })
    const edge = addFlowEdge(graph, schema, node.id, 'n1')
    expect(edge).toMatchObject({ from: node.id, to: 'n1', label: '', condition: '' })
    expect(parseDsl('<datadef>', 'c#', 'x').fields).toEqual([])
  })
})

describe('图导出结构（需求 8.2.5）', () => {
  it('导出节点字段 + 连线条件；shownode/showinspector 不进导出', () => {
    const plan = buildExportPlan(parseDocument(DOC))
    expect(plan.flows).toHaveLength(1)
    expect(plan.flows[0].path).toBe('Data/dialogues.json')
    expect(plan.flows[0].nodes[0]).toMatchObject({ id: 'n1', speaker: '村长', text: '愿意帮忙吗？', choices: ['愿意', '再想想'] })
    expect(plan.flows[0].edges[0]).toMatchObject({ id: 'e1', from: 'n1', to: 'n2', label: '愿意', condition: 'quest==1' })
    expect(JSON.stringify(plan.flows[0].nodes[0])).not.toContain('shownode')
    expect(JSON.stringify(plan.flows[0].nodes[0])).not.toContain('showinspector')
  })

  it('资源字段按 base / keepExt 转路径；大整数不丢精度', () => {
    const src = `<datadef name="N" lang="c#">
long hp;
image icon(base="Assets/Resources", keepExt=false);
</datadef>
<flow name="big" nodetype="N" path="Data/big.json">
{"nodes":[{"id":"n1","x":0,"y":0,"hp":9007199254740993,"icon":"Assets/Resources/Icons/a.png"}],"edges":[]}
</flow>`
    const parsed = parseDocument(src)
    const flow = parsed.nodes.find((node) => node.type === 'element' && node.tag === 'flow')! as DocElement
    const issues: import('@shared/export/data').ExportIssue[] = []
    const data = flowExportData(parsed, flow, issues)
    expect(data.nodes[0].icon).toBe('Icons/a')
    expect(String(data.nodes[0].hp)).toBe('9007199254740993')
  })

  it('flow 的 path 属性可从标签读取', () => {
    const parsed = parseDocument(DOC)
    const flow = parsed.nodes.find((node) => node.type === 'element' && node.tag === 'flow')!
    expect(getAttr(flow as DocElement, 'path')).toBe('Data/dialogues.json')
  })
})

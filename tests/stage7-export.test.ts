/** 阶段 7 导出：flow JSON 结构、_source、过期检测、原子写入（需求 8.2.5 / 6.7） */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { checkExportStale, exportDocument, sourceHash } from '../src/main/export/service'

let root: string

const SOURCE = `<datadef name="DialogueNode" lang="c#">
string speaker(control="text", shownode=true);
string text(control="textarea");
long hp;
</datadef>
<datadef name="DialogueEdge" lang="c#">
string label(control="text", shownode=true);
string condition(control="text");
</datadef>
<flow name="quest1" nodetype="DialogueNode" edgetype="DialogueEdge" path="Data/dialogues.json" lang="c#">
{
  "nodes": [
    { "id": "n1", "x": 100, "y": 50, "speaker": "村长", "text": "愿意帮忙吗？", "hp": 9007199254740993 }
  ],
  "edges": [
    { "id": "e1", "from": "n1", "to": "n2", "label": "愿意", "condition": "quest==1" }
  ]
}
</flow>
`

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'codingdoc-flow-export-'))
  await mkdir(join(root, 'docs'), { recursive: true })
  await mkdir(join(root, 'Data'), { recursive: true })
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('flow 导出（需求 8.2.5）', () => {
  it('按 schema 导出节点字段与连线条件，附 _source，大整数无损', async () => {
    const docPath = join(root, 'docs', 'flow.codingdoc')
    await writeFile(docPath, SOURCE, 'utf8')
    const result = await exportDocument(docPath, root)
    expect(result.ok).toBe(true)
    const text = await readFile(join(root, 'Data', 'dialogues.json'), 'utf8')
    expect(text).toContain('9007199254740993')
    expect(text).not.toContain('9007199254740992')
    const json = JSON.parse(text) as {
      nodes: Array<Record<string, unknown>>
      edges: Array<Record<string, unknown>>
      _source: string
    }
    expect(json.nodes[0]).toMatchObject({ id: 'n1', speaker: '村长', text: '愿意帮忙吗？' })
    expect(json.edges[0]).toMatchObject({ id: 'e1', from: 'n1', to: 'n2', label: '愿意', condition: 'quest==1' })
    expect(json._source).toBe(sourceHash(SOURCE))
    expect(text).not.toContain('shownode')
  })

  it('改文档后产物过期；重新导出后恢复', async () => {
    const docPath = join(root, 'docs', 'flow.codingdoc')
    await writeFile(docPath, SOURCE, 'utf8')
    await exportDocument(docPath, root)
    expect((await checkExportStale({ docPath, projectRoot: root, content: SOURCE })).stale).toBe(false)
    const changed = SOURCE.replace('quest==1', 'quest==2')
    const stale = await checkExportStale({ docPath, projectRoot: root, content: changed })
    expect(stale.stale).toBe(true)
    expect(stale.message).toContain('过期')
    await writeFile(docPath, changed, 'utf8')
    await exportDocument(docPath, root)
    expect((await checkExportStale({ docPath, projectRoot: root })).stale).toBe(false)
  })

  it('写入失败显式报错、不留半成品', async () => {
    const docPath = join(root, 'docs', 'flow.codingdoc')
    await writeFile(docPath, SOURCE, 'utf8')
    await mkdir(join(root, 'Data', 'dialogues.json'), { recursive: true })
    const result = await exportDocument(docPath, root)
    expect(result.ok).toBe(false)
    expect(result.errors.join(' ')).toContain('写入')
    expect((await readdir(join(root, 'Data'))).some((name) => name.endsWith('.tmp'))).toBe(false)
  })

  it('flow 未声明 path 时不产出文件也不报错', async () => {
    const docPath = join(root, 'docs', 'flow.codingdoc')
    await writeFile(docPath, SOURCE.replace(' path="Data/dialogues.json"', ''), 'utf8')
    const result = await exportDocument(docPath, root)
    expect(result.ok).toBe(true)
    expect(result.files).toEqual([])
  })
})

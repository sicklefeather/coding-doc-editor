// @vitest-environment jsdom
/**
 * 用户复核修复：
 * 1. 在前面段落打字只改变后续节点偏移，不该让 linkfile 闪烁 / 重新读取关联；
 * 2. 回车分段后的空行按 Backspace 应删掉该行，光标回上一段末尾。
 */
import { describe, expect, it } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import DocumentView from '@renderer/components/DocumentView.vue'
import MonacoEditor from '@renderer/components/MonacoEditor.vue'
import { createDocSession, type DocSession } from '@renderer/stores/doc'
import { collectLinkRequests } from '@shared/doc/links'
import { parseDocument } from '@shared/doc/parser'
import type { FileLinkResult } from '@shared/types'
import { installFakeBridge, type FakeBridge } from './helpers/fakeBridge'

const DOC =
  '<p>前言</p>\n' +
  '<linkfile readwrite="rw" path="Scripts/Player.js" lang="js" />\n' +
  '<p>尾巴</p>'

function prepare(source = DOC): { session: DocSession; bridge: FakeBridge; oldKey: string } {
  const bridge = installFakeBridge()
  const session = createDocSession('/proj/docs/demo.codingdoc')
  const oldKey = String(source.indexOf('<linkfile'))
  const link: FileLinkResult = {
    key: oldKey,
    kind: 'file',
    ok: true,
    content: 'const a = 1',
    mtimeMs: 1,
    resolvedPath: '/proj/Scripts/Player.js'
  }
  Object.assign(session.state, {
    source,
    savedSource: source,
    mode: 'edit',
    status: 'ready',
    rootResolved: true,
    rootPath: '/proj',
    links: { [oldKey]: link },
    fieldEdits: {},
    fileEdits: {},
    codeEdits: {},
    problems: []
  })
  return { session, bridge, oldKey }
}

describe('文字输入不该让 linkfile 闪烁', () => {
  it('前面段落输入后，关联结果按新节点偏移迁移，且不触发重新读取', async () => {
    const { session, bridge, oldKey } = prepare()
    const before = bridge.calls.filter((call) => call === 'loadLinks').length

    session.insertText(DOC.indexOf('<p>前言'), 2, 'XX')
    await flushPromises()

    const newKey = collectLinkRequests(parseDocument(session.state.source))[0].key
    expect(Number(newKey)).toBe(Number(oldKey) + 2)
    expect(session.state.links[newKey]).toBeTruthy()
    expect(session.state.links[oldKey]).toBeUndefined()
    expect(bridge.calls.filter((call) => call === 'loadLinks').length).toBe(before)
  })

  it('编辑器实例不卸载：不会出现「读取中…」再恢复的折叠 / 展开', async () => {
    const { session } = prepare()
    const wrapper = mount(DocumentView, { props: { session } })
    await nextTick()
    expect(wrapper.findAllComponents(MonacoEditor)).toHaveLength(1)

    session.insertText(DOC.indexOf('<p>前言'), 2, 'XX')
    await nextTick()
    await flushPromises()
    await nextTick()

    expect(wrapper.findAllComponents(MonacoEditor)).toHaveLength(1)
    expect(wrapper.text()).not.toContain('读取中…')
  })

  it('关联标签本身的属性变了仍会重新读取（迁移不会掩盖真实变化）', async () => {
    const { session, bridge } = prepare()
    const before = bridge.calls.filter((call) => call === 'loadLinks').length
    const linkStart = DOC.indexOf('<linkfile')

    await session.updateLinkAttrs(linkStart, { path: 'Scripts/Other.js' })
    await flushPromises()

    expect(bridge.calls.filter((call) => call === 'loadLinks').length).toBeGreaterThan(before)
    expect(session.state.source).toContain('path="Scripts/Other.js"')
  })

  it('撤销 / 重做后关联结果也跟着偏移迁移', async () => {
    const { session } = prepare()
    session.insertText(DOC.indexOf('<p>前言'), 2, 'XX')
    const editedKey = collectLinkRequests(parseDocument(session.state.source))[0].key
    expect(session.state.links[editedKey]).toBeTruthy()

    session.undo()
    expect(session.state.source).toBe(DOC)
    const originalKey = collectLinkRequests(parseDocument(session.state.source))[0].key
    expect(session.state.links[originalKey]).toBeTruthy()

    session.redo()
    expect(session.state.links[editedKey]).toBeTruthy()
  })
})

describe('空行按 Backspace 删除', () => {
  it('删掉空行，光标请求指向上一段末尾', async () => {
    installFakeBridge()
    const session = createDocSession('/proj/docs/demo.codingdoc')
    const source = '<p>第一段</p>\n<p></p>\n<p>第三段</p>'
    Object.assign(session.state, {
      source,
      savedSource: source,
      mode: 'edit',
      status: 'ready',
      rootResolved: true,
      rootPath: '/proj',
      links: {},
      fieldEdits: {},
      fileEdits: {},
      codeEdits: {},
      problems: []
    })
    const wrapper = mount(DocumentView, { props: { session } })
    await nextTick()
    const blocks = wrapper.findAll('.doc-editable')
    expect(blocks).toHaveLength(3)

    await blocks[1].trigger('keydown', { key: 'Backspace' })

    expect(session.state.source).toBe('<p>第一段</p>\n<p>第三段</p>')
    expect(session.caret.value?.nodeStart).toBe(0)
    expect(session.caret.value?.from).toBe(3)
  })

  it('阅读模式不能直接调用删除（编辑只在编辑模式）', () => {
    installFakeBridge()
    const session = createDocSession('/proj/docs/demo.codingdoc')
    Object.assign(session.state, { source: DOC, mode: 'read', status: 'ready' })
    expect(session.removeEmptyBlock(DOC.indexOf('<linkfile'))).toBeNull()
    expect(session.state.source).toBe(DOC)
  })
})

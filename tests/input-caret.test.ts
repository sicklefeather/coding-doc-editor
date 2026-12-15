// @vitest-environment jsdom
/** 输入后光标不跳到块首（DECISIONS #93）：onInput 不得重建 DOM */
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import DocumentView from '@renderer/components/DocumentView.vue'
import { createDocSession } from '@renderer/stores/doc'
import { installFakeBridge } from './helpers/fakeBridge'

function setup(src: string) {
  installFakeBridge()
  const session = createDocSession('/proj/d.codingdoc')
  Object.assign(session.state, {
    source: src, savedSource: src, mode: 'edit', status: 'ready',
    rootResolved: true, rootPath: '/proj', links: {}
  })
  return { session, wrapper: mount(DocumentView, { props: { session } }) }
}

describe('输入光标保持（DECISIONS #93）', () => {
  it('表格单元格输入一个字符后 DOM 文本节点不重建（光标不跳到最前）', async () => {
    const src = '<table><tr><td>abc</td></tr></table>'
    const { session, wrapper } = setup(src)
    await nextTick()
    const td = wrapper.find('td.doc-editable').element as HTMLElement
    const textNode = td.firstChild as Text

    // 模拟用户在光标处输入：直接改文本节点内容，触发 input
    textNode.nodeValue = 'abcd'
    td.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()

    // 源码已写回
    expect(session.state.source).toContain('<td>abcd</td>')
    // DOM 节点保持同一对象——若重建，浏览器的选区会落到块首
    expect(td.firstChild).toBe(textNode)
  })

  it('普通段落输入同样不重建 DOM', async () => {
    const { session, wrapper } = setup('<p>abc</p>')
    await nextTick()
    const p = wrapper.find('p.doc-editable').element as HTMLElement
    const textNode = p.firstChild as Text
    textNode.nodeValue = 'abcd'
    p.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()
    expect(session.state.source).toBe('<p>abcd</p>')
    expect(p.firstChild).toBe(textNode)
  })

  it('连续多次输入都不重建（逐字符累积）', async () => {
    const { session, wrapper } = setup('<table><tr><td>x</td></tr></table>')
    await nextTick()
    const td = wrapper.find('td.doc-editable').element as HTMLElement
    let node = td.firstChild as Text
    for (const ch of ['a', 'b', 'c']) {
      const current = td.firstChild as Text
      current.nodeValue = current.nodeValue + ch
      td.dispatchEvent(new Event('input', { bubbles: true }))
      await nextTick()
      expect(td.firstChild).toBe(current) // 每次都不重建
      node = current
    }
    expect(session.state.source).toContain('<td>xabc</td>')
    void node
  })
})

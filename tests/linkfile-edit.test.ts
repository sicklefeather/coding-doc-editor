// @vitest-environment jsdom
/**
 * linkfile 头部属性编辑 + 可编辑块的视觉修正（用户复核 2026-12-13）
 *
 * 1. 编辑模式可在块头部改「关联哪个文件」（path）/ lang，写回 .codingdoc 标签属性并立即重定位；
 *    阅读模式只读展示，不产生任何编辑控件。
 * 2. 可编辑块点击后不再出现蓝色聚焦竖条；回车分段后的空行不再显示「输入文本…」。
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import DocumentView from '@renderer/components/DocumentView.vue'
import { createDocSession, type DocSession, type EditorMode } from '@renderer/stores/doc'
import type { FileLinkResult } from '@shared/types'
import { installFakeBridge, type FakeBridge } from './helpers/fakeBridge'

const DOC =
  '<h1>标题</h1>\n' +
  '<linkfile readwrite="rw" path="Scripts/Config.js" lang="js" />\n' +
  '<p>尾巴</p>'

const NODE_START = DOC.indexOf('<linkfile')
const KEY = String(NODE_START)

function prepare(mode: EditorMode = 'edit'): { session: DocSession; bridge: FakeBridge } {
  const bridge = installFakeBridge()
  const session = createDocSession('/proj/docs/demo.codingdoc')
  Object.assign(session.state, {
    source: DOC,
    savedSource: DOC,
    mode,
    status: 'ready',
    rootResolved: true,
    rootPath: '/proj',
    links: {},
    fieldEdits: {},
    fileEdits: {},
    codeEdits: {},
    problems: []
  })
  return { session, bridge }
}

function fileLink(content = 'const a = 1'): FileLinkResult {
  return {
    key: KEY,
    kind: 'file',
    ok: true,
    content,
    mtimeMs: 1,
    resolvedPath: '/proj/Scripts/Config.js'
  }
}

beforeEach(() => {
  installFakeBridge()
})

describe('linkfile：编辑模式可改关联的文件', () => {
  it('编辑模式头部有 path 输入框与 lang 下拉，值是标签里的原值', async () => {
    const { session } = prepare('edit')
    const wrapper = mount(DocumentView, { props: { session } })
    await nextTick()

    const path = wrapper.find('input[data-action="linkfile-path"]')
    const lang = wrapper.find('select[data-action="linkfile-lang"]')
    expect(path.exists()).toBe(true)
    expect((path.element as HTMLInputElement).value).toBe('Scripts/Config.js')
    expect(lang.exists()).toBe(true)
    expect((lang.element as HTMLSelectElement).value).toBe('js')
  })

  it('阅读模式只读展示路径，没有任何输入框 / 下拉', async () => {
    const { session } = prepare('read')
    const wrapper = mount(DocumentView, { props: { session } })
    await nextTick()

    expect(wrapper.find('input[data-action="linkfile-path"]').exists()).toBe(false)
    expect(wrapper.find('select[data-action="linkfile-lang"]').exists()).toBe(false)
    expect(wrapper.find('.link-block-head .target').text()).toBe('Scripts/Config.js')
  })

  it('改 path 只替换该标签的开标签，并立即重新定位关联', async () => {
    const { session, bridge } = prepare('edit')
    const wrapper = mount(DocumentView, { props: { session } })
    await nextTick()
    const before = bridge.calls.filter((call) => call === 'loadLinks').length

    const path = wrapper.find('input[data-action="linkfile-path"]')
    ;(path.element as HTMLInputElement).value = 'Scripts/Other.js'
    await path.trigger('change')
    await flushPromises()

    expect(session.state.source).toBe(
      '<h1>标题</h1>\n' +
        '<linkfile readwrite="rw" path="Scripts/Other.js" lang="js" />\n' +
        '<p>尾巴</p>'
    )
    expect(session.state.source.startsWith('<h1>标题</h1>')).toBe(true)
    expect(bridge.calls.filter((call) => call === 'loadLinks').length).toBeGreaterThan(before)
    expect(session.dirty.value).toBe(true)
  })

  it('改 lang 写回 lang 属性', async () => {
    const { session } = prepare('edit')
    const wrapper = mount(DocumentView, { props: { session } })
    await nextTick()

    const lang = wrapper.find('select[data-action="linkfile-lang"]')
    ;(lang.element as HTMLSelectElement).value = 'c#'
    await lang.trigger('change')
    await flushPromises()

    expect(session.state.source).toContain('lang="c#"')
    expect(session.state.source).toContain('path="Scripts/Config.js"')
  })

  it('path 没变化时不产生改动、不重复读取', async () => {
    const { session, bridge } = prepare('edit')
    const wrapper = mount(DocumentView, { props: { session } })
    await nextTick()
    const before = bridge.calls.filter((call) => call === 'loadLinks').length

    await wrapper.find('input[data-action="linkfile-path"]').trigger('change')
    await flushPromises()

    expect(session.state.source).toBe(DOC)
    expect(bridge.calls.filter((call) => call === 'loadLinks').length).toBe(before)
  })

  it('换了文件会丢掉旧文件未保存的内容（不会把旧内容写进新文件）', async () => {
    const { session } = prepare('edit')
    session.state.links = { [KEY]: fileLink('旧内容') }
    mount(DocumentView, { props: { session } })
    await nextTick()

    session.setFileContent(KEY, '改过但没保存')
    expect(session.state.fileEdits[KEY]).toBeTruthy()

    const changed = await session.updateLinkAttrs(NODE_START, { path: 'Scripts/Other.js' })
    expect(changed).toBe(true)
    expect(session.state.fileEdits[KEY]).toBeUndefined()
  })

  it('阅读模式直接调用写回也会被拒绝（三模式边界）', async () => {
    const { session } = prepare('read')
    const changed = await session.updateLinkAttrs(NODE_START, { path: 'Scripts/Other.js' })
    expect(changed).toBe(false)
    expect(session.state.source).toBe(DOC)
  })
})

describe('视觉修正：无蓝色聚焦竖条、无「输入文本…」占位', () => {
  it('样式表里不再有可编辑块的聚焦 box-shadow 与空块占位文案', () => {
    const css = readFileSync(
      resolve(process.cwd(), 'src/renderer/src/styles.css'),
      'utf8'
    )
    expect(css).not.toContain("content: '输入文本…'")
    expect(css).not.toMatch(/\.doc-editable:focus\s*\{[^}]*box-shadow/)
    // 空块仍保留行高，保证回车分段后的新行可点击输入
    expect(css).toMatch(/\.doc-editable:empty\s*\{[^}]*min-height/)
  })
})

// @vitest-environment jsdom
/**
 * 阶段 3 渲染层：linkclass / linkstruct / linkenum 代码块 + 符号表未就绪占位（需求 4.6.4 / 5.6~5.8 / 7.5）
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import DocumentView from '@renderer/components/DocumentView.vue'
import MonacoEditor from '@renderer/components/MonacoEditor.vue'
import { createDocSession, type DocSession, type EditorMode } from '@renderer/stores/doc'
import type { CodeLinkResult, LinkResult } from '@shared/types'
import { installFakeBridge } from './helpers/fakeBridge'

const DOC =
  '<h1>类型</h1>\n' +
  '<linkclass readwrite="rw" name="MyProject.Student" lang="c#" />\n' +
  '<linkstruct readwrite="rw" name="MyProject.ItemDefine" lang="c#" />\n' +
  '<linkenum readwrite="r" name="MyProject.StudentType" lang="c#" />\n' +
  '<p>字段：<linkfield readwrite="rw" name="MyProject.Student.Id" lang="c#" /></p>\n'

function keyOf(tag: string): string {
  return String(DOC.indexOf(`<${tag}`))
}

function prepare(mode: EditorMode = 'edit'): DocSession {
  installFakeBridge()
  const session = createDocSession('/proj/docs/demo.codingdoc')
  session.state.source = DOC
  session.state.savedSource = DOC
  session.state.mode = mode
  session.state.status = 'ready'
  session.state.rootResolved = true
  session.state.rootPath = '/proj'
  session.state.links = {}
  return session
}

function codeResult(key: string, code: string, symbolKind: CodeLinkResult['symbolKind']): CodeLinkResult {
  return {
    key,
    kind: 'code',
    ok: true,
    code,
    symbolKind,
    lang: 'c#',
    mtimeMs: 1,
    resolvedPath: '/proj/Scripts/Types.cs',
    resolvedName: `MyProject.${symbolKind}`
  }
}

function pending(key: string, tag: 'linkclass' | 'linkstruct' | 'linkenum' | 'linkfield', name: string): LinkResult {
  return { key, kind: 'pending', ok: true, tag, name, message: '扫描中' }
}

beforeEach(() => {
  installFakeBridge()
})

describe('代码块关联（linkclass / linkstruct / linkenum）', () => {
  it('已就绪：三个块各显示对应源码，编辑模式 rw 可编辑、r 只读', async () => {
    const session = prepare('edit')
    session.state.links = {
      [keyOf('linkclass')]: codeResult(keyOf('linkclass'), 'public class Student { }', 'class'),
      [keyOf('linkstruct')]: codeResult(keyOf('linkstruct'), 'public struct ItemDefine { }', 'struct'),
      [keyOf('linkenum')]: codeResult(keyOf('linkenum'), 'public enum StudentType { }', 'enum')
    }
    const wrapper = mount(DocumentView, { props: { session } })
    await nextTick()

    const blocks = wrapper.findAll('.code-link')
    expect(blocks).toHaveLength(3)

    const editors = wrapper.findAllComponents(MonacoEditor)
    expect(editors).toHaveLength(3)
    // Monaco 在测试里是桩，按绑定值断言源码内容
    expect(editors[0].props('modelValue')).toBe('public class Student { }')
    expect(editors[1].props('modelValue')).toBe('public struct ItemDefine { }')
    expect(editors[2].props('modelValue')).toBe('public enum StudentType { }')
    // rw 可编辑、r 只读
    expect(editors[0].props('readOnly')).toBe(false)
    expect(editors[1].props('readOnly')).toBe(false)
    expect(editors[2].props('readOnly')).toBe(true)
  })

  it('阅读模式一律只读', async () => {
    const session = prepare('read')
    session.state.links = {
      [keyOf('linkclass')]: codeResult(keyOf('linkclass'), 'public class Student { }', 'class')
    }
    const wrapper = mount(DocumentView, { props: { session } })
    await nextTick()
    expect(wrapper.findComponent(MonacoEditor).props('readOnly')).toBe(true)
  })

  it('找不到 / 种类不符：标红并显示明确文案', async () => {
    const session = prepare('edit')
    session.state.links = {
      [keyOf('linkclass')]: {
        key: keyOf('linkclass'),
        ok: false,
        code: 'kind-mismatch',
        message: '目标符号 MyProject.Student 是 class，不能用 <linkenum> 关联',
        detail: '请改用 linkclass'
      }
    }
    const wrapper = mount(DocumentView, { props: { session } })
    await nextTick()
    expect(wrapper.find('.code-link.error').exists()).toBe(true)
    expect(wrapper.find('.error-title').text()).toContain('不能用')
  })

  it('编辑内容只进待写区，保存前不改文件（手动保存）', async () => {
    const session = prepare('edit')
    session.state.links = {
      [keyOf('linkclass')]: codeResult(keyOf('linkclass'), 'public class Student { }', 'class')
    }
    mount(DocumentView, { props: { session } })
    await nextTick()

    session.setCodeContent(keyOf('linkclass'), 'public class Student { int X; }')
    await nextTick()
    const edit = session.state.codeEdits[keyOf('linkclass')]
    expect(edit?.content).toContain('int X')
    expect(session.dirty.value).toBe(true)
    // 改回原内容则撤销待写
    session.setCodeContent(keyOf('linkclass'), 'public class Student { }')
    expect(session.state.codeEdits[keyOf('linkclass')]).toBeUndefined()
  })
})

describe('符号表未就绪（需求 4.6.4）', () => {
  it('四种关联都显示占位 + 「解析中」，一律只读、不显示值', async () => {
    const session = prepare('edit')
    session.state.links = {
      [keyOf('linkclass')]: pending(keyOf('linkclass'), 'linkclass', 'MyProject.Student'),
      [keyOf('linkstruct')]: pending(keyOf('linkstruct'), 'linkstruct', 'MyProject.ItemDefine'),
      [keyOf('linkenum')]: pending(keyOf('linkenum'), 'linkenum', 'MyProject.StudentType'),
      [keyOf('linkfield')]: pending(keyOf('linkfield'), 'linkfield', 'MyProject.Student.Id')
    }
    const wrapper = mount(DocumentView, { props: { session } })
    await nextTick()

    // 代码块：全限定名占位 + 解析中，没有 Monaco 编辑器
    expect(wrapper.findAll('.code-pending')).toHaveLength(3)
    expect(wrapper.findAll('.code-pending-name')[0].text()).toBe('MyProject.Student')
    expect(wrapper.findAll('.badge.pending')).toHaveLength(3)
    expect(wrapper.findAllComponents(MonacoEditor)).toHaveLength(0)

    // 字段胶囊：只读占位，没有输入框
    expect(wrapper.find('input.chip-input').exists()).toBe(false)
    expect(wrapper.find('.link-chip.scanning').text()).toContain('解析中')
    expect(wrapper.text()).not.toContain('public class Student { }')
  })

  it('未就绪不是错误：不标红、没有错误文案', async () => {
    const session = prepare('edit')
    session.state.links = {
      [keyOf('linkclass')]: pending(keyOf('linkclass'), 'linkclass', 'MyProject.Student')
    }
    const wrapper = mount(DocumentView, { props: { session } })
    await nextTick()
    expect(wrapper.find('.code-link.error').exists()).toBe(false)
    expect(wrapper.find('.error-title').exists()).toBe(false)
  })

  it('扫描完成（pending → code）后自动变成可编辑控件', async () => {
    const session = prepare('edit')
    session.state.links = {
      [keyOf('linkclass')]: pending(keyOf('linkclass'), 'linkclass', 'MyProject.Student')
    }
    const wrapper = mount(DocumentView, { props: { session } })
    await nextTick()
    expect(wrapper.find('.code-pending').exists()).toBe(true)

    session.state.links = {
      [keyOf('linkclass')]: codeResult(keyOf('linkclass'), 'public class Student { }', 'class')
    }
    await nextTick()
    expect(wrapper.find('.code-pending').exists()).toBe(false)
    expect(wrapper.findComponent(MonacoEditor).props('readOnly')).toBe(false)
  })
})

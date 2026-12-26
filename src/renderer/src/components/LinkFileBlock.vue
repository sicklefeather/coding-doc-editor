<script setup lang="ts">
/**
 * linkfile 块（需求 5.5 / 7.3）
 * readwrite="rw" 时可编辑，保存后用文档中的内容**整文件覆盖**目标文件；
 * readwrite="r" 时只读展示，绝不写回。
 *
 * 编辑模式头部可直接改 path / lang（改的是 .codingdoc 里的标签属性），
 * 改完立即重新定位关联；阅读模式只展示路径，不提供任何编辑控件。
 */
import { computed } from 'vue'
import type { DocElement } from '@shared/types'
import { getAttr } from '@shared/doc/parser'
import { useDocSession } from '@renderer/stores/docContext'
import MonacoEditor from './MonacoEditor.vue'
import ResourceContextMenu from './ResourceContextMenu.vue'
import { useResourceMenu } from '@renderer/composables/resourceMenu'

const props = defineProps<{ node: DocElement }>()
const session = useDocSession()
const { menu: resourceMenu, openMenu, closeMenu } = useResourceMenu()
const { state } = session

const linkKey = computed(() => String(props.node.start))
const request = computed(() => session.requestMap.value[linkKey.value])
const readwrite = computed(() => (getAttr(props.node, 'readwrite') === 'rw' ? 'rw' : 'r'))
/** 头部输入框用标签里的原值（request 可能还没读到 / 路径刚刚失效） */
const pathAttr = computed(() => getAttr(props.node, 'path')?.trim() ?? '')
const langAttr = computed(() => getAttr(props.node, 'lang')?.trim() ?? '')
const path = computed(() => request.value?.path ?? pathAttr.value)
const lang = computed(() => request.value?.lang ?? 'js')

const file = computed(() => {
  const result = state.links[linkKey.value]
  if (!result || !result.ok || result.kind !== 'file') return null
  return result
})

const loading = computed(() => !state.links[linkKey.value] && state.loadingLinks)

const error = computed(() => {
  const result = state.links[linkKey.value]
  return result && !result.ok ? result : null
})

const edit = computed(() => state.fileEdits[linkKey.value])
const content = computed(() => edit.value?.content ?? file.value?.content ?? '')

const height = computed(() => {
  const lines = content.value.split('\n').length
  return `${Math.min(560, Math.max(160, lines * 20 + 28))}px`
})

function onUpdate(value: string) {
  session.setFileContent(linkKey.value, value)
}

function onPath(event: Event): void {
  const value = (event.target as HTMLInputElement).value.trim()
  void session.updateLinkAttrs(props.node.start, { path: value || null })
}

function onLang(event: Event): void {
  const value = (event.target as HTMLSelectElement).value.trim()
  void session.updateLinkAttrs(props.node.start, { lang: value || null })
}
</script>

<template>
  <div
    class="link-block"
    :class="{ error: Boolean(error) }"
    @contextmenu.prevent="openMenu($event, path)"
  >
    <div class="link-block-head">
      <span class="tag">linkfile</span>
      <template v-if="session.editing.value">
        <input
          class="linkfile-path"
          data-action="linkfile-path"
          :value="pathAttr"
          placeholder="path（如 Scripts/Config.js）"
          title="关联哪个文件：改动写回 .codingdoc 的 path 属性并立即重新读取；换文件会丢弃该块未保存的内容"
          spellcheck="false"
          @change="onPath"
          @keydown.stop
        />
        <select
          class="linkfile-lang"
          data-action="linkfile-lang"
          :value="langAttr"
          title="代码语言（写回 lang 属性）"
          @change="onLang"
          @keydown.stop
        >
          <option value="">（未指定）</option>
          <option value="js">js</option>
          <option value="ts">ts</option>
          <option value="c#">c#</option>
        </select>
      </template>
      <span v-else class="target">{{ path }}</span>
      <span class="spacer" />
      <span v-if="file" class="badge" :class="readwrite === 'rw' ? 'rw' : 'ro'">
        {{ readwrite === 'rw' ? '读写' : '只读' }}
      </span>
      <span v-if="edit" class="pending-mark" title="有未保存的修改" />
      <span v-if="lang" class="docs-note">{{ lang }}</span>
    </div>

    <div class="link-block-body">
      <div v-if="loading" class="field-hint">读取中…</div>
      <template v-else-if="error">
        <div class="error-title">{{ error.message }}</div>
        <div v-if="error.detail" class="error-detail">{{ error.detail }}</div>
      </template>
      <MonacoEditor
        v-else-if="file"
        :model-value="content"
        :language="lang"
        :read-only="readwrite === 'r' || !session.editing.value"
        :height="height"
        @update:model-value="onUpdate"
      />
    </div>
    <ResourceContextMenu v-if="resourceMenu" v-bind="resourceMenu" @close="closeMenu" />
  </div>
</template>

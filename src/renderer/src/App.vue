<script setup lang="ts">
/**
 * 工作区外壳（需求 4.8）：工具栏 + 活动栏 + 侧边栏 + 编辑器组 + 状态栏
 */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useWorkspace } from './stores/workspace'
import type { EditorMode } from './stores/doc'
import ActivityBar from './components/workspace/ActivityBar.vue'
import SidebarExplorer from './components/workspace/SidebarExplorer.vue'
import SidebarOutline from './components/workspace/SidebarOutline.vue'
import EditorGroup from './components/workspace/EditorGroup.vue'
import SettingsWindow from './components/SettingsWindow.vue'
import { settingsWindowOpen } from './stores/settingsWindow'
import { useTheme } from './stores/theme'
import { markdownToTags } from '@shared/doc/markdown'
import { THEME_VARIABLES, type ThemeMode, type ThemePalette } from '@shared/theme'

const ws = useWorkspace()
const theme = useTheme()
const themePalette = theme.palette

const activeDoc = ws.activeDoc
const mode = computed(() => activeDoc.value?.state.mode ?? 'read')
const docPath = computed(() => activeDoc.value?.state.path ?? '')
const problems = computed(() => activeDoc.value?.state.problems ?? [])
const toast = computed(() => {
  const fromDoc = activeDoc.value?.state.toast ?? ''
  return fromDoc || ws.state.toast
})

const dirtyLabel = computed(() => {
  const count = ws.dirtyDocs.value.length
  if (count === 0) return '已保存'
  return count > 1 ? `${count} 个文档有未保存改动` : '有未保存的改动'
})

const saveEnabled = computed(
  () => Boolean(activeDoc.value?.dirty.value) && !ws.state.busy
)

const disposers: Array<() => void> = []

onMounted(async () => {
  await theme.init()
  disposers.push(
    window.codingdoc.onMenuAction((action) => {
      void ws.handleMenuAction(action)
    })
  )
  disposers.push(
    window.codingdoc.onCloseRequested(() => {
      void ws.handleCloseRequest()
    })
  )
  disposers.push(
    window.codingdoc.onOpenPaths((paths) => {
      for (const path of paths) {
        void ws.openPath(path, /\.codingdoc$/i.test(path) ? 'doc' : 'code')
      }
    })
  )
  disposers.push(
    window.codingdoc.onIndexReady((root) => {
      void ws.handleIndexReady(root)
    })
  )
  await ws.init()
})

onBeforeUnmount(() => {
  while (disposers.length > 0) disposers.pop()?.()
})

/* 侧边栏宽度拖拽 */
const resizing = ref(false)

function startResize(event: MouseEvent) {
  event.preventDefault()
  resizing.value = true
  const move = (e: MouseEvent) => ws.setSidebarWidth(e.clientX - 52)
  const stop = () => {
    resizing.value = false
    window.removeEventListener('mousemove', move)
    window.removeEventListener('mouseup', stop)
  }
  window.addEventListener('mousemove', move)
  window.addEventListener('mouseup', stop)
}

function onOpen() {
  void ws.openDocumentDialog()
}

function onOpenFolder() {
  void ws.openFolderDialog()
}

function onNew() {
  void ws.newDocument()
}

async function onImportMarkdown(): Promise<void> {
  const doc = activeDoc.value
  if (!doc) return
  const result = await window.codingdoc.readMarkdownFile()
  if (!result.ok || !result.text) {
    if (result.message) ws.state.toast = result.message
    return
  }
  doc.insertSnippet(markdownToTags(result.text), null)
  ws.state.toast = 'Markdown 已转换为统一标签'
}

function onSave() {
  void ws.saveActive()
}

function onChangeRoot() {
  void activeDoc.value?.changeRoot()
}

function setMode(next: EditorMode) {
  ws.setMode(next)
}

async function onThemeMode(event: Event): Promise<void> {
  await theme.setMode((event.target as HTMLSelectElement).value as ThemeMode)
}

async function onThemeVariable(name: keyof ThemePalette, event: Event): Promise<void> {
  await theme.setVariable(name, (event.target as HTMLInputElement).value)
}
</script>

<template>
  <div class="app-shell" :class="{ resizing }">
    <header class="toolbar">
      <button class="btn" @click="onNew">新建</button>
      <button class="btn" @click="onOpen">打开</button>
      <button class="btn" data-action="open-folder" @click="onOpenFolder">打开文件夹</button>
      <button
        class="btn primary"
        :class="{ dirty: saveEnabled }"
        :disabled="!saveEnabled"
        @click="onSave"
      >
        保存
      </button>
      <button class="btn" data-action="import-markdown" @click="onImportMarkdown">导入 Markdown</button>

      <label class="theme-switch">
        主题
        <select data-action="theme-mode" :value="theme.state.mode" @change="onThemeMode">
          <option value="light">浅色</option>
          <option value="dark">深色</option>
          <option value="custom">自定义</option>
        </select>
      </label>
      <details v-if="theme.state.mode === 'custom'" class="theme-custom">
        <summary>配色</summary>
        <label v-for="name in THEME_VARIABLES" :key="name">
          ${{ name }}
          <input
            type="color"
            :data-theme-variable="name"
            :value="themePalette[name]"
            @change="onThemeVariable(name, $event)"
          />
        </label>
      </details>

      <div v-if="activeDoc" class="segmented">
        <button
          :class="{ active: mode === 'source' }"
          data-mode="source"
          @click="setMode('source')"
        >
          源代码模式
        </button>
        <button :class="{ active: mode === 'edit' }" data-mode="edit" @click="setMode('edit')">
          编辑模式
        </button>
        <button :class="{ active: mode === 'read' }" data-mode="read" @click="setMode('read')">
          阅读模式
        </button>
      </div>

      <span class="toolbar-spacer" />

      <div
        v-if="activeDoc"
        class="root-chip"
        :class="{ fallback: activeDoc.state.rootIsFallback }"
        :title="activeDoc.state.rootPath ?? ''"
      >
        <span>项目根</span>
        <span class="path">{{ activeDoc.state.rootPath ?? '未设置' }}</span>
      </div>
      <button v-if="activeDoc" class="btn" @click="onChangeRoot">修改</button>
    </header>

    <div class="workspace">
      <ActivityBar />

      <div
        v-if="!ws.state.sidebar.collapsed"
        class="sidebar"
        :style="{ width: `${ws.state.sidebar.width}px` }"
      >
        <SidebarExplorer v-if="ws.state.sidebar.view === 'explorer'" />
        <SidebarOutline v-else />
        <div class="sidebar-resizer" @mousedown="startResize" />
      </div>

      <div class="editor-area" :class="`dir-${ws.state.layout.direction}`">
        <EditorGroup
          v-for="(group, index) in ws.state.layout.groups"
          :key="group.id"
          :group="group"
          :index="index"
        />
      </div>
    </div>

    <div v-if="problems.length > 0" class="problems">
      <h4>需要处理（{{ problems.length }}）</h4>
      <ul>
        <li v-for="(problem, index) in problems" :key="index">{{ problem }}</li>
      </ul>
    </div>

    <footer class="statusbar">
      <span>
        <span
          class="dot"
          :class="{ pending: ws.anyDirty.value, error: problems.length > 0 }"
        />
        {{ dirtyLabel }}
      </span>
      <span class="grow">{{ docPath || '未打开文档' }}</span>
      <span v-if="activeDoc?.state.rootIsFallback">项目根：兜底（文档所在目录）</span>
      <span v-if="activeDoc?.state.rootPath && !activeDoc.state.rootIsFallback">
        项目根：{{ activeDoc.state.rootPath }}
      </span>
      <span v-if="toast">{{ toast }}</span>
    </footer>

    <SettingsWindow v-if="settingsWindowOpen" />
  </div>
</template>

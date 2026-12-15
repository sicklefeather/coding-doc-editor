<script setup lang="ts">
/**
 * 资源管理器侧边栏（需求 4.8.2）
 * 树由主进程扫描返回；这里只渲染 + 处理点击。白名单 / 排除目录可在下方设置面板里改。
 */
import { computed, ref } from 'vue'
import type { ExternalApp } from '@shared/external'
import { useWorkspace } from '@renderer/stores/workspace'
import ExplorerTreeNode from './ExplorerTreeNode.vue'

const ws = useWorkspace()

const showSettings = ref(false)
const includeText = ref('')
const excludeText = ref('')
const saving = ref(false)
const apps = ref<ExternalApp[]>([])

const tree = computed(() => ws.state.tree)
const hasTabs = computed(() => Object.keys(ws.state.docs).length > 0 || Object.keys(ws.state.code).length > 0)
/** 只打开文件夹、没打开任何文档时也要渲染目录树（需求 4.8.2） */
const hasRoots = computed(() => hasTabs.value || ws.state.openedFolders.length > 0)

async function openSettings() {
  includeText.value = ws.state.settings.includeGlobs.join('\n')
  excludeText.value = ws.state.settings.excludeDirs.join('\n')
  const config = await window.codingdoc.getExternalApps()
  apps.value = config.apps.map((app) => ({ ...app, extensions: [...app.extensions] }))
  showSettings.value = true
}

function addApp() {
  apps.value.push({ id: `app-${Date.now()}`, name: '', command: '', args: '{path}', extensions: [] })
}

function removeApp(index: number) {
  apps.value.splice(index, 1)
}

function appExtensions(app: ExternalApp): string {
  return app.extensions.join(',')
}

function setAppExtensions(app: ExternalApp, event: Event) {
  app.extensions = (event.target as HTMLInputElement).value
    .split(',')
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean)
}

async function saveSettings() {
  saving.value = true
  try {
    const split = (value: string) =>
      value
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
    await ws.updateSettings({
      includeGlobs: split(includeText.value),
      excludeDirs: split(excludeText.value)
    })
    await window.codingdoc.saveExternalApps({ apps: apps.value })
    showSettings.value = false
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <section class="sidebar-panel">
    <header class="sidebar-head">
      <span class="sidebar-title">资源管理器</span>
      <button class="icon-btn" title="刷新" data-action="refresh-tree" @click="ws.refreshTree()">
        <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true">
          <path
            d="M19 12a7 7 0 1 1-2.1-5M19 4v5h-5"
            fill="none"
            stroke="currentColor"
            stroke-width="1.8"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
        </svg>
      </button>
      <button class="icon-btn" title="白名单设置" data-action="explorer-settings" @click="openSettings">
        <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true">
          <path
            d="M5 7h14M5 12h14M5 17h14"
            fill="none"
            stroke="currentColor"
            stroke-width="1.8"
            stroke-linecap="round"
          />
          <circle cx="9" cy="7" r="2" fill="currentColor" />
          <circle cx="15" cy="12" r="2" fill="currentColor" />
          <circle cx="10" cy="17" r="2" fill="currentColor" />
        </svg>
      </button>
    </header>

    <div class="sidebar-body">
      <div v-if="!hasRoots" class="sidebar-empty">还没有打开文档或文件夹。打开 / 新建文档，或用顶部「打开文件夹」添加目录。</div>
      <div v-else-if="ws.state.treeLoading && tree.length === 0" class="sidebar-empty">读取目录…</div>
      <div v-else-if="ws.state.treeError" class="sidebar-empty error">{{ ws.state.treeError }}</div>
      <div v-else-if="tree.length === 0" class="sidebar-empty">目录里没有可显示的文件（.codingdoc 或白名单文件），可在白名单设置里添加类型。</div>

      <template v-else>
        <ExplorerTreeNode v-for="root in tree" :key="root.path" :node="root" :depth="0" />
        <div v-if="ws.state.treeTruncated" class="sidebar-hint">
          目录文件太多，已截断显示；可收紧白名单或排除目录。
        </div>
      </template>
    </div>

    <div v-if="showSettings" class="explorer-settings">
      <div class="settings-title">白名单 / 排除目录</div>
      <label class="settings-field">
        <span>显示的文件（glob，每行一条）</span>
        <textarea v-model="includeText" rows="4" spellcheck="false" data-field="include-globs" />
      </label>
      <label class="settings-field">
        <span>跳过的目录（每行一条）</span>
        <textarea v-model="excludeText" rows="4" spellcheck="false" data-field="exclude-dirs" />
      </label>
      <div class="settings-title external-apps-title">
        外部程序（右键「打开方式」）
        <button class="btn" data-action="add-external-app" @click="addApp">新增</button>
      </div>
      <div v-for="(app, index) in apps" :key="app.id" class="external-app-row" :data-app-index="index">
        <input v-model="app.name" placeholder="名称，如 Photoshop" :data-field="`app-name-${index}`" />
        <input v-model="app.command" placeholder="命令或可执行路径" :data-field="`app-command-${index}`" />
        <input v-model="app.args" placeholder="{path}" :data-field="`app-args-${index}`" />
        <input
          :value="appExtensions(app)"
          placeholder=".png,.psd"
          :data-field="`app-ext-${index}`"
          @change="setAppExtensions(app, $event)"
        />
        <button class="btn" :data-action="`remove-external-app-${index}`" @click="removeApp(index)">删除</button>
      </div>
      <small class="settings-hint">参数模板用 {path} 表示文件绝对路径；同一扩展名可配置多个程序。</small>

      <div class="settings-actions">
        <button class="btn" @click="showSettings = false">取消</button>
        <button class="btn primary" :disabled="saving" data-action="save-settings" @click="saveSettings">
          保存
        </button>
      </div>
    </div>
  </section>
</template>

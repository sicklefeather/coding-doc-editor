<script setup lang="ts">
/**
 * 设置窗口（DECISIONS #112）：渲染进程内的模态窗口，承载白名单 / 媒体导入目录 / 外部程序。
 * 从 ActivityBar 左下角齿轮打开；不再嵌在侧边栏里当悬浮面板。
 */
import { onBeforeUnmount, onMounted, ref } from 'vue'
import type { ExternalApp } from '@shared/external'
import { useWorkspace } from '@renderer/stores/workspace'
import { closeSettingsWindow } from '@renderer/stores/settingsWindow'

const ws = useWorkspace()

const includeText = ref('')
const excludeText = ref('')
const mediaDirText = ref('images')
const saving = ref(false)
const saveError = ref('')
const apps = ref<ExternalApp[]>([])

function requestClose(): void { closeSettingsWindow() }

function onKey(event: KeyboardEvent): void { if (event.key === 'Escape') requestClose() }
onMounted(() => {
  includeText.value = ws.state.settings.includeGlobs.join('\n')
  excludeText.value = ws.state.settings.excludeDirs.join('\n')
  mediaDirText.value = ws.state.settings.mediaDir ?? 'images'
  void window.codingdoc.getExternalApps().then((config) => {
    apps.value = config.apps.map((app) => ({ ...app, extensions: [...app.extensions] }))
  })
  document.addEventListener('keydown', onKey)
})
onBeforeUnmount(() => document.removeEventListener('keydown', onKey))

function addApp(): void {
  apps.value.push({ id: `app-${Date.now()}`, name: '', command: '', args: '', extensions: [] })
}
function removeApp(index: number): void { apps.value.splice(index, 1) }
function appExtensions(app: ExternalApp): string { return app.extensions.join(',') }
function setAppExtensions(app: ExternalApp, event: Event): void {
  app.extensions = (event.target as HTMLInputElement).value
    .split(',').map((item) => item.trim().toLowerCase()).filter(Boolean)
}

/** 点「选择…」挑 exe，自动填程序路径；drawio 顺带补默认名称与扩展名（DECISIONS #132） */
async function pickAppCommand(index: number): Promise<void> {
  const path = await window.codingdoc.chooseExternalApp()
  const app = apps.value[index]
  if (!path || !app) return
  app.command = path
  if (/drawio/i.test(path)) {
    if (!app.name.trim()) app.name = 'drawio'
    if (!app.extensions.length) app.extensions = ['.png', '.svg']
  } else if (!app.name.trim()) {
    app.name = path.split(/[\\/]/).pop()?.replace(/\.[^.]+$/, '') ?? ''
  }
}

async function saveSettings(): Promise<void> {
  saving.value = true
  try {
    const split = (value: string) =>
      value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
    await ws.updateSettings({
      includeGlobs: split(includeText.value),
      excludeDirs: split(excludeText.value),
      mediaDir: mediaDirText.value.trim() || 'images'
    })
    // apps.value 是 Vue reactive Proxy，跨 Electron IPC 必须转纯对象（DECISIONS #133）
    await window.codingdoc.saveExternalApps({ apps: JSON.parse(JSON.stringify(apps.value)) as ExternalApp[] })
    requestClose()
  } catch (error) {
    saveError.value = `保存失败：${(error as Error).message}`
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <div class="modal-backdrop" @mousedown.self="requestClose">
    <section class="settings-window" role="dialog" aria-modal="true" aria-label="设置">
      <header class="settings-window-head">
        <span class="settings-window-title">设置</span>
        <button class="settings-window-close" title="关闭" data-action="close-settings" @click="requestClose">×</button>
      </header>
      <div class="settings-window-body">
        <h3 class="settings-section">白名单 / 排除目录</h3>
        <label class="settings-field">
          <span>显示的文件（glob，每行一条）</span>
          <textarea v-model="includeText" rows="8" spellcheck="false" data-field="include-globs" />
        </label>
        <label class="settings-field">
          <span>跳过的目录（每行一条）</span>
          <textarea v-model="excludeText" rows="4" spellcheck="false" data-field="exclude-dirs" />
        </label>
        <label class="settings-field">
          <span>媒体导入目录（项目外图片复制到这里，相对项目根）</span>
          <input v-model="mediaDirText" placeholder="images" spellcheck="false" data-field="media-dir" />
        </label>

        <h3 class="settings-section">
          外部程序（右键「打开方式」）
          <button class="btn" data-action="add-external-app" @click="addApp">新增</button>
        </h3>
        <div v-for="(app, index) in apps" :key="app.id" class="external-app-row" :data-app-index="index">
          <input v-model="app.name" placeholder="名称，如 drawio" :data-field="`app-name-${index}`" />
          <div class="external-app-command">
            <input v-model="app.command" placeholder="点右侧「选择…」挑程序" :data-field="`app-command-${index}`" />
            <button type="button" class="btn" :data-action="`pick-app-command-${index}`" @click="pickAppCommand(index)">选择…</button>
          </div>
          <input
            :value="appExtensions(app)" placeholder=".png,.svg"
            :data-field="`app-ext-${index}`" @change="setAppExtensions(app, $event)"
          />
          <button class="btn" :data-action="`remove-external-app-${index}`" @click="removeApp(index)">删除</button>
        </div>
        <small class="settings-hint">「选择…」直接挑 exe 文件（免安装版也支持）；打开时会自动把当前右键的文件路径传给程序，无需填参数；drawio 的扩展名填 .png,.svg，同一扩展名可配多个程序。</small>
      </div>
      <footer class="settings-window-foot">
        <small v-if="saveError" class="settings-error">{{ saveError }}</small>
        <span class="grow" />
        <button class="btn" @click="requestClose">取消</button>
        <button class="btn primary" :disabled="saving" data-action="save-settings" @click="saveSettings">保存</button>
      </footer>
    </section>
  </div>
</template>

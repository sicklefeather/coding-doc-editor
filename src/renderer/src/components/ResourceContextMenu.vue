<script setup lang="ts">
/** 资源右键菜单（需求 8.1.2 / 8.1.4）：智能识别项 → 打开方式 ▸ → 系统默认打开 */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { appsForExtension, type ExternalApp } from '@shared/external'
import { useDocSession } from '@renderer/stores/docContext'

const props = defineProps<{ x: number; y: number; value: string; base?: string }>()
const emit = defineEmits<{ (event: 'close'): void }>()
const session = useDocSession()

const apps = ref<ExternalApp[]>([])
const isDrawio = ref(false)
const info = ref('')
const submenu = ref(false)

const drawioApp = computed(() => apps.value.find((app) => /drawio/i.test(`${app.name} ${app.command}`)))

async function open(appId?: string): Promise<void> {
  const result = await window.codingdoc.openExternal({
    projectRoot: session.state.rootPath ?? '',
    value: props.value,
    base: props.base,
    appId
  })
  if (!result.ok) session.state.toast = result.message ?? '打开失败'
  emit('close')
}

function onOutside(event: MouseEvent): void {
  if (!(event.target as HTMLElement).closest('.resource-menu')) emit('close')
}

onMounted(async () => {
  document.addEventListener('mousedown', onOutside, true)
  document.addEventListener('contextmenu', onOutside, true)
  try {
    const config = await window.codingdoc.getExternalApps()
    const detail = await window.codingdoc.resourceInfo({
      projectRoot: session.state.rootPath ?? '',
      value: props.value,
      base: props.base
    })
    apps.value = appsForExtension(config, props.value)
    isDrawio.value = detail.isDrawio === true
    info.value = detail.message ?? ''
  } catch (error) {
    info.value = (error as Error).message
  }
})

onBeforeUnmount(() => {
  document.removeEventListener('mousedown', onOutside, true)
  document.removeEventListener('contextmenu', onOutside, true)
})
</script>

<template>
  <div class="resource-menu" :style="{ left: `${props.x}px`, top: `${props.y}px` }">
    <button v-if="isDrawio" type="button" data-action="open-drawio" @click="open(drawioApp?.id)">
      使用 drawio 打开
    </button>
    <div v-if="isDrawio" class="resource-menu-sep" />
    <div class="resource-submenu" @mouseenter="submenu = true" @mouseleave="submenu = false">
      <button type="button" data-action="open-with">打开方式 ▸</button>
      <div v-if="submenu" class="resource-menu resource-menu-children">
        <button v-for="app in apps" :key="app.id" type="button" :data-app-id="app.id" @click="open(app.id)">
          {{ app.name }}
        </button>
        <div class="resource-menu-sep" />
        <button type="button" data-action="open-system" @click="open('system')">系统默认打开</button>
      </div>
    </div>
    <div class="resource-menu-sep" />
    <button type="button" data-action="open-system-direct" @click="open('system')">系统默认打开</button>
    <small v-if="info" class="resource-menu-info">{{ info }}</small>
  </div>
</template>

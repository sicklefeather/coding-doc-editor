<script setup lang="ts">
/**
 * 资源右键菜单（需求 8.1.2 / 8.1.4）：Windows 风格层级菜单——
 * 一列文字项 + 子菜单（▸）+ 当前项打勾（✓）；带「…」的项才弹输入（DECISIONS #105/#106）。
 */
import { nextTick, computed, onBeforeUnmount, onMounted, ref } from 'vue'
import type { DocElement } from '@shared/types'
import { getAttr } from '@shared/doc/parser'
import { parentDir } from '@shared/workspace/paths'
import { appsForExtension, DRAWIO_APP_ID, type ExternalApp } from '@shared/external'
import { useDocSession } from '@renderer/stores/docContext'
import { clampMenuPos } from '@renderer/dom/menuPosition'

const props = defineProps<{
  x: number
  y: number
  value: string
  base?: string
  /** 传入媒体标签（img/audio/video）时，编辑模式可调整尺寸 / 对齐 / 图注 */
  node?: DocElement
}>()
const emit = defineEmits<{ (event: 'close'): void; (event: 'change-file'): void }>()
const session = useDocSession()

const apps = ref<ExternalApp[]>([])
const isDrawio = ref(false)
const info = ref('')
const menuEl = ref<HTMLElement | null>(null)
const pos = ref({ left: props.x, top: props.y, ready: false })
const openSub = ref<string | null>(null) // 'align' | 'size' | 'caption' | 'openwith'

const root = computed(() => session.state.rootPath || parentDir(session.state.path))
const mediaEditable = computed(() => Boolean(props.node && session.editing.value))

/** 宽度预设（DECISIONS #108） */
const WIDTH_PRESETS = ['20%', '25%', '40%', '50%', '60%', '75%', '80%', '100%']

function attr(name: string): string {
  return props.node ? (getAttr(props.node, name) ?? '') : ''
}
const width = computed(() => attr('width'))
const align = computed(() => attr('align') || 'center')
const caption = computed(() => attr('caption'))

/** 改媒体属性写回 .codingdoc（一次修改一步撤销）；null 表示删除该属性。菜单保持打开便于连改。 */
async function setAttrs(patch: Record<string, string | null>): Promise<void> {
  if (!props.node) return
  await session.updateElementAttrs(props.node.start, patch)
}
function choose(patch: Record<string, string | null>): void {
  void setAttrs(patch)
  openSub.value = null
}

/** 带「…」的项：弹原生输入对话框（Windows 惯例，需要键盘输入才弹） */
function ask(name: 'width' | 'height' | 'caption'): void {
  const label = name === 'caption' ? '图注' : name === 'width' ? '宽度（如 320 或 50%）' : '高度（如 240 或 50%）'
  const input = window.prompt(label, attr(name))
  openSub.value = null
  if (input === null) return // 取消
  const raw = input.trim()
  if (name === 'caption') { choose({ caption: raw || null }); return }
  if (!raw) { choose({ [name]: null }); return }
  if (/^\d+(?:\.\d+)?(?:px|%)?$/.test(raw)) choose({ [name]: raw })
  else session.state.toast = `${name === 'width' ? '宽度' : '高度'}只能是像素或百分比，如 320 / 50%`
}

/** 子菜单展开：hover 或点击主项都可触发；再点一次收起（hover 不关闭，避免移到子项的空隙闪退） */
function toggleSub(name: string): void {
  openSub.value = openSub.value === name ? null : name
}

function changeFile(): void {
  openSub.value = null
  emit('change-file')
}

async function open(appId?: string): Promise<void> {
  const result = await window.codingdoc.openExternal({
    projectRoot: root.value,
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
function onKey(event: KeyboardEvent): void {
  if (event.key === 'Escape') emit('close')
}

/** 挂载后按实际尺寸定位，靠边翻转（与表格右键菜单同一套边界逻辑，DECISIONS #98） */
async function place(): Promise<void> {
  await nextTick()
  const el = menuEl.value
  if (!el) return
  const { left, top } = clampMenuPos(
    props.x, props.y, el.offsetWidth, el.offsetHeight, window.innerWidth, window.innerHeight
  )
  pos.value = { left, top, ready: true }
}

onMounted(async () => {
  void place()
  document.addEventListener('mousedown', onOutside, true)
  document.addEventListener('contextmenu', onOutside, true)
  document.addEventListener('keydown', onKey)
  try {
    const config = await window.codingdoc.getExternalApps()
    const detail = await window.codingdoc.resourceInfo({
      projectRoot: root.value,
      value: props.value,
      base: props.base
    })
    const configured = appsForExtension(config, props.value)
    const detected = appsForExtension({ apps: config.detected ?? [] }, props.value)
    const seen = new Set(configured.map((item) => item.name.toLowerCase()))
    apps.value = [...configured, ...detected.filter((item) => !seen.has(item.name.toLowerCase()))]
    isDrawio.value = detail.isDrawio === true
    info.value = detail.message ?? ''
  } catch (error) {
    info.value = (error as Error).message
  }
})

onBeforeUnmount(() => {
  document.removeEventListener('mousedown', onOutside, true)
  document.removeEventListener('contextmenu', onOutside, true)
  document.removeEventListener('keydown', onKey)
})
</script>

<template>
  <div
    ref="menuEl"
    class="resource-menu"
    :style="{ left: `${pos.left}px`, top: `${pos.top}px`, visibility: pos.ready ? 'visible' : 'hidden' }"
  >
    <template v-if="mediaEditable">
      <!-- 对齐 ▸ -->
      <div class="resource-submenu" @mouseenter="openSub = 'align'">
        <button type="button" data-action="align-menu" :class="{ 'sub-open': openSub === 'align' }" @click="toggleSub('align')">对齐 ▸</button>
        <div v-if="openSub === 'align'" class="resource-menu resource-menu-children">
          <button type="button" data-action="align-left" :class="{ checked: align === 'left' }" @click="choose({ align: 'left' })">
            <span class="rm-check">{{ align === 'left' ? '✓' : '' }}</span>左对齐
          </button>
          <button type="button" data-action="align-center" :class="{ checked: align === 'center' }" @click="choose({ align: 'center' })">
            <span class="rm-check">{{ align === 'center' ? '✓' : '' }}</span>居中
          </button>
          <button type="button" data-action="align-right" :class="{ checked: align === 'right' }" @click="choose({ align: 'right' })">
            <span class="rm-check">{{ align === 'right' ? '✓' : '' }}</span>右对齐
          </button>
        </div>
      </div>

      <!-- 大小 ▸ -->
      <div class="resource-submenu" @mouseenter="openSub = 'size'">
        <button type="button" data-action="size-menu" :class="{ 'sub-open': openSub === 'size' }" @click="toggleSub('size')">大小 ▸</button>
        <div v-if="openSub === 'size'" class="resource-menu resource-menu-children">
          <button
            v-for="preset in WIDTH_PRESETS" :key="preset"
            type="button" :data-action="`width-${preset.replace('%', '')}`"
            :class="{ checked: width === preset }" @click="choose({ width: preset })"
          >
            <span class="rm-check">{{ width === preset ? '✓' : '' }}</span>宽度 {{ preset }}
          </button>
          <button type="button" data-action="size-clear" @click="choose({ width: null, height: null })">
            <span class="rm-check" />原始尺寸
          </button>
          <div class="resource-menu-sep" />
          <button type="button" data-action="width-custom" @click="ask('width')"><span class="rm-check" />自定义宽度…</button>
          <button type="button" data-action="height-custom" @click="ask('height')"><span class="rm-check" />自定义高度…</button>
        </div>
      </div>

      <!-- 图注 ▸ -->
      <div class="resource-submenu" @mouseenter="openSub = 'caption'">
        <button type="button" data-action="caption-menu" :class="{ 'sub-open': openSub === 'caption' }" @click="toggleSub('caption')">图注 ▸</button>
        <div v-if="openSub === 'caption'" class="resource-menu resource-menu-children">
          <button type="button" data-action="caption-set" @click="ask('caption')"><span class="rm-check" />设置图注…</button>
          <button type="button" data-action="caption-clear" :disabled="!caption" @click="choose({ caption: null })">
            <span class="rm-check" />清除图注
          </button>
        </div>
      </div>

      <button type="button" data-action="change-media" @click="changeFile">更换文件…</button>
      <div class="resource-menu-sep" />
    </template>

    <button v-if="isDrawio" type="button" data-action="open-drawio" @click="open(DRAWIO_APP_ID)">
      使用 drawio 打开
    </button>
    <div v-if="isDrawio" class="resource-menu-sep" />
    <div class="resource-submenu" @mouseenter="openSub = 'openwith'">
      <button type="button" data-action="open-with" :class="{ 'sub-open': openSub === 'openwith' }" @click="toggleSub('openwith')">打开方式 ▸</button>
      <div v-if="openSub === 'openwith'" class="resource-menu resource-menu-children">
        <button v-for="app in apps" :key="app.id" type="button" :data-app-id="app.id" @click="open(app.id)">
          {{ app.name }}
        </button>
        <div class="resource-menu-sep" />
        <button type="button" data-action="open-system" @click="open('system')">系统默认打开</button>
      </div>
    </div>
    <button type="button" data-action="open-system-direct" @click="open('system')">系统默认打开</button>
    <small v-if="info" class="resource-menu-info">{{ info }}</small>
  </div>
</template>

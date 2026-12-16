<script setup lang="ts">
/** 内联媒体（需求 5.10）：img / audio / video 纯展示，位置大小完全由标签属性控制 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { DocElement, ResourceInfoResult } from '@shared/types'
import { getAttr } from '@shared/doc/parser'
import { parentDir } from '@shared/workspace/paths'
import { MEDIA_PICK, type MediaKind } from '@shared/doc/snippets'
import { useDocSession } from '@renderer/stores/docContext'
import ResourceContextMenu from './ResourceContextMenu.vue'

const props = defineProps<{ node: DocElement }>()
const session = useDocSession()

const path = computed(() => getAttr(props.node, 'path')?.trim() ?? '')
const caption = computed(() => getAttr(props.node, 'caption') ?? '')
const controls = computed(() => getAttr(props.node, 'controls') === '1')
const alignRaw = computed(() => getAttr(props.node, 'align') ?? 'center')
const align = computed(() => (['left', 'center', 'right'].includes(alignRaw.value) ? alignRaw.value : 'center'))
const info = ref<ResourceInfoResult>({ exists: false })
let timer: number | undefined

const sizeStyle = computed<Record<string, string>>(() => {
  const style: Record<string, string> = {}
  for (const name of ['width', 'height'] as const) {
    const raw = getAttr(props.node, name)?.trim()
    if (!raw || !/^\d+(?:\.\d+)?(?:px|%)?$/.test(raw)) continue
    style[name] = /%$/.test(raw) ? raw : `${raw.replace(/px$/, '')}px`
  }
  return style
})

const warnings = computed<string[]>(() => {
  const rules: string[] = []
  for (const name of ['width', 'height'] as const) {
    const raw = getAttr(props.node, name)?.trim()
    if (raw && !/^\d+(?:\.\d+)?(?:px|%)?$/.test(raw)) rules.push(`${name} 只能是像素或百分比：${raw}`)
  }
  if (alignRaw.value !== align.value) rules.push(`align 只能是 left / center / right：${alignRaw.value}`)
  return rules
})

const src = computed(() => info.value.url ?? '')
const menu = ref<{ x: number; y: number } | null>(null)

async function reload(): Promise<void> {
  if (!path.value || !session.state.rootPath) {
    info.value = { exists: false, message: path.value ? '尚未确定项目根目录' : '缺少 path 属性' }
    return
  }
  const next = await window.codingdoc.resourceInfo({ projectRoot: session.state.rootPath, value: path.value })
  info.value = next
}

function onContext(event: MouseEvent): void {
  if (!path.value) return
  menu.value = { x: event.clientX, y: event.clientY }
}

/** 编辑模式右键「更换文件」：弹框选中后只改 path 属性（DECISIONS #103/#111） */
async function pickPath(): Promise<void> {
  const root = session.state.rootPath || parentDir(session.state.path)
  const pick = MEDIA_PICK[props.node.tag as MediaKind]
  const result = await window.codingdoc.pickMedia({
    projectRoot: root, title: `更换${pick.title.replace('选择', '')}`,
    extensions: pick.extensions, defaultPath: path.value
  })
  if (!result.ok || !result.fullPath || result.fullPath === path.value) return
  await session.updateElementAttrs(props.node.start, { path: result.fullPath })
  if (result.copied) session.state.toast = `图片在项目外，已复制到 ${result.fullPath}`
}

onMounted(() => {
  void reload()
  timer = window.setInterval(() => void reload(), 2500)
})
watch(path, () => void reload())
onBeforeUnmount(() => window.clearInterval(timer))
</script>

<template>
  <div
    class="media-block"
    :class="`align-${align}`"
    :data-media-tag="props.node.tag"
    :data-media-path="path"
    @contextmenu.prevent="onContext"
  >
    <img v-if="props.node.tag === 'img' && info.exists" :src="src" :style="sizeStyle" :alt="caption || path" />
    <audio v-else-if="props.node.tag === 'audio' && info.exists" :src="src" :controls="controls" />
    <video v-else-if="props.node.tag === 'video' && info.exists" :src="src" :style="sizeStyle" :controls="controls" />
    <div v-else class="media-missing">
      {{ info.message || '资源不存在' }}：{{ path || '（未指定 path）' }}
    </div>
    <div v-if="caption" class="media-caption">{{ caption }}</div>
    <small v-if="warnings.length" class="media-warn">{{ warnings.join('；') }}（已回退默认）</small>
    <ResourceContextMenu
      v-if="menu"
      :x="menu.x"
      :y="menu.y"
      :value="path"
      :node="props.node"
      @change-file="pickPath"
      @close="menu = null"
    />
  </div>
</template>

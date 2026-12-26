<script setup lang="ts">
/** 白名单代码 / 数据文件只读查看；图片 / 音视频走媒体预览（需求 4.8.2） */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { extensionOf } from '@shared/workspace/paths'
import type { CodeFileState } from '@renderer/stores/workspace'
import MonacoEditor from './MonacoEditor.vue'

const props = defineProps<{ file: CodeFileState }>()

const language = computed(() => {
  const ext = extensionOf(props.file.path).replace('.', '')
  if (ext === 'cs') return 'csharp'
  if (ext === 'js') return 'javascript'
  if (ext === 'ts') return 'typescript'
  if (ext === 'json') return 'json'
  return 'plaintext'
})

const stage = ref<HTMLElement | null>(null)
const imgEl = ref<HTMLImageElement | null>(null)
const natural = ref({ w: 0, h: 0 })
/** 相对原始像素的缩放倍率（1 = 100%）；缩放围绕图片中心，pan 控制平移 */
const scale = ref(1)
const pan = ref({ x: 0, y: 0 })
const isFit = ref(true)
const dragging = ref(false)
const viewportTick = ref(0)
let dragOrigin = { x: 0, y: 0, panX: 0, panY: 0 }

function stageSize(): { w: number; h: number } {
  void viewportTick.value
  const box = stage.value
  return { w: box?.clientWidth ?? 0, h: box?.clientHeight ?? 0 }
}

/** 适应窗口的倍率：小图不放大超过原始尺寸 */
function fitScale(): number {
  const { w, h } = stageSize()
  if (!w || !h || !natural.value.w || !natural.value.h) return 1
  const availW = Math.max(120, w - 40)
  const availH = Math.max(120, h - 40)
  return Math.min(1, availW / natural.value.w, availH / natural.value.h)
}

function clampScale(value: number): number { return Math.min(8, Math.max(0.1, value)) }

/** 平移范围宽松限制，避免把图片拖出视野找不回来 */
function clampPan(): void {
  const { w, h } = stageSize()
  const maxX = Math.max(w, natural.value.w * scale.value) / 2 + 40
  const maxY = Math.max(h, natural.value.h * scale.value) / 2 + 40
  pan.value = {
    x: Math.max(-maxX, Math.min(maxX, pan.value.x)),
    y: Math.max(-maxY, Math.min(maxY, pan.value.y))
  }
}

function resetView(): void {
  scale.value = fitScale()
  pan.value = { x: 0, y: 0 }
  isFit.value = true
}

function setScale(next: number): void {
  scale.value = clampScale(next)
  isFit.value = Math.abs(scale.value - fitScale()) < 0.001 && pan.value.x === 0 && pan.value.y === 0
  clampPan()
}

function readNatural(img: HTMLImageElement): void {
  if (!img.naturalWidth) return
  natural.value = { w: img.naturalWidth, h: img.naturalHeight || 1 }
  resetView()
}

function onResize(): void {
  viewportTick.value += 1
  if (isFit.value) scale.value = fitScale()
  else clampPan()
}

onMounted(() => {
  window.addEventListener('resize', onResize)
  // src 若在事件监听绑定前已从缓存加载完，补读一次原始尺寸（DECISIONS #139）
  if (imgEl.value?.complete) readNatural(imgEl.value)
})
onBeforeUnmount(() => window.removeEventListener('resize', onResize))

watch(() => props.file.url, () => {
  natural.value = { w: 0, h: 0 }
  resetView()
  if (imgEl.value?.complete) readNatural(imgEl.value)
})

const percent = computed(() =>
  natural.value.w ? Math.round(scale.value * 100) : 100
)

/** 图片绝对定位在视口中心；translate(-50%,-50%) + pan 与 scale 的组合保证缩放锚点始终是图片中心 */
const imgStyle = computed(() => {
  void viewportTick.value
  const { w, h } = natural.value
  if (!w || !h) return { maxWidth: '100%', maxHeight: '100%' }
  return {
    width: `${w}px`,
    height: `${h}px`,
    transform: `translate(calc(-50% + ${pan.value.x}px), calc(-50% + ${pan.value.y}px)) scale(${scale.value})`,
    transformOrigin: 'center center'
  }
})

function onImageLoad(event: Event): void { readNatural(event.target as HTMLImageElement) }
function zoomIn(): void { setScale(scale.value * 1.25) }
function zoomOut(): void { setScale(scale.value / 1.25) }
function zoomFit(): void { resetView() }
function zoomActual(): void {
  scale.value = 1
  pan.value = { x: 0, y: 0 }
  isFit.value = false
}
function onWheel(event: WheelEvent): void {
  event.preventDefault()
  setScale(scale.value * (event.deltaY < 0 ? 1.15 : 1 / 1.15))
}
function onDblClick(): void {
  if (isFit.value) zoomActual()
  else zoomFit()
}

function onPointerDown(event: PointerEvent): void {
  if (event.button !== 0) return
  dragging.value = true
  dragOrigin = { x: event.clientX, y: event.clientY, panX: pan.value.x, panY: pan.value.y }
  try { stage.value?.setPointerCapture?.(event.pointerId) } catch { /* 合成指针事件无活动指针 */ }
}
function onPointerMove(event: PointerEvent): void {
  if (!dragging.value) return
  pan.value = {
    x: dragOrigin.panX + event.clientX - dragOrigin.x,
    y: dragOrigin.panY + event.clientY - dragOrigin.y
  }
  clampPan()
}
function onPointerUp(event: PointerEvent): void {
  if (!dragging.value) return
  dragging.value = false
  try { stage.value?.releasePointerCapture?.(event.pointerId) } catch { /* 合成指针事件无活动指针 */ }
}
</script>

<template>
  <div class="code-view">
    <header class="code-view-head">
      <span class="code-view-name">{{ file.name }}</span>
      <span class="badge ro">{{ file.mediaKind ? '媒体预览' : '只读' }}</span>
      <span class="spacer" />
      <span class="docs-note">{{ file.path }}</span>
    </header>

    <div v-if="file.status === 'error'" class="sidebar-empty error">{{ file.error }}</div>
    <div v-else-if="file.status === 'loading'" class="sidebar-empty">读取中…</div>
    <div v-else-if="file.mediaKind && file.url" class="media-preview" :data-media-kind="file.mediaKind">
      <template v-if="file.mediaKind === 'img'">
        <div
          ref="stage" class="media-preview-stage" :class="{ dragging }"
          @wheel.prevent="onWheel"
          @pointerdown="onPointerDown" @pointermove="onPointerMove"
          @pointerup="onPointerUp" @pointercancel="onPointerUp"
        >
          <img
            ref="imgEl" :src="file.url" :alt="file.name" :style="imgStyle" draggable="false"
            @load="onImageLoad" @dblclick="onDblClick"
          />
        </div>
        <div class="media-preview-bar">
          <button type="button" data-action="zoom-out" title="缩小" @click="zoomOut">−</button>
          <span class="media-preview-percent">{{ percent }}%</span>
          <button type="button" data-action="zoom-in" title="放大" @click="zoomIn">＋</button>
          <button type="button" data-action="zoom-fit" @click="zoomFit">适应</button>
          <button type="button" data-action="zoom-actual" @click="zoomActual">原始尺寸</button>
        </div>
      </template>
      <video v-else-if="file.mediaKind === 'video'" :src="file.url" controls />
      <audio v-else :src="file.url" controls />
    </div>
    <div v-else class="code-view-body">
      <MonacoEditor :model-value="file.content" :language="language" read-only height="100%" word-wrap />
    </div>
  </div>
</template>

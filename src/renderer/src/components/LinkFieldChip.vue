<script setup lang="ts">
/**
 * linkfield 的行内胶囊 + 悬浮信息卡（需求 5.9.1）
 *
 * - 胶囊：行内小圆角矩形，内直接显示当前值；编辑模式下 rw + 简单字面量时是输入框，
 *   其余（r / 锁定 / 未就绪 / 复杂表达式）只读；阅读模式一律只读、无输入光标、不写回。
 * - 悬浮卡：显示标签属性、解析结果、当前值、读写状态、未保存标记、加载 / 错误状态；
 *   编辑模式卡内可直接改 name / path / lang / readwrite —— 改的是**文档里的标签属性**（.codingdoc），
 *   保存前不会写源码文件；改完立即重新定位关联。
 */
import { computed, nextTick, ref } from 'vue'
import type { DocElement, LiteralKind } from '@shared/types'
import { getAttr } from '@shared/doc/parser'
import { useDocSession } from '@renderer/stores/docContext'

const props = defineProps<{ node: DocElement }>()
const session = useDocSession()
const { state } = session

const linkKey = computed(() => String(props.node.start))
const request = computed(() => session.requestMap.value[linkKey.value])
const readwrite = computed(() => (getAttr(props.node, 'readwrite')?.trim() === 'rw' ? 'rw' : 'r'))
const lang = computed(() => getAttr(props.node, 'lang')?.trim() ?? '')
const name = computed(() => getAttr(props.node, 'name')?.trim() ?? '')
const path = computed(() => getAttr(props.node, 'path')?.trim() ?? '')

const field = computed(() => {
  const result = state.links[linkKey.value]
  if (!result || !result.ok || result.kind !== 'field') return null
  return result
})

const error = computed(() => {
  const result = state.links[linkKey.value]
  return result && !result.ok ? result : null
})

const loading = computed(() => !state.links[linkKey.value] && state.loadingLinks)

/** 后台扫描未就绪（需求 4.6.4）：不算错误，只读占位 */
const scanPending = computed(() => {
  const result = state.links[linkKey.value]
  return Boolean(result && result.ok && result.kind === 'pending')
})
const scanPendingName = computed(() => {
  const result = state.links[linkKey.value]
  return result && result.ok && result.kind === 'pending' ? result.name : ''
})
const edit = computed(() => state.fieldEdits[linkKey.value])
const currentValue = computed(
  () => edit.value?.display ?? edit.value?.value ?? field.value?.value ?? ''
)
const canEdit = computed(
  () => session.editing.value && readwrite.value === 'rw' && Boolean(field.value?.editable)
)
/** C# 只需要全限定名，不显示 path（需求 5.9 / 5.9.1） */
const showPath = computed(() => lang.value !== 'c#')
const isCsharp = computed(() => lang.value === 'c#')

const KIND_LABELS: Record<LiteralKind, string> = {
  number: 'number',
  string: 'string',
  bool: 'bool',
  ref: 'ref（符号引用）',
  expression: 'expression（只读）'
}

const isTs = computed(() => lang.value === 'ts')

/** C# 显示源码声明类型；TS 优先显示声明注解、无注解时按输入推导；JS 按输入推导（需求 5.9.1 / DECISIONS #153） */
const typeLabel = computed(() => {
  if (scanPending.value || edit.value?.error) return '—'
  if (isCsharp.value) return field.value?.declaredType ?? '—'
  if (isTs.value && field.value?.declaredType) return field.value.declaredType
  const kind = edit.value?.literalKind ?? field.value?.literalKind
  return kind ? KIND_LABELS[kind] : '—'
})

const typeNote = computed(() => {
  if (scanPending.value) return '解析中'
  if (edit.value?.error) return '输入不合法'
  return isCsharp.value ? '源码声明类型' : isTs.value && field.value?.declaredType ? 'TS 声明注解' : '按输入推导'
})

const displayName = computed(
  () =>
    scanPendingName.value ||
    name.value ||
    field.value?.resolvedName ||
    request.value?.name ||
    '未命名关联'
)

/** 胶囊占位文案：只显示短名 + 解析中，完整全限定名在悬浮卡里 */
const scanChipLabel = computed(() => {
  const parts = scanPendingName.value.split('.')
  return `${parts[parts.length - 1] || '关联'} · 解析中`
})
const hasEdit = computed(() => Boolean(edit.value) && !edit.value?.error)
const invalid = computed(() => Boolean(edit.value?.error))

const displayText = computed(() => {
  if (scanPending.value) return '解析中…'
  if (field.value) return currentValue.value === '' ? '（空）' : currentValue.value
  if (error.value) return '未找到'
  return '解析中…'
})

/** 输入框宽度随值走，避免胶囊被撑成一行 */
const inputStyle = computed(() => ({
  width: `${Math.max(4, Math.min(28, (currentValue.value.length || 1) + 2))}ch`
}))

function onInput(event: Event): void {
  const target = event.target as HTMLInputElement
  session.setFieldValue(linkKey.value, target.value)
}

function onBool(event: Event): void {
  const target = event.target as HTMLInputElement
  session.setFieldValue(linkKey.value, target.checked ? 'true' : 'false')
}

/* ------------------------------ 悬浮信息卡 ------------------------------ */

const wrap = ref<HTMLElement | null>(null)
const cardEl = ref<HTMLElement | null>(null)
const open = ref(false)
const position = ref({ left: '0px', top: '0px' })
let hideTimer: number | undefined

function cancelHide(): void {
  window.clearTimeout(hideTimer)
}

function showCard(): void {
  cancelHide()
  open.value = true
  void nextTick(() => {
    const element = wrap.value
    if (!element) return
    const rect = element.getBoundingClientRect()
    // 用卡片实际高度定位，避免「放在上方」时压住胶囊
    const width = cardEl.value?.offsetWidth || 328
    const height = cardEl.value?.offsetHeight || 280
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8))
    const top =
      rect.bottom + 6 + height > window.innerHeight
        ? Math.max(8, rect.top - height - 6)
        : rect.bottom + 6
    position.value = { left: `${left}px`, top: `${top}px` }
  })
}

function scheduleHide(): void {
  cancelHide()
  hideTimer = window.setTimeout(() => {
    open.value = false
  }, 160)
}

function patchAttr(name: string, value: string): void {
  const trimmed = value.trim()
  void session.updateLinkfieldAttrs(props.node.start, { [name]: trimmed === '' ? null : trimmed })
}

function onName(event: Event): void {
  patchAttr('name', (event.target as HTMLInputElement).value)
}

function onPath(event: Event): void {
  patchAttr('path', (event.target as HTMLInputElement).value)
}

function onLang(event: Event): void {
  patchAttr('lang', (event.target as HTMLSelectElement).value)
}

function onReadwrite(event: Event): void {
  patchAttr('readwrite', (event.target as HTMLSelectElement).value)
}
</script>

<template>
  <span
    ref="wrap"
    class="link-chip-wrap"
    :class="{ 'is-open': open }"
    :data-link-key="linkKey"
    @mouseenter="showCard"
    @mouseleave="scheduleHide"
  >
    <span
      class="link-chip"
      :class="{ ro: !canEdit, pending: hasEdit, invalid, error: Boolean(error), loading, scanning: scanPending }"
      :title="scanPending ? scanPendingName : undefined"
    >
      <template v-if="field?.literalKind === 'bool' && canEdit">
        <input type="checkbox" :checked="currentValue === 'true'" @change="onBool" />
      </template>
      <input
        v-else-if="canEdit"
        class="chip-input"
        :value="currentValue"
        :style="inputStyle"
        spellcheck="false"
        @input="onInput"
        @keydown.stop
      />
      <span v-else class="chip-text">{{ scanPending ? scanChipLabel : displayText }}</span>
      <span v-if="hasEdit" class="chip-dot" title="有未保存的修改" />
      <span v-if="invalid" class="chip-dot bad" title="值不合法" />
    </span>

    <div
      v-if="open"
      ref="cardEl"
      class="link-chip-card"
      :class="{ readonly: !session.editing.value }"
      :style="position"
      @mouseenter="cancelHide"
      @mouseleave="scheduleHide"
    >
      <div class="card-head">
        <span class="card-tag">linkfield</span>
        <span class="card-name">{{ displayName }}</span>
        <span class="card-rw" :class="readwrite === 'rw' ? 'rw' : 'ro'">
          {{ readwrite === 'rw' ? '读写' : '只读' }}
        </span>
        <span v-if="hasEdit" class="card-pending">未保存</span>
      </div>

      <dl class="card-grid">
        <dt>lang</dt>
        <dd>
          <select
            v-if="session.editing.value"
            class="card-select"
            :value="lang"
            @change="onLang"
          >
            <option value="">（未指定）</option>
            <option value="js">js</option>
            <option value="ts">ts</option>
            <option value="c#">c#</option>
          </select>
          <span v-else class="card-static">{{ lang || '—' }}</span>
        </dd>

        <!-- C# 靠符号表定位，不需要 path（需求 5.9） -->
        <template v-if="showPath">
          <dt>path</dt>
          <dd>
            <input
              v-if="session.editing.value"
              class="card-input"
              :value="path"
              placeholder="如 Scripts/Config.js"
              @change="onPath"
              @keydown.stop
            />
            <span v-else class="card-static">{{ path || '—' }}</span>
          </dd>
        </template>

        <dt>name</dt>
        <dd>
          <input
            v-if="session.editing.value"
            class="card-input"
            :value="name"
            placeholder="如 MyProject.GameConfig.MaxHp"
            @change="onName"
            @keydown.stop
          />
          <span v-else class="card-static">{{ name || '—' }}</span>
        </dd>

        <dt>readwrite</dt>
        <dd>
          <select
            v-if="session.editing.value"
            class="card-select"
            :value="readwrite"
            @change="onReadwrite"
          >
            <option value="r">r（只读）</option>
            <option value="rw">rw（读写）</option>
          </select>
          <span v-else class="card-static">{{ readwrite }}</span>
        </dd>

        <dt>类型</dt>
        <dd class="card-type">
          <span class="card-type-value">{{ typeLabel }}</span>
          <span class="card-type-note">{{ typeNote }}</span>
        </dd>

        <dt>当前值</dt>
        <dd class="card-value">{{ displayText }}</dd>

        <dt>解析到</dt>
        <dd>
          <template v-if="field">
            <div class="card-static">{{ field.resolvedName }}</div>
            <div class="card-path" :title="field.resolvedPath">{{ field.resolvedPath }}</div>
          </template>
          <span v-else-if="loading || scanPending" class="card-static">解析中…</span>
          <span v-else-if="error" class="card-static bad">未找到关联</span>
          <span v-else class="card-static">—</span>
        </dd>

        <dt>状态</dt>
        <dd>
          <span v-if="scanPending" class="card-static">C# 符号表后台扫描中，暂时只读；扫描完成后自动刷新（需求 4.6.4）</span>
          <span v-else-if="error" class="card-static bad">{{ error.message }}</span>
          <span v-else-if="hasEdit" class="card-static">有改动未保存（保存后才写回源码）</span>
          <span v-else-if="field && !field.editable" class="card-static">{{ field.note ?? '初始值不是简单字面量，只读' }}</span>
          <span v-else-if="!session.editing.value" class="card-static">阅读模式只读</span>
          <span v-else-if="readwrite === 'r'" class="card-static">readwrite="r"，只读</span>
          <span v-else class="card-static ok">可编辑，保存后写回源码</span>
          <div v-if="error?.detail" class="card-path">{{ error.detail }}</div>
        </dd>
      </dl>

      <div class="card-foot">
        <span>改动标签属性写回文档；胶囊内改值写回源码</span>
      </div>
    </div>
  </span>
</template>

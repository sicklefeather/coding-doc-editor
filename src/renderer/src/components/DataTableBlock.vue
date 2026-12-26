<script setup lang="ts">
/**
 * `<datatable>` 数据表（需求 6.3 / 6.5 / 6.8，DECISIONS #142）
 * 内部为 XML 表格；编辑模式可编辑单元格与 null、右键行操作、切换 datadef；
 * combo + source 支持四类来源合并、分组、去重与失效降级；整体 locked 可临时解锁。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import DataTableContextMenu, { type DataTableAction } from './DataTableContextMenu.vue'
import type { DocElement } from '@shared/types'
import { getAttr } from '@shared/doc/parser'
import { fieldLabel, isFillable, parseDsl, type DslField } from '@shared/doc/dsl'
import { dataDefNames, MEDIA_PICK } from '@shared/doc/snippets'
import {
  findDataDefElement,
  findDataTableElement,
  parseTable,
  serializeTable,
  tableColumnValues,
  tableHeaderIssues,
  type DataTable
} from '@shared/doc/table'
import {
  allCandidates,
  mergeCandidates,
  optionDisplayMap,
  parseInlineOptions,
  parseOptionEntries,
  parseSources,
  type CandidateGroup
} from '@shared/doc/candidates'
import { useDocSession } from '@renderer/stores/docContext'

const props = defineProps<{ node: DocElement }>()
const session = useDocSession()

const name = computed(() => getAttr(props.node, 'name') ?? '未命名数据表')
const className = computed(() => getAttr(props.node, 'class') ?? '')
const lang = computed(() => (getAttr(props.node, 'lang') === 'js' ? 'js' : 'c#'))
const readwrite = computed(() => getAttr(props.node, 'readwrite') === 'rw' ? 'rw' : 'r')
const locked = computed(() => getAttr(props.node, 'locked') === '1')
const unlocked = ref(false)
const rowMenu = ref<{ x: number; y: number; rowIndex: number; colIndex: number; isNull: boolean } | null>(null)
const exportPath = computed(() => getAttr(props.node, 'path') ?? '')
const editable = computed(
  () => session.editing.value && readwrite.value === 'rw' && (!locked.value || unlocked.value)
)

const defNames = computed(() => dataDefNames(session.parsed.value))
const dataDef = computed(() => className.value ? findDataDefElement(session.parsed.value, className.value) : null)
const fields = computed(() =>
  dataDef.value ? parseDsl(dataDef.value.raw ?? '', lang.value, className.value).fields : []
)
const table = computed(() => parseTable(props.node.raw ?? '', name.value, className.value))
const issues = computed(() => tableHeaderIssues(table.value, fields.value))

/** 表格超过此行数默认折叠；折叠 / 全屏只影响显示，不写回文档 */
const FOLD_THRESHOLD = 10
const isLong = computed(() => table.value.rows.length > FOLD_THRESHOLD)
const collapsed = ref(isLong.value)
const fullscreen = ref(false)

const fieldByName = computed(() => new Map(fields.value.map((field) => [field.name, field])))
const IMAGE_EXTENSIONS = MEDIA_PICK.img.extensions
const previewUrls = ref<Record<string, string>>({})
const previewPending = new Set<string>()
const lightbox = ref<{ url: string; path: string } | null>(null)

function imageKey(rowIndex: number, header: string): string {
  const col = table.value.headers.indexOf(header)
  const value = col < 0 ? '' : table.value.rows[rowIndex]?.[col] ?? ''
  return `${props.node.start}:${rowIndex}:${header}:${value}`
}

function imageField(header: string): DslField | null {
  const field = fieldByName.value.get(header)
  return field?.baseType === 'image' ? field : null
}

/** 为 image 字段解析缩略图 URL；base + keepExt=false 时按图片扩展名反查（DECISIONS #148） */
async function loadPreviews(): Promise<void> {
  const root = session.state.rootPath
  if (!root) return
  const current = table.value
  for (let rowIndex = 0; rowIndex < current.rows.length; rowIndex++) {
    for (let colIndex = 0; colIndex < current.headers.length; colIndex++) {
      const header = current.headers[colIndex]
      const field = imageField(header)
      const value = current.rows[rowIndex]?.[colIndex] ?? ''
      if (!field || !value || isNullCell(rowIndex, colIndex)) continue
      const key = imageKey(rowIndex, header)
      if (previewUrls.value[key] !== undefined || previewPending.has(key)) continue
      previewPending.add(key)
      try {
        const info = await window.codingdoc.resourceInfo({
          projectRoot: root,
          base: field.options['base'] ?? '',
          value,
          extensions: IMAGE_EXTENSIONS
        })
        if (info.exists && info.url) previewUrls.value[key] = info.url
      } catch { /* 缩略图失败不影响路径编辑 */ }
      finally { previewPending.delete(key) }
    }
  }
}

function openLightbox(url: string, path: string): void {
  lightbox.value = { url, path }
}

function onTableKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Escape') return
  if (lightbox.value) {
    lightbox.value = null
    event.stopPropagation()
    return
  }
  if (fullscreen.value) fullscreen.value = false
}

const codeCandidates = ref<Record<string, { values: string[]; ok?: boolean; message?: string; pending?: boolean }>>({})
const candidateLoaded = ref(false)
let stopIndexReady: (() => void) | undefined
let loadSeq = 0

const codeSources = computed(() => {
  const out: Array<{ name: string; lang: 'js' | 'c#'; path?: string }> = []
  for (const field of fields.value) {
    if (field.baseType.startsWith('enum:') && !field.options['source']) {
      out.push({ name: field.baseType.slice(5), lang: lang.value })
    }
    for (const source of parseSources(field.options['source'])) {
      if (source.kind !== 'code') continue
      out.push({
        name: source.value,
        lang: field.options['sourcepath'] ? 'js' : lang.value,
        path: field.options['sourcepath']
      })
    }
  }
  return out.filter((item, index, all) => all.findIndex((other) => other.name === item.name) === index)
})

async function loadCodeSources(): Promise<void> {
  const sources = codeSources.value
  if (sources.length === 0) {
    codeCandidates.value = {}
    return
  }
  const seq = ++loadSeq
  const results = await window.codingdoc.loadCandidates({
    projectRoot: session.state.rootPath,
    sources
  })
  if (seq !== loadSeq) return
  const next: Record<string, { values: string[]; ok?: boolean; message?: string; pending?: boolean }> = {}
  for (const result of results) {
    next[result.name] = { values: result.values, ok: result.ok, message: result.message, pending: result.pending }
  }
  codeCandidates.value = next
  candidateLoaded.value = true
}

onMounted(() => {
  void loadCodeSources()
  void loadPreviews()
  void session.refreshExportStale()
  stopIndexReady = window.codingdoc.onIndexReady(() => void loadCodeSources())
  document.addEventListener('keydown', onTableKeydown)
})
watch(() => session.state.rootResolved, (ready) => {
  if (ready) {
    void session.refreshExportStale()
    void loadPreviews()
  }
})
watch([() => props.node.raw, () => session.state.rootPath], () => void loadPreviews())
onBeforeUnmount(() => {
  stopIndexReady?.()
  document.removeEventListener('keydown', onTableKeydown)
})
watch(codeSources, () => void loadCodeSources(), { deep: true })

function groupsFor(field: DslField): CandidateGroup[] {
  const inline = parseInlineOptions(field.options['options'])
  const groups: CandidateGroup[] = []
  if (inline.length) groups.push({ label: '文档内选项', values: inline })
  if (field.baseType.startsWith('enum:') && !field.options['source']) {
    const result = codeCandidates.value[field.baseType.slice(5)]
    groups.push({
      label: '枚举成员',
      values: result?.values ?? [],
      failed: Boolean(result && !result.ok),
      pending: Boolean(result?.pending),
      message: result?.message
    })
  }
  for (const source of parseSources(field.options['source'])) {
    if (source.kind === 'invalid') {
      groups.push({ label: source.label, values: [], failed: true, message: source.message })
      continue
    }
    if (source.kind === 'data') {
      const [dataName, column] = source.value.slice(5).split('.')
      groups.push({
        label: source.label,
        values: tableColumnValues(session.parsed.value, dataName, column),
        failed: !findDataTableElement(session.parsed.value, dataName),
        message: `找不到数据表：${dataName}`
      })
      continue
    }
    const result = codeCandidates.value[source.value]
    groups.push({
      label: source.label,
      values: result?.values ?? [],
      failed: Boolean(result ? !result.ok : candidateLoaded.value),
      pending: Boolean(result?.pending),
      message: result?.message
        ? `来源 ${source.value}：${result.message}`
        : candidateLoaded.value && !result
          ? `来源 ${source.value}：找不到数据`
          : undefined
    })
  }
  return mergeCandidates(groups)
}

function fieldFor(header: string): DslField {
  return fieldByName.value.get(header) ?? { baseType: 'string', type: 'string', name: header, array: false, nested: false, options: {}, comment: '', line: 1, start: 0, end: 0 }
}

function candidatesFor(field: DslField): string[] {
  return allCandidates(groupsFor(field))
}

/** 内联 options 的「值 → 显示文本」映射（如 common → 普通(common)），只影响界面显示 */
const optionLabels = computed(() => new Map(
  fields.value.map((field) => [field.name, optionDisplayMap(parseOptionEntries(field.options['options']))])
))

function displayFor(field: DslField, value: string): string {
  return optionLabels.value.get(field.name)?.get(value) ?? value
}

function messagesFor(field: DslField): string[] {
  return groupsFor(field).filter((group) => group.failed || group.pending).map((group) => group.message ?? '来源暂不可用')
}

function datalistId(field: DslField): string {
  return `cd-combo-${props.node.start}-${field.name}`
}

function isResource(field: DslField): boolean {
  return ['url', 'image', 'video', 'file', 'audio'].includes(field.baseType)
}

function controlFor(field: DslField): string {
  const explicit = field.options['control']
  if (explicit) return explicit
  if (field.baseType === 'bool') return 'checkbox'
  if (field.baseType === 'string' && field.options['source']) return 'combo'
  if (field.baseType.startsWith('enum:')) return 'select'
  if (field.options['options']) return 'select'
  if (['int', 'long', 'float', 'double', 'decimal', 'number'].includes(field.baseType)) return 'number'
  return 'text'
}

function relativePath(abs: string): string | null {
  const root = (session.state.rootPath ?? '').replace(/\\/g, '/').replace(/\/$/, '')
  const file = abs.replace(/\\/g, '/')
  const lowerRoot = root.toLowerCase()
  if (!lowerRoot || !file.toLowerCase().startsWith(`${lowerRoot}/`)) return null
  return file.slice(root.length + 1)
}

async function onExportPath(event: Event): Promise<void> {
  if (!session.editing.value) return
  const value = (event.target as HTMLInputElement).value.trim()
  await session.updateElementAttrs(props.node.start, { path: value || null })
}

async function exportTable(): Promise<void> {
  if (!session.state.rootPath) {
    session.state.toast = '尚未确定项目根目录，无法导出'
    return
  }
  if (!exportPath.value) {
    const picked = await window.codingdoc.dialog.saveFile(`Data/${name.value}.json`)
    if (!picked) return
    const rel = relativePath(picked) ?? picked
    await session.updateElementAttrs(props.node.start, { path: rel })
    await nextTick()
    session.state.toast = `已设置导出路径 ${rel}，保存后导出`
    return
  }
  const result = await window.codingdoc.exportDoc({
    docPath: session.state.path,
    projectRoot: session.state.rootPath,
    content: session.state.source
  })
  if (!result.ok) session.state.problems = result.errors
  else {
    session.state.toast = `已导出 ${result.files.join('、') || exportPath.value}`
    void session.refreshExportStale()
  }
}

async function pickResource(rowIndex: number, header: string, field: DslField): Promise<void> {
  if (!editable.value || !session.state.rootPath) return
  const result = await window.codingdoc.pickResource({
    projectRoot: session.state.rootPath,
    base: field.options['base'] ?? '',
    keepExt: (field.options['keepExt'] ?? 'true') !== 'false'
  })
  if (!result.ok || result.canceled || !result.value) return
  if (result.warning) session.state.toast = result.warning
  setCell(rowIndex, header, result.value)
}

function writeTable(next: DataTable): void {
  const original = props.node.raw ?? ''
  const leading = /^\s*/.exec(original)?.[0] ?? ''
  const trailing = /\s*$/.exec(original)?.[0] ?? ''
  session.setElementRaw(props.node.start, leading + serializeTable(next) + trailing)
}

function setCell(rowIndex: number, column: string, value: string): void {
  if (!editable.value) return
  const current = table.value
  const colIndex = current.headers.indexOf(column)
  if (colIndex < 0 || !current.rows[rowIndex]) return
  const rows = current.rows.map((row) => [...row])
  const nullRows = current.nullRows.map((row) => [...row])
  rows[rowIndex][colIndex] = value
  nullRows[rowIndex][colIndex] = false
  writeTable({ ...current, rows, nullRows })
}

function isNullCell(rowIndex: number, colIndex: number): boolean {
  return table.value.nullRows[rowIndex]?.[colIndex] === true
}

function onCellContextmenu(event: MouseEvent, rowIndex: number, colIndex: number): void {
  if (!editable.value) return
  event.preventDefault()
  rowMenu.value = {
    x: event.clientX, y: event.clientY, rowIndex, colIndex,
    isNull: isNullCell(rowIndex, colIndex)
  }
}

/** datatable 行 / 单元格右键操作（DECISIONS #142） */
function applyRowAction(action: DataTableAction, rowIndex: number, colIndex: number): void {
  if (!editable.value) return
  const current = table.value
  if (action === 'removeTable') {
    session.removeElement(props.node.start)
    return
  }
  const rows = current.rows.map((row) => [...row])
  const nullRows = current.nullRows.map((row) => [...row])
  const blankRow = () => current.headers.map(() => '')
  const blankNulls = () => current.headers.map(() => false)
  const swap = <T>(list: T[][], a: number, b: number) => { [list[a], list[b]] = [list[b], list[a]] }
  switch (action) {
    case 'insertRowAbove':
      rows.splice(rowIndex, 0, blankRow()); nullRows.splice(rowIndex, 0, blankNulls()); break
    case 'insertRowBelow':
      rows.splice(rowIndex + 1, 0, blankRow()); nullRows.splice(rowIndex + 1, 0, blankNulls()); break
    case 'moveRowUp':
      if (rowIndex <= 0) return
      swap(rows, rowIndex - 1, rowIndex); swap(nullRows, rowIndex - 1, rowIndex); break
    case 'moveRowDown':
      if (rowIndex >= rows.length - 1) return
      swap(rows, rowIndex, rowIndex + 1); swap(nullRows, rowIndex, rowIndex + 1); break
    case 'removeRow':
      rows.splice(rowIndex, 1); nullRows.splice(rowIndex, 1); break
    case 'setNull':
    case 'clearNull': {
      if (!rows[rowIndex] || colIndex < 0) return
      rows[rowIndex][colIndex] = ''
      nullRows[rowIndex][colIndex] = action === 'setNull'
      break
    }
  }
  writeTable({ ...current, rows, nullRows })
}

/** 按新表头对齐列：保留同名列（含 null）的数据，缺失列补空 */
function alignHeaders(current: DataTable, headers: string[]): DataTable {
  const indexes = headers.map((header) => current.headers.indexOf(header))
  return {
    ...current,
    headers,
    rows: current.rows.map((row) => indexes.map((index) => (index < 0 ? '' : row[index] ?? ''))),
    nullRows: current.nullRows.map((row) => indexes.map((index) => (index < 0 ? false : row[index] === true)))
  }
}

/** 切换 datadef：同步对齐表头与列，并改写 class 属性 */
async function onClassChange(event: Event): Promise<void> {
  if (!editable.value) return
  const nextClass = (event.target as HTMLSelectElement).value
  const def = findDataDefElement(session.parsed.value, nextClass)
  if (def) {
    const headers = parseDsl(def.raw ?? '', lang.value, nextClass).fields.filter(isFillable).map((f) => f.name)
    if (headers.length) writeTable(alignHeaders(table.value, headers))
  }
  await session.updateElementAttrs(props.node.start, { class: nextClass || null })
}

/** 按 datadef 补齐缺少的列（DECISIONS #97）；数组 / 嵌套字段不在 expected 里，自然不会补 */
function fillMissingFields(): void {
  if (!editable.value || issues.value.missing.length === 0) return
  const current = table.value
  const missing = issues.value.missing
  writeTable({
    ...current,
    headers: [...current.headers, ...missing],
    rows: current.rows.map((row) => [...row, ...missing.map(() => '')]),
    nullRows: current.nullRows.map((row) => [...row, ...missing.map(() => false)])
  })
}
</script>

<template>
  <div class="data-block" :class="{ readonly: !editable, 'data-fullscreen': fullscreen }">
    <div class="data-head">
      <span class="tag">datatable</span>
      <strong>{{ name }}</strong>
      <label v-if="editable" class="datatable-class">
        class
        <select :value="className" data-action="datatable-class" @change="onClassChange">
          <option value="">未选择</option>
          <option v-for="defName in defNames" :key="defName" :value="defName">{{ defName }}</option>
        </select>
      </label>
      <span v-else-if="className" class="docs-note">class={{ className }}</span>
      <span class="row-count">{{ table.rows.length }} 行</span>
      <span class="spacer" />
      <label v-if="session.editing.value" class="export-path">
        path
        <input class="script-attr" :value="exportPath" placeholder="Data/items.json" @change="onExportPath" />
      </label>
      <span v-else-if="exportPath" class="docs-note">path={{ exportPath }}</span>
      <button class="export-btn" @click="exportTable">{{ exportPath ? '导出' : '设置导出路径' }}</button>
      <button v-if="locked && session.editing.value" class="unlock-btn" @click="unlocked = !unlocked">
        {{ unlocked ? '重新锁定' : '临时解锁' }}
      </button>
      <span v-if="locked" class="badge ro">已锁定</span>
      <span class="badge" :class="readwrite === 'rw' ? 'rw' : 'ro'">{{ readwrite === 'rw' ? '读写' : '只读' }}</span>
      <button class="table-fullscreen-btn" data-action="table-fullscreen" :title="fullscreen ? '退出全屏 (Esc)' : '全屏查看'" @click="fullscreen = !fullscreen">
        {{ fullscreen ? '退出全屏' : '全屏' }}
      </button>
    </div>

    <div v-if="session.state.exportStale" class="data-issues stale">
      {{ session.state.exportStaleMessage || '数据已过期，请重新导出' }}
    </div>

    <div v-if="issues.missing.length || issues.extra.length" class="data-issues">
      <span v-if="issues.missing.length">缺少字段：{{ issues.missing.join('、') }}</span>
      <button v-if="issues.missing.length && editable" class="fill-fields" @click="fillMissingFields">补齐缺失字段</button>
      <span v-if="issues.extra.length">多余字段：{{ issues.extra.join('、') }}</span>
      <span v-if="!fields.length">找不到结构定义 {{ className }}，无法校验字段</span>
    </div>

    <div v-show="!collapsed" class="data-scroll">
      <table class="data-table">
        <thead>
          <tr>
            <th v-for="(header, index) in table.headers" :key="index">
              {{ fieldLabel(fieldByName.get(header)) || header }}
              <small v-if="fieldByName.get(header)?.type">{{ fieldByName.get(header)?.type }}</small>
            </th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="(row, rowIndex) in table.rows" :key="rowIndex">
            <td
              v-for="(header, colIndex) in table.headers" :key="colIndex"
              :class="{ 'cell-null': isNullCell(rowIndex, colIndex) }"
              @contextmenu.prevent="onCellContextmenu($event, rowIndex, colIndex)"
            >
              <template v-if="!editable">
                <span v-if="isNullCell(rowIndex, colIndex)" class="null-cell">null</span>
                <div v-else-if="imageField(header)" class="dt-image-cell">
                  <button
                    v-if="previewUrls[imageKey(rowIndex, header)]"
                    type="button" class="dt-image-thumb" data-action="datatable-image-preview"
                    :title="`放大查看 ${row[colIndex] ?? ''}`"
                    @click="openLightbox(previewUrls[imageKey(rowIndex, header)], row[colIndex] ?? '')"
                  ><img :src="previewUrls[imageKey(rowIndex, header)]" :alt="row[colIndex] ?? ''" /></button>
                  <span class="dt-image-path">{{ row[colIndex] ?? '' }}</span>
                </div>
                <template v-else>{{ displayFor(fieldFor(header), row[colIndex] ?? '') }}</template>
              </template>
              <template v-else-if="isNullCell(rowIndex, colIndex)">
                <input type="text" value="" placeholder="null" class="null-input" @change="setCell(rowIndex, header, ($event.target as HTMLInputElement).value)" />
              </template>
              <template v-else-if="controlFor(fieldFor(header)) === 'checkbox'">
                <input type="checkbox" :checked="row[colIndex] === 'true'" @change="setCell(rowIndex, header, ($event.target as HTMLInputElement).checked ? 'true' : 'false')" />
              </template>
              <template v-else-if="controlFor(fieldFor(header)) === 'select'">
                <select :value="row[colIndex] ?? ''" @change="setCell(rowIndex, header, ($event.target as HTMLSelectElement).value)">
                  <option value=""></option>
                  <option v-for="value in candidatesFor(fieldFor(header))" :key="value" :value="value">{{ displayFor(fieldFor(header), value) }}</option>
                </select>
              </template>
              <template v-else-if="controlFor(fieldFor(header)) === 'combo' && fieldFor(header).options['allowCustom'] === 'false'">
                <select :value="row[colIndex] ?? ''" @change="setCell(rowIndex, header, ($event.target as HTMLSelectElement).value)">
                  <option value=""></option>
                  <option v-for="value in candidatesFor(fieldFor(header))" :key="value" :value="value">{{ displayFor(fieldFor(header), value) }}</option>
                </select>
                <small v-if="messagesFor(fieldFor(header)).length" class="cell-warn">{{ messagesFor(fieldFor(header)).join('；') }}</small>
              </template>
              <template v-else-if="controlFor(fieldFor(header)) === 'combo' && candidatesFor(fieldFor(header)).length">
                <input
                  :list="datalistId(fieldFor(header))"
                  :value="row[colIndex] ?? ''"
                  :disabled="fieldByName.get(header)?.options['allowCustom'] === 'false'"
                  @change="setCell(rowIndex, header, ($event.target as HTMLInputElement).value)"
                />
                <datalist :id="datalistId(fieldFor(header))">
                  <optgroup v-for="group in groupsFor(fieldFor(header))" :key="group.label" :label="group.label">
                    <option v-for="value in group.values" :key="value" :value="value" :label="displayFor(fieldFor(header), value)">{{ displayFor(fieldFor(header), value) }}</option>
                  </optgroup>
                </datalist>
              </template>
              <template v-else-if="imageField(header)">
                <div class="dt-image-cell">
                  <button
                    v-if="previewUrls[imageKey(rowIndex, header)]"
                    type="button" class="dt-image-thumb" data-action="datatable-image-preview"
                    :title="`放大查看 ${row[colIndex] ?? ''}`"
                    @click="openLightbox(previewUrls[imageKey(rowIndex, header)], row[colIndex] ?? '')"
                  ><img :src="previewUrls[imageKey(rowIndex, header)]" :alt="row[colIndex] ?? ''" /></button>
                  <input
                    type="text"
                    :value="row[colIndex] ?? ''"
                    :placeholder="fieldFor(header).baseType"
                    @change="setCell(rowIndex, header, ($event.target as HTMLInputElement).value)"
                  />
                  <button
                    type="button" class="resource-pick"
                    @click="pickResource(rowIndex, header, fieldFor(header))"
                  >选择</button>
                </div>
              </template>
              <template v-else-if="isResource(fieldFor(header))">
                <input
                  type="text"
                  :value="row[colIndex] ?? ''"
                  :placeholder="fieldFor(header).baseType"
                  @change="setCell(rowIndex, header, ($event.target as HTMLInputElement).value)"
                />
                <button
                  type="button" class="resource-pick"
                  @click="pickResource(rowIndex, header, fieldFor(header))"
                >选择</button>
              </template>
              <input
                v-else
                :type="controlFor(fieldFor(header)) === 'number' ? 'number' : 'text'"
                :value="row[colIndex] ?? ''"
                @change="setCell(rowIndex, header, ($event.target as HTMLInputElement).value)"
              />
              <small v-if="messagesFor(fieldFor(header)).length" class="cell-warn">
                {{ messagesFor(fieldFor(header)).join('；') }}
              </small>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <button v-if="isLong" class="table-fold-btn" data-action="table-fold" @click="collapsed = !collapsed">
      {{ collapsed ? `展开全部 ${table.rows.length} 行` : '收起表格' }}
    </button>
    <DataTableContextMenu
      v-if="rowMenu"
      v-bind="rowMenu"
      :row-count="table.rows.length"
      @action="(action) => rowMenu && applyRowAction(action, rowMenu.rowIndex, rowMenu.colIndex)"
      @close="rowMenu = null"
    />
    <Teleport to="body">
      <div v-if="lightbox" class="image-lightbox" data-action="datatable-image-lightbox" @click="lightbox = null">
        <button type="button" class="image-lightbox-close" @click.stop="lightbox = null">×</button>
        <img :src="lightbox.url" :alt="lightbox.path" @click.stop />
        <span class="image-lightbox-path">{{ lightbox.path }}</span>
      </div>
    </Teleport>
  </div>
</template>

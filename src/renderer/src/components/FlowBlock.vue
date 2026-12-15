<script setup lang="ts">
/** 文档内的流程图入口：编辑模式可打开画布，阅读模式只展示缩略图（需求 8.2.4） */
import { computed, ref, watch } from 'vue'
import type { DocElement } from '@shared/types'
import { getAttr } from '@shared/doc/parser'
import {
  flowSchema,
  nodeText,
  parseFlow,
  type FlowNodeData
} from '@shared/doc/flow'
import { useDocSession } from '@renderer/stores/docContext'
import FlowEditorWindow from './FlowEditorWindow.vue'

const props = defineProps<{ node: DocElement }>()
const session = useDocSession()
const open = ref(false)

const schema = computed(() => flowSchema(session.parsed.value, props.node))
const parsed = computed(() => parseFlow(props.node.raw))
const graph = computed(() => parsed.value.graph)
const editable = computed(
  () =>
    session.editing.value &&
    (getAttr(props.node, 'readwrite') ?? 'rw') !== 'r' &&
    (getAttr(props.node, 'locked') ?? '0') !== '1'
)
const exportPath = computed(() => getAttr(props.node, 'path') ?? '')
const issues = computed(() => [...parsed.value.issues, ...schema.value.issues])

const NODE_W = 150
const NODE_H = 44
const bounds = computed(() => {
  const nodes = graph.value.nodes
  if (!nodes.length) return { x: 0, y: 0, width: 420, height: 160 }
  const minX = Math.min(...nodes.map((node) => node.x))
  const minY = Math.min(...nodes.map((node) => node.y))
  const maxX = Math.max(...nodes.map((node) => node.x + NODE_W))
  const maxY = Math.max(...nodes.map((node) => node.y + NODE_H))
  return {
    x: minX - 24,
    y: minY - 24,
    width: Math.max(240, maxX - minX + 48),
    height: Math.max(120, maxY - minY + 48)
  }
})
const viewBox = computed(() => {
  const b = bounds.value
  return `${b.x} ${b.y} ${b.width} ${b.height}`
})

function center(node: FlowNodeData): { x: number; y: number } {
  return { x: node.x + NODE_W / 2, y: node.y + NODE_H / 2 }
}

function edgePoints(edge: { from: string; to: string }): { x1: number; y1: number; x2: number; y2: number } | null {
  const from = graph.value.nodes.find((node) => node.id === edge.from)
  const to = graph.value.nodes.find((node) => node.id === edge.to)
  if (!from || !to) return null
  const a = center(from)
  const b = center(to)
  return { x1: a.x, y1: a.y, x2: b.x, y2: b.y }
}

function truncate(text: string): string {
  return text.length > 18 ? `${text.slice(0, 17)}…` : text
}

async function onPath(event: Event): Promise<void> {
  if (!editable.value) return
  const value = (event.target as HTMLInputElement).value.trim()
  await session.updateElementAttrs(props.node.start, { path: value || null })
}

async function exportFlow(): Promise<void> {
  if (!session.state.rootPath) {
    session.state.toast = '尚未确定项目根目录，无法导出'
    return
  }
  if (!exportPath.value) {
    const picked = await window.codingdoc.dialog.saveFile(`Data/${schema.value.name || 'flow'}.json`)
    if (!picked) return
    const rel = picked.replace(/\\/g, '/')
    const root = session.state.rootPath.replace(/\\/g, '/').replace(/\/$/, '')
    await session.updateElementAttrs(props.node.start, {
      path: rel.toLowerCase().startsWith(`${root.toLowerCase()}/`) ? rel.slice(root.length + 1) : rel
    })
    session.state.toast = '已设置导出路径，保存后导出'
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

watch(
  () => session.editing.value,
  (editing) => {
    if (!editing) open.value = false
  }
)
watch(open, (value) => {
  if (value) session.state.toast = '图编辑窗口已打开'
})
</script>

<template>
  <div class="flow-block" :data-flow-name="schema.name">
    <div class="flow-head">
      <span class="tag">flow</span>
      <strong>{{ schema.name || '未命名流程图' }}</strong>
      <small>{{ graph.nodes.length }} 节点 · {{ graph.edges.length }} 连线</small>
      <span class="spacer" />
      <label v-if="editable" class="export-path">
        path
        <input data-action="flow-path" :value="exportPath" placeholder="Data/flow.json" @change="onPath" />
      </label>
      <span v-else-if="exportPath" class="docs-note">path={{ exportPath }}</span>
      <button v-if="editable" type="button" class="open-flow" data-action="open-flow" @click="open = true">
        打开画布
      </button>
      <button v-if="editable" type="button" class="export-btn" data-action="export-flow" @click="exportFlow">
        {{ exportPath ? '导出' : '设置导出路径' }}
      </button>
    </div>

    <div class="flow-thumb-wrap">
      <svg class="flow-thumb" :viewBox="viewBox" role="img" aria-label="流程图缩略图">
        <line
          v-for="edge in graph.edges"
          :key="edge.id"
          :x1="edgePoints(edge)?.x1"
          :y1="edgePoints(edge)?.y1"
          :x2="edgePoints(edge)?.x2"
          :y2="edgePoints(edge)?.y2"
          class="flow-thumb-edge"
        />
        <g v-for="node in graph.nodes" :key="node.id" class="flow-thumb-node">
          <rect :x="node.x" :y="node.y" :width="NODE_W" :height="NODE_H" rx="7" />
          <text :x="node.x + 8" :y="node.y + 18">{{ node.id }}</text>
          <text class="flow-thumb-label" :x="node.x + 8" :y="node.y + 34">
            {{ truncate(nodeText(node, schema.nodeFields)) }}
          </text>
        </g>
      </svg>
    </div>

    <div v-if="issues.length" class="flow-issues">
      <span v-for="(issue, index) in issues" :key="index">{{ issue }}</span>
    </div>
    <div v-if="session.state.exportStale" class="data-issues stale">数据已过期，请重新导出</div>

    <FlowEditorWindow v-if="open && editable" :node="props.node" @close="open = false" />
  </div>
</template>

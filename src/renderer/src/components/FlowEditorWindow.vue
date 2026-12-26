<script setup lang="ts">
/**
 * 图编辑窗口（需求 8.2.4）：Vue Flow 画布 + 右侧 inspector。
 * 所有写回都走 DocSession.setElementRaw（同一撤销栈），取消不改变源码。
 */
import { computed, ref } from 'vue'
import { VueFlow, useVueFlow, type EdgeTypesObject, type NodeTypesObject } from '@vue-flow/core'
import '@vue-flow/core/dist/style.css'
import '@vue-flow/core/dist/theme-default.css'
import type { DocElement } from '@shared/types'
import {
  addFlowEdge,
  addFlowNode,
  edgeText,
  flowSchema,
  inspectorFields,
  nodeText,
  parseFlow,
  serializeFlow,
  type FlowGraph
} from '@shared/doc/flow'
import { getAttr } from '@shared/doc/parser'
import { dslLang } from '@shared/doc/dsl'
import { useDocSession } from '@renderer/stores/docContext'
import FlowNodeCard from './FlowNodeCard.vue'
import FlowEdgeLine from './FlowEdgeLine.vue'
import FlowFieldControl from './FlowFieldControl.vue'

const props = defineProps<{ node: DocElement }>()
const emit = defineEmits<{ (event: 'close'): void }>()
const session = useDocSession()
const { zoomIn, zoomOut, fitView } = useVueFlow()

const graph = ref<FlowGraph>(JSON.parse(JSON.stringify(parseFlow(props.node.raw).graph)))
const dirty = ref(false)
const schema = computed(() => flowSchema(session.parsed.value, props.node))
const lang = computed(() => dslLang(getAttr(props.node, 'lang')))
const exportPath = ref(getAttr(props.node, 'path') ?? '')

type Selection = { kind: 'node' | 'edge'; id: string } | null
const selected = ref<Selection>(null)
const connectFrom = ref('')
const connectTo = ref('')

const nodeTypes = { flowNode: FlowNodeCard } as unknown as NodeTypesObject
const edgeTypes = { flowLine: FlowEdgeLine } as unknown as EdgeTypesObject

const vfNodes = computed(() =>
  graph.value.nodes.map((node) => ({
    id: node.id,
    type: 'flowNode',
    position: { x: node.x, y: node.y },
    data: {
      text: nodeText(node, schema.value.nodeFields),
      add: () => onAddNode(node.x + 40, node.y + 100),
      remove: () => onDeleteNode(node.id)
    }
  }))
)

const vfEdges = computed(() =>
  graph.value.edges.map((edge) => ({
    id: edge.id,
    type: 'flowLine',
    source: edge.from,
    target: edge.to,
    label: edgeText(edge, schema.value.edgeFields),
    data: {
      add: () => onConnect({ source: edge.to, target: edge.from }),
      remove: () => onDeleteEdge(edge.id)
    }
  }))
)

const selectedNode = computed(() =>
  selected.value?.kind === 'node' ? graph.value.nodes.find((node) => node.id === selected.value?.id) : undefined
)
const selectedEdge = computed(() =>
  selected.value?.kind === 'edge' ? graph.value.edges.find((edge) => edge.id === selected.value?.id) : undefined
)
const visibleNodeFields = computed(() => inspectorFields(schema.value.nodeFields))
const visibleEdgeFields = computed(() => inspectorFields(schema.value.edgeFields))

function onAddNode(x = 80, y = 80): void {
  const node = addFlowNode(graph.value, schema.value, x, y)
  selected.value = { kind: 'node', id: node.id }
  dirty.value = true
}

function onConnect(connection: { source?: string | null; target?: string | null }): void {
  const from = connection.source ?? connectFrom.value
  const to = connection.target ?? connectTo.value
  if (!from || !to || from === to) return
  const edge = addFlowEdge(graph.value, schema.value, from, to)
  selected.value = { kind: 'edge', id: edge.id }
  dirty.value = true
  connectFrom.value = ''
  connectTo.value = ''
}

function onDeleteNode(id: string): void {
  graph.value.nodes = graph.value.nodes.filter((node) => node.id !== id)
  graph.value.edges = graph.value.edges.filter((edge) => edge.from !== id && edge.to !== id)
  if (selected.value?.id === id) selected.value = null
  dirty.value = true
}

function onDeleteEdge(id: string): void {
  graph.value.edges = graph.value.edges.filter((edge) => edge.id !== id)
  if (selected.value?.id === id) selected.value = null
  dirty.value = true
}

function onNodeDragStop(event: { node: { id: string; position: { x: number; y: number } } }): void {
  const node = event.node
  const target = graph.value.nodes.find((item) => item.id === node.id)
  if (!target) return
  target.x = Math.round(node.position.x)
  target.y = Math.round(node.position.y)
  dirty.value = true
}

function updateField(name: string, value: unknown): void {
  if (!selected.value) return
  const target = selected.value.kind === 'node' ? selectedNode.value : selectedEdge.value
  if (target) target[name] = value
  dirty.value = true
}

function apply(): void {
  const outcome = session.setElementRaw(props.node.start, serializeFlow(graph.value))
  if (outcome?.changed) {
    dirty.value = false
    emit('close')
  }
}

async function onPath(event: Event): Promise<void> {
  const value = (event.target as HTMLInputElement).value.trim()
  await session.updateElementAttrs(props.node.start, { path: value || null })
}

function cancel(): void {
  emit('close')
}
</script>

<template>
  <div class="flow-window" data-action="flow-window" :data-flow-name="schema.name">
    <div class="flow-window-head">
      <strong>{{ schema.name || '未命名流程图' }}</strong>
      <span class="flow-dirty" v-if="dirty">未保存改动</span>
      <label class="export-path">
        path
        <input data-action="flow-path" :value="exportPath" placeholder="Data/dialogues.json" @change="onPath" />
      </label>
      <button type="button" data-action="flow-zoom-out" @click="zoomOut?.()">−</button>
      <button type="button" data-action="flow-zoom-in" @click="zoomIn?.()">＋</button>
      <button type="button" data-action="flow-fit" @click="fitView?.()">适应</button>
      <span class="spacer" />
      <button type="button" class="flow-apply" data-action="flow-apply" @click="apply">应用并关闭</button>
      <button type="button" class="flow-cancel" data-action="flow-cancel" @click="cancel">取消</button>
    </div>

    <div class="flow-window-body">
      <div class="flow-canvas">
        <VueFlow
          :nodes="vfNodes"
          :edges="vfEdges"
          :node-types="nodeTypes"
          :edge-types="edgeTypes"
          :fit-view-on-init="true"
          :min-zoom="0.2"
          :max-zoom="3"
          @connect="onConnect"
          @node-click="(event) => (selected = { kind: 'node', id: event.node.id })"
          @edge-click="(event) => (selected = { kind: 'edge', id: event.edge.id })"
          @node-drag-stop="onNodeDragStop"
          @pane-click="selected = null"
        />
        <div class="flow-toolbar nodrag nopan">
          <button type="button" data-action="add-node" @click="onAddNode()">新增节点</button>
          <select data-action="connect-from" v-model="connectFrom">
            <option value="">起点</option>
            <option v-for="node in graph.nodes" :key="node.id" :value="node.id">{{ node.id }}</option>
          </select>
          <select data-action="connect-to" v-model="connectTo">
            <option value="">终点</option>
            <option v-for="node in graph.nodes" :key="node.id" :value="node.id">{{ node.id }}</option>
          </select>
          <button type="button" data-action="add-edge" @click="onConnect({})">新增连线</button>
          <button
            type="button"
            data-action="delete-selected"
            :disabled="!selected"
            @click="selected?.kind === 'node' ? onDeleteNode(selected.id) : selected && onDeleteEdge(selected.id)"
          >
            删除选中
          </button>
        </div>
      </div>

      <aside class="flow-inspector">
        <template v-if="selectedNode">
          <h4>节点 {{ selectedNode.id }}</h4>
          <FlowFieldControl
            v-for="field in visibleNodeFields"
            :key="field.name"
            :field="field"
            :value="selectedNode[field.name]"
            :lang="lang"
            @update:value="updateField(field.name, $event)"
          />
          <small v-if="!visibleNodeFields.length">没有 showinspector=true 的字段</small>
        </template>
        <template v-else-if="selectedEdge">
          <h4>连线 {{ selectedEdge.id }}</h4>
          <FlowFieldControl
            v-for="field in visibleEdgeFields"
            :key="field.name"
            :field="field"
            :value="selectedEdge[field.name]"
            :lang="lang"
            @update:value="updateField(field.name, $event)"
          />
        </template>
        <template v-else>
          <h4>图信息</h4>
          <dl class="flow-info">
            <dt>名称</dt><dd>{{ schema.name || '未命名' }}</dd>
            <dt>节点 / 连线</dt><dd>{{ graph.nodes.length }} / {{ graph.edges.length }}</dd>
            <dt>节点类型</dt><dd>{{ schema.nodeType || '—' }}</dd>
            <dt>边类型</dt><dd>{{ schema.edgeType || '默认 label' }}</dd>
            <dt>导出目标</dt><dd>{{ exportPath || '未设置' }}</dd>
          </dl>
          <p class="flow-hint">选中节点或连线后在此编辑字段；只显示 showinspector=true 的字段。</p>
        </template>
      </aside>
    </div>
  </div>
</template>

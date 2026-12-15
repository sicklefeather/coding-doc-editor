/** Vue Flow 测试桩：jsdom 里不需要真实画布几何，只保留事件与插槽 */
import { defineComponent, h } from 'vue'

export const Position = { Left: 'left', Right: 'right', Top: 'top', Bottom: 'bottom' }

export const VueFlow = defineComponent({
  name: 'VueFlow',
  props: ['nodes', 'edges', 'nodeTypes', 'edgeTypes'],
  emits: ['connect', 'nodeClick', 'edgeClick', 'nodeDragStop', 'paneClick'],
  setup(props, { slots, emit }) {
    return () =>
      h('div', { class: 'vue-flow-mock' }, [
        h(
          'button',
          {
            type: 'button',
            'data-action': 'mock-node-click',
            onClick: () => {
              const node = (props.nodes as Array<{ id: string }> | undefined)?.[0]
              if (node) emit('nodeClick', { node })
            }
          },
          '节点1'
        ),
        slots.default?.()
      ])
  }
})

export const Handle = defineComponent({
  name: 'Handle',
  props: ['type', 'position'],
  setup: () => () => h('div', { class: 'mock-handle' })
})

export const BaseEdge = defineComponent({
  name: 'BaseEdge',
  props: ['id', 'path'],
  setup: () => () => h('path', { class: 'mock-edge' })
})

export const EdgeLabelRenderer = defineComponent({
  name: 'EdgeLabelRenderer',
  setup: (_props, { slots }) => () => h('div', { class: 'mock-edge-label' }, slots.default?.())
})

export function getBezierPath(): [string, number, number, number, number] {
  return ['M0,0 L1,1', 0, 0, 0, 0]
}

export function useVueFlow(): { zoomIn(): void; zoomOut(): void; fitView(): void } {
  return { zoomIn() {}, zoomOut() {}, fitView() {} }
}

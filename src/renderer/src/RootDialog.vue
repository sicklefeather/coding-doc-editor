<script setup lang="ts">
/**
 * 「选择项目根目录」弹窗（需求 4.3.1）
 * 三种探测情况复用同一个窗口，只是预填值不同。
 * 界面只保留：标题、路径输入 + 浏览、取消 / 确认。
 * 取消 = 用文档所在目录兜底（需求 4.3.3）。
 */
import { onMounted, ref } from 'vue'

const api = window.codingdoc

const inputEl = ref<HTMLInputElement | null>(null)
const suggested = ref<string | null>(null)
const value = ref('')
const error = ref('')
const busy = ref(false)

onMounted(async () => {
  const params = await api.dialog.getParams()
  suggested.value = params.suggested
  value.value = params.suggested ?? ''
  inputEl.value?.focus()
  inputEl.value?.select()
})

async function browse() {
  const picked = await api.dialog.browse(value.value || suggested.value || null)
  if (picked) {
    value.value = picked
    error.value = ''
    inputEl.value?.focus()
  }
}

async function confirm() {
  const path = value.value.trim()
  if (!path) {
    error.value = '请选择项目根目录'
    inputEl.value?.focus()
    return
  }
  busy.value = true
  error.value = ''
  try {
    await api.dialog.confirm(path)
  } catch (cause) {
    error.value = (cause as Error).message
    busy.value = false
  }
}

async function cancel() {
  busy.value = true
  await api.dialog.confirm(null)
}
</script>

<template>
  <div class="root-dialog">
    <div class="label">选择项目根目录</div>

    <div class="path-row">
      <input
        ref="inputEl"
        v-model="value"
        placeholder="项目根目录（绝对路径）"
        spellcheck="false"
        @keydown.enter="confirm"
      />
      <button class="btn" @click="browse">浏览</button>
    </div>

    <div class="error" :title="error">{{ error }}</div>

    <div class="actions">
      <button class="btn" :disabled="busy" @click="cancel">取消</button>
      <button class="btn primary" :disabled="busy" @click="confirm">确认</button>
    </div>
  </div>
</template>

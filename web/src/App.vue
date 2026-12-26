<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { RouterView, useRoute, useRouter } from 'vue-router'
import AccountChoices from './AccountChoices.vue'
import { rankingActive, taskActive, type TaskAction } from './api.js'
import BootPanel from './BootPanel.vue'
import { errorText } from './format.js'
import RankingPanel from './RankingPanel.vue'
import { useDirectoryPicker } from './useDirectoryPicker.js'
import { useLetterService } from './useLetterService.js'

const { state, operation, error, act } = useLetterService()
const { embedded, picking, pick } = useDirectoryPicker()
const route = useRoute()
const router = useRouter()
const sourceForm = reactive({ account: '', databasePath: '', manifestPath: '' })
const details = ref<HTMLDetailsElement>()
const chosenAccount = ref('')
const accountChanged = ref(false)

const hasActiveTask = computed(() => state.value?.tasks.some(taskActive) ?? false)
const accountBusy = computed(() => picking.value || !!operation.value || !!state.value?.validating || hasActiveTask.value)
const busy = computed(() => accountBusy.value || rankingActive(state.value?.rank))
const verified = computed(() => {
  const candidate = state.value?.verified
  return !accountChanged.value && candidate?.id === chosenAccount.value ? candidate : undefined
})
const accountStatus = computed(() => {
  if (operation.value === 'verify' || state.value?.validating) return '正在验证读取'
  return verified.value ? '验证通过' : ''
})
const bootStatus = computed(() => operation.value === 'start' ? '正在启动服务'
  : state.value ? '本机服务未启动' : '正在检查服务状态')

watch(state, snapshot => {
  if (!snapshot?.running) {
    chosenAccount.value = ''
    accountChanged.value = false
    return
  }
  if (!snapshot.sources.some(source => source.id === chosenAccount.value)) {
    chosenAccount.value = snapshot.selectedId || snapshot.verified?.id || snapshot.sources[0]?.id || ''
  }
}, { flush: 'sync' })

watch(() => state.value?.running && route.name === 'boot', active => {
  if (active) void router.replace({ name: 'workspace' })
})

async function stop() {
  if ((hasActiveTask.value || rankingActive(state.value?.rank)) &&
      !window.confirm('停止服务将中止正在处理的任务。确定停止吗？')) return
  if (await act({ kind: 'stop' })) await router.replace({ name: 'boot' })
}

async function verify() {
  accountChanged.value = true
  const result = await act({ kind: 'verify', input: { id: chosenAccount.value } })
  if (result) accountChanged.value = false
}

async function addSource() {
  const manifestPath = sourceForm.manifestPath.trim()
  const result = await act({
    kind: 'sources',
    input: {
      account: sourceForm.account.trim(),
      databasePath: sourceForm.databasePath.trim(),
      ...(manifestPath ? { manifestPath } : {}),
    },
  })
  if (!result) return
  Object.assign(sourceForm, { account: '', databasePath: '', manifestPath: '' })
  if (details.value) details.value.open = false
  if (result.selectedId) chosenAccount.value = result.selectedId
  accountChanged.value = true
}

async function selectDirectory() {
  if (accountBusy.value) return
  error.value = ''
  let location: string | null
  try {
    location = await pick()
  } catch (failure) {
    error.value = errorText(failure)
    if (details.value) details.value.open = true
    return
  }
  if (!location) return
  const result = await act({ kind: 'discover', input: { location } })
  if (!result) {
    sourceForm.databasePath = location
    if (details.value) details.value.open = true
    return
  }
  if (result.selectedId) {
    chosenAccount.value = result.selectedId
    accountChanged.value = result.verified?.id !== result.selectedId
  }
  if (details.value) details.value.open = false
}

async function exportGroups(input: { rankId: string; groupIds: string[] }) {
  const previous = new Set(state.value?.tasks.map(task => task.id))
  const result = await act({ kind: 'export', input })
  const created = result?.tasks.find(task => !previous.has(task.id))
  if (created) await router.push({ name: 'task', params: { taskId: created.id } })
}

function onTaskAction(id: string, action: TaskAction) {
  void act({ kind: 'task', id, action })
}
</script>

<template>
  <main class="shell">
    <header v-if="!embedded || state?.running" class="topbar" :class="{ 'topbar-embedded': embedded }">
      <a v-if="!embedded" class="back-link" href="/">← 返回 DSH</a>
      <button v-if="state?.running" id="stop" class="button quiet" type="button"
        :disabled="!!operation || picking" @click="stop">停止服务</button>
    </header>
    <p v-if="error" id="page-error" class="notice error" role="alert">{{ error }}</p>
    <RouterView v-slot="{ Component }">
      <component v-if="!state?.running" :is="route.name === 'boot' ? Component : BootPanel" :status="bootStatus"
        :disabled="!state || !!operation" @start="act({ kind: 'start' })" />
      <div v-else-if="route.name !== 'boot'" id="workspace">
        <header class="page-heading">
          <div>
            <h1>岁末来信</h1>
            <p>选取一年的群聊记录，写一封给自己的信。</p>
          </div>
          <span v-if="verified" id="ready-account" class="account-tag">{{ verified.label }}</span>
        </header>
        <div class="layout">
          <div class="flow">
            <section class="panel" aria-labelledby="account-heading">
              <div class="heading-row">
                <h2 id="account-heading">微信账号</h2>
                <span v-if="accountStatus" id="account-status" class="account-state" role="status">{{ accountStatus }}</span>
              </div>
              <form id="verify-form" class="inline-form" @submit.prevent="verify">
                <AccountChoices v-model="chosenAccount" :sources="state.sources" :disabled="accountBusy"
                  @update:model-value="accountChanged = true" />
                <button id="verify" class="button" type="submit" :disabled="accountBusy || !chosenAccount">验证读取</button>
              </form>
              <div v-if="embedded" class="source-picker">
                <button class="button quiet" type="button" aria-describedby="source-picker-hint"
                  :disabled="accountBusy" @click="selectDirectory">
                  {{ picking ? '正在选择目录' : operation === 'discover' ? '正在查找微信资料' : '选择微信位置' }}
                </button>
                <p id="source-picker-hint">可选微信安装目录，或微信设置「文件管理」中的资料目录。</p>
              </div>
              <details id="source-details" ref="details" class="source-details">
                <summary>添加本机资料</summary>
                <form id="source-form" class="form-stack" @submit.prevent="addSource">
                  <label class="field">
                    <span>账号标识</span>
                    <input v-model="sourceForm.account" name="account" type="text" required autocomplete="off" spellcheck="false">
                  </label>
                  <label class="field">
                    <span>微信数据库目录（绝对路径）</span>
                    <input v-model="sourceForm.databasePath" name="databasePath" type="text" required autocomplete="off" spellcheck="false">
                  </label>
                  <label class="field">
                    <span>已有读取资料的清单路径（可选）</span>
                    <input v-model="sourceForm.manifestPath" name="manifestPath" type="text" autocomplete="off" spellcheck="false">
                  </label>
                  <div>
                    <button id="add-source" class="button quiet" type="submit" :disabled="accountBusy">添加资料</button>
                  </div>
                </form>
              </details>
            </section>
            <RankingPanel v-if="verified" :key="verified.id" :rank="state.rank" :busy="busy" :requesting="operation === 'rank'"
              @rank="act({ kind: 'rank', input: $event })" @export="exportGroups"
              @error="error = $event" />
          </div>
          <component :is="Component" :tasks="verified ? state.tasks : []" :verified="!!verified" :busy="busy"
            :submitting="!!operation" @action="onTaskAction" />
        </div>
      </div>
    </RouterView>
  </main>
</template>

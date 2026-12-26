<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { rankingActive, taskActive } from './api.js'
import RankingPanel from './RankingPanel.vue'
import TasksPanel from './TasksPanel.vue'
import { useLetterService } from './useLetterService.js'

const { state, operation, error, act } = useLetterService()
const sourceForm = reactive({ account: '', databasePath: '', manifestPath: '' })
const details = ref<HTMLDetailsElement>()
const chosenAccount = ref('')
const accountChanged = ref(false)

const hasActiveTask = computed(() => state.value?.tasks.some(taskActive) ?? false)
const accountBusy = computed(() => !!operation.value || !!state.value?.validating || hasActiveTask.value)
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

async function stop() {
  if ((hasActiveTask.value || rankingActive(state.value?.rank)) &&
      !window.confirm('停止服务将中止正在处理的任务。确定停止吗？')) return
  await act({ kind: 'stop' })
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
</script>

<template>
  <main class="shell">
    <header class="topbar">
      <a class="back-link" href="/">← 返回 DSH</a>
      <button v-if="state?.running" id="stop" class="button quiet" type="button"
        :disabled="!!operation" @click="stop">停止服务</button>
    </header>
    <p v-if="error" id="page-error" class="notice error" role="alert">{{ error }}</p>
    <section v-if="!state?.running" id="boot" class="boot" aria-labelledby="boot-heading">
      <div class="station">
        <h1 id="boot-heading">岁末来信</h1>
        <p id="boot-status" role="status">{{ bootStatus }}</p>
        <button id="start" class="power" type="button" aria-label="启动岁末来信" title="启动岁末来信"
          :disabled="!state || !!operation" @click="act({ kind: 'start' })">
          <span class="power-icon" aria-hidden="true"></span>
        </button>
        <p class="power-caption" aria-hidden="true">启动服务</p>
      </div>
    </section>
    <div v-else id="workspace">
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
              <label class="field">
                <span>本机读取账号</span>
                <select id="account" v-model="chosenAccount" name="account" required
                  :disabled="accountBusy || !state.sources.length" @change="accountChanged = true">
                  <option v-if="!state.sources.length" value="">尚未添加本机资料</option>
                  <option v-for="source in state.sources" :key="source.id" :value="source.id">
                    {{ source.label && source.label !== source.account ? source.label + '（' + source.account + '）' : source.account }}
                  </option>
                </select>
              </label>
              <button id="verify" class="button" type="submit" :disabled="accountBusy || !chosenAccount">验证读取</button>
            </form>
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
            @rank="act({ kind: 'rank', input: $event })" @export="act({ kind: 'export', input: $event })"
            @error="error = $event" />
        </div>
        <TasksPanel :tasks="verified ? state.tasks : []" :busy="busy" :submitting="!!operation"
          @action="(id, action) => act({ kind: 'task', id, action })" />
      </div>
    </div>
  </main>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, reactive, ref, watch } from 'vue'
import { RouterView, useRoute, useRouter } from 'vue-router'
import AccountChoices from './AccountChoices.vue'
import { MAX_REQUEST_BYTES, rankingActive, taskActive, type TaskAction } from './api.js'
import BootPanel from './BootPanel.vue'
import { errorText } from './format.js'
import RankingPanel from './RankingPanel.vue'
import TasksPanel from './TasksPanel.vue'
import { useDirectoryPicker } from './useDirectoryPicker.js'
import { useLetterService } from './useLetterService.js'

const { state, operation, error, statusError, refresh, act } = useLetterService()
const { embedded, picking, pick } = useDirectoryPicker()
const route = useRoute()
const router = useRouter()
const previewConstruction = computed(() => route.query.preview === 'construction')
const construction = computed(() => previewConstruction.value || state.value?.startSupported === false)
const showBoot = computed(() => construction.value || !state.value?.running)
const historyPanel = ref<HTMLElement>()
const hasHistory = computed(() => !previewConstruction.value && !!state.value?.savedLetters.length)
const sourceForm = reactive({ account: '', databasePath: '', manifestPath: '' })
const details = ref<HTMLDetailsElement>()
const chosenAccount = ref('')
const accountChanged = ref(false)
const prepareDialog = ref<HTMLDialogElement>()
const manifestInput = ref<HTMLInputElement>()
const chooseManifestButton = ref<HTMLButtonElement>()
const fontInput = ref<HTMLInputElement>()
const prepareId = ref('')
const prepareNeedsFile = ref(false)
let prepareSequence = 0
let cancelSessionNavigation: (() => void) | undefined
let sessionNavigationSequence = 0
const prepareAccount = computed(() => state.value?.sources.find(source => source.id === prepareId.value))

const hasActiveTask = computed(() => state.value?.tasks.some(taskActive) ?? false)
const accountBusy = computed(() => picking.value || !!operation.value || !!state.value?.validating || hasActiveTask.value)
const busy = computed(() => accountBusy.value || rankingActive(state.value?.rank))
const verified = computed(() => {
  const candidate = state.value?.verified
  return !accountChanged.value && candidate?.id === chosenAccount.value ? candidate : undefined
})
const accountStatus = computed(() => {
  if (operation.value === 'prepare' || state.value?.validating) return '正在准备读取'
  return verified.value ? '已准备读取' : ''
})
const bootStatus = computed(() => {
  if (operation.value === 'start') return '正在启动服务'
  if (state.value) return '这一年，你过得还好吗？'
  return statusError.value ? '未能读取服务状态' : '正在检查服务状态'
})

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

watch(() => !showBoot.value && route.name === 'boot', active => {
  if (active) void router.replace({ name: 'workspace' })
})

watch(() => route.params.taskId, id => {
  if (typeof id === 'string' && state.value?.running) void refresh()
})

onBeforeUnmount(() => cancelSessionNavigation?.())

async function stop() {
  if ((hasActiveTask.value || rankingActive(state.value?.rank)) &&
      !window.confirm('停止服务将中止正在处理的任务。确定停止吗？')) return
  if (await act({ kind: 'stop' })) await router.replace({ name: 'boot' })
}

function beginPrepare() {
  const dialog = prepareDialog.value
  if (!dialog || dialog.open || accountBusy.value || !chosenAccount.value) return
  error.value = ''
  prepareId.value = chosenAccount.value
  prepareNeedsFile.value = false
  prepareSequence++
  dialog.showModal()
}

function resetPrepare() {
  if (prepareDialog.value?.open) return
  prepareId.value = ''
  error.value = ''
  if (manifestInput.value) manifestInput.value.value = ''
}

async function prepare(manifestText?: string) {
  const id = prepareId.value
  if (!id || !prepareAccount.value || accountBusy.value) return
  accountChanged.value = true
  const result = await act({
    kind: 'prepare',
    input: { id, consent: true, ...(manifestText === undefined ? {} : { manifestText }) },
  })
  if (!result || prepareId.value !== id) return
  if (result.prepareFileRequired) {
    prepareNeedsFile.value = true
    await nextTick()
    chooseManifestButton.value?.focus()
    return
  }
  if (result.verified?.id !== id) return
  accountChanged.value = false
  prepareDialog.value?.close()
}

async function prepareFromFile(event: Event) {
  const input = event.currentTarget as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file || !prepareNeedsFile.value || !prepareId.value || accountBusy.value) return
  const sequence = prepareSequence
  if (file.size >= MAX_REQUEST_BYTES) {
    error.value = '读取配置文件过大，请选择较小的 JSON 文件'
    return
  }
  try {
    const text = await file.text()
    if (prepareDialog.value?.open && prepareSequence === sequence) await prepare(text)
  } catch {
    if (prepareDialog.value?.open && prepareSequence === sequence) error.value = '无法读取所选择的配置文件'
  }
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

function importFont(event: Event) {
  const input = event.currentTarget as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (file) void act({ kind: 'font', file })
}

function openSession(sessionId: string) {
  const origin = window.location.origin
  const unavailable = '未能跳转到 DSH 对话，请在 DSH 会话列表中打开这封来信的对话。'
  error.value = ''
  cancelSessionNavigation?.()
  if (!embedded || origin === 'null') {
    error.value = unavailable
    return
  }
  const requestId = globalThis.crypto?.randomUUID?.() ?? String(performance.timeOrigin) + '.' + (++sessionNavigationSequence)
  const timer = window.setTimeout(() => finish(unavailable), 2000)
  function cleanup() {
    window.clearTimeout(timer)
    window.removeEventListener('message', receive)
    cancelSessionNavigation = undefined
  }
  function finish(failure?: string) {
    cleanup()
    if (failure) error.value = failure
  }
  function receive(event: MessageEvent<unknown>) {
    if (event.source !== window.parent || event.origin !== origin) return
    const data = event.data
    if (typeof data !== 'object' || data === null || !('type' in data) ||
        data.type !== 'year-end-letter:session-result' || !('requestId' in data) || data.requestId !== requestId ||
        !('status' in data)) return
    finish(data.status === 'opened' ? undefined : unavailable)
  }
  cancelSessionNavigation = cleanup
  window.addEventListener('message', receive)
  try {
    window.parent.postMessage({ type: 'year-end-letter:open-session', requestId, sessionId }, origin)
  } catch {
    finish(unavailable)
  }
}

async function onTaskAction(id: string, action: TaskAction) {
  const result = await act({ kind: 'task', id, action })
  if (action !== 'handoff') return
  const sessionId = result?.tasks.find(task => task.id === id)?.sessionId
  if (sessionId) openSession(sessionId)
}
</script>

<template>
  <main :class="showBoot ? 'boot-shell' : 'shell'">
    <header v-if="!embedded || !showBoot" class="topbar" :class="{ 'topbar-embedded': embedded }">
      <a v-if="!embedded" class="back-link" href="/">← 返回 DSH</a>
      <button v-if="!showBoot" id="stop" class="button quiet" type="button"
        :disabled="!!operation || picking" @click="stop">停止服务</button>
    </header>
    <p v-if="!showBoot && (statusError || (error && !prepareId))" id="page-error" class="notice error" role="alert">
      {{ statusError || error }}
    </p>
    <RouterView v-slot="{ Component }">
      <template v-if="showBoot">
        <component :is="route.name === 'boot' ? Component : BootPanel" :status="bootStatus"
          :construction="construction" :error="previewConstruction ? '' : statusError || error" :has-history="hasHistory"
          :disabled="!state || !!operation" :can-retry="!state && !!statusError"
          @start="act({ kind: 'start' })" @retry="refresh" @history="historyPanel?.focus()" />
        <div v-if="hasHistory && state" ref="historyPanel" class="shell boot-history" tabindex="-1">
          <TasksPanel :tasks="state.savedLetters" :verified="false" :history="true"
            :busy="false" :submitting="!!operation" @action="onTaskAction" @open-session="openSession" @refresh="refresh" />
        </div>
      </template>
      <div v-else-if="state && route.name !== 'boot'" id="workspace">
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
              <form id="verify-form" class="inline-form" @submit.prevent="beginPrepare">
                <AccountChoices v-model="chosenAccount" :sources="state.sources" :disabled="accountBusy"
                  @update:model-value="accountChanged = true" />
                <button id="verify" class="button" type="submit" :disabled="accountBusy || !chosenAccount">准备读取数据</button>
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
            <section v-if="state.hasFont !== undefined" class="panel" aria-labelledby="font-heading">
              <div class="heading-row">
                <h2 id="font-heading">来信字体</h2>
                <span class="account-state">{{ state.hasFont ? '已导入仓耳今楷 02 W04' : '使用本机楷体' }}</span>
              </div>
              <p id="font-hint" class="empty">可导入内嵌仓耳今楷 02 W04 的本机 HTML 或字体 CSS。</p>
              <input ref="fontInput" type="file" accept=".html,.htm,.css" aria-label="来信字体文件" hidden @change="importFont">
              <button class="button quiet" type="button" aria-describedby="font-hint" :disabled="busy"
                @click="fontInput?.click()">{{ operation === 'font' ? '正在导入' : '导入来信字体' }}</button>
            </section>
          </div>
          <component :is="Component" :tasks="verified ? state.tasks : state.savedLetters"
            :verified="!!verified" :history="!verified" :busy="busy"
            :submitting="!!operation" :handoff-available="state.hasFont !== undefined" :quick-available="state.quickAvailable"
            @action="onTaskAction" @open-session="openSession" @refresh="refresh" />
        </div>
      </div>
    </RouterView>
    <dialog ref="prepareDialog" class="panel prepare-dialog" aria-labelledby="prepare-heading" aria-describedby="prepare-copy"
      @close="resetPrepare" @cancel="operation && $event.preventDefault()">
      <h2 id="prepare-heading">{{ prepareNeedsFile ? '未能自动取得读取密钥' : '授权读取微信聊天记录' }}</h2>
      <div id="prepare-copy" class="prepare-copy">
        <template v-if="prepareNeedsFile">
          <p>未能为 <strong>{{ prepareAccount?.label }}</strong> 自动取得可用的数据库读取密钥。</p>
          <p v-if="state?.prepareNotice">{{ state.prepareNotice }}</p>
          <p>请确认微信已登录并保持运行，取消后重新点击「准备读取数据」；也可以选择已有的授权读取配置 JSON 文件继续。</p>
        </template>
        <template v-else>
          <p>准备后，岁末来信可以读取 <strong>{{ prepareAccount?.label }}</strong> 的本机微信聊天记录。</p>
          <p>同意后，岁末来信会先验证并复用本机保存的数据库密钥缓存。需要补充时，会在 Windows 上以只读方式扫描正在运行的微信进程内存，只识别并逐库校验数据库密钥，不保留其他内存内容，也不会把密钥发送到网络。通过的密钥保存在本机插件数据目录，供下次自动复用。</p>
          <p>每次启动服务后，读取聊天资料仍需重新授权。使用已有的授权配置时，只将本次会话使用的密钥保留在内存。</p>
          <p>生成来信时，模型会处理本次导出的聊天材料。使用远程模型时，参与生成的内容可能会发送至模型提供方。</p>
        </template>
      </div>
      <input id="prepare-file" ref="manifestInput" type="file" accept=".json,application/json" aria-label="已有授权读取配置 JSON"
        hidden @change="prepareFromFile">
      <p v-if="error" class="notice error" role="alert">{{ error }}</p>
      <div class="prepare-actions">
        <button class="button quiet" type="button" autofocus :disabled="!!operation" @click="prepareDialog?.close()">取消</button>
        <button v-if="prepareNeedsFile" ref="chooseManifestButton" class="button" type="button" :disabled="!!operation"
          @click="manifestInput?.click()">{{ operation === 'prepare' ? '正在准备读取' : '选择配置文件' }}</button>
        <button v-else class="button" type="button" :disabled="!!operation" @click="prepare()">
          {{ operation === 'prepare' ? '正在准备读取' : '同意并准备' }}
        </button>
      </div>
    </dialog>
  </main>
</template>

<script setup lang="ts">
import { computed, nextTick, reactive, ref, useId } from 'vue'
import { RouterLink } from 'vue-router'
import type { TaskSummary } from '../../src/contracts.js'
import { ROOT, taskActive, type TaskAction } from './api.js'
import { dateTime } from './format.js'
import LetterSeal from './LetterSeal.vue'
import TaskProgress from './TaskProgress.vue'

const props = defineProps<{
  tasks: readonly TaskSummary[]
  verified: boolean
  busy: boolean
  submitting: boolean
  handoffAvailable?: boolean
  quickAvailable?: boolean
  taskId?: string
  history?: boolean
}>()
const emit = defineEmits<{
  action: [id: string, action: TaskAction]
  'open-session': [sessionId: string]
  'select-task': []
  refresh: []
}>()
const detail = computed(() => !!props.taskId && !props.history)
const visible = computed(() => detail.value ? props.tasks.filter(task => task.id === props.taskId) : props.tasks)
const heading = useId()
const previewHeading = useId()
type WritingMode = 'quick' | 'free'
type LetterVersion = { id: string; mode: WritingMode }
const chosenModes = reactive<Record<string, WritingMode | undefined>>({})
const modes: WritingMode[] = ['quick', 'free']
const previewDialog = ref<HTMLDialogElement>()
const preview = ref<LetterVersion>()

const labels: Record<TaskSummary['status'], string> = {
  exporting: '正在收集材料', ready: '材料已就绪', writing: '正在写信',
  submitted: '已交给 DSH', completed: '信已写好', failed: '这次没能完成', cancelled: '已取消',
}

function mode(task: TaskSummary): WritingMode {
  if (task.quick?.status === 'writing') return 'quick'
  const chosen = chosenModes[task.id]
  if (chosen) return chosen
  if (task.hasLetter) return 'free'
  if (task.quick?.hasLetter) return 'quick'
  if (task.sessionId) return 'free'
  return task.quick ? 'quick' : task.mode ?? 'quick'
}

function displayStatus(task: TaskSummary): TaskSummary['status'] {
  if (taskActive(task)) return task.status === 'exporting' ? 'exporting' : 'writing'
  if (!detail.value) return task.hasLetter || task.quick?.hasLetter ? 'completed' : task.quick?.status ?? task.status
  if (mode(task) === 'free' || !task.hasMaterials) return task.status
  return task.quick?.status ?? 'ready'
}

function canGenerate(task: TaskSummary) {
  return props.verified && task.hasMaterials && !taskActive(task) &&
    (mode(task) === 'quick' ? !task.quick?.hasLetter : !task.sessionId && !task.hasLetter)
}

function versions(task: TaskSummary) {
  return modes.filter(kind => (!detail.value || mode(task) === kind) &&
    (kind === 'quick' ? task.quick?.hasLetter : task.hasLetter))
}

function versionName(task: TaskSummary, kind: WritingMode) {
  if (!task.hasLetter || !task.quick?.hasLetter) return ''
  return kind === 'quick' ? '快速版' : '自由版'
}

function timestamp(task: TaskSummary) {
  const created = new Date(task.createdAt)
  return Number.isFinite(created.valueOf()) ? dateTime.format(created) : ''
}

function letterUrl(letter: LetterVersion, asDownload = false) {
  const params = new URLSearchParams()
  if (letter.mode === 'quick') params.set('mode', 'quick')
  if (asDownload) params.set('download', '1')
  const query = params.toString()
  return ROOT + '/letters/' + encodeURIComponent(letter.id) + (query ? '?' + query : '')
}

async function openLetter(task: TaskSummary, mode: WritingMode) {
  const dialog = previewDialog.value
  if (!dialog || dialog.open || preview.value) return
  preview.value = { id: task.id, mode }
  await nextTick()
  if (dialog.isConnected) dialog.showModal()
}
</script>

<template>
  <section class="panel tasks" :class="{ detail }" :aria-labelledby="heading">
    <div class="heading-row">
      <h2 :id="heading">{{ history ? '历史来信' : detail ? '写给这一年的你' : '写信记录' }}</h2>
      <RouterLink v-if="detail" class="text-link" :to="{ name: 'workspace' }">回到书桌</RouterLink>
    </div>
    <p v-if="!visible.length" class="empty">
      {{ history ? '收到的信，会好好收在这里。' : detail ? '这里没有找到这封信，回到书桌再看看吧。' : '开始收集材料后，就能在这里查看进展。' }}
    </p>
    <ol v-else class="task-list">
      <li v-for="task in visible" :key="task.id" class="task">
        <div class="task-heading">
          <h3 data-task-title>
            <RouterLink v-if="!detail && verified" :to="{ name: 'task', params: { taskId: task.id } }"
              @click="emit('select-task')">
              {{ task.title || '岁末来信' }} <span aria-hidden="true">›</span>
            </RouterLink>
            <template v-else>{{ task.title || '岁末来信' }}</template>
          </h3>
          <span class="task-status" data-task-status :data-status="displayStatus(task)">
            {{ task.archiveId && task.status === 'exporting' ? '正在打开存档' : labels[displayStatus(task)] }}
          </span>
        </div>
        <div class="task-time">
          <time data-task-time :datetime="task.createdAt">{{ timestamp(task) }}</time>
          <span v-if="task.groupCount"> · {{ task.groupCount }} 个会话</span>
        </div>

        <template v-if="detail && verified && taskActive(task)">
          <TaskProgress :task="task" />
          <div class="task-actions">
            <button class="button quiet" data-task-cancel type="button"
              :disabled="submitting" @click="emit('action', task.id, 'cancel')">取消任务</button>
          </div>
        </template>
        <template v-else>
          <fieldset v-if="detail && verified && (task.hasMaterials || (task.quick?.hasLetter && (task.hasLetter || task.sessionId)))"
            class="writing-modes">
            <legend>写信模式</legend>
            <label v-for="kind in modes" :key="kind">
              <input type="radio" :name="'writing-mode-' + task.id" :checked="mode(task) === kind"
                @change="chosenModes[task.id] = kind">
              {{ kind === 'quick' ? '快速模式' : '自由模式' }}
            </label>
          </fieldset>
          <p v-if="detail && verified && task.error && (!task.hasMaterials || mode(task) === 'free')"
            class="task-error" data-task-error>{{ task.error }}</p>
          <p v-if="detail && verified && mode(task) === 'quick' && task.quick?.error"
            class="task-error" data-task-quick-error>{{ task.quick.error }}</p>

          <div v-if="detail && canGenerate(task)" class="invitation">
            <p>{{ mode(task) === 'quick' ? '让 DSH 细读这份材料，写一封排好版的信。'
              : '在 DSH 对话中写信。读完后，你还可以接着聊。' }}</p>
            <p>使用远程模型时，相关聊天内容可能会发送给模型提供方。</p>
            <template v-if="mode(task) === 'quick'">
              <button class="button" data-task-write type="button"
                :disabled="busy || !quickAvailable" @click="emit('action', task.id, 'quick')">
                {{ task.quick ? '重新生成来信' : '生成来信' }}
              </button>
              <p v-if="!quickAvailable" class="notice">
                {{ quickAvailable === undefined ? '完全退出并重新打开 DSH 后，即可使用快速模式。'
                  : '当前 DSH 暂无法使用快速模式。你也可以选择自由模式。' }}
              </p>
            </template>
            <template v-else>
              <button class="button" data-task-write type="button" :disabled="busy || !handoffAvailable"
                @click="emit('action', task.id, 'handoff')">{{ task.error ? '重新交给 DSH 写信' : '交给 DSH 写信' }}</button>
              <p v-if="!handoffAvailable" class="notice">完全退出并重新打开 DSH 后，即可把材料交给对话写信。</p>
            </template>
          </div>

          <template v-for="version in versions(task)" :key="version">
            <div v-if="detail" class="delivery">
              <LetterSeal />
              <p>有一封写给你的信</p>
            </div>
            <div class="task-actions delivery-actions">
              <button class="button" :data-task-open="version === 'free' ? '' : undefined"
                :data-task-open-quick="version === 'quick' ? '' : undefined" type="button"
                @click="openLetter(task, version)">
                {{ detail ? '拆开来信' : '打开' + versionName(task, version) + '来信' }}
              </button>
              <a class="text-link" :data-task-download="version === 'free' ? '' : undefined"
                :data-task-download-quick="version === 'quick' ? '' : undefined"
                :href="letterUrl({ id: task.id, mode: version }, true)" download="来信.html">
                下载{{ detail ? '' : versionName(task, version) }} HTML
              </a>
            </div>
          </template>

          <template v-if="task.sessionId && (!detail || mode(task) === 'free')">
            <p v-if="detail && !task.hasLetter" class="invitation">
              材料已送到 DSH。你可以回到对话，看看信写到哪里了。
            </p>
            <div class="task-actions">
              <button class="button" :class="{ quiet: task.hasLetter || !detail }" data-task-session type="button"
                @click="emit('open-session', task.sessionId)">打开 DSH 对话</button>
              <button v-if="!task.hasLetter" class="button quiet" type="button" :disabled="submitting"
                @click="emit('refresh')">检查来信</button>
            </div>
          </template>
        </template>

        <div v-if="verified && task.hasMaterials" class="task-actions">
          <button class="button quiet" data-task-folder type="button"
            :disabled="submitting" @click="emit('action', task.id, 'folder')">打开存档文件夹</button>
        </div>
      </li>
    </ol>
    <dialog ref="previewDialog" class="letter-preview" :aria-labelledby="previewHeading" @close="preview = undefined">
      <template v-if="preview">
        <header class="letter-preview-header">
          <h2 :id="previewHeading">来信预览</h2>
          <div class="task-actions">
            <a class="text-link" :href="letterUrl(preview, true)" download="来信.html">下载 HTML</a>
            <button class="button quiet" type="button" autofocus @click="previewDialog?.close()">关闭预览</button>
          </div>
        </header>
        <iframe :src="letterUrl(preview)" title="岁末来信 HTML" sandbox="" referrerpolicy="no-referrer"></iframe>
      </template>
    </dialog>
  </section>
</template>

<style scoped>
.task-list { list-style: none; margin: 0; padding: 0; }
.task { border-top: 1px solid var(--line); padding: 18px 0; }
.task:last-child { padding-bottom: 0; }
.task-heading {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px 10px;
}
.task h3 { margin: 0; font: 600 16px/1.5 var(--heading); overflow-wrap: anywhere; }
.task-heading a { text-decoration: none; }
.task-heading a:hover { text-decoration: underline; }
.task-status { color: var(--accent); font-size: 13px; }
.task-status[data-status="failed"] { color: var(--danger); }
.task-time { color: var(--muted); font-size: 13px; display: block; margin-top: 5px; }
.task-error { color: var(--danger); font-size: 14px; overflow-wrap: anywhere; }
.task-actions { display: flex; flex-wrap: wrap; gap: 8px 12px; align-items: center; margin-block-start: 10px; }
.task-actions .button { min-height: 36px; padding: 6px 12px; }
.detail .task-actions { justify-content: center; }
.detail .task h3 { font-size: 19px; }
.detail .delivery-actions { margin-block: 20px 28px; }
.detail .delivery-actions .button { min-height: 44px; padding-inline: 26px; }
.delivery { text-align: center; margin-top: 28px; }
.delivery p { margin: 0; font: 600 clamp(23px, 3vw, 30px)/1.5 var(--heading); letter-spacing: .08em; }
.invitation { text-align: center; color: var(--muted); margin: 28px auto 20px; line-height: 1.7; font-size: 15px; }
.writing-modes {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 20px;
  width: fit-content;
  min-width: 0;
  margin: 24px auto;
  padding: 0;
  border: none;
}
.writing-modes legend { position: absolute; clip-path: inset(50%); }
.writing-modes label { display: inline-flex; align-items: center; gap: 6px; cursor: pointer; font-size: 14px; }
.writing-modes input { accent-color: var(--accent); margin: 0; }
.writing-modes label:has(:checked) { font-weight: 600; color: var(--accent); }
.letter-preview {
  width: min(980px, calc(100% - 24px));
  height: calc(100% - 24px);
  max-width: none;
  max-height: none;
  padding: 0;
  border: 1px solid var(--line);
  border-radius: 12px;
  background: var(--panel);
  color: var(--ink);
  overflow: hidden;
}
.letter-preview[open] { display: grid; grid-template-rows: auto minmax(0, 1fr); }
.letter-preview::backdrop { background: rgb(47 28 16 / 48%); }
.letter-preview-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 16px;
}
.letter-preview-header .task-actions { margin: 0; }
.letter-preview iframe { width: 100%; height: 100%; border: 0; border-top: 1px solid var(--line); }
@media (prefers-reduced-motion: no-preference) {
  .detail, .delivery p, .letter-preview[open] { animation: arrive .32s ease-out both; }
  @keyframes arrive {
    from { opacity: 0; transform: translateY(6px); }
  }
}
</style>

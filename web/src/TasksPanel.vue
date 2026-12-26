<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import { RouterLink } from 'vue-router'
import type { TaskSummary } from '../../src/contracts.js'
import { ROOT, taskActive, type TaskAction } from './api.js'
import { count, dateTime, kilobytes } from './format.js'

const props = defineProps<{
  tasks: readonly TaskSummary[]
  verified: boolean
  busy: boolean
  submitting: boolean
  handoffAvailable?: boolean
  taskId?: string
  history?: boolean
}>()
const emit = defineEmits<{
  action: [id: string, action: TaskAction]
  'open-session': [sessionId: string]
  refresh: []
}>()
const visible = computed(() => props.taskId ? props.tasks.filter(task => task.id === props.taskId) : props.tasks)
const previewDialog = ref<HTMLDialogElement>()
const preview = ref<TaskSummary>()

const labels: Record<TaskSummary['status'], string> = {
  exporting: '正在导出', ready: 'TXT 已就绪', writing: '正在写信',
  submitted: '已交给 DSH', completed: '来信已生成', failed: '失败', cancelled: '已取消',
}

function progressText(task: TaskSummary): string {
  const progress = task.progress
  const detail = progress && progress.total && progress.total > 0 ? progress : undefined
  if (task.status === 'exporting') {
    if (task.stage === 'writing') return detail
      ? '写入 TXT · 已写入 ' + count.format(detail.checked) + ' / ' + count.format(detail.total ?? 0) + ' 条消息'
      : '写入 TXT'
    return detail
      ? '计算导出范围 · 已计算 ' + count.format(detail.checked) + ' / ' + count.format(detail.total ?? 0) + ' 个群聊'
      : '计算导出范围'
  }
  if (task.stage === 'writing') return '撰写来信'
  return detail
    ? '阅读聊天记录 · 已处理 ' + kilobytes.format(detail.checked / 1000) + ' / ' + kilobytes.format((detail.total ?? 0) / 1000)
    : '阅读聊天记录'
}

function timestamp(task: TaskSummary) {
  const created = new Date(task.createdAt)
  return Number.isFinite(created.valueOf()) ? dateTime.format(created) : ''
}

function letterUrl(task: TaskSummary) {
  return ROOT + '/letters/' + encodeURIComponent(task.id)
}

function download(task: TaskSummary) {
  return letterUrl(task) + '?download=1'
}

async function openLetter(task: TaskSummary) {
  const dialog = previewDialog.value
  if (!dialog || dialog.open || preview.value) return
  preview.value = task
  await nextTick()
  if (dialog.isConnected) dialog.showModal()
}
</script>

<template>
  <section class="panel tasks" aria-labelledby="tasks-heading">
    <div class="heading-row">
      <h2 id="tasks-heading">{{ history ? '历史来信' : taskId ? '任务详情' : '写信任务' }}</h2>
      <RouterLink v-if="taskId" class="text-link" :to="{ name: 'workspace' }">全部任务</RouterLink>
    </div>
    <p v-if="!visible.length" id="no-tasks" class="empty">
      {{ history ? '这里会显示保存在本机的来信。'
        : !taskId ? '导出后，可以在这里把材料交给 DSH 写信。' : '当前账号没有这项任务。' }}
    </p>
    <ol v-else id="task-list" class="task-list">
      <li v-for="task in visible" :key="task.id" class="task">
        <div class="task-heading">
          <h3 data-task-title>
            <RouterLink v-if="!taskId && !history" :to="{ name: 'task', params: { taskId: task.id } }">
              {{ task.title || '岁末来信' }}
            </RouterLink>
            <template v-else>{{ task.title || '岁末来信' }}</template>
          </h3>
          <span class="task-status" data-task-status :data-status="task.status">{{ labels[task.status] || '处理中' }}</span>
        </div>
        <time class="task-time" data-task-time :datetime="task.createdAt">{{ timestamp(task) }}</time>
        <template v-if="verified && taskActive(task)">
          <p class="task-stage" data-task-stage>{{ progressText(task) }}</p>
          <progress class="progress" data-task-progress aria-label="信函任务进度"
            :max="task.progress?.total || undefined" :value="task.progress?.total ? task.progress.checked : undefined"></progress>
        </template>
        <p v-if="verified && task.error" class="task-error" data-task-error>{{ task.error }}</p>
        <div class="task-actions">
          <button v-if="task.sessionId" class="button quiet" data-task-session type="button"
            @click="emit('open-session', task.sessionId)">打开 DSH 对话</button>
          <button v-else-if="verified && task.hasMaterials && !taskActive(task)" class="button" data-task-write type="button"
            :disabled="busy || !handoffAvailable" @click="emit('action', task.id, 'handoff')">交给 DSH 写信</button>
          <button v-if="verified && taskActive(task)" class="button quiet" data-task-cancel type="button"
            :disabled="submitting" @click="emit('action', task.id, 'cancel')">取消任务</button>
          <template v-if="task.hasLetter">
            <button class="button" data-task-open type="button"
              @click="openLetter(task)">打开来信</button>
            <a class="text-link" data-task-download :href="download(task)" download="来信.html">下载 HTML</a>
          </template>
          <button v-else-if="task.sessionId" class="button quiet" type="button" :disabled="submitting"
            @click="emit('refresh')">检查来信</button>
          <button v-if="verified && task.hasMaterials" class="button quiet" data-task-folder type="button"
            :disabled="submitting" @click="emit('action', task.id, 'folder')">打开任务文件夹</button>
        </div>
      </li>
    </ol>
    <p v-if="!handoffAvailable && verified && visible.some(task => task.hasMaterials && !task.sessionId)" class="notice">
      完全退出并重新打开 DSH 后，即可把材料交给对话写信。
    </p>
    <dialog ref="previewDialog" class="letter-preview" aria-labelledby="letter-preview-heading" @close="preview = undefined">
      <template v-if="preview">
        <header class="letter-preview-header">
          <h2 id="letter-preview-heading">来信预览</h2>
          <div class="task-actions">
            <a class="text-link" :href="download(preview)" download="来信.html">下载 HTML</a>
            <button class="button quiet" type="button" autofocus @click="previewDialog?.close()">关闭预览</button>
          </div>
        </header>
        <iframe :src="letterUrl(preview)" title="岁末来信 HTML" sandbox="" referrerpolicy="no-referrer"></iframe>
      </template>
    </dialog>
  </section>
</template>

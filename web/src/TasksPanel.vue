<script setup lang="ts">
import { computed, nextTick, onMounted, reactive, ref, useId, watch } from 'vue'
import { RouterLink } from 'vue-router'
import type { ReadingGaps, TaskSummary } from '../../src/contracts.js'
import { ROOT, taskActive, type TaskAction } from './api.js'
import { beijingDay, count, dateTime } from './format.js'
import LetterSeal from './LetterSeal.vue'
import PostalStamp from './PostalStamp.vue'
import TaskProgress from './TaskProgress.vue'

const props = defineProps<{
  tasks: readonly TaskSummary[]
  verified: boolean
  busy: boolean
  submitting: boolean
  handoffAvailable?: boolean
  quickAvailable?: boolean
  quickUnavailableReason?: string
  taskId?: string
  history?: boolean
  recipient?: string
  initialVersion?: LetterVersion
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
type WritingMode = 'quick' | 'free'
type LetterVersion = { id: string; mode: WritingMode }
const chosenModes = reactive<Record<string, WritingMode | undefined>>({})
const modes: WritingMode[] = ['free', 'quick']
const previewDialog = ref<HTMLDialogElement>()
const preview = ref<LetterVersion>()
const previewGaps = computed(() => {
  const letter = preview.value
  if (letter?.mode === 'quick') return visible.value.find(task => task.id === letter.id)?.quick?.gaps
})

function gapSummary(gaps: ReadingGaps) {
  return `快速版有 ${count.format(gaps.fragments)} 个片段没能读到，共 ${count.format(gaps.characters)} 字`
}

function gapDetail(gaps: ReadingGaps) {
  const timeout = gaps.timeoutFragments
    ? `其中 ${count.format(gaps.timeoutFragments)} 个片段连续 3 次请求超时。`
    : ''
  return `共 ${count.format(gaps.total)} 批材料，第 ${gaps.batches.join('、')} 批有遗漏。${timeout}原文仍保留在本机存档里。`
}

type DisplayStatus = TaskSummary['status']
const labels: Record<DisplayStatus, string> = {
  exporting: '正在收集材料', ready: '材料已就绪', writing: '正在写信',
  submitted: '已交给 DSH', completed: '信已写好', failed: '这次没能完成', cancelled: '已取消',
}

function canRender(task: TaskSummary) {
  return task.quick?.stage === 'rendering' && !task.quick.hasLetter
}

function quickEnabled(task: TaskSummary) {
  return props.quickAvailable === true || task.quick?.hasLetter || canRender(task)
}

// Follow the real handoff even when a previously selected quick job switched
// to DSH after its model information changed.
watch(() => props.tasks, (tasks, previous) => {
  for (const task of tasks) {
    if (chosenModes[task.id] !== 'quick') continue
    const before = previous.find(item => item.id === task.id)
    if (task.status === 'writing' || (task.sessionId && !before?.sessionId)) {
      chosenModes[task.id] = 'free'
    }
  }
})

function mode(task: TaskSummary): WritingMode {
  if (task.quick?.status === 'writing') return 'quick'
  const chosen = chosenModes[task.id]
  if (chosen && (chosen === 'free' || quickEnabled(task))) return chosen
  if (task.hasLetter) return 'free'
  if (task.quick?.hasLetter) return 'quick'
  if (task.sessionId || task.mode === 'free') return 'free'
  return quickEnabled(task) && (task.quick || task.mode === 'quick') ? 'quick' : 'free'
}

function displayStatus(task: TaskSummary): DisplayStatus {
  if (taskActive(task)) return task.status === 'exporting' ? 'exporting' : 'writing'
  if (!detail.value) {
    if (task.hasLetter || task.quick?.hasLetter) return 'completed'
    return task.sessionId || task.mode === 'free' ? task.status : task.quick?.status ?? task.status
  }
  if (retryInDsh(task)) return 'failed'
  if (mode(task) === 'free' || !task.hasMaterials) return task.status
  return task.quick?.status ?? 'ready'
}

function canGenerate(task: TaskSummary) {
  return props.verified && task.hasMaterials && !taskActive(task) &&
    (mode(task) === 'quick' ? !task.quick?.hasLetter : !task.sessionId && !task.hasLetter)
}

function retryInDsh(task: TaskSummary) {
  return task.hasMaterials && task.quick?.status === 'failed' && !task.hasLetter && !task.sessionId
}

function quickInterrupted(task: TaskSummary) {
  return task.quick?.status === 'failed' || task.quick?.status === 'cancelled'
}

function quickProgress(task: TaskSummary) {
  const progress = task.quick?.progress
  if (!progress?.total) return ''
  if (task.quick?.stage === 'reading') {
    const incomplete = task.quick.gaps?.batches.length
    if (incomplete) return `已完整读完 ${progress.checked} 批，另有 ${incomplete} 批有遗漏。`
    return `已读完 ${progress.checked} / ${progress.total} 批材料。`
  }
  if (task.quick?.stage === 'researching') return `已回查 ${progress.checked} / ${progress.total} 项。`
  if (task.quick?.stage === 'merging') return `已整理 ${progress.checked} / ${progress.total} 组笔记。`
  return ''
}

function handoff(task: TaskSummary) {
  chosenModes[task.id] = 'free'
  emit('action', task.id, 'handoff')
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
  params.set(asDownload ? 'download' : 'preview', '1')
  return ROOT + '/letters/' + encodeURIComponent(letter.id) + '?' + params.toString()
}

const delivered = computed(() => {
  const task = visible.value[0]
  return detail.value && !!task && !taskActive(task) && versions(task).length > 0
})

function year(task: TaskSummary) {
  const years = task.title.match(/\b\d{4}(?=-\d{2}-\d{2})/g)
  if (years?.length) return years.at(-1)!
  const created = new Date(task.createdAt)
  return Number.isFinite(created.valueOf()) ? beijingDay.format(created).slice(0, 4) : ''
}

function title(task: TaskSummary) {
  if (delivered.value) return props.recipient ? props.recipient + '，你的信到了。' : '你的信到了。'
  if (task.archiveId && task.status === 'exporting') return '正在打开存档'
  if (task.quick?.status === 'writing' && task.quick.stage !== 'writing' && task.quick.stage !== 'rendering') {
    return '正在整理这一年的片段'
  }
  if (detail.value && mode(task) === 'quick' && quickInterrupted(task)) return '等你回来，接着写。'
  return labels[displayStatus(task)]
}

const seals = ref<InstanceType<typeof LetterSeal>[]>([])
const opening = ref(false)
const showOptions = ref(false)
const compact = computed(() => delivered.value && !showOptions.value)

async function openLetter(task: TaskSummary, mode: WritingMode) {
  const dialog = previewDialog.value
  if (!dialog || dialog.open || preview.value || opening.value) return
  opening.value = true
  try {
    if (delivered.value) await seals.value[0]?.unseal()
    if (!visible.value.some(item => item.id === task.id && versions(item).includes(mode))) return
    preview.value = { id: task.id, mode }
    await nextTick()
    if (dialog.isConnected) dialog.showModal()
  } finally {
    opening.value = false
  }
}

onMounted(() => {
  const initial = props.initialVersion
  if (!props.history || !initial) return
  const task = visible.value.find(item => item.id === initial.id)
  if (task) void openLetter(task, initial.mode)
})
</script>

<template>
  <section class="tasks" :class="{ detail, delivered, paper: detail && !delivered }" :aria-labelledby="heading">
    <RouterLink v-if="detail" class="text-link desk-return" :to="{ name: delivered ? 'boot' : 'workspace' }">
      <span aria-hidden="true">←</span> 回到书桌
    </RouterLink>
    <template v-if="!detail">
      <h2 :id="heading">{{ history ? '历史来信' : '写信记录' }}</h2>
      <p v-if="history && visible.length" class="intro">有些话，隔一阵再读，会有新的意思。</p>
    </template>
    <p v-if="!visible.length" :id="detail ? heading : undefined" class="empty">
      {{ history ? '收到的信，会好好收在这里。' : detail ? '这里没有找到这封信，回到书桌再看看吧。' : '开始收集材料后，就能在这里查看进展。' }}
    </p>
    <ol v-else class="task-list">
      <li v-for="task in visible" :key="task.id" class="task">
        <template v-if="detail">
          <PostalStamp v-if="!delivered" :year="year(task)" />
          <h2 :id="heading" data-task-status :data-status="displayStatus(task)">{{ title(task) }}</h2>
        </template>
        <span v-else class="year" aria-hidden="true">{{ year(task) }}</span>
        <div class="metadata" :hidden="compact">
          <div class="task-heading">
            <h3 data-task-title>
              <RouterLink v-if="!detail && verified" :to="{ name: 'task', params: { taskId: task.id } }"
                @click="emit('select-task')">
                {{ task.title || '岁末来信' }} <span aria-hidden="true">›</span>
              </RouterLink>
              <template v-else>{{ task.title || '岁末来信' }}</template>
            </h3>
            <span v-if="!detail && !history" class="task-status" data-task-status :data-status="displayStatus(task)">
              {{ title(task) }}
            </span>
          </div>
          <span class="task-time">
            <time v-if="!detail" data-task-time :datetime="task.createdAt">{{ timestamp(task) }}</time>
            <span v-if="task.groupCount"> · {{ task.groupCount }} 个会话</span>
          </span>
        </div>

        <template v-if="detail && verified && taskActive(task)">
          <TaskProgress :task="task" />
          <div class="task-actions cancellation">
            <button class="text-link" data-task-cancel type="button"
              :disabled="submitting" @click="emit('action', task.id, 'cancel')">取消任务</button>
          </div>
        </template>
        <template v-else>
          <fieldset :hidden="compact" v-if="detail && verified && (task.hasMaterials || (task.quick?.hasLetter && (task.hasLetter || task.sessionId)))"
            class="writing-modes" :disabled="opening">
            <legend>写信模式</legend>
            <label v-for="kind in modes" :key="kind">
              <input type="radio" :name="'writing-mode-' + task.id" :checked="mode(task) === kind"
                :disabled="kind === 'quick' && !quickEnabled(task)"
                @change="chosenModes[task.id] = kind">
              {{ kind === 'quick' ? '快速模式' : '自由模式' }}
            </label>
          </fieldset>
          <p v-if="detail && verified && task.hasMaterials && !compact && !quickEnabled(task)" class="mode-note">
            {{ quickUnavailableReason || '暂时读不到当前模型的输出上限，快速模式不可用。' }}
          </p>
          <p v-if="detail && verified && task.error && (!task.hasMaterials || mode(task) === 'free')"
            class="task-error" data-task-error>{{ task.error }}</p>
          <p v-if="detail && verified && task.quick?.error && (mode(task) === 'quick' || (retryInDsh(task) && !task.error))"
            class="task-error" data-task-quick-error>{{ task.quick.error }}</p>

          <div v-if="detail && canGenerate(task)" class="invitation">
            <template v-if="mode(task) === 'quick' && canRender(task)">
              <p>这次只需重新排版，已有的草稿会保留。</p>
              <button class="button" data-task-write type="button" :disabled="busy"
                @click="emit('action', task.id, 'quick')">重新排版</button>
            </template>
            <template v-else>
              <p v-if="quickInterrupted(task)" class="intro">{{ quickProgress(task) }}材料已留在这台电脑上。</p>
              <p v-else class="intro">{{ mode(task) === 'quick' ? '翻开那些对话，找找值得重提的时刻。'
                : '另开一段 DSH 对话，一起慢慢改。' }}</p>
              <p v-if="mode(task) === 'quick' && !task.quick?.reviewId">
                快速模式会整理片段、回查原话，然后自动写信。若开始取材时读不到模型的输出上限，会改用 DSH 对话直接写信。
              </p>
              <p v-if="!retryInDsh(task) && !task.sessionId && (mode(task) === 'free' || quickInterrupted(task))">
                DSH 对话会{{ task.quick ? '重新' : '' }}读取材料，可能产生额外用量或请求工具授权。
              </p>
              <p v-if="!retryInDsh(task)">使用远程模型时，相关聊天内容可能会发送给模型提供方。</p>
              <div v-if="mode(task) === 'quick'" class="task-actions">
                <button class="button" data-task-write type="button"
                  :disabled="busy || quickAvailable !== true" @click="emit('action', task.id, 'quick')">
                  {{ task.quick ? '继续写信' : '开始写信' }}
                </button>
                <button v-if="task.quick?.status === 'cancelled' && !task.sessionId && !task.hasLetter && handoffAvailable"
                  class="text-link" type="button" :disabled="busy" @click="handoff(task)">交给 DSH 对话</button>
              </div>
              <template v-else-if="!retryInDsh(task)">
                <button class="button" data-task-write type="button" :disabled="busy || !handoffAvailable"
                  @click="handoff(task)">{{ task.error ? '重新交给 DSH 写信' : '交给 DSH 写信' }}</button>
              </template>
            </template>
            <div v-if="retryInDsh(task)" class="handoff-retry">
              <p>点下方按钮后，DSH 会在新对话里用这份材料重新写信，也可以参考已保存的摘记。无需重新收集。</p>
              <p>DSH 可能补读原文，产生额外用量或请求工具授权。使用远程模型时，相关聊天内容可能会发送给模型提供方。</p>
              <button class="button" data-task-handoff-retry type="button" :disabled="busy || !handoffAvailable"
                @click="handoff(task)">用 DSH 对话重新写信</button>
            </div>
            <p v-if="!handoffAvailable && (mode(task) === 'free' || retryInDsh(task))" class="notice">
              当前无法打开写信对话，请检查 DSH 设置。
            </p>
          </div>

          <template v-for="version in versions(task)" :key="version">
            <LetterSeal v-if="detail" ref="seals" @click="openLetter(task, version)" />
            <div class="task-actions delivery-actions">
              <button :class="detail ? 'cream' : 'text-link'" :data-task-open="version === 'free' ? '' : undefined"
                :data-task-open-quick="version === 'quick' ? '' : undefined" type="button"
                @click="openLetter(task, version)">
                {{ detail ? '拆开来信' : '打开' + versionName(task, version) + '来信' }}
              </button>
              <button v-if="detail" type="button" class="text-link options" :aria-expanded="showOptions" @click="showOptions = !showOptions">
                {{ showOptions ? '收起选项' : '更多选项' }}
              </button>
              <a class="text-link" :hidden="compact" :data-task-download="version === 'free' ? '' : undefined"
                :data-task-download-quick="version === 'quick' ? '' : undefined"
                :href="letterUrl({ id: task.id, mode: version }, true)" download>
                下载{{ detail ? '' : versionName(task, version) }} HTML
              </a>
            </div>
          </template>

          <template v-if="task.sessionId && (!detail || mode(task) === 'free' || task.quick?.status === 'failed')">
            <div v-if="detail && !task.hasLetter" class="invitation">
              <p class="intro">这次，留一把椅子给你。</p>
              <p>你可以在对话里补充一件往事，或请它换一种语气。来信保存好以后，回这里也能拆信。</p>
            </div>
            <div class="task-actions">
              <button :class="detail && !task.hasLetter ? 'button' : 'text-link'" data-task-session type="button"
                @click="emit('open-session', task.sessionId)">打开 DSH 对话</button>
              <button v-if="!task.hasLetter" class="text-link" type="button" :disabled="submitting"
                @click="emit('refresh')">检查来信</button>
            </div>
          </template>
        </template>

        <details v-if="task.quick?.gaps && (detail ? mode(task) === 'quick' || retryInDsh(task) : !history || task.quick.hasLetter)"
          class="reading-gaps">
          <summary>{{ gapSummary(task.quick.gaps) }}</summary>
          <p>{{ gapDetail(task.quick.gaps) }}</p>
        </details>

        <div v-if="verified && task.hasMaterials" class="task-actions" :hidden="compact">
          <button class="text-link" data-task-folder type="button"
            :disabled="submitting" @click="emit('action', task.id, 'folder')">打开存档文件夹</button>
        </div>
      </li>
    </ol>
    <dialog ref="previewDialog" class="letter-preview" aria-label="来信预览" @close="preview = undefined">
      <template v-if="preview">
        <header class="letter-preview-header">
          <button class="text-link" aria-label="关闭预览" type="button" autofocus @click="previewDialog?.close()">
            <span aria-hidden="true">←</span> {{ detail ? '返回信封' : history ? '返回信笺列表' : '返回写信记录' }}
          </button>
          <a class="text-link" :href="letterUrl(preview, true)" download>
            <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.5"
              stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4"/></svg>
            保存这封信
          </a>
          <details v-if="previewGaps" class="reading-gaps">
            <summary>{{ gapSummary(previewGaps) }}</summary>
            <p>{{ gapDetail(previewGaps) }}</p>
          </details>
        </header>
        <iframe :src="letterUrl(preview)" title="岁末来信 HTML" sandbox="" referrerpolicy="no-referrer"></iframe>
      </template>
    </dialog>
  </section>
</template>

<style scoped>
.tasks:not(.detail) { padding: clamp(20px, 4vw, 36px); }
.tasks:not(.detail) h2 { margin: 0; }
.intro { margin: 10px 0 0; color: #5a4737; font: 400 19px/1.8 var(--heading); }
.empty { margin-top: 28px; }
.task-list { list-style: none; margin: 0; padding: 0; }
.tasks:not(.detail) .task-list { margin-top: 24px; }
.tasks:not(.detail) .task {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: 8px clamp(12px, 2vw, 24px);
  border-top: 1px solid var(--line);
  padding: 19px 0;
}
.task:last-child { padding-bottom: 0; }
.year { font: italic 27px/1.3 Georgia, serif; color: var(--accent); }
.tasks:not(.detail) .task-actions { grid-column: 2; margin: 0; }
.task-heading, .task-actions {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px 12px;
}
.task h3 { margin: 0; font: 400 21px/1.5 var(--heading); overflow-wrap: anywhere; }
.task-heading a { text-decoration: none; }
.task-heading a:hover { text-decoration: underline; }
.task-status { color: var(--accent); font-size: 13px; }
[data-status="failed"], .task-error { color: var(--danger); }
.task-error { font-size: 14px; overflow-wrap: anywhere; }
.task-time { color: var(--muted); font-size: 13px; }
.task-actions { justify-content: flex-start; align-items: center; gap: 6px 22px; margin-top: 16px; }
.desk-return { text-decoration: none; }
.detail .metadata { display: flex; align-items: baseline; flex-wrap: wrap; gap: 4px; }
.detail .task h3, .detail .task-time { font: 14px/1.8 var(--ui); color: var(--muted); }
.cancellation { border-top: 1px solid var(--line); padding-top: 20px; }
.invitation { color: var(--muted); line-height: 1.8; font-size: 14px; }
.invitation p { margin: 6px 0 14px; }
.handoff-retry { margin-top: 20px; padding-top: 12px; border-top: 1px solid var(--line); }
.writing-modes {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 20px;
  min-width: 0;
  margin: 18px 0;
  padding: 16px 0 0;
  border: 0;
  border-top: 1px solid var(--line);
}
.writing-modes legend { position: absolute; clip-path: inset(50%); }
.writing-modes label { display: inline-flex; align-items: center; gap: 6px; cursor: pointer; font-size: 14px; }
.writing-modes input { accent-color: var(--accent); margin: 0; }
.writing-modes label:has(:checked) { color: var(--accent); }
.writing-modes label:has(:disabled) { cursor: not-allowed; opacity: .65; }
.mode-note { margin: 0 0 12px; font-size: 13px; line-height: 1.7; color: var(--muted); }

.delivered {
  display: flex;
  flex-direction: column;
  align-items: center;
  margin: auto;
  color: #fff0d1;
  text-shadow: 0 1px 8px #0c1527;
  text-align: center;
}
.delivered h2 { margin: 0; color: inherit; }
.delivered .task { display: flex; flex-wrap: wrap; align-items: center; justify-content: center; gap: 0 18px; }
.delivered .task > h2, .delivered .delivery-actions { width: 100%; }
.delivered .task-actions { justify-content: center; margin-top: 8px; }
.delivered .delivery-actions { flex-direction: column; gap: 14px; margin: 0; }
.delivered .metadata, .delivered .writing-modes { order: 1; margin: 8px 0 0; padding: 0; border: 0; }
.delivered .metadata { justify-content: center; }
.delivered .desk-return { order: 2; margin-top: 6px; }
.delivered .text-link, .delivered .task h3, .delivered .task-time, .delivered .writing-modes label:has(:checked) {
  color: inherit;
  text-shadow: 0 1px 4px #0f111e;
}
.delivered .writing-modes label:has(:checked) { text-decoration: underline; text-underline-offset: 4px; }
.delivered .mode-note { order: 1; color: inherit; width: 100%; }
.delivered .options { font-size: 14px; }
.delivered .task > h2 { overflow-wrap: anywhere; }
.letter-preview {
  width: min(840px, calc(100% - 24px));
  height: 94dvh;
  max-width: none;
  max-height: none;
  padding: 0;
  margin: auto;
  background: transparent;
  border: none;
  border-radius: 0;
  box-shadow: none;
  overflow: hidden;
}
.letter-preview[open] { display: grid; grid-template-rows: auto minmax(0, 1fr); }
.letter-preview::backdrop { background: linear-gradient(#0c182593, #0c182593), var(--scene) center / cover no-repeat #142435; }
.letter-preview-header { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 8px 12px; padding: 6px 5px 16px; }
.reading-gaps { grid-column: 2; flex-basis: 100%; min-width: 0; color: var(--muted); font-size: 13px; line-height: 1.7; }
.reading-gaps p { max-height: 15dvh; overflow: auto; margin: .35em 0 0; overflow-wrap: anywhere; }
.detail .task > .reading-gaps { margin-top: 12px; }
.delivered .reading-gaps, .letter-preview-header .reading-gaps { color: #fff0d1; text-shadow: 0 1px 6px #0c1527; }
.letter-preview-header .text-link { color: #fff4dd; text-shadow: 0 2px 6px #1a1715; font-size: 15px; }
.letter-preview iframe { width: 100%; height: 100%; border: 0; background: var(--panel); border-radius: 3px; }
@media (prefers-reduced-motion: no-preference) {
  .delivered, .letter-preview[open] { animation: unfold .32s ease-out both; }
}
@keyframes unfold {
  from { opacity: 0; transform: translateY(8px); }
}
</style>

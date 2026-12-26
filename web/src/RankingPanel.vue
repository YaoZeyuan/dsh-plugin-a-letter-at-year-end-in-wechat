<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { RankJob } from '../../src/contracts.js'
import PostalStamp from './PostalStamp.vue'
import { rankingActive, type Dates } from './api.js'
import { count, errorText, letterDateRanges, letterYearRange, percentage } from './format.js'
import { chooseByCount, chooseByCoverage, rankGroups, selectionCounts } from './selection.js'

type WritingMode = 'quick' | 'free'

const props = defineProps<{
  rank?: RankJob
  busy: boolean
  requesting: boolean
  quickAvailable?: boolean
  handoffAvailable?: boolean
}>()
const emit = defineEmits<{
  rank: [query: Dates]
  export: [query: { rankId: string; groupIds: string[]; mode?: WritingMode }]
  error: [text: string]
}>()

const { annual, recent } = letterDateRanges()
const from = ref(props.rank?.start ?? annual.start)
const through = ref(props.rank?.end ?? annual.end)
const currentYear = Number(recent.end.slice(0, 4))
const years = Array.from({ length: currentYear - 2011 + 1 }, (_, index) => currentYear - index)
function initialRange() {
  const year = Number(from.value.slice(0, 4))
  if (years.includes(year)) {
    const bounds = letterYearRange(year)
    if (from.value === bounds.start && through.value === bounds.end) return String(year)
  }
  return from.value === recent.start && through.value === recent.end ? 'recent' : 'custom'
}

const range = ref(initialRange())
const picker = ref<HTMLDialogElement>()
const draft = ref<Set<string>>()
const preset = ref('coverage')
const custom = ref('')
const customError = ref('')
const search = ref('')
const onlyChosen = ref(false)
const selected = ref(new Set<string>())
const mode = ref<WritingMode>('quick')
const confirmation = ref<HTMLDialogElement>()

const matches = computed(() => props.rank?.start === from.value && props.rank?.end === through.value)
const running = computed(() => rankingActive(props.rank) || props.requesting)
const ready = computed(() => matches.value && props.rank?.status === 'completed' && !running.value)
const groups = computed(() => rankGroups(props.rank?.groups ?? []))
const hasResults = computed(() => ready.value && groups.value.length > 0)
const selection = computed(() => draft.value ?? selected.value)
const counts = computed(() => selectionCounts(groups.value, selection.value))
const direct = computed(() => groups.value.filter(item => item.kind === 'private' && selection.value.has(item.id)).length)
const chats = computed(() => counts.value.groups - direct.value)
const canExport = computed(() => ready.value && !draft.value && counts.value.groups > 0 && !props.busy)
const modeAvailable = computed(() => mode.value === 'quick' ? props.quickAvailable : props.handoffAvailable)
const canWrite = computed(() => canExport.value && modeAvailable.value)
const coverage = computed(() => counts.value.total
  ? percentage.format(Number(counts.value.covered) / Number(counts.value.total))
  : '0%')
const visible = computed(() => {
  const query = search.value.trim().toLocaleLowerCase('zh-CN')
  return groups.value.filter(group => (!onlyChosen.value || selection.value.has(group.id)) &&
    (!query || group.name.toLocaleLowerCase('zh-CN').includes(query)))
})
const info = computed(() => {
  if (running.value) {
    const progress = props.rank?.progress
    if (props.requesting || !progress?.total) return '正在找出这段时间里，和你聊过天的人和群。'
    return '正在数一数你说过的话，已查看 ' + count.format(progress.checked) + ' / ' +
      count.format(progress.total) + ' 份聊天记录'
  }
  if (matches.value && props.rank?.status === 'failed') return props.rank.error || '统计失败，请重试。'
  if (matches.value && props.rank?.status === 'cancelled') return '统计已取消。'
  if (ready.value && !groups.value.length) return '这段时间里没有找到你的发言。试试换一段时间，或先导入手机上的聊天记录吧。'
  return ''
})

watch(() => ready.value ? props.rank?.id : undefined, id => {
  confirmation.value?.close()
  picker.value?.close()
  selected.value = id ? chooseByCoverage(groups.value) : new Set()
}, { immediate: true })

watch(canWrite, available => {
  if (!available) confirmation.value?.close()
})

function startRank() {
  if (running.value || props.busy) return
  if (from.value > through.value) {
    emit('error', '结束日期须等于或晚于开始日期。')
    return
  }
  emit('rank', { start: from.value, end: through.value })
}

function selectRange() {
  if (range.value === 'custom') return
  const bounds = range.value === 'recent' ? recent : letterYearRange(Number(range.value))
  from.value = bounds.start
  through.value = bounds.end
}

function openPicker() {
  draft.value = new Set(selected.value)
  search.value = ''
  onlyChosen.value = false
  custom.value = ''
  customError.value = ''
  preset.value = 'manual'
  picker.value?.showModal()
}

function applyChanges() {
  if (!draft.value || !hasResults.value || customError.value) return
  selected.value = draft.value
  picker.value?.close()
}

function manualSelection() {
  preset.value = 'manual'
  customError.value = ''
}

function removePrivateChats() {
  draft.value = new Set(groups.value.filter(item => item.kind === 'group' && selection.value.has(item.id)).map(item => item.id))
  manualSelection()
}

function applyPreset() {
  customError.value = ''
  if (preset.value === 'custom') {
    custom.value = ''
    return
  }
  draft.value = preset.value === 'coverage' ? chooseByCoverage(groups.value) : chooseByCount(groups.value, preset.value)
}

function updateCustom(event: Event) {
  custom.value = (event.target as HTMLInputElement).value
  try {
    draft.value = chooseByCount(groups.value, custom.value.trim())
    customError.value = ''
  } catch (error) {
    customError.value = errorText(error)
  }
}

function exportGroups(write?: WritingMode) {
  if (!canExport.value || !props.rank || (write && !canWrite.value)) return
  confirmation.value?.close()
  emit('export', { rankId: props.rank.id, groupIds: [...selected.value], ...(write ? { mode: write } : {}) })
}
</script>

<template>
  <section id="ranking" class="letter-plan" aria-label="准备来信">
    <PostalStamp :year="through.slice(0, 4) || String(currentYear)" />
    <h2 id="dates-heading">想回望哪段时光？</h2>
    <form id="rank-form" aria-labelledby="dates-heading" @submit.prevent="startRank">
      <div class="range row">
        <select id="year" v-model="range" :disabled="running" aria-label="选择年份" @change="selectRange">
          <option v-for="year in years" :key="year" :value="String(year)">{{ year }} 年</option>
          <option value="recent">最近 365 天</option>
          <option value="custom">自定义日期</option>
        </select>
        <span v-if="range !== 'custom'" class="period" aria-label="北京时间">
          {{ from.replaceAll('-', '.') }} — {{ through.replaceAll('-', '.') }}
        </span>
        <div v-else class="dates row">
          <input id="from" v-model="from" name="start" type="date" aria-label="开始日期" :disabled="running" required>
          至
          <input id="through" v-model="through" name="end" type="date" aria-label="结束日期" :disabled="running" required>
        </div>
      </div>
      <aside class="local-tip">
        这里只能读到电脑微信里看得见的聊天。
        <details>
          <summary>想把手机上的聊天也写进信里？</summary>
          <p>点开电脑微信左下角的「☰」，选择「聊天记录管理 → 导入聊天记录」。按微信提示把手机上的记录导入这台电脑，完成后回来重新统计就好。</p>
        </details>
      </aside>
      <p v-if="info" id="rank-info" role="status">{{ info }}</p>
      <progress v-if="running" id="rank-progress" class="progress" aria-label="会话发言统计进度"
        :max="rank?.progress.total || undefined"
        :value="!requesting && rank?.progress.total ? rank.progress.checked : undefined"></progress>
      <div class="row" :class="hasResults ? 'between ruled' : 'actions'">
        <h3 v-if="hasResults" id="ranking-heading">把谁的声音带进信里？</h3>
        <button id="rank" :class="hasResults ? 'text-link subtle' : 'button'" type="submit" :disabled="busy || running">
          {{ running ? '正在统计…' : ready ? '重新统计' : '统计本人发言' }}
        </button>
        <slot v-if="!hasResults && !running" name="archives" />
      </div>
    </form>
    <template v-if="hasResults">
      <section id="group-controls" aria-labelledby="ranking-heading">
        <p id="selection-count" class="scope" role="status">
          已选 <b>{{ direct }}</b> 个对话、<b>{{ chats }}</b> 个群聊，涵盖你 <b id="coverage">{{ coverage }}</b> 的发言。
        </p>
        <div class="row between">
          <span class="note">从你说话最多的会话选起，默认选到超过八成。</span>
          <button id="adjust-groups" class="text-link" type="button" aria-haspopup="dialog" :disabled="busy" @click="openPicker">调整会话</button>
        </div>
      </section>
      <section class="ruled" aria-labelledby="mode-heading">
        <h3 id="mode-heading">这封信，想怎么写？</h3>
        <div class="modes" role="radiogroup" aria-labelledby="mode-heading">
          <label class="mode">
            <input v-model="mode" name="letter-mode" type="radio" value="quick"
              aria-labelledby="quick-label" aria-describedby="quick-description">
            <span><strong id="quick-label">快速模式</strong>
              <span id="quick-description">我来读、摘记、写信。等写好了，你在这里拆信。</span>
            </span>
          </label>
          <label class="mode">
            <input v-model="mode" name="letter-mode" type="radio" value="free"
              aria-labelledby="free-label" aria-describedby="free-description">
            <span><strong id="free-label">自由模式</strong>
              <span id="free-description">另开一段 DSH 对话。你可以补充往事，一起慢慢改。</span>
            </span>
          </label>
        </div>
        <p class="note writing-note" role="status">
          <template v-if="!modeAvailable">
            {{ mode === 'quick' ? '当前 DSH 暂时无法使用快速模式。' : '当前 DSH 暂时无法打开写信对话。' }}你可以先收集材料。
          </template>
          <template v-else>
            材料会留在这台电脑上。{{ mode === 'quick' ? '随后自动交给模型写信。' : '随后在 DSH 打开新对话。' }}
          </template>
        </p>
        <div class="actions row">
          <button id="write-letter" class="button" type="button" :disabled="!canWrite" aria-haspopup="dialog" @click="confirmation?.showModal()">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m3 21 4-12 8-4 4 4-4 8-12 4zm0 0 7-7M14 6l4-4 4 4-4 4"/><circle cx="11.3" cy="12.7" r="1.8"/></svg>
            开始材料收集
          </button>
          <button id="export" class="text-link subtle" type="button" title="只把材料留在这台电脑上，暂时不交给模型"
            :disabled="!canExport" @click="exportGroups()">只收集材料</button>
        </div>
      </section>
    </template>

    <dialog ref="picker" class="panel picker" aria-labelledby="pick-title" @close="draft = undefined">
      <div class="row between">
        <h2 id="pick-title">挑选会话</h2>
        <button class="text-link dismiss" type="button" aria-label="关闭并放弃调整" @click="picker?.close()">×</button>
      </div>
      <template v-if="draft">
        <p class="scope" role="status">已选 <b>{{ direct }}</b> 个对话、<b>{{ chats }}</b> 个群聊，涵盖你 <b>{{ coverage }}</b> 的发言。</p>
        <div class="row filter">
          <input id="search" v-model="search" type="search" autocomplete="off" placeholder="查找对话或群聊" aria-label="查找会话">
          <select id="preset" v-model="preset" aria-label="按本人发言数选择" @change="applyPreset">
            <option value="manual" disabled>快捷选择</option>
            <option value="coverage">超过八成</option>
            <option v-for="n in [10, 30, 50, 100]" :key="n" :value="String(n)">前 {{ n }} 个</option>
            <option value="all">全部会话</option>
            <option value="custom">自定义数量</option>
          </select>
          <input v-if="preset === 'custom'" id="custom-count" :value="custom" type="number" min="1" step="1"
            placeholder="前几个" aria-label="输入会话数" @input="updateCustom">
        </div>
        <p v-if="customError" role="alert" class="notice error">{{ customError }}</p>
        <div class="row options">
          <button class="text-link subtle" type="button" :disabled="!direct" @click="removePrivateChats">取消勾选所有对话</button>
          <button class="text-link subtle" type="button" @click="draft?.clear(); manualSelection()">清空</button>
          <label class="row"><input v-model="onlyChosen" type="checkbox">只看已选</label>
        </div>
        <div id="group-list-frame" class="list" tabindex="0" role="group" aria-label="会话排行">
          <div id="group-list">
            <label v-for="group in visible" :key="group.id" class="entry">
              <input v-model="draft" type="checkbox" :value="group.id" :aria-label="group.name" @change="manualSelection">
              <span>{{ group.name }}</span>
              <small>{{ group.kind === 'private' ? '对话' : '群聊' }}</small>
              <span class="number">{{ count.format(group.count) }}</span>
            </label>
            <p v-if="!visible.length" id="no-match" class="note">这里暂时没有符合条件的会话。</p>
          </div>
        </div>
        <div class="row between">
          <span class="note">已选 {{ count.format(counts.groups) }} 个会话 · 本人发言 {{ count.format(counts.covered) }} / {{ count.format(counts.total) }} 条</span>
          <button id="apply-groups" class="button" type="button" :disabled="!!customError" @click="applyChanges">选好了</button>
        </div>
      </template>
    </dialog>
    <dialog ref="confirmation" class="panel confirmation" aria-labelledby="confirm-heading" aria-describedby="model-notice">
      <h2 id="confirm-heading">确认这次写信的材料</h2>
      <dl>
        <div><dt>时间</dt><dd>{{ from }} 至 {{ through }}（北京时间）</dd></div>
        <div><dt>范围</dt><dd>{{ direct }} 个对话、{{ chats }} 个群聊，涵盖你 {{ coverage }} 的发言</dd></div>
        <div><dt>写法</dt><dd>{{ mode === 'quick' ? '快速模式' : '自由模式' }}</dd></div>
      </dl>
      <div id="model-notice">
        <p>你选的聊天记录会保存在这台电脑上，其中也可能有对方或群友说过的话。</p>
        <p v-if="mode === 'quick'">收集完成后，DSH 默认模型会自动阅读材料并写信。你可以在这里查看进度、拆信。</p>
        <p v-else>收集完成后，会自动打开一段新的 DSH 对话，由 DSH 阅读材料并写信。你可以在对话中补充细节、继续修改。</p>
        <p>如果你使用远程模型，参与写信的内容可能会发送给模型提供方。</p>
      </div>
      <div class="confirm-actions">
        <button class="button quiet" type="button" autofocus @click="confirmation?.close()">取消</button>
        <button id="confirm-letter" class="button" type="button" :disabled="!canWrite" @click="exportGroups(mode)">开始材料收集</button>
      </div>
    </dialog>
  </section>
</template>

<style scoped>
.row { display: flex; align-items: center; flex-wrap: wrap; gap: 8px 14px; }
.between { justify-content: space-between; }
#dates-heading { font: 400 clamp(32px, 2.5vw, 44px)/1.4 var(--heading); margin: 34px 0 16px; }
h3 { font: 400 22px/1.6 var(--heading); margin: 0; }
.range { margin: 20px 0; }
.period, .note, .options { font-size: 13px; color: var(--muted); line-height: 1.75; }
#year { font: 400 26px var(--heading); padding: 7px 4px; border: 0; border-radius: 0; border-bottom: 1px solid #b3896e; color: var(--accent); background: transparent; }
.dates { gap: 6px; font-size: 14px; }
input:not([type=radio], [type=checkbox]), select { min-width: 0; padding: 7px 10px; border: 1px solid var(--line); border-radius: 4px; background: #fffaf0; color: var(--ink); }
.local-tip, #rank-info { color: var(--muted); font-size: 14px; line-height: 1.8; }
.local-tip summary { cursor: pointer; width: fit-content; color: var(--accent); }
.local-tip summary:hover { text-decoration: underline; text-underline-offset: 4px; }
.local-tip p { margin: 9px 0 0; padding-left: 18px; }
#rank-info { margin: 16px 0 0; }
#rank-progress { width: 100%; margin-top: 10px; }
.ruled { border-top: 1px solid var(--line); margin-top: 23px; padding-top: 23px; }
.text-link.subtle { color: var(--muted); }
.scope { margin: 6px 0; color: #544133; font-size: 16px; line-height: 1.7; }
.scope b { font: 400 23px Georgia, serif; color: var(--accent); }
.modes { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; margin-top: 14px; }
.mode { display: flex; align-items: flex-start; gap: 10px; cursor: pointer; border: 1px solid #c2a98b; border-radius: 4px; padding: 14px; }
.mode strong { display: block; margin-bottom: 5px; font-size: 16px; font-weight: 500; }
.mode span span { display: block; font-size: 13px; color: #705a46; line-height: 1.75; }
input[type=checkbox], input[type=radio] { flex: none; margin: 0; width: 17px; height: 17px; accent-color: var(--accent); cursor: pointer; }
.mode input { margin-top: 5px; }
.mode:hover { border-color: #ba896a; }
.mode:has(:checked) { background: #ecd5b44d; border-color: #a5563c; }
.writing-note { margin: 20px 0 0; }
.actions { margin-top: 26px; gap: 10px 24px; }
.writing-note + .actions { margin-top: 14px; }
#write-letter { display: inline-flex; align-items: center; justify-content: center; gap: .54em; }
#write-letter svg { width: 1.2em; height: 1.2em; stroke: currentColor; fill: none; stroke-width: 1.45; stroke-linejoin: round; stroke-linecap: round; }
.picker, .confirmation { width: min(680px, 94vw); max-height: 94dvh; padding: clamp(22px, 4vw, 40px); }
dialog h2 { font: 400 30px/1.4 var(--heading); margin: 0; }
.dismiss { font-size: 24px; padding: 4px; }
.filter { margin: 15px 0 8px; gap: 10px; }
#search { flex: 1 1 140px; }
#custom-count { width: 92px; }
.options label { margin-left: auto; cursor: pointer; }
.list { overflow: auto; min-height: 96px; max-height: 36dvh; border-block: 1px solid var(--line); margin: 12px 0; padding-right: 6px; }
.entry { display: flex; align-items: center; padding: 11px 4px; gap: 14px; cursor: pointer; }
.entry + .entry { border-top: 1px solid #b59b772e; }
.entry span:first-of-type { flex: 1; overflow-wrap: anywhere; }
.entry:hover { color: var(--accent); }
.entry small { color: var(--muted); }
.number { width: 70px; text-align: right; font-variant-numeric: tabular-nums; }
.confirmation { width: min(500px, 94vw); }
.confirmation dl { margin-block: 18px; padding-block: 14px; border-block: 1px solid var(--line); }
.confirmation dl > div { display: grid; grid-template-columns: 3em 1fr; font-size: 14px; line-height: 1.8; }
.confirmation dt { color: var(--muted); }
.confirmation dd { margin: 0; }
#model-notice p { margin: 8px 0; font-size: 14px; line-height: 1.75; color: var(--muted); }
.confirm-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; justify-content: flex-end; margin-top: 20px; }
@media (max-height: 875px) {
  #dates-heading { margin: 17px 0 10px; font-size: 32px; }
  .range { margin: 12px 0 14px; }
  .ruled { margin-top: 15px; padding-top: 15px; }
  .modes { margin-top: 9px; }
  .mode { padding: 10px; }
  .writing-note { margin-top: 13px; }
}
@media (max-height: 735px) {
  .ruled { margin-top: 11px; padding-top: 11px; }
  .scope { margin: 1px 0; }
  .writing-note + .actions { margin-top: 10px; }
}
@media (max-width: 590px) {
  .modes { grid-template-columns: minmax(0, 1fr); }
  .entry { gap: 8px; }
}
</style>

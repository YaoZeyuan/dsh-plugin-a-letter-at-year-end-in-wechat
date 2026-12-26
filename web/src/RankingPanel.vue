<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { RankJob } from '../../src/contracts.js'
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
const selectedYear = computed(() => {
  const year = Number(from.value.slice(0, 4))
  if (!years.includes(year)) return ''
  const bounds = letterYearRange(year)
  return from.value === bounds.start && through.value === bounds.end ? String(year) : ''
})
const preset = ref('coverage')
const custom = ref('')
const search = ref('')
const selected = ref(new Set<string>())
const mode = ref<WritingMode>('quick')
const confirmation = ref<HTMLDialogElement>()

const matches = computed(() => props.rank?.start === from.value && props.rank?.end === through.value)
const running = computed(() => rankingActive(props.rank) || props.requesting)
const ready = computed(() => matches.value && props.rank?.status === 'completed' && !running.value)
const groups = computed(() => rankGroups(props.rank?.groups ?? []))
const counts = computed(() => selectionCounts(groups.value, selected.value))
const breakdown = computed(() => {
  const direct = groups.value.filter(item => item.kind === 'private' && selected.value.has(item.id)).length
  return direct + ' 个对话、' + (counts.value.groups - direct) + ' 个群聊'
})
const canExport = computed(() => ready.value && counts.value.groups > 0 && !props.busy)
const modeAvailable = computed(() => mode.value === 'quick' ? props.quickAvailable : props.handoffAvailable)
const canWrite = computed(() => canExport.value && modeAvailable.value)
const coverage = computed(() => counts.value.total
  ? percentage.format(Number(counts.value.covered) / Number(counts.value.total))
  : '0%')
const visible = computed(() => {
  const query = search.value.trim().toLocaleLowerCase('zh-CN')
  return query ? groups.value.filter(group => group.name.toLocaleLowerCase('zh-CN').includes(query)) : groups.value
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
  if (!matches.value && props.rank?.status === 'completed') return '时间变了，点「统计本人发言」再看看这段日子里的会话吧。'
  return ''
})

watch(() => props.rank?.status === 'completed' ? props.rank.id : null, id => {
  confirmation.value?.close()
  if (!id) return
  selected.value = chooseByCoverage(groups.value)
  preset.value = 'coverage'
  search.value = ''
  custom.value = ''
}, { immediate: true })

watch(canWrite, available => {
  if (!available) confirmation.value?.close()
})

function startRank() {
  if (from.value > through.value) {
    emit('error', '结束日期须等于或晚于开始日期。')
    return
  }
  emit('rank', { start: from.value, end: through.value })
}

function selectYear(event: Event) {
  const year = Number((event.target as HTMLSelectElement).value)
  if (!years.includes(year)) return
  const range = letterYearRange(year)
  from.value = range.start
  through.value = range.end
}

function removePrivateChats() {
  selected.value = new Set(groups.value.filter(item => item.kind === 'group' && selected.value.has(item.id)).map(item => item.id))
  preset.value = 'manual'
}

function applyPreset() {
  selected.value = preset.value === 'coverage' ? chooseByCoverage(groups.value) : chooseByCount(groups.value, preset.value)
}

function updateCustom(event: Event) {
  if (event.target instanceof HTMLInputElement) custom.value = event.target.value
}

function applyCustom() {
  try {
    selected.value = chooseByCount(groups.value, custom.value.trim())
    preset.value = 'manual'
  } catch (error) {
    emit('error', errorText(error))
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
    <div class="plan-columns">
      <div class="materials">
        <section aria-labelledby="dates-heading">
          <div class="plan-row">
            <h2 id="dates-heading"><span aria-hidden="true">01</span>想回望哪段时光？</h2>
            <div class="date-shortcuts" role="group" aria-label="日期快捷选择">
              <select id="year" :value="selectedYear" :disabled="running" aria-label="选择年份" @change="selectYear">
                <option disabled value="">选年份</option>
                <option v-for="year in years" :key="year" :value="String(year)">{{ year }} 年</option>
              </select>
              <button type="button" :disabled="running"
                :aria-pressed="from === recent.start && through === recent.end" @click="from = recent.start; through = recent.end">
                最近 365 天
              </button>
            </div>
          </div>
          <form id="rank-form" class="dates" @submit.prevent="startRank">
            <label class="field">
              <span>开始日期</span>
              <input id="from" v-model="from" name="start" type="date" :disabled="running" required>
            </label>
            <span aria-hidden="true">至</span>
            <label class="field">
              <span>结束日期</span>
              <input id="through" v-model="through" name="end" type="date" :disabled="running" required>
            </label>
          </form>
          <aside class="local-tip">
            <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="2" y="4" width="20" height="13" rx="2"/><path d="M12 17v4m-5 0h10"/></svg>
            <div>这里只能读到电脑微信里看得到的聊天记录。
              <details>
                <summary>想把手机上的聊天也写进信里？</summary>
                <p>点开电脑微信左下角的「☰」，选择「聊天记录管理 → 导入聊天记录」。按微信提示把手机上的记录导入这台电脑，完成后回来重新统计就好。</p>
              </details>
            </div>
          </aside>
        </section>
        <section class="conversations" aria-labelledby="ranking-heading">
          <div class="plan-row">
            <h2 id="ranking-heading"><span aria-hidden="true">02</span>选择会话</h2>
            <button id="rank" class="button" :class="{ quiet: ready }" form="rank-form" type="submit" :disabled="busy || running">
              {{ running ? '正在统计…' : ready ? '重新统计' : '统计本人发言' }}
            </button>
          </div>
          <p v-if="info" id="rank-info" role="status">{{ info }}</p>
          <progress v-if="running && !requesting" id="rank-progress" class="progress" aria-label="会话发言统计进度"
            :max="rank?.progress.total || undefined" :value="rank?.progress.total ? rank.progress.checked : undefined"></progress>
          <p v-if="!info && !ready" class="plan-note">
            对话和群聊一起统计。先选出你最常说话的会话，直到覆盖这段时间里你超过 80% 的发言。你可以再调整。
          </p>
          <div v-if="ready && groups.length" id="group-controls" class="group-controls">
            <p id="selection-count" role="status">
              已选 {{ breakdown }}，涵盖你这段时间 <strong id="coverage">{{ coverage }}</strong> 的发言。
            </p>
            <details>
              <summary>调整会话</summary>
              <div class="selectors">
                <label class="field">
                  <span>按本人发言数选择</span>
                  <select id="preset" v-model="preset" @change="applyPreset">
                    <option value="coverage">覆盖超过 80%</option>
                    <option value="10">前 10 个</option>
                    <option value="30">前 30 个</option>
                    <option value="50">前 50 个</option>
                    <option value="100">前 100 个</option>
                    <option value="all">全部会话</option>
                    <option value="manual" disabled>手动选择</option>
                  </select>
                </label>
                <form id="custom-form" class="inline-form custom" @submit.prevent="applyCustom">
                  <label class="field">
                    <span>输入会话数</span>
                    <input id="custom-count" :value="custom" type="number" min="1" step="1" placeholder="前几个会话"
                      required @input="updateCustom">
                  </label>
                  <button class="button quiet" type="submit">应用</button>
                </form>
                <label class="field search">
                  <span>查找会话</span>
                  <input id="search" v-model="search" type="search" autocomplete="off" placeholder="输入联系人或群聊名称">
                </label>
              </div>
              <div class="plan-row">
                <p class="group-total">已选 {{ count.format(counts.groups) }} 个会话 · 本人发言 {{ count.format(counts.covered) }} / {{ count.format(counts.total) }} 条</p>
                <button v-if="groups.some(item => item.kind === 'private' && selected.has(item.id))"
                  class="text-link" type="button" @click="removePrivateChats">取消勾选所有对话</button>
              </div>
              <div id="group-list-frame" class="group-list-frame" tabindex="0" aria-label="会话排行">
                <table class="group-table">
                  <thead>
                    <tr><th scope="col">会话</th><th scope="col">本人发言数</th></tr>
                  </thead>
                  <tbody id="group-list">
                    <tr v-for="group in visible" :key="group.id">
                      <td>
                        <label class="group-check">
                          <input v-model="selected" type="checkbox" :value="group.id" @change="preset = 'manual'">
                          <small :class="group.kind">{{ group.kind === 'private' ? '对话' : '群聊' }}</small>
                          <span>{{ group.name }}</span>
                        </label>
                      </td>
                      <td>{{ count.format(group.count) }}</td>
                    </tr>
                  </tbody>
                </table>
                <p v-if="!visible.length" id="no-match" class="empty">没有匹配的会话。</p>
              </div>
            </details>
          </div>
        </section>
      </div>

      <section class="writing" aria-labelledby="mode-heading">
        <h2 id="mode-heading"><span aria-hidden="true">03</span>想怎样写这封信？</h2>
        <div class="modes" role="radiogroup" aria-labelledby="mode-heading">
          <label class="mode" :class="{ chosen: mode === 'quick' }">
            <svg viewBox="0 0 56 56" aria-hidden="true">
              <path d="M5 22 27 6l23 16v26H5Z" fill="#ead8b4" />
              <path d="M12 27V12h31v15L28 38Z" fill="#fffdf5" />
              <path d="M18 18h18m-18 5h15m-15 5h7" stroke="#bf966a" />
              <path d="m5 22 23 15 22-15v26H5Z" fill="#f9ecd1" />
              <path d="m5 48 19-14m26 14L32 34" />
              <circle cx="28" cy="36" r="5" fill="#933d2e" stroke="#813120" />
              <path d="m26 36 1.5 1.5 3-3.5" stroke="#ffedc2" />
            </svg>
            <span><strong id="quick-label">快速模式</strong>
              <span id="quick-description">我来整理这段时间的聊天，写好后，你在这里拆信。</span>
            </span>
            <input v-model="mode" name="letter-mode" type="radio" value="quick"
              aria-labelledby="quick-label" aria-describedby="quick-description">
          </label>
          <label class="mode" :class="{ chosen: mode === 'free' }">
            <svg viewBox="0 0 56 56" aria-hidden="true">
              <path d="M9 10h31a5 5 0 0 1 5 5v20a5 5 0 0 1-5 5H21l-10 7v-7H9a5 5 0 0 1-5-5V15a5 5 0 0 1 5-5Z"
                fill="#fcf0d8" />
              <path d="M12 19h22m-22 6h17m-17 6h11" stroke="#bb9468" />
              <path d="m27 41 3-8 17-20c3-3 8 1 6 5L35 38Z" fill="#eed3a6" />
              <path d="m30 33 5 5 15-17-6-5Z" fill="#933d2e" stroke="#813120" />
              <path d="m27 41 4-2-2-2Z" fill="currentColor" />
            </svg>
            <span><strong id="free-label">自由模式</strong>
              <span id="free-description">另开一段 DSH 对话。你可以补充往事、换个语气，一起改到满意。</span>
            </span>
            <input v-model="mode" name="letter-mode" type="radio" value="free"
              aria-labelledby="free-label" aria-describedby="free-description">
          </label>
        </div>
        <p v-if="!modeAvailable" class="plan-note" role="status">
          {{ mode === 'quick' ? '当前 DSH 暂时无法使用快速模式。' : '当前 DSH 暂时无法打开写信对话。' }}你可以先收集材料。
        </p>
        <p v-else class="plan-note" role="status">
          {{ mode === 'quick' ? '材料备好后，DSH 默认模型就会开始写信。' : '材料备好后，会自动为你打开写信的 DSH 对话。' }}
        </p>
        <div class="writing-actions">
          <button id="write-letter" class="button" type="button" :disabled="!canWrite" @click="confirmation?.showModal()">
            开始材料收集
          </button>
          <button id="export" class="text-link" type="button" title="只把材料留在这台电脑上，暂时不交给模型"
            :disabled="!canExport" @click="exportGroups()">
            只收集材料
          </button>
        </div>
      </section>
    </div>
    <dialog ref="confirmation" class="panel confirmation" aria-labelledby="confirm-heading" aria-describedby="model-notice">
      <h2 id="confirm-heading">确认这次写信的材料</h2>
      <dl>
        <div><dt>时间</dt><dd>{{ from }} 至 {{ through }}（北京时间）</dd></div>
        <div><dt>范围</dt><dd>{{ breakdown }}，涵盖你 {{ coverage }} 的发言</dd></div>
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
.letter-plan {
  --seal: #933d2e;
  --rule: #ddcdb3;
  --soft: #745f50;
  container: letter-plan / inline-size;
  min-width: 0;
}
.plan-columns {
  display: grid;
  grid-template-columns: minmax(0, 1.15fr) minmax(0, 1fr);
  gap: clamp(24px, 4cqw, 44px);
}
.plan-row, .date-shortcuts, .writing-actions, .confirm-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 16px;
}
.plan-row { justify-content: space-between; }
h2 { font: 600 clamp(21px, 2.65cqw, 25px)/1.4 var(--heading); color: #442c20; }
h2 span { font: italic 17px Georgia, serif; margin-right: 12px; color: var(--seal); }
button.text-link, .date-shortcuts button {
  color: var(--seal);
  background: transparent;
  padding: 5px 0;
  font-size: 14px;
  border: 0;
  cursor: pointer;
  text-underline-offset: 5px;
}
.date-shortcuts button { font-size: 13px; color: var(--soft); }
.date-shortcuts select { border: 1px solid var(--rule); padding: 5px 6px; background: #fffaf1; color: var(--seal); font-size: 14px; border-radius: 6px; }
.local-tip { display: flex; gap: 9px; color: var(--soft); margin-top: 16px; font-size: 14px; line-height: 1.7; }
.local-tip svg { width: 18px; height: 18px; margin-top: 3px; flex: none; fill: none; stroke: currentColor; stroke-width: 1.5; }
.local-tip summary { padding: 0; }
.local-tip p { margin: 6px 0 0; }
.group-check small { flex: none; font-size: 12px; background: #f1e7d7; padding: 2px 5px; border-radius: 4px; color: var(--soft); }
.group-check small.private { background: #e2eee3; color: #335b45; }
.date-shortcuts button[aria-pressed="true"], .date-shortcuts button:hover { color: var(--seal); text-decoration: underline; }
button.text-link:disabled, .date-shortcuts button:disabled { cursor: default; opacity: .55; text-decoration: none; }
.dates {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
  gap: 10px;
  align-items: end;
  margin-top: 18px;
}
.dates > span { line-height: 42px; font-size: 14px; color: var(--soft); }
.conversations { border-top: 1px solid var(--rule); margin-top: 26px; padding-top: 24px; }
#rank { font-size: 14px; min-height: 36px; }
#rank-info, .plan-note, .group-total { color: var(--soft); font-size: 14px; line-height: 1.85; margin: 14px 0 0; }
#rank-progress { margin-top: 10px; }
#selection-count { font-size: 15px; line-height: 1.9; margin: 14px 0 8px; }
#selection-count strong { color: var(--seal); font: 600 24px Georgia, serif; }
summary { width: fit-content; color: var(--seal); cursor: pointer; font-size: 14px; padding: 4px 0; }
.selectors { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 12px; margin-top: 12px; }
.search { grid-column: 1 / -1; }
.group-total { font-size: 13px; margin: 10px 0; }
.group-list-frame { max-height: min(42vh, 360px); overflow: auto; }
.group-table { border-spacing: 0; width: 100%; table-layout: fixed; text-align: left; font-size: 14px; }
.group-table th { position: sticky; top: 0; background: #f5ebdc; font-weight: 500; padding: 8px; color: var(--soft); }
.group-table :is(th, td):last-child { text-align: right; width: 98px; }
.group-table td { padding: 9px 8px; border-bottom: 1px solid #ecdcca; font-variant-numeric: tabular-nums; }
.group-check { display: flex; align-items: center; gap: 9px; cursor: pointer; overflow-wrap: anywhere; }
.group-check input { flex: 0 0 auto; width: 16px; height: 16px; accent-color: var(--seal); margin: 0; }
.writing { border-left: 1px solid var(--rule); padding-left: clamp(24px, 4cqw, 44px); }
.modes { display: grid; gap: 12px; margin-top: 18px; }
.mode {
  display: grid;
  grid-template-columns: 52px minmax(0, 1fr) 18px;
  gap: 14px;
  align-items: center;
  padding: 15px 16px;
  cursor: pointer;
  background: rgb(255 253 247 / 60%);
  border: 1px solid var(--rule);
  border-radius: 10px;
}
.mode svg { width: 100%; stroke: #8f5d3b; stroke-linejoin: round; stroke-linecap: round; stroke-width: 1.4; }
.mode strong { color: #4a3021; display: block; font-size: 16px; font-weight: 600; margin-bottom: 5px; }
.mode > span > span { display: block; color: var(--soft); font-size: 14px; line-height: 1.65; }
.mode input { width: 17px; height: 17px; accent-color: var(--seal); margin: 0; }
.mode:hover { border-color: #ba896a; }
.mode.chosen { background: #fdf0df; border-color: #aa5941; }
.mode.chosen strong { color: var(--seal); }
.writing-actions { margin-top: 20px; }
#write-letter { flex: 1; }
.confirmation {
  color: #482f22;
  width: min(460px, calc(100% - 32px));
  max-height: calc(100% - 32px);
  padding: 28px;
  border: 1px solid var(--rule);
  background: #fffaf0;
  box-shadow: 0 18px 68px #30190244;
}
.confirmation::backdrop { background: rgb(35 17 9 / 52%); }
.confirmation dl { margin-block: 18px; padding-block: 14px; border-block: 1px solid var(--rule); }
.confirmation dl > div { display: grid; grid-template-columns: 3em 1fr; font-size: 14px; line-height: 1.8; }
.confirmation dt { color: var(--soft); }
.confirmation dd { margin: 0; }
#model-notice p { margin: 8px 0; font-size: 14px; line-height: 1.75; color: var(--soft); }
.confirm-actions { justify-content: flex-end; margin-top: 20px; }
@media (prefers-reduced-motion: no-preference) {
  .mode { transition: border-color .16s, background .16s; }
  .confirmation[open] { animation: unfold .18s ease-out; }
  @keyframes unfold { from { opacity: .1; transform: translateY(5px); } }
}
@container letter-plan (max-width: 740px) {
  .plan-columns { grid-template-columns: minmax(0, 1fr); }
  .writing { border-left: 0; border-top: 1px solid var(--rule); padding: 24px 0 0; }
}
@container letter-plan (max-width: 355px) {
  .dates, .selectors { grid-template-columns: minmax(0, 1fr); }
  .dates > span { display: none; }
  .mode { grid-template-columns: 38px minmax(0, 1fr) 18px; gap: 10px; padding: 12px; }
}
</style>

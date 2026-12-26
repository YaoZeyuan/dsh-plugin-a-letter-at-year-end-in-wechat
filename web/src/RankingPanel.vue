<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { RankJob } from '../../src/contracts.js'
import { rankingActive, type Dates } from './api.js'
import { count, errorText, letterDateRanges, percentage } from './format.js'
import { chooseByCount, chooseByCoverage, rankGroups, selectionCounts } from './selection.js'

const props = defineProps<{ rank?: RankJob; busy: boolean; requesting: boolean }>()
const emit = defineEmits<{
  rank: [query: Dates]
  export: [query: { rankId: string; groupIds: string[] }]
  error: [text: string]
}>()

const { annual } = letterDateRanges()
const from = ref(props.rank?.start ?? annual.start)
const through = ref(props.rank?.end ?? annual.end)
const preset = ref('coverage')
const custom = ref('')
const search = ref('')
const selected = ref(new Set<string>())

const matches = computed(() => props.rank?.start === from.value && props.rank?.end === through.value)
const running = computed(() => rankingActive(props.rank) || props.requesting)
const ready = computed(() => matches.value && props.rank?.status === 'completed' && !running.value)
const groups = computed(() => rankGroups(props.rank?.groups ?? []))
const counts = computed(() => selectionCounts(groups.value, selected.value))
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
    if (!progress?.total) return '正在准备群聊清单'
    return '正在统计本人发言 · 已扫 ' + count.format(progress.checked) + ' / ' +
      count.format(progress.total) + ' 个消息分库'
  }
  if (matches.value && props.rank?.status === 'failed') return props.rank.error || '统计失败，请重试。'
  if (matches.value && props.rank?.status === 'cancelled') return '统计已取消。'
  if (ready.value && !groups.value.length) return '这个日期范围内没有本人群聊发言。'
  if (!matches.value && props.rank?.status === 'completed') return '日期已更改，点击「统计本人发言」更新排行。'
  return ''
})

watch(() => props.rank?.status === 'completed' ? props.rank.id : null, id => {
  if (!id) return
  selected.value = chooseByCoverage(groups.value)
  preset.value = 'coverage'
  search.value = ''
  custom.value = ''
}, { immediate: true })

function startRank() {
  if (from.value > through.value) {
    emit('error', '结束日期须等于或晚于开始日期。')
    return
  }
  emit('rank', { start: from.value, end: through.value })
}

function selectDates(range: 'annual' | 'recent') {
  const { start, end } = letterDateRanges()[range]
  from.value = start
  through.value = end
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

function exportGroups() {
  if (ready.value && props.rank) {
    emit('export', { rankId: props.rank.id, groupIds: [...selected.value] })
  }
}
</script>

<template>
  <section id="ranking" class="panel" aria-labelledby="ranking-heading">
    <div class="heading-row">
      <h2 id="ranking-heading">选择群聊</h2>
    </div>
    <div class="date-shortcuts" role="group" aria-label="日期快捷选择">
      <button class="button quiet" type="button" :disabled="running" @click="selectDates('annual')">恢复默认日期</button>
      <button class="button quiet" type="button" :disabled="running" @click="selectDates('recent')">最近 365 天</button>
    </div>
    <form id="rank-form" class="inline-form dates" @submit.prevent="startRank">
      <label class="field">
        <span>开始日期</span>
        <input id="from" v-model="from" name="start" type="date" :disabled="running" required>
      </label>
      <label class="field">
        <span>结束日期</span>
        <input id="through" v-model="through" name="end" type="date" :disabled="running" required>
      </label>
      <button id="rank" class="button" type="submit" :disabled="busy || running">
        {{ matches && rank?.status === 'completed' ? '重新统计' : '统计本人发言' }}
      </button>
    </form>
    <p v-if="info" id="rank-info" class="notice" role="status">{{ info }}</p>
    <progress v-if="running && rank?.progress.total" id="rank-progress" class="progress" aria-label="消息分库扫描进度"
      :max="rank.progress.total" :value="rank.progress.checked"></progress>
    <div v-if="ready && groups.length" id="group-controls" class="group-controls">
      <div class="selectors">
        <label class="field">
          <span>按本人发言数选择</span>
          <select id="preset" v-model="preset" @change="applyPreset">
            <option value="coverage">覆盖超过 80%</option>
            <option value="10">前 10 个</option>
            <option value="30">前 30 个</option>
            <option value="50">前 50 个</option>
            <option value="100">前 100 个</option>
            <option value="all">全部群聊</option>
            <option value="manual" disabled>手动选择</option>
          </select>
        </label>
        <form id="custom-form" class="inline-form custom" @submit.prevent="applyCustom">
          <label class="field">
            <span>输入群数</span>
            <input id="custom-count" :value="custom" type="number" min="1" step="1" placeholder="数量"
              required @input="updateCustom">
          </label>
          <button class="button quiet" type="submit">应用</button>
        </form>
        <label class="field search">
          <span>查找群聊</span>
          <input id="search" v-model="search" type="search" autocomplete="off" placeholder="输入群名">
        </label>
      </div>
      <div class="selection-summary">
        <span>当前覆盖率</span>
        <strong id="coverage">{{ coverage }}</strong>
        <span id="selection-count" role="status">已选 {{ count.format(counts.groups) }} 个群聊 · 本人发言 {{ count.format(counts.covered) }} / {{ count.format(counts.total) }} 条</span>
      </div>
      <div id="group-list-frame" class="group-list-frame" tabindex="0" aria-label="群聊排行">
        <table class="group-table">
          <thead>
            <tr><th scope="col">群聊</th><th scope="col">本人发言数</th></tr>
          </thead>
          <tbody id="group-list">
            <tr v-for="group in visible" :key="group.id">
              <td>
                <label class="group-check">
                  <input v-model="selected" type="checkbox" :value="group.id" @change="preset = 'manual'">
                  <span>{{ group.name }}</span>
                </label>
              </td>
              <td>{{ count.format(group.count) }}</td>
            </tr>
          </tbody>
        </table>
        <p v-if="!visible.length" id="no-match" class="empty">没有匹配的群聊。</p>
      </div>
      <div class="panel-actions">
        <button id="export" class="button" type="button" :disabled="!counts.groups || busy" @click="exportGroups">导出 TXT</button>
      </div>
    </div>
  </section>
</template>

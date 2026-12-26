<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { TaskSummary } from '../../src/contracts.js'
import { count, percentage } from './format.js'

const props = defineProps<{ task: TaskSummary }>()
const phase = computed(() => {
  const { quick, status, stage, progress } = props.task
  if (status === 'exporting') {
    if (props.task.archiveId && stage === 'planning') {
      return { index: 0, text: '正在打开存档', progress, unit: '份会话材料' }
    }
    const writing = stage === 'writing'
    return { index: 0, text: writing ? '正在保存信笺素材' : '正在确定收集范围',
      progress, unit: writing ? '条消息' : '个会话' }
  }
  if (quick?.status === 'writing') {
    const progress = quick.progress
    const round = progress?.round ? ` · 第 ${progress.round} 轮` : ''
    if (quick.stage === 'rendering') return { index: 5, text: '正在排版并保存来信' }
    if (quick.stage === 'writing') return { index: 4, text: '正在为你写信' }
    if (quick.stage === 'merging') return { index: 3, text: '正在选出值得重提的时刻' + round, progress, unit: '组笔记' }
    if (quick.stage === 'researching') return { index: 2, text: '正在回看原话和后来的回应' + round, progress, unit: '项' }
    return { index: 1, text: '正在细读你说过的话', progress, unit: '批材料' }
  }
  return { index: 1, text: '正在提交到 DSH 对话' }
})
const active = computed(() => props.task.quick?.status === 'writing' ? props.task.quick.progress?.active : undefined)
const steps = computed(() => {
  const start = props.task.archiveId ? '打开存档' : '收集材料'
  if (props.task.quick?.status === 'writing' ||
      (props.task.status === 'exporting' && props.task.mode === 'quick')) {
    return [start, '细读', '回查', '选材', '写信', '排版']
  }
  return props.task.mode === 'free' || props.task.status === 'writing' ? [start, '提交 DSH'] : []
})
const measure = computed(() => {
  const value = phase.value.progress
  if (!value?.total || value.total <= 0) return
  const { checked, total } = value
  const quick = props.task.quick
  const incomplete = quick?.status === 'writing' && quick.stage === 'reading' ? quick.gaps?.batches.length ?? 0 : 0
  const processed = Math.min(checked + incomplete, total)
  const label = `${count.format(processed)} / ${count.format(total)} ${phase.value.unit}`
  return {
    processed, total,
    percent: percentage.format(processed / total),
    label: incomplete
      ? `已处理 ${label}，其中 ${count.format(checked)} 批完整读完，${count.format(incomplete)} 批有遗漏`
      : label,
  }
})

const elapsed = ref(0)
watch(() => phase.value.index, (_, __, cleanup) => {
  const start = performance.now()
  elapsed.value = 0
  const timer = setInterval(() => { elapsed.value = Math.floor((performance.now() - start) / 1000) }, 1000)
  cleanup(() => clearInterval(timer))
}, { immediate: true })
const clock = computed(() => [Math.floor(elapsed.value / 60), elapsed.value % 60]
  .map(value => String(value).padStart(2, '0')).join(':'))
</script>

<template>
  <div class="process">
    <ol v-if="steps.length" class="steps" aria-label="写信步骤">
      <li v-for="(label, index) in steps" :key="label" :class="{ done: index < phase.index }"
        :aria-current="index === phase.index ? 'step' : undefined">
        {{ label }}
      </li>
    </ol>
    <div class="line">
      <span data-task-stage role="status">{{ phase.text }}</span>
      <span v-if="measure" class="percent">{{ measure.percent }}</span>
    </div>
    <progress v-if="measure" class="progress" data-task-progress :aria-label="phase.text"
      :max="measure.total" :value="measure.processed" :aria-valuetext="measure.label"></progress>
    <div class="line timing">
      <span v-if="measure || active">{{ measure?.label }}<template v-if="active">{{ measure ? ' · ' : '' }}并行处理中 {{ active }} 项</template></span>
      <span title="从本页显示此步骤起计时">当前耗时 {{ clock }}</span>
    </div>
  </div>
</template>

<style scoped>
.process { margin: 34px 0 20px; }
.steps { list-style: none; margin: 0 0 32px; padding: 0; display: flex; }
.steps li {
  position: relative;
  flex: 1;
  text-align: center;
  color: var(--muted);
  font-size: 14px;
}
.steps li:first-child { flex: 1.45; }
@media (max-width: 540px) {
  .steps li { font-size: 12px; }
  .steps li:first-child { flex: 1.8; }
}
.steps li::before {
  content: '';
  display: block;
  width: 10px;
  height: 10px;
  margin: 0 auto 13px;
  background: #d7c6ae;
  border-radius: 50%;
}
.steps li:not(:last-child)::after {
  content: '';
  position: absolute;
  width: calc(100% - 18px);
  left: calc(50% + 9px);
  top: 5px;
  border-top: 1px solid #c7b295;
}
.steps li.done::after { border-color: var(--accent); }
.steps .done, .steps [aria-current] { color: var(--accent); }
.steps .done::before, .steps [aria-current]::before { background: var(--accent); }
.steps [aria-current]::before { box-shadow: 0 0 0 4px #9846322b; }
.line { display: flex; align-items: baseline; justify-content: space-between; flex-wrap: wrap; gap: 6px 10px; font-variant-numeric: tabular-nums; }
.line [data-task-stage] { font: 400 20px/1.6 var(--heading); }
.percent { color: var(--accent); }
.progress { display: block; width: 100%; height: 4px; appearance: none; border: none; margin: 16px 0 0; }
.progress::-webkit-progress-bar { background: #e8dccb; }
.progress::-webkit-progress-value { background: var(--accent); }
.timing { font-size: 13px; color: var(--muted); margin-top: 16px; }
</style>

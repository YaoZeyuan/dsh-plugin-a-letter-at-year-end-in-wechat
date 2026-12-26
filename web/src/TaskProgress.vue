<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { TaskSummary } from '../../src/contracts.js'
import { count, percentage } from './format.js'

const props = defineProps<{ task: TaskSummary }>()
const phase = computed(() => {
  const { quick, status, stage, progress, mode } = props.task
  if (status === 'exporting') {
    if (props.task.archiveId && stage === 'planning') {
      return { index: 0, text: '正在打开存档', progress, unit: '份会话材料' }
    }
    const writing = stage === 'writing'
    return { index: 0, text: writing ? '正在保存聊天材料' : '正在确定收集范围',
      progress, unit: writing ? '条消息' : '个会话' }
  }
  if (quick?.status === 'writing') {
    if (quick.stage === 'rendering') return { index: 3, text: '正在排版并保存来信' }
    if (quick.stage === 'writing') return { index: 2, text: '正在为你写信' }
    const merging = quick.stage === 'merging'
    return { index: 1, text: merging ? '正在整理读过的片段' : '正在细读你说过的话',
      progress: quick.progress, unit: merging ? '组笔记' : '批材料' }
  }
  return { index: 1, text: mode === 'free' ? '正在提交到 DSH 对话' : '正在为你写信' }
})
const steps = computed(() => {
  const start = props.task.archiveId ? '打开存档' : '收集材料'
  if (props.task.quick?.status === 'writing' || props.task.mode === 'quick') {
    return [start, '阅读与摘记', '写信', '排版与保存']
  }
  return props.task.mode === 'free' ? [start, '提交 DSH'] : []
})
const measure = computed(() => {
  const value = phase.value.progress
  if (!value?.total || value.total <= 0) return
  const { checked, total } = value
  return {
    checked, total,
    percent: percentage.format(Math.min(checked / total, 1)),
    label: `${count.format(checked)} / ${count.format(total)} ${phase.value.unit}`,
  }
})

// Reading and merging can interleave. Their shared step keeps one clock.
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
        <span aria-hidden="true">
          <svg v-if="index < phase.index" viewBox="0 0 16 16" width="15" height="15" fill="none">
            <path d="m3 8 3.4 3.4L13 4.5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" />
          </svg>
          <template v-else>{{ index + 1 }}</template>
        </span>
        {{ label }}
      </li>
    </ol>
    <div class="line">
      <strong data-task-stage role="status">{{ phase.text }}</strong>
      <b v-if="measure">{{ measure.percent }}</b>
    </div>
    <progress class="progress" data-task-progress :aria-label="phase.text"
      :max="measure?.total" :value="measure?.checked"></progress>
    <div class="line timing">
      <span>{{ measure?.label }}</span>
      <span title="从本页显示此步骤起计时">已等待 {{ clock }}</span>
    </div>
  </div>
</template>

<style scoped>
.process { max-width: 620px; margin: 36px auto 24px; }
.steps { list-style: none; margin: 0 0 36px; padding: 0; display: flex; }
.steps li {
  position: relative;
  flex: 1;
  text-align: center;
  color: var(--muted);
  font-size: 13px;
}
.steps li:not(:first-child)::before {
  content: '';
  position: absolute;
  width: calc(100% - 36px);
  left: calc(-50% + 18px);
  top: 13px;
  border-top: 1px solid var(--line);
}
.steps li.done::before, .steps li[aria-current]::before { border-color: #c69c65; }
.steps span {
  display: grid;
  place-items: center;
  margin: 0 auto 9px;
  width: 27px;
  height: 27px;
  border-radius: 50%;
  border: 1px solid var(--line);
  font-family: Georgia, serif;
}
.steps .done span { color: var(--accent); border-color: #c69c65; }
.steps [aria-current] { color: var(--accent); font-weight: 600; }
.steps [aria-current] span {
  border-color: var(--accent);
  background: var(--accent);
  color: #fff9e9;
  box-shadow: 0 0 0 4px var(--tint);
}
.line { display: flex; align-items: baseline; justify-content: space-between; font-variant-numeric: tabular-nums; }
.line strong { font: 600 20px/1.4 var(--heading); }
.line b { color: var(--accent); }
.progress { margin-block: 12px; }
.timing { font-size: 13px; color: var(--muted); }
@media (prefers-reduced-motion: reduce) {
  .progress:indeterminate { appearance: none; background: var(--line); }
  .progress:indeterminate::-webkit-progress-value { animation: none; }
}
</style>

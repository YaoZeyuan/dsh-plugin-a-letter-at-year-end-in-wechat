<script setup lang="ts">
import { useId, watch } from 'vue'

const mode = defineModel<'free' | 'quick'>({ required: true })
const props = defineProps<{
  name: string
  quickAvailable?: boolean
  quickUnavailableReason?: string
  handoffAvailable?: boolean
}>()
const id = useId()

// The default model may change while the form remains open.
watch(() => props.quickAvailable, available => {
  if (available !== true && mode.value === 'quick') mode.value = 'free'
}, { immediate: true })
</script>

<template>
  <div class="modes" role="radiogroup" aria-label="写信模式">
    <label class="mode">
      <input v-model="mode" type="radio" :name="name" value="free" :disabled="!handoffAvailable"
        aria-label="自由模式" :aria-describedby="id + '-free'">
      <span>
        <strong>自由模式<span class="default">默认</span></strong>
        <span :id="id + '-free'">在 DSH 对话里写信。你可以补充往事，和它一起慢慢改。</span>
      </span>
    </label>
    <label class="mode">
      <input v-model="mode" type="radio" :name="name" value="quick" :disabled="quickAvailable !== true"
        aria-label="快速模式" :aria-describedby="id + '-quick'">
      <span>
        <strong>快速模式</strong>
        <span :id="id + '-quick'">{{ quickAvailable === true
          ? '分批读完，整理成信。你可以在这里看进度、拆信。'
          : quickUnavailableReason || '暂时读不到当前模型的输出上限，快速模式不可用。' }}</span>
      </span>
    </label>
  </div>
</template>

<style scoped>
.modes { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 210px), 1fr)); gap: 12px; margin-top: 14px; }
.mode { display: flex; align-items: flex-start; gap: 10px; cursor: pointer; border: 1px solid #c2a98b; border-radius: 4px; padding: 14px; overflow-wrap: anywhere; }
.mode strong { display: block; margin-bottom: 5px; font-size: 16px; font-weight: 500; }
.mode .default { margin-left: 8px; font-size: 12px; color: var(--accent); }
.mode span[id] { display: block; font-size: 13px; color: #705a46; line-height: 1.75; }
.mode input { flex: none; margin: 5px 0 0; width: 17px; height: 17px; accent-color: var(--accent); cursor: inherit; }
.mode:hover { border-color: #ba896a; }
.mode:has(:checked) { background: #ecd5b44d; border-color: #a5563c; }
.mode:has(:disabled) { cursor: not-allowed; border-color: var(--line); border-style: dashed; color: var(--muted); }
@media (max-height: 875px) {
  .modes { margin-top: 9px; }
  .mode { padding: 10px; }
}
</style>

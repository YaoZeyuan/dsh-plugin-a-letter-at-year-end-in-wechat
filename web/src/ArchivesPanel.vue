<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import type { TaskSummary } from '../../src/contracts.js'
import { dateTime } from './format.js'

const props = defineProps<{
  archives: TaskSummary[]
  busy: boolean
  quickAvailable?: boolean
  handoffAvailable: boolean
}>()
const emit = defineEmits<{ resume: [id: string, mode: 'quick' | 'free']; folder: [id: string]; remove: [id: string] }>()
const removal = ref<HTMLDialogElement>()
const removing = ref<TaskSummary>()
async function askToRemove(task: TaskSummary) {
  if (props.busy) return
  removing.value = task
  await nextTick()
  removal.value?.showModal()
}
function confirmRemoval() {
  if (!removing.value || props.busy) return
  const id = removing.value.id
  removal.value?.close()
  if (props.archives.some(item => item.id === id)) emit('remove', id)
}
const chosen = ref(props.archives[0]?.id)
const mode = ref<'quick' | 'free'>('quick')
watch(() => props.archives[0]?.id, first => {
  if (!props.archives.some(item => item.id === chosen.value)) chosen.value = first
})
const archive = computed(() => props.archives.find(task => task.id === chosen.value))
const available = computed(() => mode.value === 'quick' ? props.quickAvailable : props.handoffAvailable)
</script>

<template>
  <section class="archives">
    <h2>上次，写到了这里</h2>
    <p v-if="!archives.length">收集过的材料会留在这里。下次想再写一封，就不必重新翻找了。</p>
    <template v-else>
      <p>选一份收好的回忆，重新写一封信。原来的信和对话都会保留。每份副本都有自己的文件夹。</p>
      <div class="items">
        <div v-for="task in archives" :key="task.id" class="item">
          <label>
            <input v-model="chosen" type="radio" name="archive" :value="task.id">
            <svg viewBox="0 0 46 44" aria-hidden="true">
              <path d="M3 38V9h14l6 5h20v24Z" fill="#cf975a"/>
              <path d="m9 23 2-19 26 3-2 22Z" fill="#fff8e9" stroke="#cea579"/>
              <path d="m16 10 15 2m-15 3 10 1" stroke="#ba9a77"/>
              <path d="M1 19h44l-3 20H4Z" fill="#edc38a"/><path d="M18 26h10" stroke="#fff8e9" stroke-width="3"/>
            </svg>
            <span><strong>{{ task.title }}</strong>
              <small>{{ dateTime.format(new Date(task.createdAt)) }} {{ task.archiveId ? '另存的副本' : '收集' }}<span v-if="task.groupCount"> · {{ task.groupCount }} 个会话</span></small>
            </span>
          </label>
          <div class="item-actions">
            <button class="text-link" :disabled="busy" @click="emit('folder', task.id)">打开存档文件夹 ↗</button>
            <button class="text-link remove" :disabled="busy" @click="askToRemove(task)">删除存档</button>
          </div>
        </div>
      </div>
      <div v-if="archive" class="resume">
        <h3>这次，想怎么写？</h3>
        <label><input v-model="mode" type="radio" name="resumeMode" value="quick"> 快速模式</label>
        <label><input v-model="mode" type="radio" name="resumeMode" value="free"> 自由模式</label>
        <p>{{ mode === 'quick' ? '用这份材料写一封排好版的来信，写好后在这里拆信。' : '带上这份材料，另开一段 DSH 对话，你可以边聊边改。' }}
          使用远程模型时，相关聊天内容可能会发送给模型提供方。</p>
        <p v-if="!available" role="status">当前 DSH 无法使用这种写法，请检查配置或试试另一种。</p>
        <button class="button" id="resume" :disabled="busy || !available" @click="emit('resume', archive.id, mode)">从这份存档开始</button>
      </div>
    </template>
    <dialog ref="removal" class="panel remove-dialog" aria-labelledby="remove-title" @close="removing = undefined">
      <template v-if="removing">
        <h2 id="remove-title">要删除这份存档吗？</h2>
        <p><strong>{{ removing.title }}</strong> · {{ dateTime.format(new Date(removing.createdAt)) }}<br>
          <small>本机文件夹　tasks/{{ removing.id }}</small></p>
        <p>这个文件夹及其中的聊天材料、笔记、来信和其他文件都会被永久删除，无法撤销。微信里的原始记录、其他存档和 DSH 对话会保留。</p>
        <p v-if="removing.sessionId && !removing.hasLetter">如果 DSH 还在写这封信，请先在对话中停止写信。</p>
        <div class="item-actions">
          <button type="button" class="button quiet" autofocus @click="removal?.close()">保留存档</button>
          <button type="button" id="confirm-delete" class="button" :disabled="busy" @click="confirmRemoval">永久删除</button>
        </div>
      </template>
    </dialog>
  </section>
</template>

<style scoped>
.archives { padding: clamp(20px, 4vw, 36px); }
h2 { font: 600 28px/1.35 var(--heading); }
h3 { font-size: 16px; margin: 0 0 14px; }
p { font-size: 14px; line-height: 1.8; color: var(--muted); margin: 10px 0 18px; }
.items { max-height: 34vh; overflow: auto; padding: 3px; }
.item { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 12px; border: 1px solid var(--line); border-radius: 9px; }
.item + .item { margin-top: 10px; }
.item-actions { display: flex; flex-wrap: wrap; gap: 8px 16px; justify-content: flex-end; align-items: center; }
.remove { color: var(--danger); }
.remove-dialog { margin: auto; width: min(460px, calc(100% - 36px)); color: var(--ink); padding: 26px; }
.remove-dialog small { overflow-wrap: anywhere; }
.remove-dialog::backdrop { background: #2d190c77; }
.item:has(:checked) { background: var(--tint); border-color: #c49474; }
.item label { flex: 1 1 252px; display: flex; align-items: center; gap: 12px; }
.item svg { width: 38px; flex-shrink: 0; }
.item small { display: block; color: var(--muted); margin-top: 4px; }
.item strong { font-size: 15px; font-weight: 600; }
label { cursor: pointer; font-size: 15px; }
.resume { margin-top: 22px; }
.resume label { margin-right: 1.25rem; }
</style>

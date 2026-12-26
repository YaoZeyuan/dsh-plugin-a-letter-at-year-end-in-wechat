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
const chosen = ref<string>()
const mode = ref<'quick' | 'free'>('quick')
const archive = computed(() => props.archives.find(task => task.id === chosen.value))
const available = computed(() => mode.value === 'quick' ? props.quickAvailable : props.handoffAvailable)
const heading = ref<HTMLHeadingElement>()
const list = ref<HTMLOListElement>()

function selectArchive(task: TaskSummary) {
  if (props.busy) return
  mode.value = 'quick'
  chosen.value = task.id
}

watch(archive, async (current, previous) => {
  if (current?.id === previous?.id) return
  if (!current) chosen.value = undefined
  await nextTick()
  const index = props.archives.findIndex(task => task.id === previous?.id)
  const trigger = list.value?.querySelectorAll<HTMLButtonElement>('[data-reuse]')[index]
  if (trigger && !trigger.disabled) trigger.focus()
  else heading.value?.focus()
})

function yearTitle(task: TaskSummary) {
  const dates = /^(\d{4})-\d\d-\d\d 至 (\d{4})-\d\d-\d\d$/.exec(task.title)
  if (!dates) return task.title
  return dates[1] === dates[2] ? dates[1] + ' 年' : dates[1] + ' — ' + dates[2] + ' 年'
}
</script>

<template>
  <section class="archives">
    <template v-if="!archive">
      <h2 ref="heading" tabindex="-1">材料存档</h2>
      <p v-if="!archives.length">收集过的材料会留在这里。下次想再写一封，就不必重新翻找了。</p>
      <template v-else>
        <p class="intro">留在这里的往事，可以再写一封。</p>
        <ol ref="list" class="items">
          <li v-for="task in archives" :key="task.id" class="item">
            <div class="item-heading">
              <h3>{{ yearTitle(task) }}{{ task.archiveId ? ' · 副本' : '' }}</h3>
              <span>
                <template v-if="task.groupCount">{{ task.groupCount }} 个会话</template>
                <template v-if="task.hasLetter || task.quick?.hasLetter">{{ task.groupCount ? ' · ' : '' }}已有来信</template>
              </span>
            </div>
            <p class="dates">
              <template v-if="yearTitle(task) !== task.title">{{ task.title }}　·　</template>
              <time :datetime="task.createdAt">{{ dateTime.format(new Date(task.createdAt)) }}</time>
              {{ task.archiveId ? '另存' : '收集' }}
            </p>
            <div class="item-actions">
              <button type="button" class="text-link" data-reuse :disabled="busy" @click="selectArchive(task)">从这份存档开始</button>
              <button type="button" class="text-link minor" :disabled="busy" @click="emit('folder', task.id)">
                <svg aria-hidden="true" viewBox="0 0 24 24"><path d="M2 19V5h7l3 3h8v3H6l-4 8h17l3-8h-2"/></svg>
                打开存档文件夹
              </button>
              <button type="button" class="text-link minor remove" :disabled="busy" @click="askToRemove(task)">删除存档</button>
            </div>
          </li>
        </ol>
      </template>
    </template>
    <template v-else>
      <button type="button" class="text-link minor" :disabled="busy" @click="chosen = undefined">← 返回材料存档</button>
      <h2 ref="heading" tabindex="-1">再写一封吧。</h2>
      <p class="intro">{{ archive.title }}<template v-if="archive.groupCount"> · {{ archive.groupCount }} 个会话</template></p>
      <fieldset class="modes">
        <legend>这封信，想怎么写？</legend>
        <div class="choices">
          <label>
            <input v-model="mode" type="radio" name="resumeMode" value="quick" aria-label="快速模式">
            <span>快速模式<small>我来读、摘记、写信。等写好了，你在这里拆信。</small></span>
          </label>
          <label>
            <input v-model="mode" type="radio" name="resumeMode" value="free" aria-label="自由模式">
            <span>自由模式<small>另开一段 DSH 对话。你可以补充往事，一起慢慢改。</small></span>
          </label>
        </div>
      </fieldset>
      <p>将复制这份材料，原来的信和对话都会保留。使用远程模型时，相关聊天内容可能会发送给模型提供方。</p>
      <p v-if="!available" role="status">当前 DSH 无法使用这种写法，请检查配置或试试另一种。</p>
      <button type="button" id="resume" class="button" :disabled="busy || !available" @click="emit('resume', archive.id, mode)">从这份存档开始</button>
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
.archives { padding: clamp(22px, 4vw, 42px); overflow-wrap: anywhere; }
h2 { margin: 0; font: normal 32px/1.4 var(--heading); }
h2:focus { outline: none; }
button + h2 { margin-top: 20px; }
h3, legend { margin: 0; padding: 0; font: normal 22px/1.55 var(--heading); color: var(--ink); }
p { font-size: 14px; line-height: 1.8; color: var(--muted); margin: 10px 0 18px; }
.intro { color: var(--ink); font: 19px/1.8 var(--heading); margin: 10px 0 25px; }
.items { margin: 0; padding: 0; list-style: none; border-bottom: 1px solid var(--line); }
.item { padding: 16px 0 12px; border-top: 1px solid var(--line); }
.item-heading, .item-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 20px; }
.item-heading { justify-content: space-between; font-size: 14px; color: var(--muted); }
.dates { margin: 4px 0 0; }
.item-actions .text-link { display: inline-flex; align-items: center; gap: 5px; padding: 6px 0; font-size: 14px; }
.text-link.minor { color: var(--muted); font-size: 13px; }
.text-link.minor:is(:hover, :focus-visible) { color: var(--accent); }
.text-link.remove:is(:hover, :focus-visible) { color: var(--danger); }
.item-actions svg { width: 16px; height: 16px; stroke: currentColor; fill: none; stroke-width: 1.5; stroke-linejoin: round; }
.modes { min-width: 0; margin: 0; padding: 0; border: 0; }
.choices { display: flex; flex-wrap: wrap; gap: 12px; margin: 12px 0 20px; }
.choices label {
  flex: 1 1 210px; display: flex; align-items: flex-start; gap: 10px;
  border: 1px solid var(--line); border-radius: 4px; padding: 14px; cursor: pointer;
}
.choices label:has(:checked) { background: var(--tint); border-color: var(--accent); }
.choices input { flex-shrink: 0; margin: 5px 0 0; accent-color: var(--accent); }
.choices small { display: block; margin-top: 5px; font-size: 13px; line-height: 1.75; color: var(--muted); }
.remove-dialog { margin: auto; width: min(460px, calc(100% - 36px)); color: var(--ink); padding: 26px; }
.remove-dialog::backdrop { background: #0b1521a8; }
.remove-dialog .item-actions { justify-content: flex-end; }
</style>

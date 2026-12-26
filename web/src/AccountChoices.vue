<script setup lang="ts">
import PostalStamp from './PostalStamp.vue'
import { letterDateRanges } from './format.js'
import { computed, reactive, ref } from 'vue'
import type { AccountSummary, LetterState } from '../../src/contracts.js'

const props = defineProps<{
  sources: AccountSummary[]
  status?: LetterState['accountStatus']
  disabled: boolean
  pending: boolean
  picking: boolean
  embedded: boolean
}>()
const emit = defineEmits<{ prepare: []; retry: []; directory: [path?: string] }>()
const selected = defineModel<string>({ required: true })
const failedAvatars = reactive(new Set<string>())
const year = letterDateRanges().annual.start.slice(0, 4)
const path = ref('')
const missing = computed(() => props.status === 'missing' || (!props.status && !props.sources.length))
const single = computed(() => props.sources.length === 1)
const displayName = (account: AccountSummary) => account.label && account.label !== account.account
</script>

<template>
  <div class="welcome">
    <PostalStamp :year="year" />
    <template v-if="sources.length">
      <h2>{{ single ? '见到你，真好。' : '这封信，写给谁？' }}</h2>
      <p>{{ single ? '从这一年的聊天里，拾起一些值得记住的瞬间。' : '请选择这次想回顾的微信账号。' }}</p>
      <form id="verify-form" @submit.prevent="emit('prepare')">
        <fieldset id="account" class="account-choices" :disabled="disabled">
          <legend>当前微信账号</legend>
          <label v-for="source in sources" :key="source.id" class="account-choice" :class="{ single }">
            <input v-if="!single" v-model="selected" type="radio" name="account" :value="source.id" required>
            <span class="account-avatar" aria-hidden="true">
              <img v-if="source.avatarUrl && !failedAvatars.has(source.avatarUrl)" :src="source.avatarUrl" alt=""
                width="80" height="80" referrerpolicy="no-referrer" @error="failedAvatars.add(source.avatarUrl)">
              <span v-else-if="displayName(source)">{{ source.label.slice(0, 1) }}</span>
              <svg v-else viewBox="0 0 48 48"><path d="M7 39c1-10 9-14 17-14s16 4 17 14"/><circle cx="24" cy="15" r="8"/></svg>
            </span>
            <strong>{{ source.label || source.account }}</strong>
            <small v-if="!single && displayName(source)">{{ source.account }}</small>
          </label>
        </fieldset>
        <button id="verify" class="button" type="submit" :disabled="disabled || !selected">
          {{ pending ? '正在确认…' : '用这个账号继续' }}
        </button>
      </form>
    </template>
    <div v-else class="guide">
      <template v-if="missing">
        <h2>微信的记录放在哪儿？</h2>
        <p>抱歉，我没能找到微信存放聊天记录的地方。请点开电脑微信左下角的「☰」，沿着这条路径找一找。</p>
        <div class="path">设置 <span>›</span> 账号与存储 <span>›</span> 存储位置</div>
        <p>选择那里显示的文件夹就好，通常叫 <b>xwechat_files</b>。不用更改微信设置。</p>
        <button v-if="embedded" class="button" :disabled="disabled" @click="emit('directory')">
          {{ picking ? '正在选择…' : '选择微信存储位置' }}
        </button>
        <details :open="!embedded">
          <summary>粘贴文件夹路径</summary>
          <form class="inline-form" @submit.prevent="emit('directory', path.trim())">
            <label class="field"><input id="location" v-model="path" aria-label="微信存储位置" placeholder="粘贴存储位置" required></label>
            <button id="locate" class="button quiet" :disabled="disabled || !path.trim()">确认</button>
          </form>
        </details>
      </template>
      <template v-else>
        <h2>{{ status === 'inactive' ? '先去登录一下微信吧' : '还没认出你的账号' }}</h2>
        <p>{{ status === 'inactive' ? '请先在这台电脑上打开微信并登录。等你回来，我们就开始。'
          : '暂时没能确认你正在使用哪个微信账号。请确认电脑微信已经登录，再回来试一次。' }}</p>
      </template>
    </div>
    <button type="button" class="text-link retry" :disabled="disabled" @click="emit('retry')">
      {{ pending ? '正在检测…' : '重新检测' }}
    </button>
  </div>
</template>

<style scoped>
.welcome p { margin: 8px 0 0; color: var(--muted); }
.account-choices { border: 0; padding: 0; margin: 24px 0; display: grid; gap: 10px; min-width: 0; }
legend { position: absolute; clip-path: inset(50%); width: 1px; height: 1px; }
.account-choice {
  display: flex;
  gap: 14px;
  padding: 12px 17px;
  border: 1px solid var(--line);
  align-items: center;
  overflow-wrap: anywhere;
  border-radius: 4px;
}
.account-choice:not(.single) { cursor: pointer; }
.account-choice:has(:checked), .account-choice.single, .account-choice:hover { background: #eaddc378; }
.account-choice:has(:checked) { border-color: var(--accent); }
.account-choice.single { border: none; padding: 16px 18px; }
.account-choice small { margin-left: auto; color: var(--muted); }
.account-avatar {
  display: grid;
  place-items: center;
  width: 54px;
  height: 54px;
  flex-shrink: 0;
  border-radius: 50%;
  background: #fff9ed;
  color: var(--accent);
  font: 28px var(--heading);
  overflow: hidden;
}
.account-avatar img { width: 100%; height: 100%; object-fit: cover; }
.account-avatar svg { width: 57%; stroke: currentColor; stroke-width: 2; fill: none; }
form#verify-form { display: inline; }
.retry { margin-left: 20px; }
.guide + .retry { margin: 16px 0 0; }
.guide h2 { font-size: 28px; }
.guide p + button { margin-top: 20px; }
.path { padding: 12px 0; border-block: 1px solid var(--line); margin: 16px 0; font-size: 15px; }
.path span { color: #a27449; margin-inline: 7px; }
details { margin-top: 14px; }
summary { color: var(--accent); font-size: 14px; margin-bottom: 8px; }
</style>

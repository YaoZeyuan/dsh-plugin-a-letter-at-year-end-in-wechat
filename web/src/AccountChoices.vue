<script setup lang="ts">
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
const path = ref('')
const missing = computed(() => props.status === 'missing' || (!props.status && !props.sources.length))
const single = computed(() => props.sources.length === 1)
const displayName = (account: AccountSummary) => account.label && account.label !== account.account
</script>

<template>
  <div class="welcome">
    <template v-if="sources.length">
      <h1>{{ single ? '见到你，真好。' : '这封信，写给谁？' }}</h1>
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
        <button id="verify" class="continue" type="submit" :disabled="disabled || !selected">
          {{ pending ? '正在确认…' : '用这个账号继续' }} <span aria-hidden="true">→</span>
        </button>
      </form>
    </template>
    <div v-else class="panel guide">
      <span class="flourish" aria-hidden="true">— ✧ —</span>
      <template v-if="missing">
        <h1>可以帮我指一下路吗？</h1>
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
        <h1>{{ status === 'inactive' ? '先去登录一下微信吧' : '还没认出你的账号' }}</h1>
        <p>{{ status === 'inactive' ? '请先在这台电脑上打开微信并登录。等你回来，我们就开始。'
          : '暂时没能确认你正在使用哪个微信账号。请确认电脑微信已经登录，再回来试一次。' }}</p>
      </template>
    </div>
    <button type="button" class="retry" :disabled="disabled" @click="emit('retry')">
      {{ pending ? '正在检测…' : '重新检测' }}
    </button>
  </div>
</template>

<style scoped>
.welcome { text-align: center; color: #fff9ef; width: min(100%, 620px); }
h1 { margin: 0 0 12px; font: 500 clamp(32px, 5vh, 46px)/1.35 var(--heading); letter-spacing: .055em; }
p { margin: 0; line-height: 1.8; font-size: 15px; }
.account-choices { border: 0; padding: 0; margin: 32px 0; display: flex; flex-wrap: wrap; justify-content: center; gap: 12px; min-width: 0; }
legend, input[type=radio] { position: absolute; clip-path: inset(50%); width: 1px; height: 1px; }
.account-choice { padding: 18px 12px; display: grid; align-content: start; justify-items: center; max-width: 180px; gap: 6px; border-radius: 16px; overflow-wrap: anywhere; }
.account-choice:not(.single) { cursor: pointer; width: min(45%, 170px); border: 1px solid #ffebcf44; background: #29140585; backdrop-filter: blur(18px); }
.account-choice:has(:checked), .account-choice:not(.single):hover { background: #fff1d427; border-color: #ffe0ac; }
.account-choice:focus-within { outline: 2px solid wheat; }
.account-choice.single { padding: 0; max-width: 310px; font-size: 20px; }
.account-choice small { color: #eedcc4; }
.account-avatar { text-shadow: none; display: grid; place-items: center; width: 76px; height: 76px; margin-bottom: 8px; border-radius: 50%; box-shadow: 0 3px 16px #1c100c50; border: 2px solid #fff0cfdf; background: #f8e9d0; color: #84583d; font: 36px var(--heading); overflow: hidden; }
.single .account-avatar { width: 92px; height: 92px; }
.account-avatar img { width: 100%; height: 100%; object-fit: cover; }
.account-avatar svg { width: 57%; stroke: currentColor; stroke-width: 2; fill: none; }
.continue { padding: 12px 25px; background: #fff1d9; border: 1px solid #fff5de; color: #65311f; border-radius: 99px; box-shadow: 0 3px 16px #1c0d0440; font-size: 15px; font-weight: 600; }
.continue:hover { background: white; }
.continue span { margin-left: 12px; }
.retry { margin-top: 16px; padding: 7px; background: transparent; color: #f4e8dc; border: none; font-size: 14px; text-shadow: 0 1px 6px #160e08; }
.retry:hover { text-decoration: underline; }
.guide { max-width: 450px; margin-inline: auto; padding: 28px 34px; color: var(--ink); text-shadow: none; }
.guide h1 { font-size: 27px; }
.guide p { color: var(--muted); font-size: 14px; }
.guide p + button { margin-top: 20px; }
.path { padding: 12px; border-block: 1px solid var(--line); margin: 16px 0; font-size: 15px; font-weight: 600; }
.path span, .flourish { color: #a27449; margin-inline: 7px; }
.flourish { display: block; margin-bottom: 12px; }
details { margin-top: 14px; }
summary { cursor: pointer; color: var(--accent); font-size: 13px; margin-bottom: 8px; }
</style>

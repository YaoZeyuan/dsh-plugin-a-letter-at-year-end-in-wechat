<script setup lang="ts">
import { ref } from 'vue'
import { letterDateRanges } from './format.js'
import PostalStamp from './PostalStamp.vue'

defineProps<{
  status: string
  disabled: boolean
  canRetry: boolean
  construction: boolean
  hasHistory: boolean
  error: string
}>()
const emit = defineEmits<{ start: []; retry: []; history: []; latest: []; archives: [] }>()
const sample = ref<HTMLDialogElement>()
const year = letterDateRanges().annual.start.slice(0, 4)
const winter = [...year].map(digit => '〇一二三四五六七八九'[Number(digit)]).join('')
</script>

<template>
  <section id="boot" class="boot" aria-labelledby="boot-heading">
    <div class="invite">
      <div class="eyebrow">{{ winter }} · 冬</div>
      <h1 id="boot-heading">岁末来信<span class="chop" aria-hidden="true">亲启</span></h1>
      <p id="boot-status" role="status">
        <template v-if="construction">目前仅支持 Windows x64</template>
        <template v-else-if="status">{{ status }}</template>
        <template v-else><span>把这一年说过的话，</span><wbr><span>写成一封给自己的信。</span></template>
      </p>

      <div v-if="construction" class="cream construction">
        <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="2" y="6" width="20" height="8" rx="1.5"/>
          <path d="M5 14v6m14-6v6M4 6l5 8m2-8 5 8m2-8 4 6"/></svg>施工中
      </div>
      <button v-else-if="canRetry" class="cream" type="button" @click="emit('retry')">重试检查状态</button>
      <button v-else id="start" class="cream" type="button" aria-describedby="boot-status" :disabled="disabled" @click="emit('start')">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m3 21 4-12 8-4 4 4-4 8-12 4zm0 0 7-7M14 6l4-4 4 4-4 4"/>
          <circle cx="11.3" cy="12.7" r="1.8"/></svg>
        开始写信
      </button>
      <nav class="boot-links" aria-label="书桌">
        <button v-if="!construction" type="button" :disabled="disabled" @click="emit('archives')">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 4h18v4H3zM5 8v12h14V8m-9 4h4"/></svg>
          材料存档
        </button>
        <button v-if="!construction || hasHistory" type="button" @click="emit('history')">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m2 9 10-7 10 7v11H2zm0 0 10 6 10-6M3 19l6-6m6 0 6 6"/></svg>
          历史来信
        </button>
      </nav>
      <p v-if="error" id="page-error" role="alert">{{ error }}</p>
    </div>
    <button class="desk-letter" type="button" @click="hasHistory ? emit('latest') : sample?.showModal()">
      <span>{{ hasHistory ? '拆开最近的来信' : '拆一封示例信' }}</span>
    </button>

    <dialog ref="sample" class="paper sample" aria-labelledby="sample-heading">
      <PostalStamp :year="year" />
      <button class="text-link" type="button" autofocus @click="sample?.close()">← 回到书桌</button>
      <h2 id="sample-heading">南枝，见字如面。</h2>
      <p>我想从一碗面说起。</p>
      <p>二月，你在家里的群里问，面条要等水开了再下吗？妈妈回了一条很长的语音。你听了两遍，最后还是拍了一张锅底的照片发过去，说，糟了，成面饼了。</p>
      <p>到了十一月，有天晚上，小满说末班车刚开出站。你回了她一句，“到哪儿了？我好下面。”</p>
      <p>我在这两句话之间来回翻了好几次。九个月过去，你已经能掐着一个人从车站走到家门口的时间，把一碗面煮到刚好。</p>
      <p>你说今年没学会什么新东西。关于这一点，我有个小小的异议。</p>
      <p>还有件事想问问你。那些一个人回家的晚上，你也给自己卧了个蛋吗？</p>
      <footer>示例来信 · 故事为虚构 <span class="chop">冬安</span></footer>
    </dialog>
  </section>
</template>

<style scoped>
.boot {
  position: relative;
  min-height: max(460px, 100dvh);
  color: #fff3d7;
  text-shadow: 0 2px 16px #091723a6;
  text-align: center;
}
.invite {
  position: absolute;
  top: 44%;
  left: 30.4%;
  transform: translate(-50%, -50%);
  display: flex;
  align-items: center;
  flex-direction: column;
  width: max-content;
  max-width: 58vw;
}
.eyebrow {
  font: clamp(15px, 1.25vw, 22px)/1.6 var(--heading);
  letter-spacing: .32em;
  color: #e6c693;
  display: flex;
  align-items: center;
  gap: 1em;
}
.eyebrow::before, .eyebrow::after {
  content: "";
  width: 3.2em;
  height: 1px;
  background: linear-gradient(90deg, transparent, #e3c68bba);
}
.eyebrow::after { transform: rotate(180deg); }
h1 {
  position: relative;
  margin: .15em 0 .13em;
  white-space: nowrap;
  font: normal clamp(76px, min(7.8vw, 13.6vh), 165px)/1.23 var(--brush);
  letter-spacing: .03em;
  transform: rotate(-3deg);
  text-shadow: 2px 3px 8px #07192a70;
}
.chop {
  display: inline-block;
  vertical-align: middle;
  writing-mode: vertical-rl;
  background: #a5402e var(--grain);
  box-shadow: inset 0 0 0 1.4px #a5402e, inset 0 0 0 2px #ffddac;
  border-radius: 4px;
  color: #ffe2b2;
  font: normal 15px/1 var(--heading);
  letter-spacing: 2px;
  padding: 6px 5px 4px;
  transform: rotate(-5deg);
  text-shadow: none;
}
h1 .chop { position: absolute; top: 42%; left: 100%; font-size: .16em; transform: rotate(6deg); }
#boot-status {
  margin: .25em 0 0;
  font: clamp(17px, 1.43vw, 26px)/1.7 var(--heading);
  letter-spacing: .055em;
  color: #f9eace;
}
#boot-status span { display: inline-block; white-space: nowrap; }
.invite svg {
  width: 1.2em;
  height: 1.2em;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.45;
  stroke-linejoin: round;
  stroke-linecap: round;
}
.cream { margin-top: clamp(26px, 5.1vh, 66px); }
.boot-links {
  display: flex;
  align-items: center;
  margin-top: clamp(18px, 3.6vh, 46px);
  font-size: clamp(14px, 1.02vw, 18px);
  color: #f6e6c9;
}
.boot-links button {
  display: flex;
  align-items: center;
  gap: .55em;
  color: inherit;
  padding: 5px;
  text-shadow: 0 1px 5px #051626;
  letter-spacing: .08em;
}
.boot-links button + button::before { content: ""; height: 1em; width: 1px; background: #efd4a585; margin: 0 1em; }
.boot-links button:hover { color: white; }
#page-error { max-width: 32em; padding: 12px; background: #381b12e0; font-size: 14px; overflow-wrap: anywhere; }
.desk-letter {
  position: absolute;
  left: 50%;
  top: 50%;
  width: max(22vw, 39vh);
  height: max(7.4vw, 13.15vh);
  transform: translate(calc(max(19vw, 33.78vh) - 50%), calc(max(20vw, 35.55vh) - 50%));
  color: #ffedc8;
  border-radius: 50%;
}
.desk-letter span {
  display: inline-block;
  font: 17px var(--heading);
  background: #302011e8;
  padding: 9px 16px;
  opacity: 0;
  transform: translateY(8px);
  transition: .3s;
  border-radius: 3px;
}
.desk-letter:hover span, .desk-letter:focus-visible span { opacity: 1; transform: none; }
.sample { text-align: left; text-shadow: none; font: 20px/1.95 var(--heading); width: min(760px, 94vw); }
.sample h2 { font-size: 26px; margin-top: 36px; }
.sample .text-link, .sample footer { font: 14px var(--ui); }
.sample footer { color: var(--muted); text-align: right; }
.sample footer .chop { margin-left: 16px; }
@media (min-aspect-ratio: 19/10) {
  .desk-letter { top: calc(83% + 1.65vw); left: 69%; transform: translate(-50%, -50%); height: 14%; }
  .invite { top: 42%; }
  .boot-links { margin-top: 14px; }
  .cream { margin-top: 24px; }
}
@media (max-width: 1100px) {
  .invite { left: 29%; }
  #boot-status { letter-spacing: 0; }
}
@media (max-aspect-ratio: 5/4) {
  .invite { left: 27%; top: 39%; max-width: 51vw; }
  #boot-status { max-width: 12em; }
  .desk-letter { left: calc(63% - 23.1vh); }
}
@media (max-aspect-ratio: 1/1) {
  .invite { left: 50%; top: clamp(175px, calc(54% - 29vw), 42%); max-width: 92vw; }
  .desk-letter { left: calc(82% - 49.42vw); top: calc(100% - 11vw); transform: translate(-50%, -50%); width: 30vw; height: 11vw; }
  h1 { font-size: clamp(54px, min(9vh,17vw), 94px); }
  #boot-status { max-width: none; }
  .cream, .boot-links { margin-top: 19px; }
}
@media (max-height: 630px), (max-width: 780px) and (max-aspect-ratio: 1/1) and (max-height: 740px) {
  .invite h1 { font-size: min(63px, 14vw); }
  .cream, .boot-links { margin-top: 12px; }
}
@media (max-height: 740px) and (max-aspect-ratio: 1/1) { .invite { top: 28%; } }
</style>

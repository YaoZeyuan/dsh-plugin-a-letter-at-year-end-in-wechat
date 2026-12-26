<script setup lang="ts">
import { nextTick, ref } from 'vue'

const seal = ref<HTMLButtonElement>()
const opening = ref(false)

async function unseal() {
  opening.value = true
  await nextTick()
  // With reduced motion there are no animations, so the reader opens immediately.
  const animations = seal.value?.getAnimations({ subtree: true }) ?? []
  await Promise.allSettled(animations.map(animation => animation.finished))
  opening.value = false
}

defineExpose({ unseal })
</script>

<template>
  <button ref="seal" type="button" class="seal" :class="{ opening }" aria-label="揭开火漆">
    <span class="flap"></span>
    <span class="wax" aria-hidden="true">信</span>
  </button>
</template>

<style scoped>
.seal {
  display: block;
  position: relative;
  width: min(480px, 75vw, 59vh);
  aspect-ratio: 1.73;
  margin: clamp(26px, 5vh, 48px) auto;
  padding: 0;
  border: 0;
  border-radius: 3px;
  background: #f1dcb4 var(--grain);
  box-shadow: 0 15px 72px #0e0706a3;
  transform: rotate(-3deg);
  cursor: pointer;
}
.seal::before, .seal::after, .flap {
  content: '';
  position: absolute;
  inset: 0;
  clip-path: polygon(0 0, 0 100%, 58% 59%, 100% 100%, 100% 0, 50% 63%);
  background: #ecd4aa var(--grain);
}
.seal::after { clip-path: polygon(0 100%, 50% 39%, 100% 100%); background-color: #f6e4c6; }
.flap {
  z-index: 1;
  background-color: #f9eacb;
  clip-path: polygon(0 0, 100% 0, 100% 4%, 52% 61%, 49% 61%, 0 4%);
  transform-origin: center top;
}
.wax {
  display: grid;
  place-items: center;
  position: absolute;
  left: 50%;
  top: 55%;
  z-index: 2;
  transform: translate(-50%, -50%);
  width: 16%;
  aspect-ratio: 1;
  border-radius: 49% 54% 48% 42%;
  background: #923a25 var(--grain);
  color: #ffd094;
  font: 400 clamp(20px, 4vh, 32px)/1 var(--brush);
  box-shadow: 0 3px 8px #4b170c6b, inset 0 0 0 4px #a5472d, inset 0 0 0 6px #682719, inset 2px 1px 10px 6px #c26643;
}
@media (prefers-reduced-motion: no-preference) {
  .seal { transition: transform .36s; }
  .seal:hover { transform: rotate(0deg) translateY(-8px); }
  .opening { animation: slide .68s both; }
  .opening .wax { animation: lift .25s forwards; }
  .opening .flap { animation: unseal .45s .12s forwards; }
}
@keyframes lift {
  to { opacity: 0; transform: translate(-50%, -75%) scale(1.1); }
}
@keyframes unseal {
  to { transform: perspective(1000px) rotateX(174deg); }
}
@keyframes slide {
  55% { transform: translateY(4vh); opacity: 1; }
  100% { opacity: 0; transform: translateY(8vh); }
}
</style>

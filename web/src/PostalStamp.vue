<script setup lang="ts">
defineProps<{ year: string }>()
</script>

<template>
  <div class="postmark" aria-hidden="true">
    <span class="stamp">{{ year }}</span>
    <svg viewBox="0 0 112 72">
      <path d="M1 29Q9 24 20 29T40 29M1 35Q9 30 20 35T41 35M1 41Q9 36 20 41T41 41"/>
      <circle cx="74" cy="35" r="32"/>
      <circle cx="74" cy="35" r="29" stroke-dasharray="1 2"/>
      <path d="M47 26h54M47 44h54M66 21l8-6 8 6M62 52q12 7 24 0"/>
      <text x="74" y="40" font-size="14" text-anchor="middle" stroke="none" fill="currentColor" font-family="Georgia">{{ year }}</text>
    </svg>
  </div>
</template>

<style scoped>
.postmark { position: absolute; top: 32px; right: clamp(32px, 4vw, 75px); pointer-events: none; }
.stamp {
  position: relative;
  display: block;
  width: 76px;
  height: 89px;
  transform: rotate(6deg);
  border: 2px dashed #c1a27799;
  padding: 6px 8px;
  box-shadow: 0 0 0 1px #c2a68088, 0 1px 2px #73563744;
  background: #fdf6dd;
  font: italic 12px Georgia, serif;
  color: #f9e4bd;
}
.stamp::before { content: ""; position: absolute; inset: 5px; z-index: -1; background: var(--scene) 98% 55% / 276% no-repeat; }
.postmark svg {
  width: 112px;
  height: 72px;
  position: absolute;
  left: -88px;
  top: 25px;
  color: #865039;
  opacity: .76;
  transform: rotate(-10deg);
  stroke: currentColor;
  fill: none;
}
@media (max-height: 875px), (max-width: 1100px) {
  .postmark { top: 22px; transform: scale(.8); transform-origin: top right; }
}
@media (max-height: 735px), (max-width: 780px) { .postmark { transform: scale(.66); } }
@media (max-width: 610px) { .postmark { display: none; } }
</style>

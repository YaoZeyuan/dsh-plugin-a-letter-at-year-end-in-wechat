<template>
  <svg class="seal" viewBox="0 0 224 140" fill="none" aria-hidden="true" stroke-linecap="round" stroke-linejoin="round">
    <ellipse cx="112" cy="125" rx="87" ry="4.5" fill="#b7905b" opacity=".15" />
    <g stroke="#bb915b">
      <rect x="31" y="18" width="162" height="100" rx="4" fill="#f3e4c6" />
      <path d="M32 116 103 59Q112 52 121 59L192 116Q192 118 189 118H35Q32 118 32 116Z" fill="#fff4da" />
      <path d="M32 20Q32 18 35 18H189Q192 18 192 20L121 81Q112 89 103 81Z" fill="#fffaec" />
      <path d="M38 20 103 76Q112 84 121 76L186 20" opacity=".6" stroke-width=".8" />
      <path d="M21 43 12 39M22 32 19 24M202 95 213 98M201 103 206 110" />
    </g>
    <g class="wax">
      <path fill="#7a2c24" d="M107 54q8-3 13 1l6 4q5 3 4 9l1 6q-2 9-8 10l-5 4q-9 3-14-1l-5-2q-6-5-5-10l-1-8q1-7 7-9Z" />
      <circle cx="112" cy="70" r="16" fill="#933d2e" stroke="#c16f4f" />
      <circle cx="112" cy="70" r="12.5" stroke="#e5b97e" stroke-width=".7" />
      <path d="M107 77Q108 71 118 64M110 72Q106 68 108 64 112 66 110 72ZM112 70Q116 68 119 70 116 74 112 70Z"
        stroke="#f8dc9d" stroke-width="1.2" />
    </g>
  </svg>
</template>

<style scoped>
.seal { width: min(210px, 60%); display: block; margin: 16px auto; }
@media (prefers-reduced-motion: no-preference) {
  .seal { animation: arrive .5s ease-out both; }
  .wax { transform-origin: 112px 70px; animation: stamp .32s .22s ease-out both; }
}
@keyframes arrive {
  from { opacity: 0; transform: translateY(8px) rotate(-3deg); }
}
@keyframes stamp {
  from { opacity: 0; transform: scale(1.25); }
}
</style>

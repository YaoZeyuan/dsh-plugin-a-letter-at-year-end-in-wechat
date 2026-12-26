<script setup lang="ts">
defineProps<{
  status: string
  disabled: boolean
  canRetry: boolean
  construction: boolean
  hasHistory: boolean
  error: string
}>()
const emit = defineEmits<{ start: []; retry: []; history: [] }>()
</script>

<template>
  <section id="boot" class="boot" aria-labelledby="boot-heading">
    <div class="boot-title">
      <svg class="letter-mark" viewBox="0 0 136 42" fill="none" stroke="currentColor" stroke-linejoin="round"
        stroke-linecap="round" aria-hidden="true">
        <path d="M1 25h28m78 0h28" opacity=".55" />
        <path d="M49 13.5h38v24H49zm1 .5 18 13 18-13M49 37l13-12m25 12L74 25" stroke-width="1.5" />
        <path fill="currentColor" stroke="none" d="M38 21q0 4 4 4-4 0-4 4 0-4-4-4 4 0 4-4Zm60 0q0 4 4 4-4 0-4 4 0-4-4-4 4 0 4-4Z" />
        <path d="M68 7V2m-8 6-3-4m19 4 3-4" stroke-width="1.5" />
      </svg>
      <h1 id="boot-heading">岁末来信</h1>
      <p id="boot-status" role="status">{{ construction ? '目前仅支持 Windows x64' : status }}</p>
      <p v-if="error" id="page-error" role="alert">{{ error }}</p>
    </div>
    <div class="boot-actions">
      <div v-if="construction" class="boot-action construction">
        <span class="boot-icon">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <rect x="2" y="6" width="20" height="8" rx="1.5" />
            <path d="M5 14v6m14-6v6M4 6l5 8m2-8 5 8m2-8 4 6" />
          </svg>
        </span>
        施工中
      </div>
      <button v-else-if="canRetry" class="boot-action" type="button" @click="emit('retry')">
        <span class="boot-icon">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 9a8.5 8.5 0 1 0 0 6M20 4v5h-5" /></svg>
        </span>
        重试检查状态
      </button>
      <button v-else id="start" class="boot-action" type="button" aria-label="启动岁末来信" aria-describedby="boot-status"
        :title="disabled ? status : '本机服务未启动，点击启动'"
        :disabled="disabled" @click="emit('start')">
        <span class="boot-icon">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2v9M6.4 5.5a9 9 0 1 0 11.2 0" /></svg>
        </span>
        启动服务
      </button>
      <button v-if="hasHistory" class="boot-action" type="button" @click="emit('history')">
        <span class="boot-icon">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <rect x="2" y="5" width="20" height="14" rx="2" /><path d="m3 6 9 7 9-7" />
          </svg>
        </span>
        历史来信
      </button>
    </div>
  </section>
</template>

<script setup lang="ts">
defineProps<{ status: string; disabled: boolean }>()
const emit = defineEmits<{ start: [] }>()
</script>

<template>
  <section id="boot" class="boot" aria-labelledby="boot-heading">
    <div class="station">
      <h1 id="boot-heading">岁末来信</h1>
      <p id="boot-status" role="status">{{ status }}</p>
      <button id="start" class="power" type="button" aria-label="启动岁末来信" title="启动岁末来信"
        :disabled="disabled" @click="emit('start')">
        <span class="power-icon" aria-hidden="true"></span>
      </button>
      <p class="power-caption" aria-hidden="true">启动服务</p>
    </div>
  </section>
</template>

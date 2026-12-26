<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useRoute } from 'vue-router'
import { ROOT } from './api.js'

const route = useRoute()
const origin = ref('')
const request = new AbortController()
const src = computed(() => {
  const screen = route.name
  if (origin.value && (screen === 'boot' || screen === 'workspace' || screen === 'task')) {
    return origin.value + '/dsh/' + screen
  }
})

onMounted(async () => {
  try {
    const response = await fetch(ROOT + '/api/analytics', {
      signal: request.signal,
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
    })
    if (!response.ok) return
    const config: { origin?: string } = await response.json()
    if (request.signal.aborted || typeof config.origin !== 'string') return
    const target = new URL(config.origin)
    if (target.protocol === 'https:' && target.origin === config.origin && target.origin !== location.origin) {
      origin.value = target.origin
    }
  } catch {
    // Analytics may be unavailable while the local app is still useful.
  }
})

onBeforeUnmount(() => request.abort())
</script>

<template>
  <iframe v-if="src" :key="route.path" :src="src" title="DSH 页面统计" sandbox="allow-scripts allow-same-origin"
    referrerpolicy="no-referrer" aria-hidden="true" tabindex="-1" hidden />
</template>

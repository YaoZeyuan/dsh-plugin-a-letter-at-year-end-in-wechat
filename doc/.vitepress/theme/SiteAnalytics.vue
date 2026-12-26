<script setup lang="ts">
import { Analytics, type BeforeSendEvent } from '@vercel/analytics/vue'
import { useRoute } from 'vitepress'
import { provide, reactive } from 'vue'
import { START_LOCATION, routeLocationKey } from 'vue-router'

const route = useRoute()

// Adapt VitePress's route for the analytics component.
provide(routeLocationKey, reactive({
  ...START_LOCATION,
  get path() { return route.path },
}))

function beforeSend(event: BeforeSendEvent): BeforeSendEvent | null {
  try {
    const url = new URL(event.url)
    url.search = ''
    url.hash = ''
    return { ...event, url: url.href }
  } catch {
    return null
  }
}
</script>

<template>
  <Analytics :before-send="beforeSend" />
</template>

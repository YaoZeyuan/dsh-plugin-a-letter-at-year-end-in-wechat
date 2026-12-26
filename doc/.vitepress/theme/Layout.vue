<script setup lang="ts">
import { useData } from 'vitepress'
import DefaultTheme from 'vitepress/theme'
import SiteAnalytics from './SiteAnalytics.vue'

const { frontmatter } = useData()
const DefaultLayout = DefaultTheme.Layout
const analyticsEnabled = import.meta.env.VITE_VERCEL_WEB_ANALYTICS === true
</script>

<template>
  <DefaultLayout v-if="frontmatter.layout !== 'analytics'" />
  <SiteAnalytics v-if="analyticsEnabled" />
</template>

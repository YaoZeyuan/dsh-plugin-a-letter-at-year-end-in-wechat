import { defineConfig } from 'vitepress'

export default defineConfig({
  lang: 'zh-CN',
  title: '岁末来信',
  description: '从本机微信群聊中取材，用 DSH 写一封岁末来信。',
  cleanUrls: true,
  head: [['meta', { name: 'referrer', content: 'no-referrer' }]],
  vite: {
    define: {
      'import.meta.env.VITE_VERCEL_WEB_ANALYTICS': JSON.stringify(process.env.VERCEL === '1'),
    },
  },
})

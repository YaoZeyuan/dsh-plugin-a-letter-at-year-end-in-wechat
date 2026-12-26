import { fileURLToPath } from 'node:url'
import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'vite'

export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  base: '/dsh/wechat-year-end-letter/',
  plugins: [vue()],
  build: {
    outDir: fileURLToPath(new URL('../dist/web', import.meta.url)),
    emptyOutDir: true,
    // The DSH sidebar runs outside Vite and shares the boot screen's illustration.
    rolldownOptions: {
      output: {
        assetFileNames: asset => asset.names.includes('winter-letter.webp')
          ? 'assets/winter-letter.webp'
          : 'assets/[name]-[hash][extname]',
      },
    },
  },
})

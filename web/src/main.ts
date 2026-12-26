import { createApp } from 'vue'
import App from './App.vue'
import { router } from './router.js'
import './styles.css'

const app = createApp(App).use(router)
void router.isReady().then(() => app.mount('#app'))

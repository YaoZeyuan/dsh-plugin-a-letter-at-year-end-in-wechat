import { createApp, h } from 'vue'
import AnalyticsFrame from './AnalyticsFrame.vue'
import App from './App.vue'
import { router } from './router.js'
import './styles.css'

const app = createApp({ render: () => [h(App), h(AnalyticsFrame)] }).use(router)
void router.isReady().then(() => app.mount('#app'))

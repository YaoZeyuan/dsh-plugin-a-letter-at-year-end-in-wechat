import { createRouter, createWebHistory } from 'vue-router'
import BootPanel from './BootPanel.vue'
import TasksPanel from './TasksPanel.vue'

export const router = createRouter({
  history: createWebHistory(import.meta.env.BASE_URL),
  routes: [
    { path: '/', name: 'boot', component: BootPanel },
    { path: '/workspace', name: 'workspace', component: TasksPanel },
    { path: '/tasks/:taskId', name: 'task', component: TasksPanel, props: true },
    { path: '/:pathMatch(.*)*', redirect: { name: 'boot' } },
  ],
})

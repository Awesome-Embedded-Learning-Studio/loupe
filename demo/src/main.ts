import { createApp } from 'vue'
import App from './App.vue'
import './style.css'
import presetsUrl from './presets.json?url'

async function start() {
  const response = await fetch(presetsUrl)
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  const presets = await response.json()
  if (!Array.isArray(presets) || !presets.length) throw new Error('没有可用的预设')
  createApp(App, { presets }).mount('#app')
}

void start().catch((error) => {
  document.querySelector('#app')!.textContent = `加载预设失败：${error.message}`
})

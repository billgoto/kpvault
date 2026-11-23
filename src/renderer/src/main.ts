import { createApp } from 'vue'
import { createPinia } from 'pinia'
import App from './App.vue'
import { setLang } from './i18n'
import './style.css'
import './styles/app.css'

/**
 * 首屏语言由主进程决定（preload 里同步取好，见 `window.api.uiLang`）。
 * **必须在 mount 之前设**，否则会先按默认值渲染一屏再跳变。
 */
setLang(window.api.uiLang)

createApp(App).use(createPinia()).mount('#app')

import './custom.css'
import { defineAsyncComponent } from 'vue'
import type { Theme } from 'vitepress'
import DefaultTheme from 'vitepress/theme'

import SyncExample from './components/SyncExample.vue'

export default {
  extends: DefaultTheme,
  enhanceApp({ app }) {
    app.component('SyncExample', SyncExample)
    // Loaded on demand, so mermaid is only fetched by pages that render a diagram.
    app.component('Mermaid', defineAsyncComponent(() => import('vitepress-plugin-mermaid/Mermaid.vue')))
  },
} satisfies Theme

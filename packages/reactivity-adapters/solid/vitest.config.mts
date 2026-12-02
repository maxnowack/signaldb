import { defineConfig, mergeConfig } from 'vitest/config'
import viteConfig from './vite.config.mts'

export default mergeConfig(viteConfig, defineConfig({
  ssr: {
    // solid-js resolves to a non-reactive server build under node; test against the browser build
    resolve: { conditions: ['browser'] },
  },
  test: {
    server: { deps: { inline: ['solid-js', '@solidjs/signals'] } },
  },
}))

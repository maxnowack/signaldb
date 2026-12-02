/// <reference types="vitest" />
import path from 'path'
import { defineConfig } from 'vite'
import { typescriptPaths } from 'rollup-plugin-typescript-paths'
import tsconfigPaths from 'vite-tsconfig-paths'
import { createDtsPlugin } from '../../../vite.config.shared.mts'

export default defineConfig({
  plugins: [
    createDtsPlugin(__dirname),
    tsconfigPaths(),
  ],
  build: {
    manifest: true,
    minify: true,
    sourcemap: true,
    reportCompressedSize: true,
    lib: {
      name: 'SignalDB',
      entry: {
        index: path.resolve(__dirname, 'src/index.ts'),
        main: path.resolve(__dirname, 'src/main.ts'),
        preload: path.resolve(__dirname, 'src/preload.ts'),
        renderer: path.resolve(__dirname, 'src/renderer.ts'),
      },
      formats: ['es', 'cjs'],
      fileName: (format, entryName) => (format === 'es' ? `${entryName}.mjs` : `${entryName}.cjs`),
    },
    rolldownOptions: {
      external: [
        '@signaldb/core',
        'electron',
      ],
      plugins: [
        typescriptPaths({
          preserveExtensions: true,
        }),
      ],
    },
  },
})

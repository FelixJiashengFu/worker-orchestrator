import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'

export default defineConfig({
  define: { 'process.env.NODE_ENV': JSON.stringify('production') },
  build: {
    target: 'es2022',
    lib: {
      entry: fileURLToPath(new URL('./src/rich-text.ts', import.meta.url)),
      name: 'WorkerRichText',
      formats: ['iife'],
      fileName: () => 'rich-text.js',
    },
    outDir: fileURLToPath(new URL('../server/panel-assets', import.meta.url)),
    emptyOutDir: false,
    sourcemap: false,
  },
})

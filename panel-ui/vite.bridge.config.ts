import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'

// The MCP App bridge as one plain script. server/panel.ts inlines it into the embedded panel.
export default defineConfig({
  define: { 'process.env.NODE_ENV': JSON.stringify('production') },
  build: {
    target: 'es2022',
    lib: {
      entry: fileURLToPath(new URL('./src/mcp-app-bridge.ts', import.meta.url)),
      name: 'WorkerPanelBridge',
      formats: ['iife'],
      fileName: () => 'mcp-app-bridge.js',
    },
    outDir: fileURLToPath(new URL('../server/panel-assets', import.meta.url)),
    emptyOutDir: false,
    sourcemap: false,
  },
})

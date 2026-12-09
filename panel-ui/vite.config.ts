import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// Standalone browser IIFE: React 19 and the verbatim upstream Liquid Glass
// files are bundled in, so server/panel-assets/liquid-glass.js needs no CDN,
// no network and no other assets at runtime.
export default defineConfig({
  plugins: [react()],
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
  build: {
    target: 'es2022',
    lib: {
      entry: fileURLToPath(new URL('./src/main.tsx', import.meta.url)),
      name: 'LiquidGlassPanel',
      formats: ['iife'],
      fileName: () => 'liquid-glass.js',
    },
    outDir: fileURLToPath(new URL('../server/panel-assets', import.meta.url)),
    emptyOutDir: false,
    sourcemap: false,
    rollupOptions: {
      output: {
        banner:
          '/* Liquid Glass UI — GlassCard (bilalgursen/liquid-glass), MIT License, ' +
          'Copyright (c) 2026 Bilal Abdullah Gürşen. Full license text: ' +
          'panel-assets/liquid-glass-LICENSE.txt. Upstream files are copied verbatim; ' +
          'this island only mounts GlassCard and forwards panel summary counts. */',
      },
    },
  },
})

import react from '@vitejs/plugin-react'
import { defineConfig } from 'electron-vite'

export default defineConfig({
  main: { build: { rollupOptions: { input: { index: 'apps/desktop/src/index.ts' } } } },
  renderer: {
    root: 'apps/ui',
    build: { rollupOptions: { input: 'apps/ui/index.html' } },
    plugins: [react()],
  },
})

import react from '@vitejs/plugin-react'
import { readFileSync } from 'node:fs'
import { defineConfig } from 'vite'

// Версия лаунчера для окна «Что нового» (её меняет tools/release.ps1)
const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string }

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  define: { __APP_VERSION__: JSON.stringify(version) },
  clearScreen: false,
  build: {
    rollupOptions: {
      input: { index: 'launcher.html' },
    },
  },
  server: {
    port: 5173,
    strictPort: true,
    host: '127.0.0.1',
    // Не следим за Rust-частью: target/ огромный и занят компилятором
    watch: { ignored: ['**/src-tauri/**'] },
  },
})

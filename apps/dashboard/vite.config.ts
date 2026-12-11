import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// The control plane (FastAPI) runs on :8000. In production it serves dist/index.html
// for both `/` and `/bonk`; in dev/preview we proxy `/api` to it.
const api = { '/api': { target: 'http://localhost:8000', changeOrigin: true } }

export default defineConfig({
  plugins: [react()],
  base: '/',
  server: { host: true, port: 5173, proxy: api },
  preview: { host: true, port: 4173, proxy: api },
  build: { outDir: 'dist', emptyOutDir: true },
})

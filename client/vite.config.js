import path from 'node:path'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// Dev: Vite serves the React app on :5173 and proxies API/WS to the
// baileys server on :3001 (production `npm start` serves everything itself).
export default defineConfig({
  // Relative assets so the same build works at the custom-domain root
  // (https://waweb.alexa.dpdns.org/), at AlexaInc.github.io/whatsappweb/,
  // and served by the Express server in production.
  base: './',
  plugins: [react()],
  root: path.resolve(__dirname),
  build: {
    outDir: path.resolve(__dirname, 'dist'),
    emptyOutDir: true,
  },
  server: {
    host: '0.0.0.0',
    port: 5173,
    proxy: {
      '/api': { target: 'http://localhost:3001', changeOrigin: true },
      '/ws': { target: 'ws://localhost:3001', ws: true },
    },
  },
})

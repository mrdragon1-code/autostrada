// Il sito del cervello: si costruisce in mod/server/ui con nomi fissi (index.html, app.js, style.css),
// gli unici file che il server serve. Niente script o stili in linea: la CSP del server li rifiuta.
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  root: import.meta.dirname,
  base: './',
  plugins: [react()],
  build: {
    outDir: '../mod/server/ui',
    emptyOutDir: true,
    assetsDir: '',
    cssCodeSplit: false,
    modulePreload: { polyfill: false },
    assetsInlineLimit: 0,
    rolldownOptions: {
      output: {
        entryFileNames: 'app.js',
        chunkFileNames: 'app-[name].js',
        assetFileNames: info => (info.names.some(name => name.endsWith('.css')) ? 'style.css' : '[name][extname]'),
      },
    },
  },
})

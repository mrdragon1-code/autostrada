// Il punto d'ingresso del plugin OpenClaw. La logica sta in `src/registra.ts`, provata senza il gateway.
import { definePluginEntry } from 'openclaw/plugin-sdk/plugin-entry'

import { registra } from './src/registra.ts'

export default definePluginEntry({
  id: 'autostrada-eventi',
  name: 'Autostrada: eventi',
  description: "Mostra gli agenti di OpenClaw nell'ufficio di autostrada: solo etichette brevi e redatte, mai il testo delle conversazioni.",
  register(api) {
    registra(api)
  },
})

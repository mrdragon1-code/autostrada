/** @jsxImportSource @opentui/solid */
// La parte della TUI di opencode: all'avvio apre il sito nel browser (una volta per avvio della TUI), e lascia a portata
// un "Apri sito" nella schermata iniziale, nella barra laterale, nella palette dei comandi e come /sito.
import { Plugin } from '@opencode/plugin/tui'

import { apriNelBrowser, chiediLink, sessioneGrafica } from './sito.ts'

export default Plugin.define({
  id: 'autostrada.tui',
  setup(context) {
    const options = context.options as { apriAllAvvio?: boolean }

    const apri = async (): Promise<void> => {
      if (!sessioneGrafica(process.env)) {
        context.ui.toast.show({ variant: 'warning', message: 'Nessuno schermo locale: apri il sito da un terminale con autostrada-sito' })
        return
      }
      try {
        apriNelBrowser(await chiediLink())
        context.ui.toast.show({ variant: 'success', message: 'Sito aperto nel browser' })
      } catch (err) {
        context.ui.toast.show({ variant: 'error', message: (err as Error).message })
      }
    }

    context.keymap.layer(() => ({
      mode: 'global',
      commands: [{ id: 'autostrada.sito', title: 'Apri sito', description: 'Apre il sito di autostrada nel browser', palette: true, slash: { name: 'sito' }, run: () => void apri() }],
    }))

    const bottone = () => (
      <text fg={context.theme.text.muted} onMouseUp={() => void apri()}>
        Apri sito · /sito
      </text>
    )
    const stop = [context.ui.slot({ append: 'home.footer', render: bottone }), context.ui.slot({ append: 'sidebar.footer', render: bottone })]

    const [stato, imposta] = context.storage.memory('autostrada.tui', { initial: { avviato: false } })
    if (!stato.avviato) {
      imposta(s => {
        s.avviato = true
      })
      if (options.apriAllAvvio !== false && sessioneGrafica(process.env)) void apri()
    }

    return () => {
      for (const s of stop) s()
    }
  },
})

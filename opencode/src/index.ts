// Plugin server di opencode: porta in opencode il cervello di autostrada, gli agenti di Claude Code e gli eventi dell'ufficio.
import { existsSync, watch } from 'node:fs'
import { homedir } from 'node:os'
import { Plugin } from '@opencode/plugin'

import { join } from '../../mod/hooks/paths.ts'
import { leggiAgenti, leggiTabellaFile, LETTORE, MODELLO_PIZZA, modelloNativo, modelloPer, NATIVI_OPENCODE, PIZZA, PERMESSI_LETTORE, permessiPer, sceltaPer } from './agenti.ts'
import { apriCervello, cartellaCervello, type Cervello } from './cervello.ts'
import { creaTraduttore, prenotaScrittore, scriviEvento, type Evento } from './eventi.ts'

export default Plugin.define({
  id: 'autostrada',
  async setup(ctx: any) {
    const options = (ctx.options ?? {}) as { cervello?: string; agenti?: string }
    const brain = cartellaCervello(options.cervello)
    const tabellaPath = join(brain, 'sistema', 'agenti.json')
    const agentiDir = options.agenti ?? join(homedir(), '.claude', 'agents')
    const log = (message: string) => console.error(`[autostrada] ${message}`)
    const stop: Array<() => void> = []

    let cervello: Cervello | undefined
    try {
      cervello = await apriCervello(ctx.location.directory, options.cervello)
    } catch (err) {
      log(`cervello spento: ${String(err)}`)
    }

    let tabella = leggiTabellaFile(tabellaPath)
    let claude = leggiAgenti(agentiDir)

    await ctx.agent.transform((editor: any) => {
      editor.update(LETTORE, (info: any) => {
        info.description = 'Legge e cerca nei file e sul web, senza modificare né eseguire comandi.'
        info.mode = 'subagent'
        info.system = 'Rispondi al compito leggendo e cercando. Non puoi modificare file né eseguire comandi.'
        info.permissions = [...PERMESSI_LETTORE]
      })
      editor.update(PIZZA, (info: any) => {
        info.description = 'Lavora come build, ma solo con le chiavi di PizzaRouter (Claude Sonnet): mai con il piano Claude.'
        info.mode = 'primary'
        info.model = { ...MODELLO_PIZZA }
        info.color ??= 'orange'
      })
      for (const name of NATIVI_OPENCODE) {
        // Cambia modello solo se scelto dal sito; un file di Claude Code con lo stesso nome vince.
        const model = modelloNativo(tabella, name)
        if (model === undefined || claude.some(a => a.name === name)) continue
        editor.update(name, (info: any) => {
          info.model = model
        })
      }
      for (const agent of claude) {
        editor.update(agent.name, (info: any) => {
          const scelta = sceltaPer(tabella, agent.name)
          info.description = agent.description
          info.mode = 'subagent'
          info.system = agent.body
          info.model = modelloPer(scelta, agent.model, agent.effort)
          const permissions = permessiPer(agent.tools, agent.disallowedTools)
          if (permissions) info.permissions = permissions
          if (agent.maxTurns) info.steps = agent.maxTurns
          if (agent.color) info.color = agent.color
        })
      }
    })

    const ricarica = async () => {
      tabella = leggiTabellaFile(tabellaPath)
      claude = leggiAgenti(agentiDir)
      await ctx.agent.reload()
    }
    for (const target of [join(brain, 'sistema'), agentiDir]) {
      if (!existsSync(target)) continue
      let timer: ReturnType<typeof setTimeout> | undefined
      const watcher = watch(target, () => {
        clearTimeout(timer)
        timer = setTimeout(() => void ricarica().catch(err => log(`ricarica fallita: ${String(err)}`)), 300)
      })
      watcher.on('error', err => log(`osservazione di ${target} interrotta: ${String(err)}`))
      stop.push(() => {
        clearTimeout(timer)
        watcher.close()
      })
    }

    const notePerSessione = new Map<string, string>()
    if (cervello) {
      const c = cervello
      await ctx.session.hook('prompt', async (event: any) => {
        const text: string = event.prompt?.text ?? ''
        const block = text.trim() === '' ? undefined : await c.pertinenti(event.sessionID, text).catch(() => undefined)
        // Un secondo messaggio nello stesso turno aggiunge note, non sostituisce quelle già date.
        if (block) notePerSessione.set(event.sessionID, [notePerSessione.get(event.sessionID), block].filter(Boolean).join('\n\n'))
      })
      await ctx.session.hook('context', (event: any) => {
        event.system.push({ type: 'text', text: c.sezione })
        const block = notePerSessione.get(event.sessionID)
        if (block) event.system.push({ type: 'text', text: block })
      })
    }

    const scrittore = prenotaScrittore(brain)
    stop.push(scrittore.rilascia)
    const emit = (event: Evento) => {
      if (!scrittore.tocca()) return
      try {
        scriviEvento(brain, event)
      } catch {
        /* l'ufficio è solo uno specchio: un errore qui non deve fermare l'agente */
      }
    }
    const traduci = creaTraduttore()
    const abort = new AbortController()
    void (async () => {
      for await (const ev of ctx.event.subscribe({ signal: abort.signal })) {
        // Un evento che non si capisce non deve fermare per sempre il flusso: l'ufficio perderebbe tutti quelli dopo.
        try {
          for (const event of traduci(ev)) emit(event)
          if (ev.type.startsWith('session.execution.') && ev.type !== 'session.execution.started') {
            cervello?.dimentica(ev.data?.sessionID)
            notePerSessione.delete(ev.data?.sessionID)
          }
        } catch (err) {
          log(`evento ignorato: ${String(err)}`)
        }
      }
    })()
      .catch(err => log(`eventi interrotti: ${String(err)}`))
      // Con il flusso chiuso questa istanza non vede più nulla: non deve tenere il posto a chi invece vede.
      .finally(scrittore.rilascia)
    stop.push(() => abort.abort())

    return () => stop.forEach(fn => fn())
  },
})

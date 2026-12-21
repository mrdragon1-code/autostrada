// Le corse di Claude Code lanciate dal sito. Ogni corsa è un processo `claude -p` con le sue credenziali e il suo sandbox
// (li costruisce `lancio.ts`). Qui lo si avvia, se ne legge il flusso, si controlla che usi quello che deve usare, si girano
// le sue richieste di permesso all'utente (hook → socket → approvazioni) e lo si ferma. Le corse vivono solo in memoria.
import { spawn, type ChildProcess } from 'node:child_process'
import crypto from 'node:crypto'
import fss from 'node:fs'
import fs from 'node:fs/promises'
import net from 'node:net'
import path from 'node:path'

import { NOME, leggiAgenti, type AgenteClaude } from '../hooks/agenti.ts'
import { parseFrontmatter } from '../hooks/notes.ts'
import { redact } from '../hooks/redact.ts'
import { sceltaAgente } from './agenti.ts'
import type { CopiaMeta, Copie } from './copie.ts'
import type { Approvals, Decision } from './approvazioni.ts'
import { HttpError, readRegular, resolveInBrain } from './brain-files.ts'
import {
  ABBONAMENTO,
  LIMITI,
  cartellaDiLavoro,
  controllaAccesso,
  costruisciLancio,
  dentroA,
  entro,
  isProfilo,
  modelloPerProfilo,
  profiliNoti,
  risolviProfilo,
  statoProfilo,
  type Accesso,
  type Dove,
  type Esegui,
  type ProfiloVisto,
} from './lancio.ts'
import type { OfficeEvent } from './office.ts'
import type { Consumi, Storico, VoceStorico } from './storico.ts'

const MAX_CORSE = 3
const MAX_STORIA = 30
/** Quanto si aspetta che una copia si liberi dalla corsa di prima, a passi, prima di rifiutare. */
const ATTESA_COPIA_MS = 200
const ATTESA_COPIA_MAX_MS = 10_000
const MAX_PROMPT = 20_000
const MAX_RISULTATO = 8000
/** Una riga del flusso più lunga di così si salta (di solito è il contenuto di un file letto). */
const MAX_RIGA = 4 * 1024 * 1024
/** La richiesta dell'hook è una riga: oltre questo la connessione si chiude e l'hook nega. */
const MAX_RICHIESTA = 16 * 1024
const MAX_RICHIESTE_APERTE = 8
const LETTURA_MS = 5000
const TEMPO_MAX_MS = 15 * 60_000
const DOPO_RISULTATO_MS = 10_000
const PROFILI_MS = 3000
const NOME_PROGETTO = /^[^\u0000-\u001f\u007f/\\]{1,100}$/

export type StatoCorsa = 'in-corso' | 'finita' | 'fallita' | 'fermata'

/** Quello che il sito mostra di una corsa. */
export interface Corsa {
  id: string
  /** L'agente di Claude Code; vuoto: Claude senza agente. */
  agente: string
  profilo: string
  /** Il modello vero: su PizzaRouter il nome che usa il servizio. */
  modello: string
  effort: string
  progetto: string
  prompt: string
  stato: StatoCorsa
  inizio: number
  fine: number | null
  turni: number | null
  costo: number | null
  /** Cosa sta facendo adesso. */
  attivita: string
  risultato: string
  errore: string
  /** La copia isolata su cui lavora (vedi `copie.ts`); vuoto: lavora nella cartella del progetto. */
  copia: string | null
}

interface Interna {
  vista: Corsa
  accesso: Accesso
  figlio: ChildProcess
  conns: Set<net.Socket>
  chiavi: Set<string>
  timers: Set<NodeJS.Timeout>
  /** Perché la si ferma: l'utente, un controllo non passato, il tempo. Senza, l'esito è quello che dice `claude`. */
  chiusura: { stato: 'fermata' | 'fallita'; errore: string } | undefined
  esito: { riuscita: boolean; errore: string } | undefined
  limite: string
  stderr: string
  scalata: boolean
  finita: boolean
  /** Il gruppo di processi della corsa non ha più membri: si fissa alla prima volta che lo si vede, prima che il suo numero possa essere riusato. */
  gruppoMorto: boolean
  /** La copia era già di qualcuno (il ciclo di correzione): se la corsa non parte non va scartata. */
  copiaRiusata: boolean
  /** Claude Code ha dichiarato in `system/init` di usare quello che si è chiesto. Prima, niente lavoro: se manca, la corsa si ferma. */
  iniziata: boolean
  /** Quello che dice l'evento `result`, per il registro delle corse. */
  consuntivo: { sessione: string; modelloUsato: string; consumi: Consumi | null; motivoFine: string; tipoErrore: string } | undefined
}

export interface Opzioni {
  /** Il percorso del binario `claude`. */
  claude: string
  dove: Dove
  base: NodeJS.ProcessEnv
  /** Il socket su cui l'hook delle approvazioni chiede il permesso. */
  socket: string
  approvals: Approvals
  brain: string
  claudeDir: string
  onEvent: (event: OfficeEvent) => void
  onChange: () => void
  /** Una corsa è finita (con il risultato, l'esito e l'errore): chi ne aspettava la fine, come le verifiche, la legge qui. */
  alTermine?: (corsa: Corsa) => void
  /** Quanto aspettare, al massimo, che una copia riaperta si liberi dalla corsa di prima (per le prove). */
  attesaCopiaMs?: number
  /** Le copie isolate. Senza, una corsa che le chiede viene rifiutata. */
  copie?: Copie
  /** Il registro delle corse finite. Senza, le corse non lasciano traccia dopo che il sito si spegne. */
  storico?: Storico
  node?: string
  script?: string
  esegui?: Esegui
  tempoMaxMs?: number
  /** Dopo quanto un hook che non manda la richiesta viene scollegato (per le prove). */
  letturaMs?: number
  /** Dopo quanto, da uno stop, si passa a SIGTERM e a SIGKILL (per le prove). */
  scalaMs?: readonly [number, number]
}

const oggetto = (valore: unknown): Record<string, unknown> | undefined => (typeof valore === 'object' && valore !== null && !Array.isArray(valore) ? (valore as Record<string, unknown>) : undefined)
const testo = (valore: unknown, max: number) => (typeof valore === 'string' ? valore.slice(0, max) : '')
/** Una sigla corta (`end_turn`, `error_max_turns`): quello che Claude scrive qui in forma di frase non entra nel registro. */
const sigla = (valore: unknown) => (typeof valore === 'string' && /^[A-Za-z0-9_.-]{1,40}$/.test(valore) ? valore : '')
const numero = (valore: unknown) => (typeof valore === 'number' && Number.isFinite(valore) ? valore : null)

/** Quanto ha consumato una corsa e con quale modello (quello che è costato di più): da `modelUsage`, o da `usage` se manca. */
function consumiDi(e: Record<string, unknown>): { modello: string; consumi: Consumi } | undefined {
  const conta = (valore: unknown) => {
    const n = numero(valore)
    return n !== null && n >= 0 ? Math.round(n) : 0
  }
  let modello = ''
  let massimo = -1
  let input = 0
  let output = 0
  let cacheLetti = 0
  let cacheScritti = 0
  for (const [nome, valore] of Object.entries(oggetto(e.modelUsage) ?? {})) {
    const m = oggetto(valore)
    if (m === undefined) continue
    input += conta(m.inputTokens)
    output += conta(m.outputTokens)
    cacheLetti += conta(m.cacheReadInputTokens)
    cacheScritti += conta(m.cacheCreationInputTokens)
    const costo = numero(m.costUSD) ?? 0
    if (costo > massimo) {
      massimo = costo
      modello = nome.slice(0, 100)
    }
  }
  const totale = oggetto(e.usage)
  if (input + output + cacheLetti + cacheScritti === 0 && totale !== undefined) {
    input = conta(totale.input_tokens)
    output = conta(totale.output_tokens)
    cacheLetti = conta(totale.cache_read_input_tokens)
    cacheScritti = conta(totale.cache_creation_input_tokens)
  }
  if (input + output + cacheLetti + cacheScritti === 0) return undefined
  return { modello, consumi: { input: input + cacheLetti + cacheScritti, output, cacheLetti, cacheScritti } }
}

const contenuto = (evento: Record<string, unknown>): Record<string, unknown>[] => {
  const lista: unknown = oggetto(evento.message)?.content
  const blocchi: Record<string, unknown>[] = []
  if (Array.isArray(lista)) {
    for (const blocco of lista as unknown[]) {
      const valido = oggetto(blocco)
      if (valido !== undefined) blocchi.push(valido)
    }
  }
  return blocchi
}
const stringa = (body: Record<string, unknown>, campo: string): string | undefined => {
  const valore = body[campo]
  if (valore === undefined || valore === null || valore === '') return undefined
  if (typeof valore !== 'string') throw new HttpError(400, `${campo}: serve un testo`)
  return valore
}

const CAMPO_STRUMENTO: Record<string, string> = {
  Bash: 'command',
  Read: 'file_path',
  Edit: 'file_path',
  Write: 'file_path',
  MultiEdit: 'file_path',
  NotebookEdit: 'notebook_path',
  WebFetch: 'url',
  WebSearch: 'query',
  Grep: 'pattern',
  Glob: 'pattern',
}

/** Una riga per l'ufficio: lo strumento e, se serve, su cosa. Mai segreti. */
function etichettaStrumento(nome: string, input: unknown): string {
  const campo = CAMPO_STRUMENTO[nome]
  const dettaglio = campo === undefined ? '' : testo(oggetto(input)?.[campo], 200).replace(/\s+/g, ' ').trim()
  return redact(dettaglio === '' ? nome : `${nome} · ${dettaglio}`).slice(0, 120)
}

const MOTIVI: Record<string, string> = {
  error_max_turns: 'raggiunto il numero massimo di turni',
  error_max_budget_usd: 'raggiunta la spesa massima',
  error_during_execution: 'errore durante l’esecuzione',
}

/** "si riapre dom 05:00": da un istante in secondi o in millisecondi. */
function riapre(istante: unknown): string {
  const valore = numero(istante)
  if (valore === null) return ''
  const data = new Date(valore < 1e12 ? valore * 1000 : valore)
  return Number.isNaN(data.getTime()) ? '' : `, si riapre ${data.toLocaleString('it-IT', { weekday: 'short', hour: '2-digit', minute: '2-digit' })}`
}

/** Dove sta `claude`: la variabile, poi il PATH, poi la cartella dove lo installa l'installer ufficiale. */
export function trovaClaude(env: NodeJS.ProcessEnv, home: string): string {
  if (env.AUTOSTRADA_CLAUDE_BIN) return env.AUTOSTRADA_CLAUDE_BIN
  for (const dir of (env.PATH ?? '').split(path.delimiter)) {
    if (!path.isAbsolute(dir)) continue
    const file = path.join(dir, 'claude')
    try {
      fss.accessSync(file, fss.constants.X_OK)
      return file
    } catch {
      // Non è in questa cartella.
    }
  }
  return path.join(home, '.local', 'bin', 'claude')
}

/** Vero se qualcuno ascolta già su questo socket (un altro sito): non gli si toglie il file di sotto. Un socket rimasto da un sito morto rifiuta la connessione. */
export function inUso(percorso: string): Promise<boolean> {
  return new Promise(resolve => {
    const prova = net.connect(percorso)
    prova.once('connect', () => {
      prova.destroy()
      resolve(true)
    })
    prova.once('error', err => {
      const codice = (err as NodeJS.ErrnoException).code
      resolve(codice !== 'ECONNREFUSED' && codice !== 'ENOENT')
    })
  })
}

/**
 * Un solo sito per socket, anche se due partono nello stesso istante: controllare prima chi ascolta non basta, perché se lo
 * controllano insieme poi si tolgono il socket a vicenda. Il blocco è un nome astratto (solo Linux): lo tiene un processo alla
 * volta e il sistema lo toglie quando il processo finisce, anche di colpo; un file di blocco resterebbe lì, stantio.
 * Si tiene finché il sito ascolta; si lascia con la funzione restituita.
 */
export async function prenotaSocket(percorso: string): Promise<() => void> {
  if (process.platform !== 'linux') return () => undefined
  const nome = `\0autostrada-${crypto.createHash('sha256').update(path.resolve(percorso)).digest('hex').slice(0, 32)}`
  const blocco = net.createServer(conn => conn.destroy())
  await new Promise<void>((resolve, reject) => {
    blocco.once('error', err => reject((err as NodeJS.ErrnoException).code === 'EADDRINUSE' ? new Error('un altro sito ascolta già su questo socket') : err))
    blocco.listen(nome, resolve)
  })
  // Chi si collega al blocco viene chiuso; un errore dopo l'apertura (come troppi file aperti) non deve far cadere il sito.
  blocco.on('error', () => undefined)
  blocco.unref()
  return () => {
    blocco.close()
  }
}

/** Toglie un socket rimasto da un sito morto. Un file che non è un socket non si tocca: il percorso l'ha scelto chi avvia il sito, ma non per farsi cancellare un file. */
export function liberaSocket(percorso: string): void {
  const info = fss.lstatSync(percorso, { throwIfNoEntry: false })
  if (info === undefined) return
  if (!info.isSocket()) throw new Error(`${percorso} esiste e non è un socket`)
  fss.rmSync(percorso, { force: true })
}

export function createEsecuzione(opz: Opzioni) {
  const node = opz.node ?? process.execPath
  const script = opz.script ?? path.join(import.meta.dirname, 'approva-hook.mjs')
  const tempoMax = opz.tempoMaxMs ?? TEMPO_MAX_MS
  const letturaMs = opz.letturaMs ?? LETTURA_MS
  const [daSigterm, daSigkill] = opz.scalaMs ?? [5000, 10_000]
  const deps = { claude: opz.claude, base: opz.base, esegui: opz.esegui }
  const corse = new Map<string, Interna>()
  /** Le corse che stanno partendo: contano nei limiti prima ancora di avere un processo. */
  const riservate = new Map<string, string>()
  /** Le copie fatte per una corsa che non è ancora registrata: finché non parte, o fallisce, non si tengono né si scartano. */
  const copieInAvvio = new Set<string>()
  /** Quante copie si stanno creando: la scheda di una copia c'è prima che i file siano tutti scritti, e non si sa quale sia. */
  let copieInCreazione = 0
  let server: net.Server | undefined
  let ascoltando = false
  /** Il file del socket è nostro solo se l'abbiamo aperto noi: chi chiude senza averlo aperto non lo toglie a un altro sito. */
  let possiedeSocket = false
  let lasciaBlocco: (() => void) | undefined
  let cache: { t: number; valore: Promise<ProfiloVisto[]> } | undefined

  const timer = (c: Interna, ms: number, fa: () => void) => {
    const t = setTimeout(fa, ms)
    t.unref()
    c.timers.add(t)
  }

  /** Il segnale a tutto il gruppo del processo (nasce con `detached`): anche ai figli che Claude ha avviato. */
  const segnala = (c: Interna, segnale: NodeJS.Signals) => {
    try {
      if (c.figlio.pid !== undefined) process.kill(-c.figlio.pid, segnale)
    } catch {
      // Il gruppo non c'è più: la corsa è già finita.
    }
  }

  /** Il gruppo ha ancora dei processi (anche se `claude` è uscito): potrebbero scrivere. Un permesso negato (EPERM) vuol dire che il gruppo c'è. */
  const gruppoVivo = (c: Interna): boolean => {
    if (c.gruppoMorto || c.figlio.pid === undefined) return false
    try {
      process.kill(-c.figlio.pid, 0)
      return true
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EPERM') return true
      c.gruppoMorto = true
      return false
    }
  }

  const prenota = (id: string, profilo: string) => {
    const usati = [...[...corse.values()].filter(c => !c.finita).map(c => c.vista.profilo), ...riservate.values()]
    if (usati.length >= MAX_CORSE) throw new HttpError(429, `ci sono già ${MAX_CORSE} corse in corso: aspetta che finisca una, o fermala`)
    if (profilo === ABBONAMENTO && usati.includes(ABBONAMENTO)) {
      throw new HttpError(429, 'col piano Pro si fa una corsa alla volta (il limite d’uso del piano si consuma anche in parallelo): aspetta o ferma l’altra')
    }
    riservate.set(id, profilo)
  }

  function trovaAgente(nome: string): AgenteClaude {
    const agente = leggiAgenti(path.join(opz.claudeDir, 'agents')).find(a => a.name === nome)
    if (agente === undefined) throw new HttpError(404, `agente «${nome}» non trovato`)
    return agente
  }

  /** La cartella di lavoro e quella delle note di un progetto del cervello. */
  async function cartelleProgetto(progetto: string): Promise<{ cartella: string; note: string }> {
    const scheda = await resolveInBrain(opz.brain, `progetti/${progetto}/progetto.md`)
    const { cartella } = parseFrontmatter((await readRegular(scheda)).text).fields
    if (cartella === undefined || cartella === '') throw new HttpError(400, 'il progetto non ha una cartella di lavoro (il campo «cartella» della sua scheda)')
    return { cartella: await cartellaDiLavoro(cartella, opz.dove), note: await fs.realpath(path.dirname(scheda)) }
  }

  // ---------- Stato di una corsa ----------

  /** Toglie le richieste di permesso aperte della corsa: chiusa la connessione, l'hook nega. */
  function chiudiRichieste(c: Interna) {
    for (const chiave of c.chiavi) opz.approvals.forget(chiave)
    for (const conn of c.conns) conn.destroy()
    c.chiavi.clear()
    c.conns.clear()
  }

  /** Una corsa che può ancora ricevere permessi: viva, non in chiusura e senza un risultato già dato. */
  const attiva = (c: Interna) => !c.finita && c.chiusura === undefined && c.esito === undefined

  function finalizza(c: Interna, code: number | null) {
    if (c.finita) return
    c.finita = true
    void gruppoVivo(c)
    for (const t of c.timers) clearTimeout(t)
    c.timers.clear()
    chiudiRichieste(c)
    // Se un figlio di Claude tiene aperte le pipe, non si aspetta altro da lì.
    c.figlio.stdout?.destroy()
    c.figlio.stderr?.destroy()
    c.figlio.stdin?.destroy()
    const v = c.vista
    v.fine = Date.now()
    v.attivita = ''
    if (c.chiusura !== undefined) {
      v.stato = c.chiusura.stato
      v.errore = c.chiusura.errore
    } else if (c.esito !== undefined) {
      v.stato = c.esito.riuscita ? 'finita' : 'fallita'
      v.errore = c.esito.riuscita ? '' : c.limite || c.esito.errore
    } else {
      v.stato = 'fallita'
      const coda = redact(c.stderr).replace(/\s+/g, ' ').trim().slice(-300)
      v.errore = c.limite || coda || `Claude Code è uscito (codice ${code ?? 'nessuno'}) senza dare un risultato`
    }
    opz.onEvent({
      kind: 'report',
      agent: `claude:${v.id}`,
      type: v.agente === '' ? 'claude' : v.agente,
      status: v.stato === 'finita' ? 'completed' : v.stato === 'fermata' ? 'stopped' : 'failed',
      text: v.risultato || v.errore,
      t: v.fine,
    })
    if (opz.storico !== undefined) {
      const esito = v.stato
      const voce: VoceStorico = {
        id: v.id,
        inizio: v.inizio,
        fine: v.fine,
        agente: v.agente,
        profilo: v.profilo,
        progetto: v.progetto,
        modello: v.modello,
        modelloUsato: c.consuntivo?.modelloUsato ?? '',
        effort: v.effort,
        esito,
        errore: esito === 'finita' ? '' : esito === 'fermata' ? 'stopped' : c.limite !== '' ? 'rate_limit' : c.consuntivo?.tipoErrore || (c.chiusura === undefined ? 'no_result' : 'aborted'),
        motivoFine: c.consuntivo?.motivoFine ?? '',
        turni: v.turni,
        costo: v.costo,
        consumi: c.consuntivo?.consumi ?? null,
        sessione: c.consuntivo?.sessione ?? '',
        copia: v.copia !== null,
      }
      void opz.storico.registra(voce)
    }
    try {
      opz.alTermine?.({ ...v })
    } catch {
      // Chi ascolta non deve rompere la chiusura della corsa.
    }
    const finite = [...corse.values()].filter(x => x.finita).sort((a, b) => b.vista.inizio - a.vista.inizio)
    for (const vecchia of finite.slice(MAX_STORIA)) corse.delete(vecchia.vista.id)
    opz.onChange()
  }

  /**
   * Ferma la corsa. Con `subito` (un controllo non passato) il gruppo muore all'istante; altrimenti si chiede con
   * calma (SIGINT) e si insiste dopo 5 s (SIGTERM) e dopo 10 s (SIGKILL). Una corsa già riuscita resta riuscita.
   */
  function ferma(c: Interna, motivo: { stato: 'fermata' | 'fallita'; errore: string }, subito = false) {
    if (c.finita) return
    if (c.esito === undefined) c.chiusura ??= motivo
    chiudiRichieste(c)
    if (subito) {
      segnala(c, 'SIGKILL')
      return
    }
    if (c.scalata) return
    c.scalata = true
    segnala(c, 'SIGINT')
    timer(c, daSigterm, () => segnala(c, 'SIGTERM'))
    timer(c, daSigkill, () => segnala(c, 'SIGKILL'))
  }

  /** Quello che `claude` dice di sé all'inizio deve essere quello che si è chiesto; altrimenti la corsa si ferma subito. */
  function controllaInizio(c: Interna, e: Record<string, unknown>): string | undefined {
    const { fonteChiave, env } = c.accesso
    // Parla con Anthropic solo chi non ha un altro indirizzo (abbonamento e chiavi Anthropic); PizzaRouter e i provider generici no.
    const daAnthropic = env.ANTHROPIC_BASE_URL === undefined
    if (e.apiKeySource !== fonteChiave) return `Claude Code non usa le credenziali volute (fonte «${redact(testo(e.apiKeySource, 30))}», attesa «${fonteChiave}»)`
    if (e.served_by_anthropic !== undefined && e.served_by_anthropic !== daAnthropic) return 'Claude Code parla con un servizio diverso da quello del profilo'
    if (e.sandbox_enabled !== true) return 'il sandbox dei comandi non è attivo'
    if (e.permissionMode !== undefined && e.permissionMode !== 'default') return 'Claude Code non chiede i permessi come dovrebbe'
    return undefined
  }

  function leggiRiga(c: Interna, riga: string) {
    if (c.finita) return
    let valore: unknown
    try {
      valore = JSON.parse(riga)
    } catch {
      return
    }
    const e = oggetto(valore)
    if (e === undefined) return
    const t = Date.now()
    const agent = `claude:${c.vista.id}`
    // Senza un `system/init` valido non si sa con cosa sta lavorando: si ferma prima che faccia altro.
    if ((e.type === 'assistant' || e.type === 'user') && !c.iniziata) {
      ferma(c, { stato: 'fallita', errore: 'Claude Code ha cominciato a lavorare senza dichiarare con quali credenziali' }, true)
      return
    }
    switch (e.type) {
      case 'system': {
        if (e.subtype !== 'init') return
        const problema = controllaInizio(c, e)
        if (problema === undefined) c.iniziata = true
        else ferma(c, { stato: 'fallita', errore: problema }, true)
        return
      }
      case 'assistant': {
        opz.onEvent({ kind: 'turn', agent, t })
        for (const blocco of contenuto(e)) {
          if (blocco.type !== 'tool_use') continue
          const label = etichettaStrumento(testo(blocco.name, 60), blocco.input)
          c.vista.attivita = label
          opz.onEvent({ kind: 'tool', agent, id: testo(blocco.id, 120), label, t })
        }
        opz.onChange()
        return
      }
      case 'user': {
        for (const blocco of contenuto(e)) {
          if (blocco.type === 'tool_result') opz.onEvent({ kind: 'tool-end', agent, id: testo(blocco.tool_use_id, 120), ok: blocco.is_error !== true, t })
        }
        c.vista.attivita = ''
        opz.onChange()
        return
      }
      case 'result': {
        const subtype = redact(testo(e.subtype, 60))
        const riuscita = e.is_error !== true && (subtype === '' || subtype === 'success')
        const risultato = redact(testo(e.result, 4 * MAX_RISULTATO)).slice(0, MAX_RISULTATO)
        c.vista.turni = numero(e.num_turns)
        c.vista.costo = numero(e.total_cost_usd)
        c.vista.risultato = risultato
        const uso = consumiDi(e)
        c.consuntivo = { sessione: testo(e.session_id, 80), modelloUsato: uso?.modello ?? '', consumi: uso?.consumi ?? null, motivoFine: sigla(e.stop_reason), tipoErrore: riuscita ? '' : sigla(subtype) !== '' && subtype !== 'success' ? subtype : 'error' }
        c.esito = { riuscita, errore: riuscita ? '' : (MOTIVI[subtype] ?? (risultato.replace(/\s+/g, ' ').slice(0, 300) || subtype || 'errore')) }
        chiudiRichieste(c)
        opz.onEvent({ kind: 'turn-end', agent, t })
        opz.onChange()
        // Dopo il risultato il processo deve uscire da solo; se resta lì, lo si toglie.
        timer(c, DOPO_RISULTATO_MS, () => segnala(c, 'SIGKILL'))
        return
      }
      case 'rate_limit_event': {
        const info = oggetto(e.rate_limit_info)
        if (info?.status === 'rejected') c.limite = `Limite d’uso raggiunto${riapre(info.resetsAt)}`
        return
      }
    }
  }

  /** Collega la corsa al suo processo: flusso in uscita, errori, fine, tempo massimo, e il prompt in ingresso. */
  function collega(c: Interna, prompt: string) {
    const { figlio } = c
    let resto = ''
    let scartando = false
    figlio.stdout?.setEncoding('utf8')
    figlio.stdout?.on('error', () => undefined)
    figlio.stdout?.on('data', (parte: string) => {
      let pezzo = parte
      for (let fine = pezzo.indexOf('\n'); fine !== -1; fine = pezzo.indexOf('\n')) {
        const riga = resto + pezzo.slice(0, fine)
        pezzo = pezzo.slice(fine + 1)
        resto = ''
        if (scartando) scartando = false
        else if (riga.trim() !== '') leggiRiga(c, riga)
      }
      if (scartando) return
      resto += pezzo
      if (resto.length > MAX_RIGA) {
        resto = ''
        scartando = true
      }
    })
    figlio.stderr?.setEncoding('utf8')
    figlio.stderr?.on('error', () => undefined)
    figlio.stderr?.on('data', (parte: string) => {
      c.stderr = (c.stderr + parte).slice(-4000)
    })
    figlio.stdin?.on('error', () => undefined)
    figlio.on('error', err => {
      segnala(c, 'SIGKILL')
      c.chiusura ??= { stato: 'fallita', errore: `non riesco ad avviare Claude Code (${(err as NodeJS.ErrnoException).code ?? 'errore'})` }
      finalizza(c, null)
      // Se non è mai partito non ha toccato niente: la copia non serve a nessuno. Se invece un processo c'è, la copia resta all'utente.
      if (c.vista.copia !== null && figlio.pid === undefined && !c.copiaRiusata) void opz.copie?.scarta(c.vista.copia).catch(() => undefined)
    })
    figlio.on('exit', code => {
      // Quello che Claude ha lasciato in giro (comandi in background) non deve sopravvivergli.
      segnala(c, 'SIGKILL')
      timer(c, 3000, () => finalizza(c, code))
    })
    figlio.on('close', code => finalizza(c, code))
    timer(c, tempoMax, () => ferma(c, { stato: 'fallita', errore: `tempo massimo raggiunto (${Math.round(tempoMax / 60_000)} minuti)` }))
    figlio.stdin?.end(prompt)
  }

  // ---------- Avvio ----------

  /** Una corsa sta lavorando su questa copia (finché `claude` o un suo processo è vivo), o sta per partire. */
  const copiaUsata = (id: string): boolean => copieInAvvio.has(id) || [...corse.values()].some(c => c.vista.copia === id && (!c.finita || gruppoVivo(c)))

  /**
   * Avvia una corsa. `interne.copia` (mai dal corpo della richiesta: lo passa solo il ciclo di correzione) è una copia isolata già esistente
   * su cui lavorare invece di crearne una nuova.
   */
  async function avvia(body: Record<string, unknown>, interne: { copia?: string } = {}): Promise<Corsa> {
    if (!ascoltando) throw new HttpError(503, 'le corse partono solo dal sito avviato da solo (autostrada-sito), con il socket delle approvazioni attivo')
    const { profilo } = body
    if (!isProfilo(profilo)) throw new HttpError(400, 'scegli con cosa lanciare: abbonamento, pizzarouter, api:<nome> o provider:<nome>')
    const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : ''
    if (prompt === '') throw new HttpError(400, 'scrivi cosa deve fare')
    if (prompt.length > MAX_PROMPT) throw new HttpError(400, `il testo è troppo lungo (al massimo ${MAX_PROMPT} caratteri)`)
    const progetto = typeof body.progetto === 'string' ? body.progetto : ''
    if (!NOME_PROGETTO.test(progetto) || progetto === '.' || progetto === '..') throw new HttpError(400, 'scegli il progetto in cui lavorare')
    const nomeAgente = stringa(body, 'agente')
    if (nomeAgente !== undefined && !NOME.test(nomeAgente)) throw new HttpError(400, 'nome dell’agente non valido')
    const agente = nomeAgente === undefined ? undefined : trovaAgente(nomeAgente)
    const scelta = agente === undefined ? undefined : await sceltaAgente(opz.brain, agente.name)
    const modello = stringa(body, 'modello') ?? agente?.model ?? 'sonnet'
    const effort = stringa(body, 'effort') ?? agente?.effort
    const maxTurni = entro(body.maxTurni, { ...LIMITI.maxTurni, predefinito: Math.min(agente?.maxTurns ?? LIMITI.maxTurni.predefinito, LIMITI.maxTurni.max) }, 'turni massimi', true)
    const maxSpesa = entro(body.maxSpesa, { ...LIMITI.maxSpesa, predefinito: scelta?.maxSpesa ?? LIMITI.maxSpesa.predefinito }, 'spesa massima')
    if (body.copiaIsolata !== undefined && typeof body.copiaIsolata !== 'boolean') throw new HttpError(400, 'copiaIsolata: vero o falso')
    const riusa = interne.copia
    if (riusa !== undefined && body.copiaIsolata !== undefined) throw new HttpError(400, 'copiaIsolata: o una copia nuova o una già esistente')
    const copie = body.copiaIsolata === true || riusa !== undefined ? opz.copie : undefined
    if ((body.copiaIsolata === true || riusa !== undefined) && copie === undefined) throw new HttpError(503, 'le copie isolate non sono attive in questo sito')
    const modelloVero = modelloPerProfilo(risolviProfilo(profilo, opz.dove), modello)

    const id = crypto.randomBytes(9).toString('base64url')
    prenota(id, profilo)
    let copia: { meta: CopiaMeta; cwd: string; radice: string; cartellaCopia: string } | undefined
    let partita = false
    let lavoro = ''
    try {
      await controllaAccesso(profilo, opz.dove, deps)
      const { cartella, note } = await cartelleProgetto(progetto)
      lavoro = cartella
      if (copie !== undefined) {
        if (riusa !== undefined) {
          // La corsa di prima può avere ancora un processo che muore: si aspetta un poco che la copia si liberi, poi la si prenota (senza attese tra il controllo e la prenotazione).
          for (let atteso = 0; atteso < (opz.attesaCopiaMs ?? ATTESA_COPIA_MAX_MS) && copiaUsata(riusa); atteso += ATTESA_COPIA_MS) await new Promise(resolve => setTimeout(resolve, ATTESA_COPIA_MS))
          if (copiaUsata(riusa)) throw new HttpError(409, 'un’altra corsa sta ancora lavorando su questa copia')
          copieInAvvio.add(riusa)
          try {
            copia = await copie.apri(riusa, progetto)
          } catch (err) {
            copieInAvvio.delete(riusa)
            throw err
          }
        } else {
          copieInCreazione++
          try {
            copia = await copie.crea({ progetto, cartella, attivita: prompt })
            copieInAvvio.add(copia.meta.id)
          } finally {
            copieInCreazione--
          }
        }
        // In un posto privato la corsa resterebbe chiusa fuori dalla sua stessa cartella: il sandbox la nasconde e i permessi le negano ogni file.
        lavoro = await cartellaDiLavoro(copia.cwd, opz.dove).catch(() => {
          throw new HttpError(500, 'la cartella delle copie isolate sta dentro un posto privato: cambia AUTOSTRADA_WORKTREES')
        })
        // Un collegamento nel repo può far uscire la cartella del progetto dalla copia: la corsa scriverebbe dove non deve.
        if (!dentroA(lavoro, copia.cartellaCopia)) throw new HttpError(409, 'la cartella del progetto, nell’ultimo commit, è un collegamento che esce dalla copia: la copia isolata non si può usare')
      }
      const accesso = risolviProfilo(profilo, opz.dove)
      const lancio = costruisciLancio(
        {
          profilo,
          modello,
          maxTurni,
          maxSpesa,
          ...(effort === undefined ? {} : { effort }),
          ...(agente === undefined ? {} : { agente }),
          lettura: [note],
          ...(copia === undefined ? {} : { copia: { radice: copia.radice, cartella: copia.cartellaCopia } }),
          contesto:
            `Progetto «${progetto}». Le note del progetto (la memoria condivisa) sono in ${note}: leggile quando servono.` +
            (copia === undefined
              ? ''
              : ' Lavori su una copia isolata dei file del progetto (l’ultimo commit): non è un repo git, quindi niente comandi git, e le tue modifiche non toccano il progetto vero. Autostrada le mostrerà all’utente, che decide se tenerle.'),
        },
        opz.dove,
        { node, script, socket: opz.socket, run: id },
        opz.base,
      )
      await fs.mkdir(accesso.configDir, { recursive: true, mode: 0o700 })
      let figlio: ChildProcess
      try {
        figlio = spawn(opz.claude, lancio.argv, { env: lancio.env, cwd: lavoro, stdio: ['pipe', 'pipe', 'pipe'], detached: true })
      } catch {
        throw new HttpError(500, 'non riesco ad avviare Claude Code')
      }
      const c: Interna = {
        vista: {
          id,
          agente: agente?.name ?? '',
          profilo,
          modello: modelloVero,
          effort: effort ?? '',
          progetto,
          prompt: redact(prompt).slice(0, 300),
          stato: 'in-corso',
          inizio: Date.now(),
          fine: null,
          turni: null,
          costo: null,
          attivita: '',
          risultato: '',
          errore: '',
          copia: copia?.meta.id ?? null,
        },
        accesso,
        figlio,
        conns: new Set(),
        chiavi: new Set(),
        timers: new Set(),
        chiusura: undefined,
        esito: undefined,
        limite: '',
        stderr: '',
        scalata: false,
        finita: false,
        gruppoMorto: false,
        copiaRiusata: riusa !== undefined,
        iniziata: false,
        consuntivo: undefined,
      }
      riservate.delete(id)
      corse.set(id, c)
      copieInAvvio.delete(c.vista.copia ?? '')
      partita = true
      // Prima si collega la corsa (timer, stop, uscita): se un ascoltatore sotto lancia un errore, il processo resta controllato.
      collega(c, prompt)
      opz.onEvent({
        kind: 'spawn',
        agent: `claude:${id}`,
        parent: 'main',
        type: c.vista.agente === '' ? 'claude' : c.vista.agente,
        model: modelloVero,
        effort: c.vista.effort,
        label: c.vista.prompt.replace(/\s+/g, ' ').slice(0, 120),
        t: c.vista.inizio,
      })
      opz.onChange()
      return { ...c.vista }
    } catch (err) {
      // Se la corsa non è partita la copia non serve: si toglie, e non resta bloccata come «in uso».
      if (copia !== undefined && !partita) {
        copieInAvvio.delete(copia.meta.id)
        if (riusa === undefined) await copie?.scarta(copia.meta.id).catch(() => undefined)
      }
      throw err
    } finally {
      riservate.delete(id)
    }
  }

  // ---------- Il socket dell'hook ----------

  function rispondi(conn: net.Socket, decision: Decision) {
    if (conn.destroyed) return
    const risposta = decision === 'once' ? { decision: 'allow' } : { decision: 'deny', message: 'Rifiutata dal sito di Autostrada (scelta dell’utente, o richiesta scaduta).' }
    conn.end(`${JSON.stringify(risposta)}\n`)
  }

  /** Una connessione dell'hook: una riga con la richiesta, poi si aspetta la risposta. Tutto ciò che non torna chiude la connessione, e l'hook nega. */
  function accetta(conn: net.Socket) {
    conn.setEncoding('utf8')
    conn.on('error', () => undefined)
    let buffer = ''
    let letta = false
    let chiave: string | undefined
    let corsa: Interna | undefined
    const scadenza = setTimeout(() => conn.destroy(), letturaMs)
    conn.on('close', () => {
      clearTimeout(scadenza)
      if (chiave !== undefined) {
        opz.approvals.forget(chiave)
        corsa?.chiavi.delete(chiave)
      }
      corsa?.conns.delete(conn)
    })
    conn.on('data', (parte: string) => {
      if (letta) return
      buffer += parte
      if (buffer.length > MAX_RICHIESTA) return void conn.destroy()
      const fine = buffer.indexOf('\n')
      if (fine === -1) return
      letta = true
      clearTimeout(scadenza)
      let richiesta: Record<string, unknown> | undefined
      try {
        richiesta = oggetto(JSON.parse(buffer.slice(0, fine)))
      } catch {
        return void conn.destroy()
      }
      const run = typeof richiesta?.run === 'string' ? corse.get(richiesta.run) : undefined
      const strumento = testo(richiesta?.tool, 100)
      if (run === undefined || !attiva(run) || strumento === '' || typeof richiesta?.etichetta !== 'string' || run.conns.size >= MAX_RICHIESTE_APERTE) {
        return void conn.destroy()
      }
      corsa = run
      chiave = `claude:${run.vista.id}:${crypto.randomUUID()}`
      run.conns.add(conn)
      run.chiavi.add(chiave)
      opz.approvals.add({
        key: chiave,
        fonte: 'claude',
        agente: run.vista.agente === '' ? 'claude' : run.vista.agente,
        strumento,
        etichetta: richiesta.etichetta,
        ferma: () => ferma(run, { stato: 'fermata', errore: '' }),
        rispondi: decision => rispondi(conn, decision),
      })
    })
  }

  /** Apre il socket (solo per te: permessi 600). Senza, `avvia` rifiuta: nessuna corsa parte senza modo di chiedere i permessi. */
  async function ascolta(): Promise<void> {
    const lascia = await prenotaSocket(opz.socket)
    try {
      if (await inUso(opz.socket)) throw new Error('un altro sito ascolta già su questo socket')
      liberaSocket(opz.socket)
      server = net.createServer(accetta)
      const aperto = server
      await new Promise<void>((resolve, reject) => {
        aperto.once('error', reject)
        const prima = process.umask(0o177)
        try {
          aperto.listen(opz.socket, () => {
            try {
              if ((fss.statSync(opz.socket).mode & 0o077) !== 0) throw new Error('il socket delle approvazioni non è privato')
              possiedeSocket = true
              ascoltando = true
              resolve()
            } catch (err) {
              aperto.close()
              reject(err instanceof Error ? err : new Error(String(err)))
            }
          })
        } finally {
          process.umask(prima)
        }
      })
    } catch (err) {
      lascia()
      throw err
    }
    lasciaBlocco = lascia
  }

  return {
    avvia,
    ascolta,
    /** La cartella di lavoro di un progetto (il campo «cartella» della sua scheda). */
    async cartellaProgetto(progetto: string): Promise<string> {
      if (!NOME_PROGETTO.test(progetto) || progetto === '.' || progetto === '..') throw new HttpError(400, 'nome del progetto non valido')
      return (await cartelleProgetto(progetto)).cartella
    },
    ferma(id: string): boolean {
      const c = corse.get(id)
      if (c === undefined || c.finita) return false
      ferma(c, { stato: 'fermata', errore: '' })
      return true
    },
    /** Uccide tutto, subito e senza aspettare: serve quando il sito si ferma. */
    fermaTutte(): void {
      for (const c of corse.values()) if (!c.finita) segnala(c, 'SIGKILL')
    },
    chiudi(): void {
      ascoltando = false
      server?.close()
      if (possiedeSocket) fss.rmSync(opz.socket, { force: true })
      possiedeSocket = false
      lasciaBlocco?.()
      lasciaBlocco = undefined
    },
    /** Una corsa lavora su questa copia (finché `claude` o un suo processo è vivo), sta per partire, o una copia è in creazione. */
    copiaInUso: (id: string): boolean => copieInCreazione > 0 || copiaUsata(id),
    elenco: (): Corsa[] => [...corse.values()].map(c => ({ ...c.vista })).sort((a, b) => b.inizio - a.inizio),
    /** Lo stato dei profili: l'abbonamento chiede a `claude`, gli altri guardano il file della chiave. Si ricorda per 3 secondi. */
    profili(): Promise<ProfiloVisto[]> {
      const ora = Date.now()
      if (cache !== undefined && ora - cache.t < PROFILI_MS) return cache.valore
      const valore = (async () => {
        const nomi = await profiliNoti(opz.dove)
        return Promise.all(
          nomi.map(profilo =>
            statoProfilo(profilo, opz.dove, deps).catch((): ProfiloVisto => ({ profilo, etichetta: profilo, stato: 'errore', dettaglio: 'non riesco a controllare' })),
          ),
        )
      })()
      cache = { t: ora, valore }
      valore.catch(() => {
        if (cache?.valore === valore) cache = undefined
      })
      return valore
    },
  }
}

export type Esecuzione = ReturnType<typeof createEsecuzione>

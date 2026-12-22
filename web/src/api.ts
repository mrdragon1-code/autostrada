// Le chiamate al server locale e i tipi di quello che risponde. Tutto il testo dei file arriva qui come dato
// e si mostra come testo: React non interpreta mai stringhe come HTML.
import { useCallback, useEffect, useRef, useState } from 'react'

export interface Note {
  path: string
  title: string
  description: string
  kind: 'memoria' | 'note' | 'piani' | string
  mtimeMs: number
  deletable: boolean
}
export interface Project {
  name: string
  cartella: string
  stato: string
  priorita: string
  tag: string[]
  ultimaAttivita: string
  notes: Note[]
}
export interface Brain {
  projects: Project[]
  utente: Note[]
  prompt: string
}

export interface SearchHit {
  path: string
  title: string
  project: string
  kind: string
  /** Il pezzo di testo trovato, con la parola tra [parentesi quadre]. */
  snippet: string
}
export interface Backlink {
  path: string
  title: string
}
export type TipoNodo = 'progetto' | 'memoria' | 'note' | 'piani' | 'utente' | 'sessione' | 'vault' | 'obsidian'
export type TipoArcoGrafo = 'link' | 'menzione' | 'file' | 'simile' | 'membro' | 'sessione' | 'origine' | 'progetto'
/** Una sessione di Claude Code nel grafo: `slug` e `id` dicono dove leggerla nella cronologia. */
export interface SessioneNodo {
  slug: string
  id: string
  fineMs: number
}
export interface NodoGrafo {
  id: string
  label: string
  tipo: TipoNodo
  path?: string
  progetto?: string
  sessione?: SessioneNodo
  /** Per una nota di Obsidian o il suo vault: l'indirizzo che la apre in Obsidian. */
  obsidian?: string
}
export interface ArcoGrafo {
  da: string
  a: string
  tipo: TipoArcoGrafo
  peso: number
  /** Il motivo: il titolo nominato, il file in comune, «scritta» o «letta» per le sessioni. */
  prova: string
}
/** La biblioteca dei vault di Obsidian: scaffali per argomento (senza le note, che si chiedono scaffale per scaffale). */
export interface ScaffaleBib {
  id: string
  nome: string
  parole: string[]
  tag: string[]
  cartelle: string[]
  totale: number
  figli: ScaffaleBib[]
}
export interface VaultBib {
  /** La chiave del vault: unica anche se due vault hanno lo stesso nome. */
  id: string
  nome: string
  /** Apre il vault in Obsidian. */
  uri: string
  note: number
  /** Il vault ha più note del tetto: le altre non ci sono. */
  troncato: boolean
  scaffali: ScaffaleBib[]
}
export interface RigaBib {
  rel: string
  titolo: string
  descrizione: string
  uri: string
}
/** Il contenuto di uno scaffale: le sue note (al più 150, `altre` dice quante mancano) o gli scaffali che contiene. */
export interface CatalogoBib {
  /** Il nome del vault. */
  vault: string
  nome: string
  totale: number
  righe: RigaBib[]
  altre: number
  figli: ScaffaleBib[]
}
export interface DatiGrafo {
  nodi: NodoGrafo[]
  archi: ArcoGrafo[]
  sessioniComplete: boolean
}
/** Con cosa è collegata una nota; `verso` esce se è la nota a legarsi all'altra. */
export interface Collegata {
  id: string
  titolo: string
  tipo: TipoNodo
  path?: string
  sessione?: SessioneNodo
  obsidian?: string
  arco: TipoArcoGrafo
  peso: number
  prova: string
  verso: 'esce' | 'entra'
}
/** I modelli che PizzaRouter offre (vedi `mod/server/pizzarouter-modelli.ts`). */
export interface ElencoPizza {
  modelli: { id: string; claude: boolean; inOpencode: boolean }[]
  errore: string
  aggiornato: number
}

/** Una proposta per un agente, ricavata dallo storico delle corse (vedi `mod/server/proposte.ts`). */
export interface Proposta {
  agente: string
  tipo: 'turni-finiti' | 'spesa-finita' | 'fallisce-spesso' | 'fermato-spesso' | 'costoso'
  testo: string
  corse: number
}
/** Le soglie con cui il sito propone di migliorare un agente (vedi `mod/server/regole.ts`). */
export interface Regole {
  finestraGiorni: number
  ultime: number
  minCorse: number
  minRipetizioni: number
  quotaProblemi: number
  moltiplicatoreCosto: number
}
export interface RegoleData {
  regole: Regole
  etag: string
  personalizzate: boolean
  avviso?: string
  predefinite: Regole
  limiti: Record<keyof Regole, { min: number; max: number; intero: boolean }>
}
/** Una correzione proposta, in coda nella pagina Approvazioni (vedi `mod/server/correzioni.ts`). */
export interface Correzione {
  id: string
  agente: string
  tipo: Proposta['tipo']
  testo: string
  corse: number
  modificata: boolean
  stato: 'proposta' | 'scartata' | 'applicata'
  creata: number
  aggiornata: number
  /** Cosa è stato cambiato nella scheda (solo se applicata). */
  applicata?: Rimedio & { quando: number }
  /** Cosa cambierebbe nella scheda adesso, se la proposta si può applicare in automatico. */
  rimedio?: Rimedio | null
  /** La modifica fatta si può ancora annullare: la scheda ha ancora il valore scritto. */
  annullabile?: boolean
}
/** Una modifica a una voce della scheda: `da` e `a` come sono scritti nella scheda, vuoto se la voce non c'è. */
export interface Rimedio {
  campo: 'maxTurns' | 'maxSpesa' | 'effort'
  da: string
  a: string
}
/** Un controllo che il progetto sa fare (dal suo package.json): il comando esatto e lo script che fa partire. */
export interface ControlloVisto {
  nome: 'test' | 'typecheck' | 'lint'
  comando: string
  script: string
}
/** L'esito di un controllo, dichiarato dall'agente verificatore (vedi `mod/server/controlli.ts`). */
export interface EsitoVisto {
  id: string
  quando: number
  controllo: ControlloVisto['nome']
  esito: 'ok' | 'errori' | 'non-eseguito' | 'non-verificato'
  errori: number
  righe: string[]
  corsa: string
  copia: boolean
  /** Veniva dal ciclo di correzione (la copia dove lavora il correttore): non è lo stato del progetto. */
  ciclo: boolean
}
export interface ControlliData {
  progetto: string
  controlli: ControlloVisto[]
  /** Perché non si vedono controlli (il progetto non ha una cartella di lavoro); vuoto se va tutto bene. */
  motivo: string
  /** C'è l'agente verificatore. */
  agente: boolean
  /** La corsa della verifica in corso, se c'è. */
  inCorso: string | null
  esiti: EsitoVisto[]
  errore: string
}
export interface RestoVisto {
  controllo: ControlloVisto['nome']
  esito: EsitoVisto['esito']
  errori: number
  righe: string[]
}
export interface TentativoVisto {
  n: number
  errori: number
  nonOk: number
  costo: number
  /** La verifica di questo tentativo c'è stata: altrimenti non si sa com'è andata. */
  ricontrollato: boolean
}
/** Un ciclo di correzione, in corso o finito (vedi `mod/server/ciclo.ts`). */
export interface CicloVisto {
  id: string
  progetto: string
  profilo: string
  controlli: ControlloVisto['nome'][]
  maxTentativi: number
  maxSpesa: number
  stato: 'in-corso' | 'risolto' | 'non-risolto' | 'interrotto'
  motivo: string
  /** La copia isolata dove ha lavorato il correttore. */
  copia: string
  inizio: number
  fine: number | null
  speso: number
  tentativi: TentativoVisto[]
  restano: RestoVisto[]
  attivita: string
}
export interface CicliData {
  progetto: string
  correttore: boolean
  verificatore: boolean
  limiti: { tentativi: { predefinito: number; min: number; max: number }; spesa: { predefinito: number; min: number; max: number } }
  inCorso: CicloVisto | null
  storia: CicloVisto[]
  errore: string
}
export interface CompitoPiano {
  id: string
  titolo: string
  tipo: 'agente' | 'verifica'
  agente?: string
  istruzioni?: string
  controlli?: ControlloVisto['nome'][]
  contesto?: string[]
  maxTurni?: number
  maxSpesa: number
}
export interface PianoVisto {
  versione: 1
  obiettivo: string
  maxSpesa: number
  compiti: CompitoPiano[]
}
export interface CompitoEseguito {
  id: string
  titolo: string
  tipo: 'agente' | 'verifica'
  stato: 'in-attesa' | 'in-corso' | 'fatto' | 'fallito' | 'fermato' | 'saltato'
  costo: number
  motivo: string
}
export interface EsecuzionePiano {
  id: string
  progetto: string
  profilo: string
  maxSpesa: number
  stato: 'in-corso' | 'completato' | 'non-completato' | 'interrotto'
  motivo: string
  /** La copia isolata dove hanno lavorato i compiti. */
  copia: string
  inizio: number
  fine: number | null
  speso: number
  compiti: CompitoEseguito[]
  attivita: string
}
export interface PianiData {
  progetto: string
  piano: PianoVisto | null
  etag: string
  avviso?: string
  limiti: { compiti: { min: number; max: number }; spesa: { predefinito: number; min: number; max: number } }
  orchestratore: boolean
  agenti: { name: string; description: string }[]
  inCorso: EsecuzionePiano | null
  storia: EsecuzionePiano[]
  errore: string
}
export type LintKind = 'orfana' | 'collegamento-rotto' | 'senza-descrizione' | 'vecchia' | 'doppione' | 'collegamento-mancante'
export interface LintIssue {
  kind: LintKind
  path: string
  title: string
  detail: string
}

export const IDEA_STATES = ['grezza', 'valutazione', 'pronta', 'in-corso', 'in-pausa', 'fatta', 'scartata'] as const
export interface Idea {
  path: string
  title: string
  project: string
  stato: (typeof IDEA_STATES)[number]
  problema: string
  valore: number
  sforzo: number
  rischio: number
  confidenza: number
  dipendeDa: string[]
  prossimoPasso: string
  rivista: string
}
/** Valore × confidenza ÷ sforzo: serve ad aprire la discussione, non a decidere. Non si salva nel file. */
export const score = (i: Pick<Idea, 'valore' | 'confidenza' | 'sforzo'>) => (i.valore * i.confidenza) / i.sforzo

export interface Approval {
  id: string
  fonte: 'opencode' | 'claude'
  agente: string
  strumento: string
  etichetta: string
  parziale: boolean
  creata: number
  /** `null` se resta finché la fonte la tiene aperta. */
  scade: number | null
  fermabile: boolean
}

/** Una corsa di Claude Code lanciata dal sito. Vive solo in memoria: sparisce quando il sito si spegne. */
export interface Corsa {
  id: string
  /** Vuoto: Claude senza agente. */
  agente: string
  profilo: string
  modello: string
  effort: string
  progetto: string
  prompt: string
  stato: 'in-corso' | 'finita' | 'fallita' | 'fermata'
  inizio: number
  fine: number | null
  turni: number | null
  costo: number | null
  /** Cosa sta facendo adesso (lo strumento in uso). */
  attivita: string
  risultato: string
  errore: string
  /** La copia isolata su cui lavora; vuoto: lavora nella cartella del progetto. */
  copia: string | null
  /** I comandi girano nel sandbox. Falso solo su Windows, con la modalità senza sandbox. */
  sandbox: boolean
}
export interface Corse {
  abilitato: boolean
  /** Se le corse non sono disponibili, perché. */
  motivo: string
  runs: Corsa[]
  /** Falso su Windows nativo: lì le corse partono solo con la modalità senza sandbox. */
  sandboxDisponibile: boolean
}
/** La modalità delle corse (`corse.json`); `senzaSandbox` conta solo dove il sandbox non c'è. */
export interface ModalitaCorse {
  sandboxDisponibile: boolean
  senzaSandbox: boolean
  etag: string
  avviso?: string
}
/** Una copia isolata: i file dell'ultimo commit su cui lavora una corsa, finché non si tengono (un ramo) o si scartano. */
export interface CopiaIsolata {
  id: string
  progetto: string
  /** Cosa chiedeva la corsa (la prima riga). */
  attivita: string
  repo: string
  base: string
  ramo: string
  creata: number
  /** I file sono tutti al loro posto: finché manca (la copia si sta facendo, o la preparazione si è interrotta) si può solo scartare. */
  completa: boolean
  /** Una corsa ci sta ancora lavorando. */
  inCorso: boolean
}
export interface CopieData {
  copie: CopiaIsolata[]
}
/** Una corsa finita, come la ricorda il registro (`corse.jsonl`): senza il testo della richiesta né il risultato. */
export interface VoceStorico {
  id: string
  inizio: number
  fine: number
  /** Vuoto: Claude senza agente. */
  agente: string
  profilo: string
  progetto: string
  modello: string
  modelloUsato: string
  effort: string
  esito: 'finita' | 'fallita' | 'fermata'
  /** Il tipo di errore; vuoto se è andata bene. */
  errore: string
  motivoFine: string
  turni: number | null
  costo: number | null
  consumi: { input: number; output: number; cacheLetti: number; cacheScritti: number } | null
  sessione: string
  copia: boolean
  sandbox: boolean
}
export interface TotaleStorico {
  corse: number
  costo: number
  input: number
  output: number
}
export interface StoricoData {
  /** Le ultime corse, dalla più recente. */
  voci: VoceStorico[]
  riepilogo: {
    oggi: TotaleStorico
    settimana: TotaleStorico
    mese: TotaleStorico
    sempre: TotaleStorico
    perProfilo: Array<TotaleStorico & { profilo: string }>
  }
  /** Perché l'ultima scrittura del registro è fallita; vuoto se va tutto bene. */
  errore: string
}
export interface FileCopia {
  path: string
  stato: 'modificato' | 'nuovo' | 'cancellato' | 'tipo' | 'speciale'
  aggiunte: number | null
  rimosse: number | null
  binario: boolean
}
export interface ModificheCopia {
  base: string
  file: FileCopia[]
  /** Ci sono più file di quelli che si mostrano. */
  troncato: boolean
  /** Cartelle che sono un altro repo git: non si tengono. */
  annidati: string[]
}
export interface PatchCopia {
  file: string
  testo: string
  troncato: boolean
  binario: boolean
}
export interface CopiaTenuta {
  ramo: string
  commit: string
  repo: string
  file: number
}
/** Con cosa si può lanciare una corsa e se è pronto. */
export interface ProfiloVisto {
  profilo: string
  etichetta: string
  stato: 'pronto' | 'da-collegare' | 'errore'
  dettaglio: string
  /** Cosa scrivere nel terminale per collegarlo. */
  comando?: string
}

export interface OfficeAgent {
  id: string
  parent: string | null
  type: string
  model: string
  effort: string
  task: string
  state: 'lavora' | 'dorme' | 'finito' | 'errore' | 'fermato' | string
  isAsleep: boolean
  monitor: string
  recent: { label: string; ok: boolean; t: number }[]
  activity: number[]
  origin: 'claude' | 'opencode' | 'openclaw'
  loop: { passi: string[]; volte: number } | null
}
export interface Office {
  agents: OfficeAgent[]
  reports: { agent: string; t: number; status: string; model: string; effort?: string; text: string }[]
}

export interface SkillEntry {
  name: string
  description: string
  origin: 'personale' | 'progetto' | 'claude.ai' | 'plugin'
  plugin?: string
  path: string
  editable: boolean
}
export interface AgentDef {
  name: string
  /** Il nome del file senza `.md`: è quello che si rimanda per salvare. */
  file: string
  scope: 'utente' | 'progetto'
  description: string
  model: string
  effort: string
  tools: string
  color: string
}
/** Un agente di `~/.claude/agents`: la definizione (il file) e dove gira (`sistema/agenti.json`). */
export interface Agente {
  name: string
  /** Un collegamento simbolico si vede ma non si cambia dal sito. */
  modificabile: boolean
  /** Cambia quando il file cambia: si rimanda con ogni modifica della definizione. */
  etag: string
  description: string
  /** Le istruzioni: il corpo del file. */
  prompt: string
  /** Come sta nel file: vuoto, un alias, `inherit` o un id completo. */
  model: string
  effort: string
  tools: string
  disallowedTools: string
  maxTurns: number | null
  color: string
  /** Altre voci del file (hooks, mcpServers…): il sito non le cambia. */
  altri: string[]
  backend: 'piano-claude' | 'pizzarouter' | 'entrambi'
  /** Vuoto: vale il modello scritto nel file dell'agente. */
  modello: string
  /** Con PizzaRouter: il modello scelto (anche non Claude); vuoto: il Claude corrispondente. */
  modelloPizza: string
  /** Vuoto: si sceglie al lancio dalla pagina Corse. */
  profilo: string
  maxSpesa: number | null
}
/** Un agente proprio di opencode (build, plan…): se ne sceglie solo il modello. */
export interface AgenteNativo {
  name: string
  backend: string
  modello: string
  modelloPizza: string
}
export interface Agenti {
  agents: Agente[]
  opencode: AgenteNativo[]
  backends: string[]
  models: string[]
  efforts: string[]
  colors: string[]
  profili: string[]
  limiti: { maxTurni: { predefinito: number; min: number; max: number }; maxSpesa: { predefinito: number; min: number; max: number } }
}
export interface RunningAgent {
  id: string
  type: string
  label: string
  model: string
  effort: string
  status: string
  startTime: number
}
export type Strumento = 'claude-code' | 'opencode' | 'openclaw'
export interface VistaSkill {
  radici: { id: string; etichetta: string; percorso: string; esiste: boolean; vedono: Strumento[]; skill: number }[]
  skill: {
    id: string
    nome: string
    descrizione: string
    posti: { radice: string; percorso: string; collegamento: boolean }[]
    /** Per ogni strumento, la radice da cui prende la skill; `null` se non la vede. */
    da: Record<Strumento, string | null>
  }[]
  openclaw: { config: 'letta' | 'assente' | 'illeggibile'; extraDirs: string[]; comando?: string }
  troncata: boolean
}
export interface Catalog {
  ready: boolean
  skills: SkillEntry[]
  mcp: { name: string; tools: string[] }[]
  agents: AgentDef[]
  running: RunningAgent[]
  autostart: boolean
  message: string
  ok: boolean
  seq: number
}

export interface LearnSkill {
  name: string
  managed: boolean
  lastUsed: number
  count: number
  stale: boolean
  corrections: { id: string; t: number; text: string }[]
  tests: number
  revisore: number
}
export interface Proposal {
  id: string
  skill: string
  createdAt: number
  model: string
  usage: { in: number; out: number }
  hash: string
  base: string
  next: string
}
export interface Learning {
  ready: boolean
  settings: { model: string; perDay: number; protectAll: boolean }
  consumo: { calls: number; in: number; out: number }
  skills: LearnSkill[]
  proposals: Proposal[]
  installs: { id: string; skill: string; at: number; undone: boolean }[]
  message: string
  ok: boolean
  seq: number
}

export interface McpConfigured {
  name: string
  source: string
  type: string
  program: string
  host: string
}

export async function call<T = unknown>(method: 'GET' | 'POST', url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    credentials: 'same-origin',
  })
  if (res.status === 401) throw new Error('Sessione scaduta: usa di nuovo /cervello in Claude Code, o `autostrada-sito`')
  const data = (await res.json().catch(() => ({}))) as T & { error?: string }
  if (!res.ok) throw new Error(data.error ?? `Errore ${res.status}`)
  return data
}

/** Gli eventi del server (SSE): ogni nome è un tipo di dato cambiato. */
type Topic = 'brain' | 'office' | 'skills' | 'catalog' | 'notice' | 'approvals' | 'runs' | 'storico'
const listeners = new Map<Topic, Set<() => void>>()
let source: EventSource | undefined

function subscribe(topic: Topic, fn: () => void) {
  if (!source) {
    source = new EventSource('/api/events')
    for (const name of ['brain', 'office', 'skills', 'catalog', 'notice', 'approvals', 'runs', 'storico'] as const) {
      source.addEventListener(name, () => {
        for (const listener of listeners.get(name) ?? []) listener()
      })
    }
  }
  const set = listeners.get(topic) ?? new Set()
  set.add(fn)
  listeners.set(topic, set)
  return () => {
    set.delete(fn)
  }
}

/** Un dato del server, ricaricato quando arriva il suo evento. `error` dice perché manca. */
export function useLive<T>(url: string, topic: Topic, delay = 0) {
  const [data, setData] = useState<T>()
  const [error, setError] = useState<string>()
  const timer = useRef<number>(undefined)
  const load = useCallback(async () => {
    try {
      setData(await call<T>('GET', url))
      setError(undefined)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }, [url])
  useEffect(() => {
    void load()
    const stop = subscribe(topic, () => {
      window.clearTimeout(timer.current)
      timer.current = window.setTimeout(() => void load(), delay)
    })
    return () => {
      stop()
      window.clearTimeout(timer.current)
    }
  }, [load, topic, delay])
  return { data, error, reload: load }
}

export const day = (ms: number) => new Date(ms).toLocaleDateString('it-IT', { day: '2-digit', month: '2-digit', year: '2-digit' })
export const clock = (ms: number) => new Date(ms).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' })
/** "claude-opus-5-5" → "opus". */
export const shortModel = (model: string) => (/haiku|sonnet|opus|fable|inherit/i.exec(model)?.[0] ?? model).toLowerCase()
const NUMBER = new Intl.NumberFormat('it-IT', { useGrouping: 'always' })
/** Un solo formato per i numeri del sito: 3.110, 18.420. */
export const num = (n: number) => NUMBER.format(n)

export interface ChatSession {
  project: string
  id: string
  title: string
  folder: string
  model: string
  startedMs: number
  updatedMs: number
  prompts: number
}
export interface History {
  sessions: ChatSession[]
  days: { day: string; prompts: number }[]
}
export interface ChatMessage {
  role: 'tu' | 'claude'
  t: number
  text: string
  tools: string[]
  model: string
}

/** "fra 3 min", "2 h fa", "ieri": quanto tempo è passato, a parole. */
export function ago(ms: number, now = Date.now()) {
  const minutes = Math.round((now - ms) / 60_000)
  if (minutes < 1) return 'adesso'
  if (minutes < 60) return `${minutes} min fa`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours} h fa`
  const days = Math.round(hours / 24)
  return days === 1 ? 'ieri' : `${days} giorni fa`
}

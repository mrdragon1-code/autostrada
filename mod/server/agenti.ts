// Gli agenti di Claude Code dal sito: si leggono, si creano, si cambiano e si cestinano i file di `<claude>/agents`, e per
// ognuno si salva dove gira (`<cervello>/sistema/agenti.json`: lo legge il plugin di opencode, il sito lo usa per i lanci).
// Del file si toccano solo le voci che il sito sa scrivere e solo quelle cambiate: il resto (hooks, mcpServers, permessi,
// commenti, a-capo) resta com'è. Ogni modifica si rilegge prima di scriverla.
import { createHash, randomBytes } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'

import { EFFORT_LIVELLI, MODELLI, NOME, isEffort, isModello, NATIVI_OPENCODE } from '../hooks/agenti.ts'
import { isModelloPizza } from '../hooks/pizzarouter.ts'
import { HttpError, moveTo, stamp, toPosix } from './brain-files.ts'
import * as fm from './frontmatter.ts'
import { LIMITI, isProfilo, profiliNoti, type Dove } from './lancio.ts'
import { CAMPI_RIMEDIO, valoreDi, valoreValido, type CampoRimedio } from './rimedi.ts'

export const BACKENDS = ['piano-claude', 'pizzarouter', 'entrambi'] as const
export type Backend = (typeof BACKENDS)[number]
const isBackend = (value: unknown): value is Backend => BACKENDS.includes(value as Backend)

/** I colori che Claude Code accetta per un agente. */
export const COLORI = ['red', 'blue', 'green', 'yellow', 'purple', 'orange', 'pink', 'cyan'] as const
/** Un modello di un file: un alias, `inherit` o un id completo (`claude-…`). */
const MODELLO_FILE = /^(?:inherit|haiku|sonnet|opus|fable|claude-[a-z0-9.-]{1,60})$/
const MAX_DESCRIZIONE = 1500
const MAX_STRUMENTI = 1000
const MAX_PROMPT = 50_000
const MAX_FILE = 512 * 1024

/** Le voci del frontmatter che il sito scrive, nell'ordine in cui compaiono in un agente nuovo. */
const CAMPI = ['description', 'tools', 'disallowedTools', 'model', 'effort', 'maxTurns', 'color'] as const
type Campo = (typeof CAMPI)[number]
const ORDINE: readonly string[] = ['name', ...CAMPI]
const prima = (campo: Campo) => ORDINE.slice(0, ORDINE.indexOf(campo)).reverse()

/** Un agente come lo vede la pagina: la definizione (file) e dove gira (tabella). Numeri assenti: `null`. */
export interface AgenteVista {
  name: string
  /** Il nome del file senza `.md`. */
  file: string
  /** Un file normale: un collegamento non si cambia né si cestina dal sito. */
  modificabile: boolean
  /** Dice se il file è cambiato dopo che la pagina l'ha letto. */
  etag: string
  description: string
  /** Le istruzioni: il corpo del file. */
  prompt: string
  /** Come sta scritto nel file; vuoto se manca. */
  model: string
  effort: string
  tools: string
  disallowedTools: string
  maxTurns: number | null
  color: string
  /** Altre voci del file (hooks, mcpServers…): il sito non le cambia. */
  altri: string[]
  backend: Backend
  /** Il modello su opencode; vuoto: quello dell'agente. */
  modello: string
  /** Con PizzaRouter: il modello scelto su PizzaRouter (anche non Claude); vuoto: il Claude corrispondente. */
  modelloPizza: string
  /** Il profilo dei lanci dal sito; vuoto: si sceglie al lancio. */
  profilo: string
  maxSpesa: number | null
}

/** Un agente proprio di opencode: non ha un file, se ne sceglie solo il modello. */
export interface NativoVista {
  name: string
  backend: Backend
  modello: string
  modelloPizza: string
}

export interface Elenco {
  agents: AgenteVista[]
  opencode: NativoVista[]
  backends: readonly string[]
  models: readonly string[]
  efforts: readonly string[]
  colors: readonly string[]
  profili: string[]
  limiti: typeof LIMITI
}

interface Riga {
  backend: Backend
  modello?: string
  modelloPizza?: string
  profilo?: string
  maxSpesa?: number
}

const hasCode = (err: unknown, code: string) => typeof err === 'object' && err !== null && 'code' in err && err.code === code
const file = (brain: string) => path.join(brain, 'sistema', 'agenti.json')
/** La scelta di un agente: solo se c'è davvero nella tabella (un agente può chiamarsi `constructor`, e `table.constructor` è la funzione `Object`). */
const rigaDi = (table: Record<string, Riga>, name: string): Riga | undefined => (Object.hasOwn(table, name) ? table[name] : undefined)

// ---------- Tabella: dove gira ogni agente ----------

/** La tabella salvata. Con `strict`, un file che c'è ma non è leggibile è un errore: salvare sopra cancellerebbe le altre scelte. */
async function leggiTabella(brain: string, strict = false): Promise<Record<string, Riga>> {
  let raw: unknown
  try {
    raw = JSON.parse(await fs.readFile(file(brain), 'utf8'))
  } catch (err) {
    if (strict && !hasCode(err, 'ENOENT')) throw new HttpError(409, 'agenti.json non è leggibile: correggilo o toglilo prima di salvare')
    return {}
  }
  const table: Record<string, Riga> = {}
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    if (strict) throw new HttpError(409, 'agenti.json non è un oggetto: correggilo o toglilo prima di salvare')
    return table
  }
  for (const [name, value] of Object.entries(raw)) {
    if (!NOME.test(name) || typeof value !== 'object' || value === null) continue
    const { backend, modello, modelloPizza, profilo, maxSpesa } = value as Record<string, unknown>
    if (!isBackend(backend)) continue
    table[name] = {
      backend,
      ...(typeof modello === 'string' && isModello(modello) ? { modello } : {}),
      ...(isModelloPizza(modelloPizza) ? { modelloPizza } : {}),
      ...(isProfilo(profilo) ? { profilo } : {}),
      ...(typeof maxSpesa === 'number' && maxSpesa >= LIMITI.maxSpesa.min && maxSpesa <= LIMITI.maxSpesa.max ? { maxSpesa } : {}),
    }
  }
  return table
}

/** Quello che l'utente ha scelto per un agente (dove gira, con quali credenziali parte dal sito, quanto può spendere). */
export async function sceltaAgente(brain: string, nome: string): Promise<Riga | undefined> {
  return rigaDi(await leggiTabella(brain), nome)
}

async function scriviTabella(brain: string, table: Record<string, Riga>): Promise<void> {
  const target = file(brain)
  await fs.mkdir(path.dirname(target), { recursive: true })
  await scriviAtomico(target, `${JSON.stringify(table, null, 2)}\n`)
}

/** Scrive in un file temporaneo accanto e lo rinomina: chi legge vede il file vecchio o il nuovo, mai uno a metà. */
async function scriviAtomico(target: string, text: string, mode?: number): Promise<void> {
  const tmp = `${target}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
  try {
    await fs.writeFile(tmp, text, { encoding: 'utf8', flag: 'wx', ...(mode === undefined ? {} : { mode }) })
    await fs.rename(tmp, target)
  } catch (err) {
    await fs.rm(tmp, { force: true })
    throw err
  }
}

// ---------- File degli agenti ----------

interface Trovato {
  file: string
  full: string
  text: string
  parts: fm.Parts
  name: string
  regolare: boolean
  mode: number
  ino: number
  mtimeMs: number
}

/** Gli agenti di `<claude>/agents`: file con frontmatter e un `name` valido, come li carica Claude Code. Il primo di un nome vince. */
async function leggiCartella(claudeDir: string): Promise<Trovato[]> {
  const dir = path.join(claudeDir, 'agents')
  const names = (await fs.readdir(dir).catch((): string[] => [])).filter(f => f.endsWith('.md')).sort()
  const found: Trovato[] = []
  for (const entry of names) {
    const full = path.join(dir, entry)
    const [link, info] = await Promise.all([fs.lstat(full).catch(() => undefined), fs.stat(full).catch(() => undefined)])
    if (link === undefined || info === undefined || !info.isFile() || info.size > MAX_FILE) continue
    const text = await fs.readFile(full, 'utf8').catch(() => undefined)
    const parts = text === undefined ? undefined : fm.split(text)
    if (text === undefined || parts === undefined) continue
    const block = fm.find(parts.lines, 'name')
    const name = block === undefined ? '' : fm.readValue(parts.lines, block)
    if (!NOME.test(name) || found.some(f => f.name === name)) continue
    found.push({ file: entry.slice(0, -'.md'.length), full, text, parts, name, regolare: link.isFile(), mode: info.mode & 0o777, ino: info.ino, mtimeMs: info.mtimeMs })
  }
  return found
}

const piano = (text: string) => text.replace(/\s+/g, ' ').trim()
const intero = (value: string): number | null => (/^\d{1,4}$/.test(value) ? Number(value) : null)

/** I valori delle voci come testo (vuoto se mancano): è ciò che la pagina mostra e con cui confronta quello che rimanda. */
function leggiCampi({ parts }: Pick<Trovato, 'parts'>): Record<Campo | 'prompt', string> {
  const get = (key: string) => {
    const block = fm.find(parts.lines, key)
    return block === undefined ? '' : fm.readValue(parts.lines, block)
  }
  const effort = get('effort')
  return {
    description: piano(get('description')),
    tools: get('tools'),
    disallowedTools: get('disallowedTools'),
    model: get('model'),
    // Un valore che non è un livello non si mostra né si propone: resta nel file finché non se ne sceglie uno.
    effort: isEffort(effort) ? effort : '',
    maxTurns: intero(get('maxTurns')) === null ? '' : get('maxTurns'),
    color: get('color'),
    prompt: parts.body.replace(/\r\n/g, '\n').trim(),
  }
}

const etagDi = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 16)

function vista(trovato: Trovato, riga: Riga | undefined): AgenteVista {
  const campi = leggiCampi(trovato)
  const noti = new Set<string>(ORDINE)
  return {
    name: trovato.name,
    file: trovato.file,
    modificabile: trovato.regolare,
    etag: etagDi(trovato.text),
    description: campi.description,
    prompt: campi.prompt,
    model: campi.model,
    effort: campi.effort,
    tools: campi.tools,
    disallowedTools: campi.disallowedTools,
    maxTurns: intero(campi.maxTurns),
    color: campi.color,
    altri: fm.blocks(trovato.parts.lines).map(b => b.key).filter(key => !noti.has(key)),
    backend: riga?.backend ?? 'entrambi',
    modello: riga?.modello ?? '',
    modelloPizza: riga?.modelloPizza ?? '',
    profilo: riga?.profilo ?? '',
    maxSpesa: riga?.maxSpesa ?? null,
  }
}

/** Gli agenti di Claude Code con la loro definizione e dove girano (senza scelta vale `entrambi`), più le scelte possibili. */
export async function listaAgenti(brain: string, claudeDir: string, dove: Dove): Promise<Elenco> {
  const [table, trovati, profili] = await Promise.all([leggiTabella(brain), leggiCartella(claudeDir), profiliNoti(dove)])
  return {
    agents: trovati.map(t => vista(t, rigaDi(table, t.name))),
    opencode: NATIVI_OPENCODE.filter(name => !trovati.some(t => t.name === name)).map(name => vistaNativo(name, rigaDi(table, name))),
    backends: BACKENDS,
    models: MODELLI,
    efforts: EFFORT_LIVELLI,
    colors: COLORI,
    profili,
    limiti: LIMITI,
  }
}

const vistaNativo = (name: string, riga: Riga | undefined): NativoVista => ({
  name,
  backend: riga?.backend ?? 'entrambi',
  modello: riga?.modello ?? '',
  modelloPizza: riga?.modelloPizza ?? '',
})

async function salvaNativo(brain: string, name: string, input: Record<string, unknown>): Promise<NativoVista> {
  const tabella = await leggiTabella(brain, true)
  const prima = rigaDi(tabella, name)
  const riga = cambiaRiga({ backend: input.backend, modello: input.modello, modelloPizza: input.modelloPizza }, prima)
  if (riga !== undefined) await scriviTabella(brain, { ...tabella, [name]: riga })
  return vistaNativo(name, riga ?? prima)
}

// ---------- Controllo di ciò che arriva dalla pagina ----------

const testo = (value: unknown, nome: string): string => {
  if (typeof value !== 'string') throw new HttpError(400, `${nome}: serve un testo`)
  return value
}

/** Per ogni voce: come si legge ciò che arriva (solo la forma) e quando è valido (dopo, e solo se è cambiato). */
const REGOLE: Record<Campo | 'prompt', { forma: (value: unknown) => string; valida: (value: string) => void }> = {
  description: {
    forma: value => piano(testo(value, 'descrizione')),
    valida: value => {
      if (value === '') throw new HttpError(400, 'descrizione: Claude Code non carica un agente senza descrizione')
      if (value.length > MAX_DESCRIZIONE) throw new HttpError(400, `descrizione: al massimo ${MAX_DESCRIZIONE} caratteri`)
      senzaControlli(value, 'descrizione')
    },
  },
  tools: { forma: value => piano(testo(value, 'strumenti')), valida: value => strumenti(value, 'strumenti') },
  disallowedTools: { forma: value => piano(testo(value, 'strumenti negati')), valida: value => strumenti(value, 'strumenti negati') },
  model: {
    forma: value => testo(value, 'modello').trim(),
    valida: value => {
      if (value !== '' && !MODELLO_FILE.test(value)) throw new HttpError(400, 'modello non valido: haiku, sonnet, opus, fable, inherit o un id completo')
    },
  },
  effort: {
    forma: value => testo(value, 'ragionamento').trim(),
    valida: value => {
      if (value !== '' && !isEffort(value)) throw new HttpError(400, `ragionamento non valido: ${EFFORT_LIVELLI.join(', ')}`)
    },
  },
  maxTurns: {
    forma: value => numero(value, 'turni massimi'),
    valida: value => {
      const n = intero(value)
      if (value !== '' && (n === null || n < LIMITI.maxTurni.min || n > LIMITI.maxTurni.max)) {
        throw new HttpError(400, `turni massimi: un numero intero tra ${LIMITI.maxTurni.min} e ${LIMITI.maxTurni.max}`)
      }
    },
  },
  color: {
    forma: value => testo(value, 'colore').trim(),
    valida: value => {
      if (value !== '' && !COLORI.includes(value as (typeof COLORI)[number]) && !/^#[0-9a-fA-F]{6}$/.test(value)) throw new HttpError(400, `colore non valido: ${COLORI.join(', ')} o #rrggbb`)
    },
  },
  prompt: {
    forma: value => testo(value, 'istruzioni').replace(/\r\n/g, '\n').trim(),
    valida: value => {
      if (value === '') throw new HttpError(400, 'istruzioni: un agente senza istruzioni non serve a niente')
      if (value.length > MAX_PROMPT) throw new HttpError(400, `istruzioni: al massimo ${MAX_PROMPT} caratteri`)
      if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value) || SURROGATO_SOLO.test(value)) throw new HttpError(400, 'istruzioni: ci sono caratteri non validi')
    },
  },
}

/** Una metà di coppia surrogata senza l'altra: JSON la scrive come `\\udXXX`, che YAML non legge. */
const SURROGATO_SOLO = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/

function senzaControlli(value: string, nome: string): void {
  if (/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(value) || SURROGATO_SOLO.test(value)) throw new HttpError(400, `${nome}: ci sono caratteri non validi`)
}

function strumenti(value: string, nome: string): void {
  if (value.length > MAX_STRUMENTI) throw new HttpError(400, `${nome}: al massimo ${MAX_STRUMENTI} caratteri`)
  senzaControlli(value, nome)
}

/** Un numero come testo di cifre; vuoto se manca. La misura la controlla `valida`. */
function numero(value: unknown, nome: string): string {
  if (value === null || value === undefined || value === '') return ''
  if (typeof value === 'number' && Number.isInteger(value) && value >= 0) return String(value)
  if (typeof value === 'string' && /^\s*\d{1,4}\s*$/.test(value)) return String(Number(value))
  throw new HttpError(400, `${nome}: serve un numero intero`)
}

/** Un importo in dollari con al massimo due decimali; `null` se manca. */
function importo(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null
  const n = typeof value === 'number' ? value : typeof value === 'string' && /^\s*\d{1,3}(?:[.,]\d{1,2})?\s*$/.test(value) ? Number(value.trim().replace(',', '.')) : Number.NaN
  const { min, max } = LIMITI.maxSpesa
  if (!Number.isFinite(n) || n < min || n > max || Math.abs(n * 100 - Math.round(n * 100)) > 1e-6) {
    throw new HttpError(400, `budget: un importo in dollari tra ${min} e ${max}, al massimo due decimali`)
  }
  return n
}

/** Le modifiche chieste alla definizione: solo le voci presenti e diverse da quelle del file. */
function cambiamenti(input: Record<string, unknown>, attuali: Record<Campo | 'prompt', string>): Partial<Record<Campo | 'prompt', string>> {
  const out: Partial<Record<Campo | 'prompt', string>> = {}
  for (const campo of [...CAMPI, 'prompt'] as const) {
    if (!Object.hasOwn(input, campo) || input[campo] === undefined) continue
    const nuovo = REGOLE[campo].forma(input[campo])
    if (nuovo === attuali[campo]) continue
    REGOLE[campo].valida(nuovo)
    out[campo] = nuovo
  }
  return out
}

/** Le modifiche chieste a «dove gira», applicate alla riga di prima; `undefined` se non cambia niente. */
function cambiaRiga(input: Record<string, unknown>, prima: Riga | undefined): Riga | undefined {
  if (!['backend', 'modello', 'modelloPizza', 'profilo', 'maxSpesa'].some(key => input[key] !== undefined)) return undefined
  const riga: Riga = { ...(prima ?? { backend: 'entrambi' }) }
  if (input.backend !== undefined) {
    if (!isBackend(input.backend)) throw new HttpError(400, 'backend non valido')
    riga.backend = input.backend
  }
  if (input.modello !== undefined) {
    if (input.modello !== '' && (typeof input.modello !== 'string' || !isModello(input.modello))) throw new HttpError(400, 'modello su opencode non valido')
    if (input.modello === '') delete riga.modello
    else riga.modello = input.modello as string
  }
  if (input.modelloPizza !== undefined) {
    if (input.modelloPizza !== '' && !isModelloPizza(input.modelloPizza)) throw new HttpError(400, 'modello di PizzaRouter non valido')
    if (input.modelloPizza === '') delete riga.modelloPizza
    else riga.modelloPizza = input.modelloPizza as string
  }
  if (input.profilo !== undefined) {
    if (input.profilo !== '' && !isProfilo(input.profilo)) throw new HttpError(400, 'profilo non valido: abbonamento, pizzarouter, api:<nome> o provider:<nome>')
    if (input.profilo === '') delete riga.profilo
    else riga.profilo = input.profilo as string
  }
  if (input.maxSpesa !== undefined) {
    const spesa = importo(input.maxSpesa)
    if (spesa === null) delete riga.maxSpesa
    else riga.maxSpesa = spesa
  }
  // Senza una riga vale `entrambi`: scriverla uguale non cambierebbe niente.
  const attuale: Riga = prima ?? { backend: 'entrambi' }
  const uguale = riga.backend === attuale.backend && riga.modello === attuale.modello && riga.modelloPizza === attuale.modelloPizza && riga.profilo === attuale.profilo && riga.maxSpesa === attuale.maxSpesa
  return uguale ? undefined : riga
}

// ---------- Modifiche ----------

/** Le modifiche vanno una alla volta: ognuna rilegge ciò che ha scritto la precedente. */
let coda: Promise<unknown> = Promise.resolve()
function inSerie<T>(lavoro: () => Promise<T>): Promise<T> {
  const corsa = coda.then(lavoro, lavoro)
  coda = corsa.catch(() => undefined)
  return corsa
}

const nomeDi = (input: Record<string, unknown>): string => {
  const { name } = input
  if (typeof name !== 'string' || !NOME.test(name)) throw new HttpError(400, 'nome di agente non valido')
  return name
}

async function trova(claudeDir: string, name: string): Promise<Trovato> {
  const trovato = (await leggiCartella(claudeDir)).find(t => t.name === name)
  if (trovato === undefined) throw new HttpError(404, 'agente non trovato')
  return trovato
}

const cambiato = () => new HttpError(409, 'il file dell’agente è cambiato dopo che hai aperto la scheda: chiudila e riaprila')

/** Applica le modifiche alle righe del frontmatter e al corpo. */
function applica(parts: fm.Parts, modifiche: Partial<Record<Campo | 'prompt', string>>): fm.Parts {
  let lines = parts.lines
  for (const campo of CAMPI) {
    const nuovo = modifiche[campo]
    if (nuovo === undefined) continue
    const valore = nuovo === '' ? undefined : campo === 'maxTurns' ? nuovo : fm.scalar(nuovo)
    lines = fm.setEntry(lines, campo, valore, prima(campo))
  }
  const base = { ...parts, lines }
  return modifiche.prompt === undefined ? base : fm.setBody(base, modifiche.prompt)
}

/** Prima di scrivere si rilegge il testo nuovo: le voci cambiate devono valere ciò che si è chiesto, le altre non devono essere cambiate. */
function verifica(prima: fm.Parts, testoNuovo: string, modifiche: Partial<Record<Campo | 'prompt', string>>): void {
  const dopo = fm.split(testoNuovo)
  const attese = leggiCampi({ parts: dopo ?? { eol: '\n', lines: [], close: '', body: '' } })
  const attuali = leggiCampi({ parts: prima })
  const ok =
    dopo !== undefined &&
    CAMPI.every(campo => modifiche[campo] === undefined || attese[campo] === modifiche[campo]) &&
    (modifiche.prompt === undefined ? attese.prompt === attuali.prompt : attese.prompt === modifiche.prompt)
  const rimaste = (parts: fm.Parts) => new Map(fm.blocks(parts.lines).filter(b => !(b.key in modifiche) && b.key !== 'name').map(b => [b.key, parts.lines.slice(b.from, b.to).join('\n')]))
  const prime = rimaste(prima)
  const dopoRimaste = dopo === undefined ? new Map<string, string>() : rimaste(dopo)
  const intatte = prime.size === dopoRimaste.size && [...prime].every(([key, righe]) => dopoRimaste.get(key) === righe)
  if (!ok || !intatte) throw new Error('il file nuovo non corrisponde a ciò che si voleva scrivere')
}

/**
 * Salva le modifiche a un agente: le voci della definizione (`description`, `prompt`, `model`, `effort`, `tools`,
 * `disallowedTools`, `maxTurns`, `color`) e dove gira (`backend`, `modello`, `profilo`, `maxSpesa`). Ciò che manca non si tocca;
 * se la definizione cambia serve `etag`, quello letto con l'elenco.
 */
export function salvaAgente(brain: string, claudeDir: string, input: Record<string, unknown>): Promise<AgenteVista | NativoVista> {
  return inSerie(() => salva(brain, claudeDir, input))
}

/** Cambia una voce sola (`maxTurns`, `maxSpesa` o `effort`) se ha ancora il valore che si era visto: il controllo e la scrittura stanno nello stesso turno della coda. */
export function cambiaSe(brain: string, claudeDir: string, richiesta: { name: string; campo: CampoRimedio; atteso: string; nuovo: string }): Promise<AgenteVista> {
  const { name, campo, atteso, nuovo } = richiesta
  return inSerie(async () => {
    // Qui passano solo queste tre voci e valori che la scheda può avere, da chiunque venga la richiesta.
    if (!(CAMPI_RIMEDIO as readonly string[]).includes(campo) || !valoreValido(campo, atteso) || !valoreValido(campo, nuovo)) throw new HttpError(400, 'modifica non ammessa')
    const trovato = await trova(claudeDir, name)
    const prima = vista(trovato, rigaDi(await leggiTabella(brain), name))
    if (valoreDi(prima, campo) !== atteso) throw new HttpError(409, 'la scheda è cambiata dopo che hai visto la proposta: ricarica la pagina')
    // La spesa sta nella tabella e non ha etag; le voci del file si salvano solo se il file è ancora quello appena letto.
    const input = campo === 'maxSpesa' ? { name, maxSpesa: nuovo === '' ? null : Number(nuovo) } : { name, [campo]: nuovo, etag: prima.etag }
    return (await salva(brain, claudeDir, input)) as AgenteVista
  })
}

async function salva(brain: string, claudeDir: string, input: Record<string, unknown>): Promise<AgenteVista | NativoVista> {
  const name = nomeDi(input)
  // Con `etag` arriva la scheda di un file: se il file non c'è più deve dirlo, non salvare solo il modello del nativo.
  if (input.etag === undefined && NATIVI_OPENCODE.some(n => n === name) && !(await leggiCartella(claudeDir)).some(t => t.name === name)) return salvaNativo(brain, name, input)
  const trovato = await trova(claudeDir, name)
  const modifiche = cambiamenti(input, leggiCampi(trovato))
  const prima = rigaDi(await leggiTabella(brain), name)
  const riga = cambiaRiga(input, prima)
  const cambiaFile = Object.keys(modifiche).length > 0
  if (cambiaFile) {
    if (!trovato.regolare) throw new HttpError(409, 'il file è un collegamento: modificalo dove si trova')
    if (input.etag === undefined) throw new HttpError(400, 'manca etag: riapri la scheda')
    if (input.etag !== etagDi(trovato.text)) throw cambiato()
  }
  // La tabella deve essere leggibile prima di toccare il file: niente salvataggi a metà.
  const tabella = riga === undefined ? undefined : await leggiTabella(brain, true)
  let aggiornato = trovato
  if (cambiaFile) {
    const parts = applica(trovato.parts, modifiche)
    const nuovo = fm.compose(parts)
    verifica(trovato.parts, nuovo, modifiche)
    await scriviAtomico(trovato.full, nuovo, trovato.mode)
    aggiornato = { ...trovato, text: nuovo, parts }
  }
  if (riga !== undefined && tabella !== undefined) await scriviTabella(brain, { ...tabella, [name]: riga })
  return vista(aggiornato, riga ?? prima)
}

/** Crea un agente nuovo in `<claude>/agents/<nome>.md`. Servono `name`, `description` e `prompt`; il resto è facoltativo. */
export function creaAgente(brain: string, claudeDir: string, input: Record<string, unknown>): Promise<AgenteVista> {
  return inSerie(async () => {
    const name = nomeDi(input)
    const vuoti: Record<Campo | 'prompt', string> = { description: '', tools: '', disallowedTools: '', model: '', effort: '', maxTurns: '', color: '', prompt: '' }
    const modifiche = cambiamenti(input, vuoti)
    if (modifiche.description === undefined) throw new HttpError(400, 'descrizione: serve una riga che dica quando usare l’agente')
    if (modifiche.prompt === undefined) throw new HttpError(400, 'istruzioni: un agente senza istruzioni non serve a niente')
    if ((await leggiCartella(claudeDir)).some(t => t.name === name)) throw new HttpError(409, 'esiste già un agente con questo nome')
    const riga = cambiaRiga(input, undefined)
    if (riga !== undefined) await leggiTabella(brain, true)
    const base: fm.Parts = { eol: '\n', lines: [`name: ${name}`], close: '---\n', body: '' }
    const parts = applica(base, modifiche)
    const nuovo = fm.compose(parts)
    verifica(base, nuovo, modifiche)
    const dir = path.join(claudeDir, 'agents')
    await fs.mkdir(dir, { recursive: true })
    const full = path.join(dir, `${name}.md`)
    try {
      await fs.writeFile(full, nuovo, { encoding: 'utf8', flag: 'wx', mode: 0o644 })
    } catch (err) {
      if (hasCode(err, 'EEXIST')) throw new HttpError(409, 'esiste già un file con questo nome in ~/.claude/agents')
      throw err
    }
    if (riga !== undefined) await scriviTabella(brain, { ...(await leggiTabella(brain, true)), [name]: riga })
    return vista(await trova(claudeDir, name), riga ?? rigaDi(await leggiTabella(brain), name))
  })
}

/** Sposta l'agente nel cestino del cervello (`.cestino/<data>/agenti/`) e toglie la sua scelta dalla tabella. Si ripristina rimettendo il file in `~/.claude/agents`. */
export function eliminaAgente(brain: string, claudeDir: string, input: Record<string, unknown>): Promise<{ cestino: string }> {
  return inSerie(async () => {
    const name = nomeDi(input)
    const trovato = await trova(claudeDir, name)
    if (!trovato.regolare) throw new HttpError(409, 'il file è un collegamento: toglilo dove si trova')
    if (input.etag === undefined) throw new HttpError(400, 'manca etag: riapri la scheda')
    if (input.etag !== etagDi(trovato.text)) throw cambiato()
    const tabella = await leggiTabella(brain, true)
    const bin = path.join(brain, '.cestino', stamp())
    // Fra la lettura e lo spostamento il file può essere stato sostituito: lo si rivede subito prima, per non cestinarne uno che non è quello mostrato.
    const adesso = await fs.stat(trovato.full).catch(() => undefined)
    if (adesso === undefined || adesso.ino !== trovato.ino || adesso.mtimeMs !== trovato.mtimeMs) throw cambiato()
    await moveTo(trovato.full, path.join(bin, 'agenti', `${trovato.file}.md`))
    if (Object.hasOwn(tabella, name)) {
      delete tabella[name]
      await scriviTabella(brain, tabella)
    }
    return { cestino: toPosix(path.relative(brain, bin)) }
  })
}

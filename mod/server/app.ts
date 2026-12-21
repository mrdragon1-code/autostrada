// Il sito locale del cervello. Avviato dalla mod con /cervello, vive quanto la sessione di Claude Code.
// Sicurezza: ascolta solo su 127.0.0.1; entra solo chi ha un codice monouso dato dalla mod, scambiato con
// un cookie HttpOnly SameSite=Strict; Host controllato a ogni richiesta, Origin a ogni scrittura; CSP stretta.
import crypto from 'node:crypto'
import fss from 'node:fs'
import fs from 'node:fs/promises'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline'

type Json = Record<string, unknown>
type Reply = http.ServerResponse

import { cambiaSe, creaAgente, eliminaAgente, listaAgenti, salvaAgente } from './agenti.ts'
import { createApprovals } from './approvazioni.ts'
import { createCopie, type CopiaMeta } from './copie.ts'
import { createEsecuzione, inUso, liberaSocket, prenotaSocket, trovaClaude, type Corsa } from './esecuzione.ts'
import { followEventi } from './eventi-file.ts'
import { listHistory, readHistory } from './history.ts'
import { createIdea, listIdeas, updateIdea } from './idee.ts'
import { creaBiblioteca, vistaBiblioteca, vistaCatalogo } from './biblioteca.ts'
import { collegateA, creaCacheBreve, datiGrafo } from './grafo-dati.ts'
import { openIndice, type Indice } from './indice.ts'
import { dovePredefinito } from './lancio.ts'
import { mcpConfig } from './mcp-config.ts'
import { createOffice } from './office.ts'
import { OPENCODE_URL, followOpencodePermissions } from './opencode-permessi.ts'
import { copiaSkill, creaSkill, eliminaSkill, leggiOriginale, leggiSkill, salvaSkill } from './skills-file.ts'
import { vistaSkill } from './skills-vista.ts'
import { createModelliPizza } from './pizzarouter-modelli.ts'
import { proposteAgenti } from './proposte.ts'
import { AGENTE_CORRETTORE, LIMITI_CICLO, creaAttese, creaCicli, creaRegistroCicli } from './ciclo.ts'
import { creaEsecutorePiani, creaRegistroPiani } from './orchestratore.ts'
import { AGENTE_ORCHESTRATORE, LIMITI_PIANO, leggiNote, leggiPiano, leggiProposta, progettoValido, promptProposta, provaObiettivo, salvaPiano } from './piani.ts'
import { AGENTE_VERIFICATORE, controlliDaPackage, creaRegistroControlli, creaVerifiche, type Controllo, type EsitoControllo } from './controlli.ts'
import { creaCorrezioni } from './correzioni.ts'
import { rimedioPer, vistaRimedio } from './rimedi.ts'
import { LIMITI_REGOLE, REGOLE_PREDEFINITE, leggiRegole, provaRegole, salvaRegole } from './regole.ts'
import { piattaforma } from './piattaforma.ts'
import { uriSeNelRegistro } from './vault.ts'
import { avviaEspeak, createVoce, trovaEspeak } from './voce.ts'
import { createStorico, riepilogo } from './storico.ts'
import { HttpError, createNote, etagOf, isEditable, readRegular, resolveInBrain, scanBrain, trashNotes, updateCardText, writeAtomic, writeBody } from './brain-files.ts'

const BRAIN = path.resolve(process.env.AUTOSTRADA_BRAIN ?? '')
const CLAUDE_DIR = path.resolve(process.env.AUTOSTRADA_CLAUDE ?? '')
const CLAUDE_PID = Number(process.env.CLAUDE_PID)
/** Senza una sessione di Claude Code che lo avvia: porta fissa, codici d'ingresso dati da un socket locale, nessuna mod. */
const STANDALONE = process.env.AUTOSTRADA_STANDALONE === '1'
const SOCKET = process.env.AUTOSTRADA_SOCKET || path.join(process.env.XDG_RUNTIME_DIR || os.tmpdir(), 'autostrada.sock')
/**
 * Il socket su cui l'hook di una corsa chiede il permesso. Se si cambia il socket dei codici (le prove) segue quello, così due
 * siti non si rubano il socket. Senza `XDG_RUNTIME_DIR` sta in una cartella privata (0700), non in un percorso prevedibile.
 */
function approvaSocket(): string {
  if (process.env.AUTOSTRADA_APPROVA_SOCKET) return process.env.AUTOSTRADA_APPROVA_SOCKET
  if (process.env.AUTOSTRADA_SOCKET) return `${SOCKET}.approva`
  return path.join(process.env.XDG_RUNTIME_DIR || fss.mkdtempSync(path.join(os.tmpdir(), 'autostrada-')), 'autostrada-approva.sock')
}
const APPROVA_SOCKET = STANDALONE ? approvaSocket() : ''
/**
 * Il socket delle sessioni di Claude Code (permessi 600): con il sito acceso da solo la mod non apre un secondo sito, ci si
 * collega con `ponte.mjs` e parla con le stesse righe JSON che altrimenti passerebbero da stdin e stdout.
 */
const MOD_SOCKET = `${SOCKET}.mod`
/** Una riga della mod può portare il catalogo o gli ultimi eventi dell'ufficio: oltre questo non è la mod. */
const MAX_MOD_LINE = 8 * 1024 * 1024
/** I socket del sito non si vedono dai comandi di Claude: chi li raggiungesse potrebbe farsi dare un accesso o chiedere permessi. */
const DOVE = { ...dovePredefinito(), nascosti: STANDALONE ? [SOCKET, APPROVA_SOCKET, MOD_SOCKET] : [SOCKET] }
const UI = path.join(import.meta.dirname, 'ui')
/** I soli file del sito: li genera la build di `web/` con nomi fissi. Nessun altro percorso si serve. */
const STATIC: Record<string, [file: string, type: string]> = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
}
const MAX_BODY = 1024 * 1024
const CODE_TTL_MS = 5 * 60_000
const MAX_CODES = 50
/** Una sessione dura finché la si usa: si spegne dopo 12 ore senza richieste. Al massimo 20, la meno usata cede il posto. */
const SESSION_TTL_MS = 12 * 60 * 60_000
const MAX_SESSIONS = 20
/** Le pagine aperte (flusso SSE) e quanto può accumularsi per una che non legge: oltre si chiude. */
const MAX_LISTENERS = 50
/** Quante corse del registro si mandano alla pagina; i totali contano tutte. */
const MAX_VOCI_STORICO = 100
const MAX_PENDING_BYTES = 1024 * 1024
/** Il cookie vale per l'host e non per la porta: col numero della porta due sessioni non si rubano l'accesso. */
const cookieName = (port: number) => `autostrada-${port}`

const codes = new Map<string, number>()
/** Il testimone della sessione e quando scade. */
const sessions = new Map<string, number>()
const listeners = new Set<Reply>()
const office = createOffice()
/** Le richieste di permesso degli agenti, in attesa di una scelta dal sito. */
const approvals = createApprovals({ onChange: () => notify('approvals') })
/** Le copie isolate delle corse (vedi `copie.ts`): fuori dai progetti e dal cervello, e non sotto `~/.config/autostrada`, che per le corse è un posto privato. */
const copie = createCopie({ radice: process.env.AUTOSTRADA_WORKTREES || piattaforma.cartelle.worktrees(DOVE.home), home: DOVE.home })
/** I modelli offerti da PizzaRouter (solo da guardare), con la chiave dei segreti; l'elenco si tiene 10 minuti. */
const modelliPizza = createModelliPizza({
  segreti: DOVE.segreti,
  config: process.env.AUTOSTRADA_OPENCODE_CONFIG || path.join(piattaforma.cartelle.configOpencode(DOVE.home), 'opencode.json'),
})
/** La voce del sito, detta dalle casse del computer con espeak-ng (vedi `voce.ts`). */
const ESPEAK = trovaEspeak()
const voce = createVoce(ESPEAK === undefined ? undefined : avviaEspeak(ESPEAK))
/** Il registro delle corse finite (vedi `storico.ts`): costi e consumi restano anche dopo che il sito si spegne. */
const storico = createStorico({ file: path.join(BRAIN, '.storico', 'corse.jsonl'), onChange: () => notifyLater('storico') })
/** Le correzioni proposte dalle corse, che restano finché le leggi (vedi `correzioni.ts`); la pagina Approvazioni le mostra accanto ai permessi. */
const correzioni = creaCorrezioni({ file: path.join(BRAIN, '.storico', 'correzioni.json') })
/** Le schede degli agenti con file, per nome: servono a dire cosa cambierebbe una correzione. */
const schedeAgenti = async () => new Map((await listaAgenti(BRAIN, CLAUDE_DIR, DOVE)).agents.map(a => [a.name, a]))
/** Le corse di Claude Code lanciate dal sito: partono solo se il socket delle approvazioni è aperto (solo standalone). */
const esecuzione = createEsecuzione({
  claude: trovaClaude(process.env, os.homedir()),
  dove: DOVE,
  base: process.env,
  socket: APPROVA_SOCKET,
  approvals,
  brain: BRAIN,
  claudeDir: CLAUDE_DIR,
  copie,
  storico,
  onEvent: event => {
    if (office.apply(event)) officeChanged()
  },
  onChange: runsChanged,
  // Una verifica che finisce lascia i suoi esiti nel registro dei controlli; il ciclo di correzione aspetta la fine delle sue corse.
  alTermine: corsa => {
    void verifiche.finita(corsa).then(esiti => verificheFinite.risolvi(corsa.id, { corsa, esiti }))
    corseFinite.risolvi(corsa.id, corsa)
  },
})
const corseFinite = creaAttese<Corsa>()
const verificheFinite = creaAttese<{ corsa: Corsa; esiti: EsitoControllo[] }>()
const registroControlli = creaRegistroControlli({ file: path.join(BRAIN, '.storico', 'errori.jsonl'), onChange: () => notifyLater('storico') })
/** I controlli che un progetto sa fare: quelli del `package.json` nella sua cartella di lavoro (un collegamento o un file illeggibile non ne dà). */
const controlliDi = async (progetto: string): Promise<Controllo[]> =>
  controlliDaPackage(await readRegular(path.join(await esecuzione.cartellaProgetto(progetto), 'package.json'), 64 * 1024, true).then(r => r.text, () => ''))
/** I controlli della copia isolata di un progetto, com'è scritto adesso nel suo `package.json`. */
const controlliDiCopia = async (progetto: string, copia: string): Promise<Controllo[]> => {
  const { cwd } = await copie.apri(copia, progetto)
  return controlliDaPackage(await readRegular(path.join(cwd, 'package.json'), 64 * 1024, true).then(r => r.text, () => ''))
}
const verifiche = creaVerifiche({ avvia: (body, interne) => esecuzione.avvia(body, interne), registro: registroControlli, controlli: controlliDi })
const registroCicli = creaRegistroCicli({ file: path.join(BRAIN, '.storico', 'cicli.jsonl'), onChange: () => notifyLater('storico') })
/** Il ciclo di correzione: il correttore e il verificatore lavorano a turno nella stessa copia isolata (la prima corsa la crea, le altre la riaprono). */
const cicli = creaCicli({
  esiti: () => registroControlli.leggi(),
  controlliProgetto: controlliDi,
  controlliCopia: controlliDiCopia,
  verificaInCorso: progetto => verifiche.inCorso(progetto) !== null,
  avviaCorrezione: async ({ progetto, profilo, prompt, copia, maxSpesa, maxTurni }) => {
    const corpo = { profilo, progetto, agente: AGENTE_CORRETTORE.name, prompt, maxTurni, maxSpesa }
    const corsa = copia === undefined ? await esecuzione.avvia({ ...corpo, copiaIsolata: true }) : await esecuzione.avvia(corpo, { copia })
    return { id: corsa.id, copia: corsa.copia }
  },
  avviaVerifica: ({ progetto, controlli, profilo, copia, maxSpesa }) => verifiche.avvia(progetto, controlli, { profilo, copia, maxSpesa }),
  attendiCorsa: id => corseFinite.attendi(id),
  attendiVerifica: id => verificheFinite.attendi(id),
  ferma: id => esecuzione.ferma(id),
  registro: registroCicli,
  onChange: () => notifyLater('storico'),
})
const registroPiani = creaRegistroPiani({ file: path.join(BRAIN, '.storico', 'piani.jsonl'), onChange: () => notifyLater('storico') })
const nomiAgenti = async (): Promise<Set<string>> => new Set((await listaAgenti(BRAIN, CLAUDE_DIR, DOVE)).agents.map(a => a.name))
/** Il piano dei compiti: i compiti partono uno alla volta nella stessa copia isolata (il primo la crea, gli altri la riaprono). */
const piani = creaEsecutorePiani({
  piano: async progetto => (await leggiPiano(BRAIN, progetto)).piano,
  agenti: nomiAgenti,
  note: (progetto, percorsi) => leggiNote(BRAIN, progetto, percorsi),
  controlliProgetto: controlliDi,
  controlliCopia: controlliDiCopia,
  ostacolo: progetto => {
    if (cicli.inCorso()?.progetto === progetto) return 'un ciclo di correzione di questo progetto è in corso: aspetta che finisca o fermalo'
    if (verifiche.inCorso(progetto) !== null) return 'una verifica di questo progetto è in corso: aspetta che finisca'
    return undefined
  },
  avviaAgente: async ({ progetto, profilo, agente, prompt, copia, maxSpesa, maxTurni }) => {
    const corpo = { profilo, progetto, agente, prompt, maxTurni, maxSpesa }
    const corsa = copia === undefined ? await esecuzione.avvia({ ...corpo, copiaIsolata: true }) : await esecuzione.avvia(corpo, { copia })
    return { id: corsa.id, copia: corsa.copia }
  },
  avviaVerifica: ({ progetto, controlli, profilo, copia, maxSpesa }) => verifiche.avvia(progetto, controlli, { profilo, copia, maxSpesa }),
  attendiCorsa: id => corseFinite.attendi(id),
  attendiVerifica: id => verificheFinite.attendi(id),
  ferma: id => esecuzione.ferma(id),
  registro: registroPiani,
  onChange: () => notifyLater('storico'),
})
/** Un'altra bozza dell'orchestratore è in preparazione: una alla volta. */
let proponendo = false
/** Progetti dove un piano, un ciclo o una verifica sta partendo: tra il controllo e la partenza ci sono attese, e nessuno deve infilarcisi in mezzo. */
const inPartenza = new Set<string>()
/**
 * Fa partire un piano, un ciclo o una verifica di un progetto da solo: finché non è partito (o fallito) un altro non può cominciare lì, e mentre un
 * piano di questo progetto è in corso un ciclo o una verifica a mano non partono (il piano controlla a sua volta ciclo e verifiche già in corso).
 */
async function inEsclusiva<T>(progetto: unknown, parti: () => Promise<T>): Promise<T> {
  if (typeof progetto !== 'string') return parti()
  if (inPartenza.has(progetto)) throw new HttpError(409, 'un piano, un ciclo o una verifica di questo progetto sta partendo: riprova tra un attimo')
  inPartenza.add(progetto)
  try {
    return await parti()
  } finally {
    inPartenza.delete(progetto)
  }
}
/** Un piano di questo progetto è in corso: un ciclo o una verifica a mano ci lavorerebbero sopra. */
const pianoOccupa = (progetto: unknown) => {
  if (piani.inCorso()?.progetto === progetto) throw new HttpError(409, 'un piano dei compiti di questo progetto è in corso: aspetta che finisca o fermalo')
}
/** Crea un agente del sito solo se manca: uno che c'è già (anche cambiato da te) non si tocca. Dice se l'ha creato. */
const creaSeManca = async (definizione: Record<string, unknown> & { name: string }): Promise<boolean> => {
  if ((await listaAgenti(BRAIN, CLAUDE_DIR, DOVE)).agents.some(a => a.name === definizione.name)) return false
  await creaAgente(BRAIN, CLAUDE_DIR, { ...definizione })
  return true
}
/** Vuoto se le corse si possono avviare; altrimenti il perché. */
let motivoCorse = STANDALONE ? '' : 'le corse partono solo dal sito avviato da solo (autostrada-sito)'
const ID = /^[A-Za-z0-9_-]{6,40}$/
/** Una corsa ci lavora, o ci lavora un ciclo di correzione o un piano dei compiti (anche negli intervalli tra una corsa e l'altra). */
const copiaOccupata = (id: string) => esecuzione.copiaInUso(id) || cicli.usaCopia(id) || piani.usaCopia(id)
/** Di una copia isolata il sito mostra cosa serve a riconoscerla, non dove tiene i suoi file. */
const vistaCopia = (m: CopiaMeta) => ({
  id: m.id,
  progetto: m.progetto,
  attivita: m.attivita,
  repo: m.repo,
  base: m.base,
  ramo: m.ramo,
  creata: m.creata,
  completa: m.completa,
  inCorso: copiaOccupata(m.id),
})
/**
 * Il catalogo come lo manda la mod: tutte le skill, gli MCP collegati, i subagent e gli agenti della sessione,
 * con l'esito dell'ultima azione. `seq` cresce a ogni esito. Il server non legge né scrive i file dei subagent.
 */
let catalog: { state: Json | undefined; message: string; ok: boolean; seq: number } = { state: undefined, message: '', ok: true, seq: 0 }
/** Un avviso breve della mod (per esempio "Cartella aperta"): il sito lo mostra una volta. */
let notice = { text: '', ok: true, seq: 0 }
/** Lo stato delle skill come lo manda la mod, con l'esito dell'ultima azione. Il server non legge né scrive skill. */
let skills: typeof catalog = { state: undefined, message: '', ok: true, seq: 0 }

/** L'indice si apre alla prima richiesta: se non parte, la prossima ci riprova. */
let indicePromise: Promise<Indice> | undefined
const getIndice = () =>
  (indicePromise ??= openIndice(BRAIN).catch(err => {
    indicePromise = undefined
    throw err
  }))

const SKILL_NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/
const PROPOSAL_ID = /^[a-z0-9]{8,40}$/
const HASH = /^[0-9a-f]{64}$/
const MAX_CORRECTION = 300
/** Vero solo per una stringa che rispetta il modello: `test(undefined)` leggerebbe "undefined". */
const matches = (pattern: RegExp, value: unknown): value is string => typeof value === 'string' && pattern.test(value)
/** Le azioni del sito sulle skill: ognuna controlla i suoi campi e diventa una richiesta per la mod. */
type Action = (body: Json) => Json | undefined
const SKILL_ACTIONS: Record<string, Action> = {
  correction: ({ skill, text }) =>
    matches(SKILL_NAME, skill) && typeof text === 'string' && text.trim() !== '' && text.length <= MAX_CORRECTION ? { type: 'skill-correction', skill, text } : undefined,
  learn: ({ skill }) => (matches(SKILL_NAME, skill) ? { type: 'skill-learn', skill } : undefined),
  approve: ({ id, hash }) => (matches(PROPOSAL_ID, id) && matches(HASH, hash) ? { type: 'skill-approve', id, hash } : undefined),
  reject: ({ id }) => (matches(PROPOSAL_ID, id) ? { type: 'skill-reject', id } : undefined),
  undo: ({ id }) => (matches(PROPOSAL_ID, id) ? { type: 'skill-undo', id } : undefined),
  settings: ({ model, perDay, protectAll }) =>
    typeof model === 'string' && ['sonnet', 'opus', 'fable'].includes(model) && typeof perDay === 'number' && Number.isInteger(perDay) && perDay >= 1 && perDay <= 20 && typeof protectAll === 'boolean'
      ? { type: 'skill-settings', settings: { model, perDay, protectAll } }
      : undefined,
}

const AGENT_NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/
const MODEL = /^(?:|inherit|haiku|sonnet|opus|fable|claude-[a-z0-9.-]{1,60})$/
const EFFORT = /^(?:|low|medium|high|xhigh|max)$/
const FOLDERS = ['cervello', 'sistema', 'progetto', 'scheda', 'skill', 'agenti']
/** Le richieste del sito che vanno alla mod così come sono, dopo il controllo dei campi. */
const MOD_ACTIONS: Record<string, Action> = {
  '/api/agents': ({ scope, name, model, effort }) =>
    typeof scope === 'string' && ['utente', 'progetto'].includes(scope) && matches(AGENT_NAME, name) && matches(MODEL, model) && matches(EFFORT, effort)
      ? { type: 'agent-save', change: { scope, name, model, effort } }
      : undefined,
  '/api/open-folder': ({ id }) => (typeof id === 'string' && FOLDERS.includes(id) ? { type: 'open-folder', id } : undefined),
  '/api/autostart': ({ on }) => (typeof on === 'boolean' ? { type: 'autostart', on } : undefined),
  '/api/catalog/refresh': () => ({ type: 'catalog' }),
}

/** Un percorso con `~` (come lo mostra la vista delle skill) diventa assoluto; il resto resta com'è. */
const conCasa = (valore: unknown) => (typeof valore === 'string' ? (piattaforma.espandiCasa(valore, DOVE.home) ?? valore) : valore)

/** I `SKILL.md` che il sito può mostrare e copiare: quelli del catalogo della sessione (plugin compresi) e quelli delle cartelle della casa. */
async function skillConosciute(): Promise<Set<string>> {
  const out = new Set<string>()
  const elenco = (catalog.state as { skills?: unknown } | undefined)?.skills
  if (Array.isArray(elenco)) for (const s of elenco) if (typeof s?.path === 'string' && path.isAbsolute(s.path)) out.add(path.normalize(s.path))
  for (const s of (await vistaSkill(DOVE.home, process.env.OPENCLAW_CONFIG_PATH || undefined)).skill) {
    for (const p of s.posti) out.add(path.join(p.percorso.startsWith('~') ? path.join(DOVE.home, p.percorso.slice(1)) : p.percorso, 'SKILL.md'))
  }
  return out
}

/** Leggi-controlla-scrivi di una nota alla volta: due salvataggi con lo stesso etag, arrivati insieme, passerebbero entrambi il controllo. */
let scrittura: Promise<unknown> = Promise.resolve()
function inSerie<T>(lavoro: () => Promise<T>): Promise<T> {
  const esito = scrittura.then(lavoro)
  scrittura = esito.catch(() => undefined)
  return esito
}

const send = (message: Json) => process.stdout.write(`${JSON.stringify(message)}\n`)

/** Le sessioni di Claude Code collegate al sito acceso da solo, dalla più vecchia alla più recente. */
const mods: net.Socket[] = []

/** Una richiesta per la mod: da stdin/stdout se è lei ad aver avviato il sito, altrimenti alla sessione collegata più recente. */
function toMod(message: Json) {
  if (!STANDALONE) return send(message)
  const mod = mods.at(-1)
  if (mod === undefined) throw new HttpError(503, 'questa azione serve una sessione di Claude Code aperta con /cervello')
  mod.write(`${JSON.stringify(message)}\n`)
}

function newCode() {
  if (codes.size >= MAX_CODES) codes.delete(codes.keys().next().value as string)
  const code = crypto.randomBytes(24).toString('base64url')
  codes.set(code, Date.now() + CODE_TTL_MS)
  return code
}

const SECURITY_HEADERS = {
  'Content-Security-Policy':
    "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
}

function reply(res: Reply, status: number, body: unknown, type = 'application/json; charset=utf-8', extra: http.OutgoingHttpHeaders = {}) {
  const data = typeof body === 'string' ? body : JSON.stringify(body)
  res.writeHead(status, { ...SECURITY_HEADERS, 'Content-Type': type, ...extra })
  res.end(data)
}

const page = (title: string, text: string) =>
  `<!doctype html><html lang="it"><meta charset="utf-8"><title>${title}</title><link rel="stylesheet" href="/style.css"><main class="gate"><h1>${title}</h1><p>${text}</p></main></html>`

function cookieOf(req: http.IncomingMessage, name: string): string | undefined {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const [key, ...rest] = part.trim().split('=')
    if (key === name) return rest.join('=')
  }
  return undefined
}

async function readJson(req: http.IncomingMessage): Promise<Json> {
  if (!(req.headers['content-type'] ?? '').startsWith('application/json')) throw new HttpError(415, 'serve JSON')
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length
    if (size > MAX_BODY) throw new HttpError(413, 'richiesta troppo grande')
    chunks.push(chunk)
  }
  let value: unknown
  try {
    value = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new HttpError(400, 'JSON non valido')
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new HttpError(400, 'serve un oggetto JSON')
  return value as Json
}

/** Il grafo calcolato di recente: si svuota a ogni richiesta che scrive e a ogni modifica del cervello (vedi `watchBrain`). */
const grafoInCache = creaCacheBreve(async () => datiGrafo(BRAIN, CLAUDE_DIR, await scanBrain(BRAIN)))

/** La biblioteca dei vault di Obsidian: la scrive il sito in `sistema/biblioteca/` all'avvio e quando il vault cambia (ogni minuto si controlla). */
const biblioteca = creaBiblioteca(BRAIN)
async function aggiornaBiblioteca() {
  try {
    await biblioteca.aggiorna()
  } catch (err) {
    // Un vault o una cartella che non vanno non fermano il sito: la biblioteca resta com'era.
    console.error(`biblioteca non aggiornata: ${err instanceof Error ? err.message : String(err)}`)
  }
}

async function api(req: http.IncomingMessage, res: Reply, url: URL) {
  const route = `${req.method} ${url.pathname}`
  if (req.method !== 'GET') grafoInCache.svuota()
  if (STANDALONE && mods.length === 0 && req.method === 'POST' && (url.pathname.startsWith('/api/skills/') || Object.hasOwn(MOD_ACTIONS, url.pathname))) {
    throw new HttpError(503, 'questa azione serve una sessione di Claude Code aperta con /cervello')
  }
  if (req.method === 'POST' && url.pathname.startsWith('/api/skills/')) {
    const name = url.pathname.slice('/api/skills/'.length)
    if (!Object.hasOwn(SKILL_ACTIONS, name)) throw new HttpError(404, 'azione sconosciuta')
    const request = SKILL_ACTIONS[name]?.(await readJson(req))
    if (!request) throw new HttpError(400, 'richiesta non valida')
    toMod(request)
    // L'esito arriva dalla mod come stato nuovo delle skill (evento SSE "skills").
    return reply(res, 202, { ok: true })
  }
  if (req.method === 'POST' && Object.hasOwn(MOD_ACTIONS, url.pathname)) {
    const request = MOD_ACTIONS[url.pathname]?.(await readJson(req))
    if (!request) throw new HttpError(400, 'richiesta non valida')
    toMod(request)
    // L'esito arriva dalla mod (evento SSE "catalog" o "notice").
    return reply(res, 202, { ok: true })
  }
  switch (route) {
    case 'GET /api/brain':
      return reply(res, 200, await scanBrain(BRAIN))
    case 'GET /api/note': {
      const rel = url.searchParams.get('path') ?? ''
      const { text } = await readRegular(await resolveInBrain(BRAIN, rel))
      return reply(res, 200, { path: rel, text, etag: etagOf(text), editable: isEditable(rel) })
    }
    case 'POST /api/note': {
      const { path: rel, text, etag } = await readJson(req)
      if (!isEditable(rel)) throw new HttpError(403, 'questa nota non si modifica dal sito')
      if (typeof text !== 'string' || text.length > 500_000) throw new HttpError(400, 'testo non valido')
      if (typeof etag !== 'string') throw new HttpError(400, 'manca etag: riapri la nota')
      const full = await resolveInBrain(BRAIN, rel)
      await inSerie(async () => {
        if (etagOf((await readRegular(full)).text) !== etag) {
          throw new HttpError(409, 'la nota è cambiata altrove: copia il tuo testo, chiudi e riapri la nota')
        }
        await writeAtomic(full, text)
      })
      return reply(res, 200, { ok: true })
    }
    case 'POST /api/note/new': {
      const { project, title, description = '' } = await readJson(req)
      return reply(res, 200, { path: await createNote(BRAIN, { project, title, description }) })
    }
    case 'POST /api/card': {
      const { project, stato, priorita, tag } = await readJson(req)
      if (typeof project !== 'string' || project.includes('/')) throw new HttpError(400, 'progetto mancante')
      const full = await resolveInBrain(BRAIN, `progetti/${project}/progetto.md`)
      await inSerie(async () => writeAtomic(full, updateCardText((await readRegular(full)).text, { stato, priorita, tag })))
      return reply(res, 200, { ok: true })
    }
    case 'POST /api/voce': {
      const { testo, interrompi } = await readJson(req)
      return reply(res, 200, { ok: voce.dici(testo, interrompi === true) })
    }
    case 'POST /api/voce/zitto':
      voce.zitto()
      return reply(res, 200, { ok: true })
    case 'POST /api/prompt': {
      const { text } = await readJson(req)
      if (typeof text !== 'string' || text.length > 50_000) throw new HttpError(400, 'prompt non valido (al massimo 50.000 caratteri)')
      await writeBody(await resolveInBrain(BRAIN, 'sistema/prompt.md', { mustExist: false }), text)
      return reply(res, 200, { ok: true })
    }
    case 'POST /api/delete': {
      const { paths } = await readJson(req)
      return reply(res, 200, await trashNotes(BRAIN, CLAUDE_DIR, paths))
    }
    case 'GET /api/ideas':
      return reply(res, 200, { ideas: await listIdeas(BRAIN) })
    case 'POST /api/ideas': {
      const { path: rel, ...patch } = await readJson(req)
      await updateIdea(BRAIN, rel, patch)
      return reply(res, 200, { ok: true })
    }
    case 'POST /api/ideas/new': {
      const { project = '', title, problema = '' } = await readJson(req)
      return reply(res, 200, { path: await createIdea(BRAIN, { project, title, problema }) })
    }
    case 'GET /api/search':
      return reply(res, 200, { hits: await (await getIndice()).search(url.searchParams.get('q') ?? '') })
    case 'GET /api/backlinks':
      return reply(res, 200, { links: await (await getIndice()).backlinks(url.searchParams.get('path') ?? '') })
    case 'GET /api/grafo':
      return reply(res, 200, await grafoInCache.leggi())
    case 'GET /api/collegate': {
      const rel = url.searchParams.get('path') ?? ''
      const dati = await grafoInCache.leggi()
      const nodo = dati.nodi.find(n => n.id === rel)
      if (nodo === undefined) throw new HttpError(404, 'nota non trovata')
      // Una nota del cervello si apre in Obsidian solo se il cervello (o una cartella sopra) è un vault che Obsidian conosce.
      const obsidian = nodo.obsidian ?? (nodo.path === undefined ? undefined : await uriSeNelRegistro(path.join(BRAIN, ...nodo.path.split('/'))))
      return reply(res, 200, { items: collegateA(dati, rel), sessioniComplete: dati.sessioniComplete, ...(obsidian === undefined ? {} : { obsidian }) })
    }
    case 'GET /api/biblioteca':
      return reply(res, 200, vistaBiblioteca(await biblioteca.leggi()))
    case 'GET /api/biblioteca/scaffale': {
      const catalogo = vistaCatalogo(await biblioteca.leggi(), url.searchParams.get('vault') ?? '', url.searchParams.get('id') ?? '')
      if (catalogo === undefined) throw new HttpError(404, 'scaffale non trovato')
      return reply(res, 200, catalogo)
    }
    case 'GET /api/lint':
      return reply(res, 200, { issues: await (await getIndice()).lint() })
    case 'GET /api/agenti':
      return reply(res, 200, await listaAgenti(BRAIN, CLAUDE_DIR, DOVE))
    case 'POST /api/agenti':
      return reply(res, 200, { agent: await salvaAgente(BRAIN, CLAUDE_DIR, await readJson(req)) })
    case 'POST /api/agenti/nuovo':
      return reply(res, 200, { agent: await creaAgente(BRAIN, CLAUDE_DIR, await readJson(req)) })
    case 'POST /api/agenti/elimina':
      return reply(res, 200, await eliminaAgente(BRAIN, CLAUDE_DIR, await readJson(req)))
    case 'GET /api/approvals':
      return reply(res, 200, { approvals: approvals.list() })
    case 'POST /api/approvals': {
      const { id, decision } = await readJson(req)
      if (!matches(ID, id)) throw new HttpError(400, 'richiesta non valida')
      if (decision === 'once' && approvals.list().some(a => a.id === id && a.parziale)) {
        throw new HttpError(409, 'la richiesta non si vede per intero (troppo lunga o con parti nascoste): rifiutala, o consentila dove la leggi tutta')
      }
      if (decision === 'stop') {
        if (!(await approvals.stop(id))) throw new HttpError(404, 'richiesta scaduta o agente non fermabile')
      } else if (decision !== 'once' && decision !== 'reject') {
        throw new HttpError(400, 'scelta non valida: solo una volta o rifiuta')
      } else if (!approvals.decide(id, decision)) {
        throw new HttpError(404, 'richiesta scaduta o già decisa')
      }
      return reply(res, 200, { ok: true })
    }
    case 'GET /api/runs':
      return reply(res, 200, { abilitato: motivoCorse === '', motivo: motivoCorse, runs: esecuzione.elenco() })
    case 'GET /api/pizzarouter/modelli':
      return reply(res, 200, await modelliPizza(url.searchParams.get('aggiorna') === '1'))
    case 'GET /api/proposte':
      return reply(res, 200, { proposte: proposteAgenti(await storico.leggi(), Date.now(), (await leggiRegole(BRAIN)).regole) })
    case 'GET /api/correzioni': {
      // Le correzioni derivano dallo storico e dalle regole: prima si mettono in coda quelle nuove, poi si dà l'elenco.
      const ora = Date.now()
      const proposte = proposteAgenti(await storico.leggi(), ora, (await leggiRegole(BRAIN)).regole)
      // A ognuna si aggiunge cosa cambierebbe nella scheda dell'agente adesso (o se la modifica fatta si può annullare).
      const schede = await schedeAgenti()
      const voci = (await correzioni.sincronizza(proposte, ora)).map(v => ({ ...v, ...vistaRimedio(v, schede.get(v.agente)) }))
      return reply(res, 200, { correzioni: voci })
    }
    case 'POST /api/correzioni': {
      const { id, azione, testo, campo, da, a } = await readJson(req)
      const ora = Date.now()
      let correzione
      if (azione === 'modifica') correzione = await correzioni.modifica(id, testo, ora)
      else if (azione === 'scarta') correzione = await correzioni.scarta(id, ora)
      else if (azione === 'ripristina') correzione = await correzioni.ripristina(id, ora)
      else if (azione === 'applica') {
        // Il valore nuovo non arriva dal browser: si ricalcola qui dalla scheda di adesso, e deve essere quello che hai visto.
        correzione = await correzioni.applica(
          id,
          ora,
          async v => {
            const scheda = (await schedeAgenti()).get(v.agente)
            if (scheda === undefined) throw new HttpError(404, 'agente non trovato: forse è stato cancellato')
            const rimedio = rimedioPer(v.tipo, scheda)
            if (rimedio === null || rimedio.campo !== campo || rimedio.da !== da || rimedio.a !== a) {
              throw new HttpError(409, 'la scheda dell’agente è cambiata dopo che hai visto la proposta: ricarica la pagina')
            }
            await cambiaSe(BRAIN, CLAUDE_DIR, { name: v.agente, campo: rimedio.campo, atteso: rimedio.da, nuovo: rimedio.a })
            return rimedio
          },
          (v, r) => cambiaSe(BRAIN, CLAUDE_DIR, { name: v.agente, campo: r.campo, atteso: r.a, nuovo: r.da }),
        )
      } else if (azione === 'annulla') {
        correzione = await correzioni.annulla(
          id,
          ora,
          ({ agente, applicata }) => cambiaSe(BRAIN, CLAUDE_DIR, { name: agente, campo: applicata.campo, atteso: applicata.a, nuovo: applicata.da }),
          ({ agente, applicata }) => cambiaSe(BRAIN, CLAUDE_DIR, { name: agente, campo: applicata.campo, atteso: applicata.da, nuovo: applicata.a }),
        )
      } else if (azione === 'rimuovi') {
        correzione = await correzioni.rimuovi(id, async v => vistaRimedio(v, (await schedeAgenti()).get(v.agente)).annullabile)
      } else throw new HttpError(400, 'azione non valida: modifica, scarta, ripristina, applica, annulla o rimuovi')
      notify('storico')
      return reply(res, 200, { correzione })
    }
    case 'GET /api/controlli': {
      const progetto = url.searchParams.get('progetto') ?? ''
      let controlli: Controllo[] = []
      let motivo = ''
      try {
        controlli = await controlliDi(progetto)
      } catch (err) {
        if (!(err instanceof HttpError)) throw err
        motivo = err.message
      }
      const agente = (await listaAgenti(BRAIN, CLAUDE_DIR, DOVE)).agents.some(a => a.name === AGENTE_VERIFICATORE.name)
      const esiti = (await registroControlli.leggi()).filter(e => e.progetto === progetto).slice(0, 40)
      return reply(res, 200, { progetto, controlli, motivo, agente, inCorso: verifiche.inCorso(progetto), esiti, errore: registroControlli.errore() })
    }
    case 'POST /api/controlli/agente':
      // Il verificatore si crea solo quando lo chiedi; se c'è già (anche cambiato da te) non si tocca.
      return reply(res, 200, { creato: await creaSeManca(AGENTE_VERIFICATORE) })
    case 'POST /api/controlli/verifica': {
      const { progetto, controlli, profilo, copiaIsolata } = await readJson(req)
      const run = await inEsclusiva(progetto, async () => {
        pianoOccupa(progetto)
        if (!(await listaAgenti(BRAIN, CLAUDE_DIR, DOVE)).agents.some(a => a.name === AGENTE_VERIFICATORE.name)) throw new HttpError(409, 'manca l’agente verificatore: crealo prima')
        return verifiche.avvia(progetto, controlli, { profilo, copiaIsolata })
      })
      return reply(res, 200, { run })
    }
    case 'GET /api/cicli': {
      const progetto = url.searchParams.get('progetto') ?? ''
      const nomi = (await listaAgenti(BRAIN, CLAUDE_DIR, DOVE)).agents.map(a => a.name)
      const storia = (await registroCicli.leggi()).filter(c => c.progetto === progetto).slice(0, 10)
      return reply(res, 200, {
        progetto,
        correttore: nomi.includes(AGENTE_CORRETTORE.name),
        verificatore: nomi.includes(AGENTE_VERIFICATORE.name),
        limiti: LIMITI_CICLO,
        inCorso: cicli.inCorso(),
        storia,
        errore: registroCicli.errore(),
      })
    }
    case 'POST /api/cicli/agente':
      return reply(res, 200, { creato: await creaSeManca(AGENTE_CORRETTORE) })
    case 'POST /api/cicli': {
      const { progetto, profilo, controlli, maxTentativi, maxSpesa } = await readJson(req)
      const ciclo = await inEsclusiva(progetto, async () => {
        pianoOccupa(progetto)
        const nomi = (await listaAgenti(BRAIN, CLAUDE_DIR, DOVE)).agents.map(a => a.name)
        if (!nomi.includes(AGENTE_CORRETTORE.name) || !nomi.includes(AGENTE_VERIFICATORE.name)) throw new HttpError(409, 'servono gli agenti correttore e verificatore: creali prima')
        return cicli.avvia({ progetto, profilo, controlli, maxTentativi, maxSpesa })
      })
      return reply(res, 200, { ciclo })
    }
    case 'POST /api/cicli/ferma':
      return reply(res, 200, { ciclo: cicli.ferma() })
    case 'GET /api/piani': {
      const progetto = await progettoValido(BRAIN, url.searchParams.get('progetto'))
      const elenco = (await listaAgenti(BRAIN, CLAUDE_DIR, DOVE)).agents
      const storia = (await registroPiani.leggi()).filter(p => p.progetto === progetto).slice(0, 10)
      return reply(res, 200, {
        progetto,
        ...(await leggiPiano(BRAIN, progetto)),
        limiti: LIMITI_PIANO,
        orchestratore: elenco.some(a => a.name === AGENTE_ORCHESTRATORE.name),
        agenti: elenco.filter(a => a.name !== AGENTE_ORCHESTRATORE.name).map(a => ({ name: a.name, description: a.description })),
        inCorso: piani.inCorso(),
        storia,
        errore: registroPiani.errore(),
      })
    }
    case 'POST /api/piani': {
      const { progetto, piano, etag } = await readJson(req)
      const nome = await progettoValido(BRAIN, progetto)
      const salvato = await inSerie(async () => salvaPiano(BRAIN, nome, piano, etag, await nomiAgenti()))
      notify('storico')
      return reply(res, 200, salvato)
    }
    case 'POST /api/piani/agente':
      return reply(res, 200, { creato: await creaSeManca(AGENTE_ORCHESTRATORE) })
    case 'POST /api/piani/proponi': {
      const { progetto, profilo, obiettivo } = await readJson(req)
      const nome = await progettoValido(BRAIN, progetto)
      const scopo = provaObiettivo(obiettivo)
      if ('errore' in scopo) throw new HttpError(400, scopo.errore)
      const elenco = (await listaAgenti(BRAIN, CLAUDE_DIR, DOVE)).agents
      if (!elenco.some(a => a.name === AGENTE_ORCHESTRATORE.name)) throw new HttpError(409, 'manca l’agente orchestratore: crealo prima')
      if (proponendo) throw new HttpError(409, 'una bozza è già in preparazione: aspetta che finisca')
      proponendo = true
      try {
        const offerti = elenco.filter(a => a.name !== AGENTE_ORCHESTRATORE.name)
        const note = ((await scanBrain(BRAIN)).projects.find(p => p.name === nome)?.notes ?? []).map(n => ({ percorso: n.path, titolo: n.title }))
        // Solo lettura e nella cartella vera: l'orchestratore non ha strumenti per cambiare niente, e non nasce nessuna copia.
        const corsa = await esecuzione.avvia({ profilo, progetto: nome, agente: AGENTE_ORCHESTRATORE.name, prompt: promptProposta(nome, scopo.obiettivo, offerti.map(a => ({ name: a.name, description: a.description })), note), maxTurni: 15, maxSpesa: 0.5 })
        const fatta = await corseFinite.attendi(corsa.id)
        if (fatta.stato !== 'finita') throw new HttpError(409, `l’orchestratore non ha finito${fatta.errore === '' ? '' : `: ${fatta.errore}`}`)
        const bozza = leggiProposta(fatta.risultato, nome, new Set(offerti.map(a => a.name)), new Set(note.map(n => n.percorso)))
        if ('errore' in bozza) throw new HttpError(422, bozza.errore)
        return reply(res, 200, { bozza: bozza.piano })
      } finally {
        proponendo = false
      }
    }
    case 'POST /api/piani/avvia': {
      const { progetto, profilo } = await readJson(req)
      const nome = await progettoValido(BRAIN, progetto)
      return reply(res, 200, { esecuzione: await inEsclusiva(nome, () => piani.avvia({ progetto: nome, profilo })) })
    }
    case 'POST /api/piani/ferma':
      return reply(res, 200, { esecuzione: piani.ferma() })
    case 'GET /api/regole':
      return reply(res, 200, { ...(await leggiRegole(BRAIN)), predefinite: REGOLE_PREDEFINITE, limiti: LIMITI_REGOLE })
    case 'POST /api/regole': {
      const { regole, etag } = await readJson(req)
      const salvate = await inSerie(() => salvaRegole(BRAIN, regole, etag))
      notify('storico')
      return reply(res, 200, salvate)
    }
    case 'POST /api/regole/anteprima': {
      // Le proposte che uscirebbero con questa bozza, senza salvare niente.
      const esito = provaRegole((await readJson(req)).regole)
      if ('errore' in esito) throw new HttpError(400, esito.errore)
      return reply(res, 200, { proposte: proposteAgenti(await storico.leggi(), Date.now(), esito.regole) })
    }
    case 'GET /api/storico': {
      const voci = await storico.leggi()
      return reply(res, 200, { voci: voci.slice(0, MAX_VOCI_STORICO), riepilogo: riepilogo(voci, Date.now()), errore: storico.errore() })
    }
    case 'GET /api/copie':
      return reply(res, 200, { copie: (await copie.elenco()).map(vistaCopia) })
    case 'GET /api/copie/modifiche':
      return reply(res, 200, await copie.modifiche(url.searchParams.get('id')))
    case 'GET /api/copie/patch':
      return reply(res, 200, await copie.patch(url.searchParams.get('id'), url.searchParams.get('file')))
    case 'POST /api/copie/tieni':
    case 'POST /api/copie/scarta': {
      // Solo il sito che lancia le corse sa quali copie sono in uso: da un altro si rischierebbe di toglierne una mentre ci si lavora.
      if (!STANDALONE) throw new HttpError(503, 'tenere o scartare una copia si fa dal sito avviato da solo (autostrada-sito)')
      const { id } = await readJson(req)
      if (typeof id === 'string' && copiaOccupata(id)) throw new HttpError(409, 'una corsa, un ciclo di correzione o un piano sta ancora lavorando su questa copia, o se ne sta creando una: aspetta che finisca, o fermalo')
      const esito = route === 'POST /api/copie/tieni' ? await copie.tieni(id) : (await copie.scarta(id), { ok: true })
      runsChanged()
      return reply(res, 200, esito)
    }
    case 'GET /api/profiles':
      return reply(res, 200, { profili: motivoCorse === '' ? await esecuzione.profili() : [] })
    case 'POST /api/run':
      return reply(res, 200, { run: await esecuzione.avvia(await readJson(req)) })
    case 'POST /api/run/stop': {
      const { id } = await readJson(req)
      if (typeof id !== 'string' || !esecuzione.ferma(id)) throw new HttpError(404, 'corsa non trovata o già finita')
      return reply(res, 200, { ok: true })
    }
    case 'GET /api/office':
      return reply(res, 200, office.snapshot())
    case 'POST /api/office/dismiss': {
      const { id } = await readJson(req)
      if (typeof id !== 'string' || !office.dismiss(id)) throw new HttpError(404, 'scrivania non trovata (la principale non si congeda)')
      officeChanged()
      return reply(res, 200, { ok: true })
    }
    case 'POST /api/office/clear': {
      const removed = office.clearFinished()
      if (removed > 0) officeChanged()
      return reply(res, 200, { removed })
    }
    case 'GET /api/skill-files/originale':
      return reply(res, 200, await leggiOriginale(conCasa(url.searchParams.get('path')), await skillConosciute()))
    case 'POST /api/skill-files/copia':
      return reply(res, 200, await copiaSkill(DOVE.home, { path: conCasa((await readJson(req)).path) }, await skillConosciute()))
    case 'GET /api/skill-files':
      return reply(res, 200, await leggiSkill(DOVE.home, { root: url.searchParams.get('root'), name: url.searchParams.get('name') }))
    case 'POST /api/skill-files/save':
      return reply(res, 200, await salvaSkill(DOVE.home, await readJson(req)))
    case 'POST /api/skill-files/new':
      return reply(res, 200, await creaSkill(DOVE.home, await readJson(req)))
    case 'POST /api/skill-files/trash':
      return reply(res, 200, await eliminaSkill(DOVE.home, BRAIN, await readJson(req)))
    case 'GET /api/skills/vista':
      return reply(res, 200, await vistaSkill(DOVE.home, process.env.OPENCLAW_CONFIG_PATH || undefined))
    case 'GET /api/skills':
      return reply(res, 200, { ready: skills.state !== undefined, ...(skills.state ?? {}), message: skills.message, ok: skills.ok, seq: skills.seq })
    case 'GET /api/catalog':
      return reply(res, 200, { ready: catalog.state !== undefined, ...(catalog.state ?? {}), message: catalog.message, ok: catalog.ok, seq: catalog.seq })
    case 'GET /api/notice':
      return reply(res, 200, notice)
    case 'GET /api/history':
      return reply(res, 200, await listHistory(CLAUDE_DIR))
    case 'GET /api/history/session':
      return reply(res, 200, await readHistory(CLAUDE_DIR, url.searchParams.get('project'), url.searchParams.get('id')))
    case 'GET /api/mcp-config':
      return reply(res, 200, { servers: await mcpConfig(CLAUDE_DIR) })
    case 'GET /api/events': {
      if (listeners.size >= MAX_LISTENERS) throw new HttpError(503, 'troppe pagine aperte')
      res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': 'text/event-stream', Connection: 'keep-alive' })
      res.write(': connesso\n\n')
      listeners.add(res)
      req.on('close', () => listeners.delete(res))
      return undefined
    }
    default:
      throw new HttpError(404, 'non trovato')
  }
}

async function handle(req: http.IncomingMessage, res: Reply, port: number) {
  const allowedHosts = [`127.0.0.1:${port}`, `localhost:${port}`]
  const host = req.headers.host ?? ''
  if (!allowedHosts.includes(host)) return reply(res, 421, page('Host non ammesso', 'Apri il sito dal link dato da /cervello.'), 'text/html; charset=utf-8')
  const url = new URL(req.url ?? '/', `http://${host}`)

  // Ingresso: il codice monouso diventa un cookie di sessione, e il codice sparisce dall'indirizzo.
  const code = url.searchParams.get('c')
  if (req.method === 'GET' && url.pathname === '/' && code !== null) {
    const expires = codes.get(code)
    codes.delete(code)
    if (expires === undefined || expires < Date.now()) {
      return reply(res, 401, page('Link scaduto', 'Chiedi un link nuovo (/cervello in Claude Code, o `autostrada-sito`).'), 'text/html; charset=utf-8')
    }
    const session = crypto.randomBytes(32).toString('base64url')
    const now = Date.now()
    for (const [token, until] of sessions) if (until < now) sessions.delete(token)
    if (sessions.size >= MAX_SESSIONS) sessions.delete(sessions.keys().next().value as string)
    sessions.set(session, now + SESSION_TTL_MS)
    return reply(res, 303, '', 'text/plain', { Location: '/', 'Set-Cookie': `${cookieName(port)}=${session}; HttpOnly; SameSite=Strict; Path=/` })
  }

  // Il foglio di stile non contiene dati: serve anche alle pagine "Link scaduto" e "Accesso richiesto".
  if (req.method === 'GET' && url.pathname === '/style.css') {
    return reply(res, 200, await fs.readFile(path.join(UI, 'style.css'), 'utf8'), 'text/css; charset=utf-8')
  }

  const session = cookieOf(req, cookieName(port))
  const until = session === undefined ? undefined : sessions.get(session)
  if (session === undefined || until === undefined || until < Date.now()) {
    if (session !== undefined) sessions.delete(session)
    return reply(res, 401, page('Accesso richiesto', 'Apri il sito con /cervello in Claude Code, o con `autostrada-sito`: ti dà un link valido.'), 'text/html; charset=utf-8')
  }
  // Rimessa in fondo: a far posto a una sessione nuova è sempre quella usata meno di recente.
  sessions.delete(session)
  sessions.set(session, Date.now() + SESSION_TTL_MS)

  // La pagina stessa chiama le sue API con `same-origin`; un'altra pagina, anche di un'altra porta di questo computer, non ha motivo di farlo.
  const fetchSite = req.headers['sec-fetch-site']
  if (url.pathname.startsWith('/api/') && (fetchSite === 'cross-site' || fetchSite === 'same-site')) throw new HttpError(403, 'richiesta da un altro sito')

  if (req.method !== 'GET') {
    // Host è già tra quelli ammessi: l'origine deve essere esattamente la pagina stessa.
    if (req.headers.origin !== `http://${host}`) throw new HttpError(403, 'origine non ammessa')
  }

  if (url.pathname.startsWith('/api/')) return api(req, res, url)
  const asset = STATIC[url.pathname]
  if (req.method !== 'GET' || asset === undefined) throw new HttpError(404, 'non trovato')
  return reply(res, 200, await fs.readFile(path.join(UI, asset[0]), 'utf8'), asset[1])
}

/** Scrive a tutte le pagine aperte; una che non legge e accumula più di un megabyte si chiude, non fa crescere la memoria. */
function broadcast(chunk: string) {
  for (const res of listeners) {
    if (res.writableLength > MAX_PENDING_BYTES) {
      listeners.delete(res)
      res.destroy()
    } else res.write(chunk)
  }
}

function notify(kind: string) {
  broadcast(`event: ${kind}\ndata: {}\n\n`)
}

/** Gli eventi degli agenti e delle corse arrivano a raffiche: la pagina viene avvisata al massimo 4 volte al secondo. */
const attesa = new Map<string, NodeJS.Timeout>()
function notifyLater(kind: string) {
  if (attesa.has(kind)) return
  attesa.set(
    kind,
    setTimeout(() => {
      attesa.delete(kind)
      notify(kind)
    }, 250),
  )
}
function officeChanged() {
  notifyLater('office')
}
function runsChanged() {
  notifyLater('runs')
}

/** Avvisa le pagine aperte quando qualcosa nel cervello cambia (raggruppando le modifiche vicine). */
function watchBrain() {
  let pending: NodeJS.Timeout | undefined
  const later = () => {
    clearTimeout(pending)
    pending = setTimeout(() => notify('brain'), 400)
  }
  try {
    fss.watch(BRAIN, { recursive: true }, (_type, name) => {
      // Gli eventi di opencode hanno il loro canale (l'ufficio) e il registro delle corse il suo: non sono note cambiate.
      // La biblioteca la scrive il sito stesso: non sono note cambiate, e ogni scrittura ricalcolerebbe il grafo e avviserebbe le pagine.
      if (name?.startsWith('.eventi') || name?.startsWith('.indice') || name?.startsWith('.storico') || name?.replaceAll('\\', '/').startsWith('sistema/biblioteca')) return
      void indicePromise?.then(i => i.touch(), () => undefined)
      grafoInCache.svuota()
      later()
    })
  } catch {
    // Senza osservazione la pagina si aggiorna lo stesso dopo ogni modifica fatta da lei.
  }
  try {
    // Gli agenti sono file di Claude Code fuori dal cervello: chi li cambia altrove li vede cambiare anche nell'ufficio.
    fss.watch(path.join(CLAUDE_DIR, 'agents'), later)
  } catch {
    // Senza la cartella degli agenti non c'è niente da osservare.
  }
}

/** La porta su cui il server ascolta, dopo `listen`. */
const portOf = (server: http.Server) => (server.address() as net.AddressInfo).port

function start() {
  // Senza le variabili, path.resolve('') darebbe la cartella corrente: meglio non partire.
  // exitCode e non exit(): su Windows lo stdout verso una pipe è asincrono e il messaggio andrebbe perso.
  if (!process.env.AUTOSTRADA_BRAIN || !process.env.AUTOSTRADA_CLAUDE) {
    send({ type: 'error', message: 'mancano AUTOSTRADA_BRAIN o AUTOSTRADA_CLAUDE' })
    process.exitCode = 1
    return
  }
  if (!fss.existsSync(BRAIN)) {
    send({ type: 'error', message: `cervello non trovato: ${BRAIN}` })
    process.exitCode = 1
    return
  }
  const server = http.createServer((req, res) => {
    handle(req, res, portOf(server)).catch(err => {
      const status = err instanceof HttpError ? err.status : 500
      const message = err instanceof HttpError ? err.message : 'errore interno'
      if (!res.headersSent) reply(res, status, { error: message })
      else res.end()
    })
  })
  const port = STANDALONE ? Number(process.env.AUTOSTRADA_PORT) || 47400 : 0
  server.listen(port, '127.0.0.1', () => {
    if (STANDALONE) {
      void listenForCodes(portOf(server))
      listenForApprovals()
    } else send({ type: 'ready', port: portOf(server) })
  })
  watchBrain()
  void aggiornaBiblioteca()
  followOpencodeServer()
  for (const fonte of ['opencode', 'openclaw'] as const) {
    followEventi(BRAIN, fonte, event => {
      if (office.apply(event)) officeChanged()
    })
  }
  if (STANDALONE) return keepAlive()

  // Messaggi dalla mod, una riga JSON alla volta.
  const lines = readline.createInterface({ input: process.stdin })
  lines.on('line', line => fromMod(line, send))
  // La mod chiude l'ingresso quando la sessione finisce o la mod si ricarica.
  process.stdin.on('end', () => process.exit(0))

  // Rete di sicurezza: se Claude Code muore senza chiudere, il server se ne va comunque.
  if (Number.isInteger(CLAUDE_PID) && CLAUDE_PID > 0) {
    setInterval(() => {
      try {
        process.kill(CLAUDE_PID, 0)
      } catch {
        process.exit(0)
      }
    }, 2000).unref()
  }
  keepAlive()
}

/** Quanto una richiesta di permesso di una sessione nel terminale resta sul sito: un po' meno dei 30 s della mod, così un clic all'ultimo istante non vale mentre il terminale chiede già. */
const ATTESA_PERMESSO_MS = 28_000
const PERMESSO_ID = /^[A-Za-z0-9_-]{1,40}$/

/**
 * Una richiesta di permesso di una sessione di Claude Code nel terminale: va tra le approvazioni del sito. Allo scadere si toglie
 * e basta (`lascia`): la domanda resta al terminale. Solo la risposta dell'utente torna alla mod.
 */
function permessoDaMod(message: Json, answer: (message: Json) => void, sessione: string) {
  const { id, strumento, etichetta, agente } = message as Record<string, unknown>
  if (typeof id !== 'string' || !PERMESSO_ID.test(id) || typeof strumento !== 'string' || typeof etichetta !== 'string') return
  approvals.add({
    key: `sessione:${sessione}:${id}`,
    fonte: 'claude',
    agente: typeof agente === 'string' && agente !== '' ? agente : 'claude',
    strumento,
    etichetta,
    allaScadenza: 'lascia',
    ttlMs: ATTESA_PERMESSO_MS,
    rispondi: decision => answer({ type: 'permesso-esito', id, decision }),
  })
}

/**
 * Una riga della mod (da stdin o dal socket delle sessioni). Solo comandi noti; `answer` risponde a chi l'ha mandata.
 * Catalogo, agenti in corso e skill valgono solo dalla sessione `corrente` (la più recente): è lei che riceve le azioni del
 * sito, quindi il sito deve mostrare i suoi. Eventi dell'ufficio, avvisi e codici d'ingresso valgono da tutte. Le richieste
 * di permesso sono della `sessione` che le manda: solo lei le toglie, e la scelta torna solo a lei.
 */
function fromMod(line: string, answer: (message: Json) => void, corrente = true, sessione = 'stdin') {
  let message
  try {
    message = JSON.parse(line)
  } catch {
    return
  }
  if (message?.type === 'code') answer({ type: 'code', code: newCode() })
  else if (message?.type === 'permesso') permessoDaMod(message, answer, sessione)
  else if (message?.type === 'permesso-fine' && typeof message.id === 'string') approvals.forget(`sessione:${sessione}:${message.id}`)
  else if (!corrente && ['catalog', 'running', 'skills'].includes(message?.type)) return
  else if (message?.type === 'catalog') {
    const note = typeof message.message === 'string' ? message.message : ''
    const { type, message: _m, ok, ...state } = message
    catalog = { state, message: note, ok: ok !== false, seq: catalog.seq + (note === '' ? 0 : 1) }
    notify('catalog')
  } else if (message?.type === 'running' && Array.isArray(message.running) && catalog.state !== undefined) {
    catalog = { ...catalog, state: { ...catalog.state, running: message.running } }
    notify('catalog')
  } else if (message?.type === 'notice' && typeof message.text === 'string') {
    notice = { text: message.text.slice(0, 300), ok: message.ok !== false, seq: notice.seq + 1 }
    notify('notice')
  } else if (message?.type === 'skills' && typeof message.state === 'object' && message.state !== null) {
    // `seq` cresce a ogni esito: il sito mostra ogni esito una volta, anche se il testo è uguale al precedente.
    const note = typeof message.message === 'string' ? message.message : ''
    skills = { state: message.state, message: note, ok: message.ok !== false, seq: skills.seq + (note === '' ? 0 : 1) }
    notify('skills')
  } else if (message?.type === 'office' && office.apply(message.event)) officeChanged()
  else if (message?.type === 'office-backlog' && Array.isArray(message.events)) {
    for (const event of message.events.slice(-1000)) office.apply(event)
    officeChanged()
  }
}

/**
 * Il socket delle sessioni: ogni collegamento è una sessione di Claude Code (con `ponte.mjs`). Riceve subito `ready` con la
 * porta, poi parla come su stdin e stdout. Le richieste del sito vanno all'ultima sessione collegata; quando se ne va
 * l'ultima, catalogo e skill tornano "non pronti" (non c'è più chi li aggiorna).
 */
function listenForMods(port: number) {
  // Senza il socket delle sessioni il sito resta acceso: ogni sessione avvia allora un sito suo, come prima.
  const fail = (why: string) => process.stderr.write(`il socket delle sessioni non parte (${why.slice(0, 200)})\n`)
  try {
    liberaSocket(MOD_SOCKET)
  } catch (err) {
    return fail(err instanceof Error ? err.message : 'errore')
  }
  let contatore = 0
  const server = net.createServer(conn => {
    conn.on('error', () => undefined)
    mods.push(conn)
    const sessione = String(++contatore)
    /** Le richieste di permesso aperte da questa sessione: se se ne va, si tolgono (le decide il suo terminale). */
    const permessi = new Set<string>()
    conn.setEncoding('utf8')
    let buffer = ''
    conn.on('data', (chunk: string) => {
      buffer += chunk
      for (let newline = buffer.indexOf('\n'); newline >= 0; newline = buffer.indexOf('\n')) {
        const line = buffer.slice(0, newline)
        buffer = buffer.slice(newline + 1)
        try {
          const visto = JSON.parse(line) as { type?: unknown; id?: unknown }
          if (visto?.type === 'permesso' && typeof visto.id === 'string') permessi.add(visto.id)
        } catch {
          // fromMod ignora le righe non JSON.
        }
        fromMod(line, message => conn.write(`${JSON.stringify(message)}\n`), conn === mods.at(-1), sessione)
      }
      if (buffer.length > MAX_MOD_LINE) conn.destroy()
    })
    conn.on('close', () => {
      for (const id of permessi) approvals.forget(`sessione:${sessione}:${id}`)
      const eraCorrente = conn === mods.at(-1)
      mods.splice(mods.indexOf(conn), 1)
      if (!eraCorrente) return
      // Il catalogo era della sessione andata via: si toglie, e la sessione che diventa corrente (se c'è) rimanda i suoi.
      catalog = { state: undefined, message: '', ok: true, seq: catalog.seq }
      skills = { state: undefined, message: '', ok: true, seq: skills.seq }
      notify('catalog')
      notify('skills')
      const nuova = mods.at(-1)
      if (nuova !== undefined) for (const type of ['catalog', 'skills']) nuova.write(`${JSON.stringify({ type })}\n`)
    })
    conn.write(`${JSON.stringify({ type: 'ready', port })}\n`)
  })
  let owned = false
  const previous = process.umask(0o177)
  server.on('error', err => {
    // Senza ascolto l'umask stretta resterebbe al processo: le cartelle create dopo non si potrebbero aprire.
    process.umask(previous)
    fail(err.message)
  })
  server.listen(MOD_SOCKET, () => {
    process.umask(previous)
    owned = true
  })
  process.on('exit', () => {
    if (owned) fss.rmSync(MOD_SOCKET, { force: true })
  })
}

/** Il socket dei codici d'ingresso: solo chi può aprirlo (il tuo utente, permessi 600) ottiene un link. */
async function listenForCodes(port: number) {
  // Un altro sito vivo su questo socket non si spodesta: senza il socket dei codici nessuno entra, quindi non si parte.
  const fail = (why: string) => {
    process.stderr.write(`il socket dei codici non parte (${why.slice(0, 200)})\n`)
    process.exit(1)
  }
  try {
    await prenotaSocket(SOCKET)
    if (await inUso(SOCKET)) return fail('un altro sito ascolta già su questo socket')
    liberaSocket(SOCKET)
  } catch (err) {
    return fail(err instanceof Error ? err.message : 'errore')
  }
  const socket = net.createServer(conn => {
    // Un client che se ne va subito non deve far cadere il server.
    conn.on('error', () => undefined)
    conn.end(`${JSON.stringify({ code: newCode(), port })}\n`)
  })
  socket.on('error', err => fail(err.message))
  // Il socket nasce già privato: nessuna finestra in cui un altro utente possa aprirlo.
  let owned = false
  const previous = process.umask(0o177)
  socket.listen(SOCKET, () => {
    process.umask(previous)
    owned = true
    // Il socket delle sessioni lo apre solo chi tiene quello dei codici: due siti non se lo contendono.
    listenForMods(port)
  })
  process.on('exit', () => {
    if (owned) fss.rmSync(SOCKET, { force: true })
  })
  for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => process.exit(0))
}

/** Il socket delle approvazioni (permessi 600). Quando il sito si ferma, le corse in corso muoiono con lui: nessuna resta senza qualcuno che le controlli. */
function listenForApprovals() {
  esecuzione.ascolta().catch((err: unknown) => {
    motivoCorse = `il socket delle approvazioni non parte (${err instanceof Error ? err.message.slice(0, 200) : 'errore'})`
  })
  process.on('exit', () => {
    esecuzione.fermaTutte()
    esecuzione.chiudi()
  })
}

/** La password del servizio opencode sta nel suo file di configurazione (permessi 600), mai altrove. `AUTOSTRADA_OPENCODE_URL=` vuoto lo esclude. */
function followOpencodeServer() {
  const base = process.env.AUTOSTRADA_OPENCODE_URL ?? OPENCODE_URL
  if (base === '') return
  const file = process.env.AUTOSTRADA_OPENCODE_SERVICE ?? path.join(piattaforma.cartelle.configOpencode(), 'service.json')
  let password: string | undefined
  try {
    const { password: value } = JSON.parse(fss.readFileSync(file, 'utf8')) as { password?: unknown }
    if (typeof value === 'string' && value !== '') password = value
  } catch {
    // Nessun file: il servizio gira senza password, oppure non c'è.
  }
  const follower = followOpencodePermissions({ approvals, password, base })
  process.on('exit', () => follower.stop())
}

function keepAlive() {
  // Tiene viva la connessione e fa addormentare gli agenti fermi da un po' (lo stato dipende dal tempo).
  setInterval(() => {
    broadcast(': ping\n\n')
    notify('office')
  }, 5_000).unref()
  setInterval(() => void aggiornaBiblioteca(), 60_000).unref()
  setInterval(() => {
    const now = Date.now()
    for (const [code, expires] of codes) if (expires < now) codes.delete(code)
    for (const [token, until] of sessions) if (until < now) sessions.delete(token)
  }, 60_000).unref()
}

start()

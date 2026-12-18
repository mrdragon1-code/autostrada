import type { EngineInterface, Register } from 'claude-code'

import {
  ensureBrain,
  ensureCard,
  harvest,
  indiceBiblioteca,
  isoDay,
  loadNotes,
  newProjects,
  projectFor,
  savePlan,
  systemSection,
  touchActivity,
  userPrompt,
  type Project,
  type Projects,
} from './brain'
import { brainBand } from './band'
import { collegate, relativo } from './grafo'
import { parseFrontmatter, relevant, type Note, type Pick } from './notes'
import { contaAperta, contaDate, fileLetto, leggiRinforzi, leggiUso, pocoUsate, rinforza, type Rinforzi, type UsoNote } from './uso-note'
import { ATTESA_SITO_MS, MAX_ETICHETTA, esitoPermesso, etichettaPermesso } from './permessi'
import { agentDirs, listAgents, parseChange, saveAgent, setField } from './agents'
import { listMcp, listSkills } from './catalog'
import { BACKLOG, MAIN, OLD_REVIEWER_KEY, describeTool, reportText, reviewerModel, stronger, taskLabel, type OfficeEvent } from './office'
import { base, claudeDirFromPluginData, cleanPath, join, norm, projectSlug } from './paths'
import { entryUrl, nextAction, openBrowser, openFolder, pumpSite, startSite, stopSite, tellSite, type ServerMessage, type Site } from './site'
import {
  SETTINGS_KEY,
  addSignal,
  approve,
  learn,
  managedSkills,
  parseSettings,
  readRegistry,
  recordUse,
  reject,
  skillsState,
  undo,
  type Outcome,
  type SkillPaths,
} from './skills'

/** Ogni quanto la mod ricopia la memoria nativa e rilegge il cervello. */
const TICK_MS = 30_000
/** Le origini di un prompt scritto da una persona: le altre (notifiche, task) non ricevono note. */
const USER_ORIGINS = new Set(['composer', 'sdk', 'bridge'])
/** I subagent che ricevono le note. Il ricercatore no: lavora sul web e non deve portarci fuori il progetto. */
const NOTE_AGENTS = new Set(['pianificatore', 'revisore'])
const COMMAND = 'cervello'
const LEARN_COMMAND = 'impara'
/** I comandi che lanciano dei test: l'esito (fallito, poi passato) è un segnale per le skill attive. */
const TEST_COMMAND = /\b(?:(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?test|node\s+--test|pytest|go\s+test|cargo\s+test|vitest|jest|claude\s+plugin\s+test)\b/i
const WRITE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit'])
const SHELL_TOOLS = new Set(['Bash', 'PowerShell'])
/** Nei comandi della shell si controlla solo il testo: ferma gli errori, non chi vuole aggirarlo. */
const GUARDED_WORDS = ['plugins/store', 'plugins/data/autostrada']

interface Ready {
  claudeDir: string
  brain: string
  /** La cartella della sessione: lì si cerca prima il file del revisore. */
  root: string
  project: Project
  projects: Projects
  skills: SkillPaths
}

/** Stato della mod: riparte da capo a ogni ricarica, che ferma anche il timer. */
interface State {
  ready: Ready | undefined
  /**
   * Le cartelle in cui Claude non scrive: i dati del plugin e lo store dei plugin, che tiene la scelta
   * del modello del revisore. Ne resta la coda (`.claude/plugins/store`), pulita con `cleanPath`, che si
   * cerca ovunque nel percorso: così vale anche per `~/…` e per i percorsi relativi. Impostate appena
   * si conoscono, anche se poi l'avvio del cervello fallisce.
   */
  guarded: string[]
  /** Come `guarded`, per le skill protette: quelle gestite dal plugin, o tutta la cartella se lo chiedi nel sito. */
  skillGuard: string[]
  /** Le skill dell'utente usate dall'ultimo prompt della persona: a loro vanno i segnali. */
  activeSkills: Set<string>
  /** L'ultimo comando di test è fallito: se il prossimo passa, è un test riparato. */
  lastTestFailed: boolean
  /** I revisori in corso: le skill attive quando sono partiti e quante modifiche hanno fatto. */
  reviewers: Map<string, { skills: string[]; edits: number }>
  /** La coda delle scritture sulle skill: una alla volta, anche fra /impara, sito e segnali. */
  skillTurn: Promise<void>
  notes: Note[]
  section: string
  /** Le note già date in questa conversazione: non si ripetono fino a /clear o alla compattazione. */
  given: Set<string>
  /** Le note collegate già indicate come puntatori in questa conversazione: non si ripetono, e non si contano nell'uso. */
  indicate: Set<string>
  /** Le note date in questa conversazione che Claude ha già aperto: ognuna conta una volta. */
  aperteQui: Set<string>
  /** Quante volte ogni nota è stata data e aperta (store del plugin): la selezione impara quali servono. */
  uso: UsoNote
  /** I legami tra note che l'uso ha rinforzato: un puntatore aperto rinforza il legame con le note per cui era stato indicato. */
  rinforzi: Rinforzi
  /** Per ogni puntatore indicato in questa conversazione, le note scelte per cui lo era. */
  indicateDa: Map<string, readonly string[]>
  /** I puntatori già aperti in questa conversazione: ognuno rinforza una volta. */
  rinforzateQui: Set<string>
  /** La coda dei salvataggi di `uso` e `rinforzi`: uno alla volta. */
  usoTurn: Promise<void>
  /** Le richieste di permesso in attesa di una scelta dal sito: id → il sito a cui è andata e chi aspetta (undefined: decide il terminale). */
  permessi: Map<string, { site: Site; risolvi: (decision: 'once' | 'reject' | undefined) => void }>
  /** Il numero dell'ultima richiesta di permesso mandata al sito. */
  permessiN: number
  /** Ultima modifica già copiata di ogni nota della memoria nativa. */
  seen: Map<string, number>
  cache: Map<string, { mtimeMs: number; note: Note }>
  injectedChars: number
  /** Il sito locale, avviato al primo /cervello e chiuso con la sessione. */
  site: Site | undefined
  /** Gli ultimi eventi degli agenti, per il sito che si apre dopo. */
  office: OfficeEvent[]
  /** La coda delle aperture del sito: una alla volta, anche fra /cervello e il pulsante, per non avviare due server. */
  siteTurn: Promise<void>
  /** Il pulsante "Apri il sito" della riga sopra il prompt ha già una richiesta in corso. */
  isOpening: boolean
}

const message = (err: unknown) => (err instanceof Error ? err.message : String(err))

async function refresh($: EngineInterface, s: State, r: Ready) {
  await harvest($, r.claudeDir, r.projects, s.seen)
  s.notes = await loadNotes($, r.brain, s.cache)
  s.section = systemSection(r.brain, r.project, await userPrompt($, r.brain), await $.fs.exists(indiceBiblioteca(r.brain)))
}

/** Registra un evento dell'ufficio e lo manda al sito, se è aperto. */
function emit($: EngineInterface, s: State, event: OfficeEvent) {
  s.office.push(event)
  if (s.office.length > BACKLOG) s.office.splice(0, s.office.length - BACKLOG)
  if (s.site) tellSite($, s.site, { type: 'office', event })
}

/** La chiave dello store con i conteggi d'uso delle note iniettate. */
const USO_KEY = 'uso-note'
/** La chiave dello store con i legami rinforzati dall'uso. */
const RINFORZI_KEY = 'rinforzo-note'

/**
 * Applica un cambiamento a un registro dello store (i conteggi d'uso, i rinforzi) e lo salva, uno alla volta. Prima di scrivere rilegge lo
 * store e riapplica lì il cambiamento: con due sessioni aperte insieme i dati dell'altra non si perdono. Un errore dello store non ferma niente.
 */
function salvaRegistro<T>($: EngineInterface, s: State, chiave: string, leggi: (raw: unknown) => T, tieni: (valore: T) => void, corrente: T, cambia: (valore: T) => T) {
  tieni(cambia(corrente))
  s.usoTurn = s.usoTurn
    .then(async () => {
      // Se lo store non si legge non si scrive: si butterebbe via ciò che c'è. Il cambiamento resta in memoria per questa sessione.
      const letto = await $.store.get(chiave).then(valore => ({ valore }), () => undefined)
      if (letto === undefined) return
      const aggiornato = cambia(leggi(letto.valore))
      await $.store.set(chiave, aggiornato)
      tieni(aggiornato)
    })
    .catch(() => undefined)
}

const salvaUso = ($: EngineInterface, s: State, cambia: (uso: UsoNote) => UsoNote) =>
  salvaRegistro($, s, USO_KEY, leggiUso, v => { s.uso = v }, s.uso, cambia)
const salvaRinforzi = ($: EngineInterface, s: State, cambia: (rinforzi: Rinforzi) => Rinforzi) =>
  salvaRegistro($, s, RINFORZI_KEY, leggiRinforzi, v => { s.rinforzi = v }, s.rinforzi, cambia)

/**
 * Le note pertinenti a un prompt della persona, tenendo conto di quelle poco usate; quelle scelte si contano come date.
 * Sotto, come puntatori, le note collegate a quelle scelte (non contate: si ricordano solo per non ripeterle).
 */
function scegliNote($: EngineInterface, s: State, r: Ready, text: string, skip: ReadonlySet<string>): Pick | undefined {
  const pick = relevant(s.notes, r.project.name, text, skip, pocoUsate(s.uso))
  if (!pick) return undefined
  const esistenti = new Set(s.notes.map(n => n.path))
  salvaUso($, s, uso => contaDate(uso, pick.paths, esistenti))
  const vicine = collegate(s.notes, r.brain, pick.paths, new Set([...skip, ...s.indicate]), s.rinforzi)
  if (!vicine) return pick
  for (const path of vicine.paths) {
    s.indicate.add(path)
    s.indicateDa.set(path, pick.paths)
  }
  return { text: `${pick.text}\n${vicine.text}`, paths: pick.paths }
}

/** La chiave dello store con l'interruttore "Apri il sito all'avvio": assente vale acceso. */
const AUTOSTART_KEY = 'apri-all-avvio'
const autostartOn = async ($: EngineInterface) => (await $.store.get(AUTOSTART_KEY).catch(() => undefined)) !== false

/**
 * La versione 0.1 teneva nello store il modello del revisore scelto nel sito. Ora vale il frontmatter:
 * una scelta più forte di quello scritto nel file ci passa, una volta; poi la chiave si toglie.
 */
async function migrateReviewer($: EngineInterface, r: Ready) {
  const old = await $.store.get(OLD_REVIEWER_KEY).catch(() => undefined)
  if (old === undefined) return
  if (old === 'sonnet' || old === 'opus' || old === 'fable') {
    const path = join(r.claudeDir, 'agents', 'revisore.md')
    const stat = await $.fs.stat(path).catch(() => undefined)
    if (stat && stat.kind === 'file' && !stat.isLink && stat.version !== undefined) {
      const text = await $.fs.read(path)
      const own = parseFrontmatter(text).fields.model
      const model = own === undefined || own === '' || own === 'inherit' ? old : stronger(own, old)
      const next = model === own ? undefined : setField(text, 'model', model ?? old)
      if (next !== undefined) await $.fs.write(path, next, { ifVersion: stat.version })
    }
  }
  await $.store.delete(OLD_REVIEWER_KEY).catch(() => undefined)
}

/** Le cartelle che il sito può far aprire: solo questi nomi, mai un percorso mandato dal sito. */
function folderOf(r: Ready, id: string): string | undefined {
  const folders: Record<string, string> = {
    cervello: r.brain,
    sistema: join(r.brain, 'sistema'),
    progetto: r.root,
    scheda: r.project.dir,
    skill: join(r.claudeDir, 'skills'),
    agenti: join(r.claudeDir, 'agents'),
  }
  return Object.hasOwn(folders, id) ? folders[id] : undefined
}

/** Il `model` del frontmatter dell'agente: prima quello del progetto, poi quello dell'utente. */
async function agentModel($: EngineInterface, r: Ready, name: string): Promise<string | undefined> {
  for (const dir of [join(r.root, '.claude', 'agents'), join(r.claudeDir, 'agents')]) {
    const text = await $.fs.read(join(dir, `${name}.md`)).catch(() => undefined)
    if (text !== undefined) return parseFrontmatter(text).fields.model || undefined
  }
  return undefined
}

/** Gli ultimi `n` nomi di un percorso pulito: `tail('C:/u/.claude/plugins/store', 3)` è `.claude/plugins/store`. */
const tail = (path: string, n: number) => cleanPath(path).split('/').filter(Boolean).slice(-n).join('/')

/** Se Claude prova a toccare le cartelle protette: scrivendo un file, o nominandole in un comando. */
function touchesGuarded(s: State, tool: string, input: Record<string, unknown>) {
  if (WRITE_TOOLS.has(tool)) {
    const file = `/${cleanPath(String(input.file_path ?? input.notebook_path ?? ''))}/`
    return [...s.guarded, ...s.skillGuard].some(tail => file.includes(`/${tail}/`))
  }
  if (SHELL_TOOLS.has(tool)) {
    const command = String(input.command ?? '').replace(/\\/g, '/').toLowerCase()
    return (s.guarded.length > 0 && GUARDED_WORDS.some(word => command.includes(word))) || s.skillGuard.some(word => command.includes(word))
  }
  return false
}

async function learnSettings($: EngineInterface) {
  return parseSettings(await $.store.get(SETTINGS_KEY).catch(() => undefined))
}

/** Le skill da proteggere: tutta `~/.claude/skills` se lo chiedi nel sito, se no quelle installate dal plugin. */
async function updateSkillGuard($: EngineInterface, s: State, claudeDir: string, paths: SkillPaths) {
  const skills = join(claudeDir, 'skills')
  if ((await learnSettings($)).protectAll) s.skillGuard = [tail(skills, 2)]
  else s.skillGuard = managedSkills(await readRegistry($, paths)).map(name => tail(join(skills, name), 3))
}

/** Aspetta il proprio turno in una coda (le skill, o l'apertura del sito); risponde la funzione che lo lascia al prossimo. */
async function takeTurn(s: State, queue: 'skillTurn' | 'siteTurn' = 'skillTurn'): Promise<() => void> {
  const previous = s[queue]
  let release = () => {}
  s[queue] = new Promise<void>(resolve => {
    release = resolve
  })
  await previous
  return release
}

/** Gli agenti di questa sessione, per l'Ufficio: modello ed effort con cui girano davvero. */
async function runningAgents($: EngineInterface) {
  const agents = await $.agent.list().catch(() => [])
  return agents.map(a => ({
    id: a.id,
    type: a.type,
    label: taskLabel(a.description || a.label),
    model: a.model ?? '',
    effort: a.effort === undefined ? '' : String(a.effort),
    status: a.taskStatus,
    startTime: a.startTime,
  }))
}

/** Manda al sito il catalogo: tutte le skill, gli MCP collegati, i subagent e gli agenti di questa sessione. */
async function sendCatalog($: EngineInterface, s: State, r: Ready, note?: Outcome) {
  if (!s.site) return
  const [skills, mcp, agents, running, autostart] = await Promise.all([
    listSkills($, r.claudeDir, r.root),
    listMcp($),
    listAgents($, agentDirs(r.claudeDir, r.root)),
    runningAgents($),
    autostartOn($),
  ])
  tellSite($, s.site, { type: 'catalog', skills, mcp, agents, running, autostart, ...(note === undefined ? {} : { message: note.text, ok: note.ok }) })
}

/** Manda al sito solo gli agenti in corso: dopo ogni partenza e ogni report. */
async function sendRunning($: EngineInterface, s: State) {
  if (s.site) tellSite($, s.site, { type: 'running', running: await runningAgents($) })
}

/** Manda al sito lo stato delle skill, con l'esito dell'ultima azione. */
async function sendSkills($: EngineInterface, s: State, r: Ready, note?: Outcome) {
  if (!s.site) return
  const state = await skillsState($, r.skills, await learnSettings($), await $.clock.now())
  tellSite($, s.site, { type: 'skills', state, ...(note === undefined ? {} : { message: note.text, ok: note.ok }) })
}

const field = (m: ServerMessage, name: string) => (typeof m[name] === 'string' ? (m[name] as string) : '')

/** Una richiesta del sito: solo i tipi noti, con i campi controllati qui e in skills.ts. Le skill una alla volta. */
async function handleAction($: EngineInterface, s: State, r: Ready, m: ServerMessage) {
  if (m.type === 'open-folder') {
    const path = folderOf(r, field(m, 'id'))
    const stat = path === undefined ? undefined : await $.fs.stat(path).catch(() => undefined)
    // Una cartella che non c'è non si "apre": il gestore file mostrerebbe un'altra cartella.
    const text =
      path === undefined
        ? 'Cartella sconosciuta.'
        : stat?.kind !== 'dir'
          ? `La cartella non esiste ancora: ${path}`
          : (await openFolder($, path))
            ? `Aperta: ${path}`
            : `Non sono riuscito ad aprire ${path}`
    if (s.site) tellSite($, s.site, { type: 'notice', ok: text.startsWith('Aperta'), text })
    return
  }
  if (m.type === 'catalog') return sendCatalog($, s, r)
  // Il sito acceso da solo chiede di nuovo lo stato delle skill quando questa sessione diventa quella corrente.
  if (m.type === 'skills') return showSkills($, s, r)
  if (m.type === 'autostart') {
    await $.store.set(AUTOSTART_KEY, m.on !== false)
    return sendCatalog($, s, r)
  }
  const release = await takeTurn(s)
  try {
    await skillAction($, s, r, m)
  } catch (err) {
    await sendSkills($, s, r, { ok: false, text: `Errore: ${message(err)}` }).catch(() => undefined)
  } finally {
    release()
  }
}

async function skillAction($: EngineInterface, s: State, r: Ready, m: ServerMessage) {
  const now = await $.clock.now()
  switch (m.type) {
    case 'agent-save': {
      const change = parseChange(m.change)
      const note = change === undefined ? { ok: false, text: 'Richiesta non valida per il subagent.' } : await saveAgent($, agentDirs(r.claudeDir, r.root), change)
      return sendCatalog($, s, r, note)
    }
    case 'skill-settings':
      await $.store.set(SETTINGS_KEY, parseSettings(m.settings))
      await updateSkillGuard($, s, r.claudeDir, r.skills)
      return sendSkills($, s, r, { ok: true, text: 'Impostazioni delle skill salvate.' })
    case 'skill-correction': {
      const text = field(m, 'text').trim()
      if (text === '') return sendSkills($, s, r, { ok: false, text: 'La correzione è vuota.' })
      await addSignal($, r.skills, { skill: field(m, 'skill'), kind: 'correzione', text }, now)
      return sendSkills($, s, r, { ok: true, text: `Correzione salvata per "${field(m, 'skill')}".` })
    }
    case 'skill-learn':
      return sendSkills($, s, r, await learn($, r.skills, await learnSettings($), field(m, 'skill'), now))
    case 'skill-approve': {
      const note = await approve($, r.skills, field(m, 'id'), field(m, 'hash'), now)
      await updateSkillGuard($, s, r.claudeDir, r.skills)
      return sendSkills($, s, r, note)
    }
    case 'skill-reject':
      return sendSkills($, s, r, await reject($, r.skills, field(m, 'id')))
    case 'skill-undo':
      return sendSkills($, s, r, await undo($, r.skills, field(m, 'id'), now))
  }
}

/**
 * Smista le richieste del sito finché resta acceso, una dopo l'altra; un errore su una richiesta non ferma le altre.
 * Le scelte sui permessi passano subito, senza aspettare un'azione lenta (una proposta di skill chiede a un modello).
 * Quando il sito si chiude, le richieste di permesso mandate a lui tornano subito al terminale.
 */
async function serveSite($: EngineInterface, s: State, r: Ready, site: Site) {
  let coda: Promise<unknown> = Promise.resolve()
  for (;;) {
    const m = await nextAction(site)
    if (m === undefined) break
    if (m.type === 'permesso-esito') {
      const attesa = s.permessi.get(field(m, 'id'))
      const decision = esitoPermesso(m.decision)
      if (attesa?.site === site && decision !== undefined) attesa.risolvi(decision)
      continue
    }
    coda = coda.then(() => handleAction($, s, r, m)).catch(() => undefined)
  }
  for (const attesa of s.permessi.values()) if (attesa.site === site) attesa.risolvi(undefined)
}

/** Un segnale per ogni skill attiva, in coda con le altre scritture; un errore di scrittura non ferma lo strumento. */
async function signalActive($: EngineInterface, s: State, kind: 'test' | 'revisore', skills: readonly string[], n: number) {
  const r = s.ready
  if (!r || skills.length === 0) return
  const turn = takeTurn(s)
  const now = await $.clock.now()
  const release = await turn
  try {
    for (const skill of skills) await addSignal($, r.skills, { skill, kind, n }, now).catch(() => undefined)
  } finally {
    release()
  }
}

/** Un uso della skill, in coda con le altre scritture. */
async function noteUse($: EngineInterface, s: State, r: Ready, skill: string) {
  const turn = takeTurn(s)
  const now = await $.clock.now()
  const release = await turn
  try {
    await recordUse($, r.skills, skill, now)
  } finally {
    release()
  }
}

/** Manda al sito lo stato delle skill, in coda: `skillsState` può scrivere `uso.json`. */
async function showSkills($: EngineInterface, s: State, r: Ready) {
  const release = await takeTurn(s)
  try {
    await sendSkills($, s, r)
  } finally {
    release()
  }
}

/** /impara: la stessa proposta del sito, in coda con le altre azioni. */
async function learnNow($: EngineInterface, s: State, r: Ready, skill: string): Promise<Outcome> {
  const now = await $.clock.now()
  const release = await takeTurn(s)
  try {
    const outcome = await learn($, r.skills, await learnSettings($), skill, now)
    await sendSkills($, s, r).catch(() => undefined)
    return outcome
  } finally {
    release()
  }
}

/** Apre il sito: avvia il server se serve (o se è morto) e risponde un indirizzo d'ingresso nuovo. */
async function openSite($: EngineInterface, s: State, r: Ready): Promise<string> {
  const release = await takeTurn(s, 'siteTurn')
  try {
    if (s.site && !s.site.isClosed) {
      try {
        return await entryUrl($, s.site)
      } catch {
        await stopSite($, s.site)
        s.site = undefined
      }
    }
    const site = await startSite($, r.brain, r.claudeDir)
    s.site = site
    void pumpSite($, site)
    void serveSite($, s, r, site)
    void sendCatalog($, s, r).catch(() => undefined)
    tellSite($, site, { type: 'office-backlog', events: s.office })
    // Lo stato delle skill arriva al sito quando la coda è libera: /cervello non aspetta una proposta in corso.
    void showSkills($, s, r).catch(() => undefined)
    return await entryUrl($, site)
  } finally {
    release()
  }
}

/** Ridisegna la riga del cervello sopra il prompt: i conteggi sono cambiati. */
function showStatus($: EngineInterface) {
  $.ui.invalidate('ui.render')
}

/** Apre il sito nel browser (come /cervello) e risponde il testo per la persona. */
async function openInBrowser($: EngineInterface, s: State, r: Ready): Promise<string> {
  try {
    const url = await openSite($, s, r)
    const opened = await openBrowser($, url)
    const how = opened ? 'Aperto nel browser.' : 'Apri questo indirizzo nel browser.'
    const life = s.site?.isShared ? 'il sito è quello sempre acceso (autostrada-sito), anche dopo questa sessione' : 'il sito resta acceso finché resta aperta questa sessione'
    return `${how}\n${url}\nIl link vale una volta sola, per 5 minuti; ${life}.`
  } catch (err) {
    return `Il sito del cervello non è partito: ${message(err)}`
  }
}

export const register: Register = on => {
  const s: State = {
    ready: undefined,
    guarded: [],
    skillGuard: [],
    activeSkills: new Set(),
    lastTestFailed: false,
    reviewers: new Map(),
    skillTurn: Promise.resolve(),
    notes: [], section: '', given: new Set(), indicate: new Set(), aperteQui: new Set(), uso: {}, rinforzi: {}, indicateDa: new Map(), rinforzateQui: new Set(), usoTurn: Promise.resolve(), permessi: new Map(), permessiN: 0, seen: new Map(), cache: new Map(), injectedChars: 0,
    site: undefined,
    office: [],
    siteTurn: Promise.resolve(),
    isOpening: false,
  }
  let timer: { cancel: () => void } | undefined
  /** Il sito si apre da solo una volta per processo: clear, resume e compact rilanciano session.start. */
  let hasAutoOpened = false
  let isBusy = false
  let generation = 0

  on('session.start', async ($, e, next) => {
    const result = await next(e)
    await $.command.register({ name: COMMAND, description: 'Apre il sito locale del cervello: progetti, note, grafo e prompt di sistema' })
    await $.command.register({ name: LEARN_COMMAND, description: 'Propone una versione migliore di una tua skill, dalle correzioni scritte nel sito' })
    generation += 1
    const current = generation
    timer?.cancel()
    timer = undefined
    s.ready = undefined
    s.given.clear()
    s.indicate.clear()
    s.aperteQui.clear()
    s.indicateDa.clear()
    s.rinforzateQui.clear()
    s.injectedChars = 0

    try {
      const env = await $.process.hookEnv()
      const claudeDir = claudeDirFromPluginData(env.CLAUDE_PLUGIN_DATA ?? '')
      s.guarded = [tail(env.CLAUDE_PLUGIN_DATA ?? '', 4), claudeDir === undefined ? '' : tail(join(claudeDir, 'plugins', 'store'), 3)].filter(dir => dir !== '')
      if (claudeDir === undefined) {
        $.ui.toast('Autostrada: cartella dati del plugin non trovata, il cervello resta spento.')
        return result
      }
      const skills: SkillPaths = { data: norm(env.CLAUDE_PLUGIN_DATA ?? ''), skills: join(claudeDir, 'skills') }
      await updateSkillGuard($, s, claudeDir, skills)
      const brain = join(claudeDir, 'cervello')
      const root = await $.session.root()
      const projects = newProjects(claudeDir, brain)
      const project = await projectFor($, projects, projectSlug(root), root)
      const today = isoDay(await $.clock.now())
      await ensureBrain($, brain)
      await ensureCard($, projects, project, today)
      await touchActivity($, project, today)

      const r: Ready = { claudeDir, brain, root, project, projects, skills }
      await refresh($, s, r)
      s.uso = leggiUso(await $.store.get(USO_KEY).catch(() => undefined))
      s.rinforzi = leggiRinforzi(await $.store.get(RINFORZI_KEY).catch(() => undefined))
      s.ready = r
      showStatus($)
      await migrateReviewer($, r).catch(() => undefined)
      if (e.isInteractive && !hasAutoOpened && (await autostartOn($))) {
        hasAutoOpened = true
        void openInBrowser($, s, r).catch(() => undefined)
      }

      timer = $.clock.every(TICK_MS, () => {
        if (isBusy || current !== generation) return
        isBusy = true
        void refresh($, s, r)
          .then(() => showStatus($))
          .catch(() => undefined)
          .finally(() => {
            isBusy = false
          })
      })
    } catch (err) {
      $.ui.toast(`Autostrada: cervello non disponibile (${message(err)}).`)
    }
    return result
  })

  // Il prompt di sistema: dove sta il cervello e le istruzioni di sistema/prompt.md.
  on('prompt.compose', async ($, e, next) => {
    const result = await next(e)
    if (s.section === '') return result
    return { sections: [...result.sections, { id: 'autostrada:cervello', text: s.section, scope: 'session' as const }] }
  }).catch(($, e, next) => next(e))

  // L'autostrada: a ogni prompt della persona, le note pertinenti non ancora date.
  on('prompt.submit', async ($, e, next) => {
    if (!e.isMeta && e.command === undefined && USER_ORIGINS.has(e.origin.kind)) s.activeSkills.clear()
    if (!s.ready || e.isMeta || e.command !== undefined || !USER_ORIGINS.has(e.origin.kind)) return next(e)
    const pick = scegliNote($, s, s.ready, e.text, s.given)
    if (!pick) return next(e)
    for (const path of pick.paths) {
      s.given.add(path)
      // Una nota scelta da sola non è più un puntatore: aprirla non dice niente sul legame con le note per cui era stata indicata.
      s.indicateDa.delete(path)
    }
    s.injectedChars += pick.text.length
    showStatus($)
    return next({ ...e, context: [...(e.context ?? []), pick.text] })
  }).catch(($, e, next) => next(e))

  // Dopo la compattazione le note date prima non sono più nel contesto.
  on('session.compact', async ($, e, next) => {
    if (e.agentId === undefined) {
      s.given.clear()
      s.indicate.clear()
      s.aperteQui.clear()
      s.indicateDa.clear()
      s.rinforzateQui.clear()
    }
    return next(e)
  })

  // Ai subagent dell'elenco, le note pertinenti al loro incarico; al revisore, il modello scelto nel sito.
  // Ogni agente che parte prende una scrivania nell'ufficio.
  on('agent.spawn', async ($, e, next) => {
    const isFresh = !e.fork && e.resume === undefined && e.workflow === undefined
    let input = e
    if (s.ready && isFresh && NOTE_AGENTS.has(e.subagentType)) {
      // Non si contano come date: un subagent non entra in `given`, quindi le sue aperture non si potrebbero contare e la nota sembrerebbe inutile.
      const pick = relevant(s.notes, s.ready.project.name, e.prompt, undefined, pocoUsate(s.uso))
      if (pick) input = { ...input, prompt: `${input.prompt}\n\n${[pick.text, collegate(s.notes, s.ready.brain, pick.paths, new Set(), s.rinforzi)?.text].filter(Boolean).join('\n')}` }
    }
    if (s.ready && e.subagentType === 'revisore' && !e.fork) {
      // Senza `model` nel file, o con "inherit", il revisore avrebbe il modello della sessione: quello è il minimo.
      const own = await agentModel($, s.ready, e.subagentType)
      const floor = own === undefined || own === 'inherit' ? e.parentModel : own
      const model = reviewerModel(e.model, floor)
      if (model !== undefined && model !== e.model) input = { ...input, model }
    }
    const result = await next(input)
    if (result.agentId !== undefined) {
      emit($, s, {
        kind: 'spawn',
        t: Date.now(),
        agent: result.agentId,
        parent: e.parentAgentId ?? MAIN,
        type: e.subagentType,
        model: result.model ?? '',
        effort: String((await $.agent.list().catch(() => [])).find(a => a.id === result.agentId)?.effort ?? ''),
        label: taskLabel(e.description),
      })
      void sendRunning($, s).catch(() => undefined)
      if (e.subagentType === 'revisore' && s.activeSkills.size > 0) s.reviewers.set(result.agentId, { skills: [...s.activeSkills], edits: 0 })
    }
    return result
  }).catch(($, e, next) => next(e))

  on('agent.report', async ($, e, next) => {
    emit($, s, { kind: 'report', t: Date.now(), agent: e.agentId, type: e.subagentType, status: e.status, text: reportText(e.subagentType, e.text) })
    void sendRunning($, s).catch(() => undefined)
    const reviewer = s.reviewers.get(e.agentId)
    s.reviewers.delete(e.agentId)
    // In background: una proposta in corso non deve fermare il report del revisore.
    if (reviewer && reviewer.edits > 0) void signalActive($, s, 'revisore', reviewer.skills, reviewer.edits).catch(() => undefined)
    return next(e)
  }).catch(($, e, next) => next(e))

  // Le skill dell'utente: quando si usano (per "ferma da 60 giorni") e quali sono attive (per i segnali).
  on('skill.prompt', async ($, e, next) => {
    const result = await next(e)
    if (e.source === 'userSettings' && s.ready) {
      s.activeSkills.add(e.skill)
      void noteUse($, s, s.ready, e.skill).catch(() => undefined)
    }
    return result
  }).catch(($, e, next) => next(e))

  on('turn.start', async ($, e, next) => {
    // Per il Claude principale il modello del turno: nell'Ufficio accanto alla scrivania.
    const model = e.agentId === undefined ? await $.session.model().catch(() => '') : ''
    emit($, s, { kind: 'turn', t: Date.now(), agent: e.agentId ?? MAIN, ...(model === '' ? {} : { model }) })
    return next(e)
  }).catch(($, e, next) => next(e))

  on('turn.complete', async ($, e, next) => {
    emit($, s, { kind: 'turn-end', t: Date.now(), agent: e.agentId ?? MAIN })
    return next(e)
  }).catch(($, e, next) => next(e))

  // Ogni strumento: il monitor della scrivania e i segnali per le skill.
  // Claude non può scrivere i dati del plugin, la scelta del revisore né le skill protette.
  on('tool.call', async ($, e, next) => {
    const input = e as unknown as Record<string, unknown>
    if (touchesGuarded(s, e.tool, input)) {
      return { deny: 'Autostrada: i dati del plugin, la scelta del modello del revisore e le skill protette si cambiano solo dal sito /cervello.' }
    }
    // Una nota data in questa conversazione e poi aperta è servita: la selezione lo ricorda.
    const letto = e.tool === 'Read' ? fileLetto(input) : undefined
    if (letto !== undefined && s.given.has(letto) && !s.aperteQui.has(letto)) {
      s.aperteQui.add(letto)
      salvaUso($, s, uso => contaAperta(uso, letto))
    }
    // Un puntatore aperto è servito: il legame con le note per cui era stato indicato si rinforza, una volta per conversazione.
    // Solo se lo apre la conversazione principale: il puntatore è stato indicato a lei, non a un subagent.
    const semi = letto === undefined || e.agentId !== undefined ? undefined : s.indicateDa.get(letto)
    if (letto !== undefined && semi !== undefined && s.ready !== undefined && !s.rinforzateQui.has(letto)) {
      s.rinforzateQui.add(letto)
      const { brain } = s.ready
      const ora = Date.now()
      salvaRinforzi($, s, rinforzi => semi.reduce((dopo, seme) => rinforza(dopo, relativo(brain, seme), relativo(brain, letto), ora), rinforzi))
    }
    const agent = e.agentId ?? MAIN
    const id = e.tool_use_id
    emit($, s, { kind: 'tool', t: Date.now(), agent, id, label: describeTool(e.tool, input) })
    const ran = await next(e)
    const ok = ran.deny === undefined && ran.isError !== true
    emit($, s, { kind: 'tool-end', t: Date.now(), agent, id, ok })
    if (ran.deny === undefined && SHELL_TOOLS.has(e.tool) && TEST_COMMAND.test(String(input.command ?? ''))) {
      if (s.lastTestFailed && ok) void signalActive($, s, 'test', [...s.activeSkills], 1).catch(() => undefined)
      s.lastTestFailed = !ok
    }
    const reviewer = e.agentId === undefined ? undefined : s.reviewers.get(e.agentId)
    if (reviewer && ok && WRITE_TOOLS.has(e.tool)) reviewer.edits += 1
    return ran
  }).catch(($, e, next) => next(e))

  // Le richieste di permesso: prima il sito (se è aperto), per ATTESA_SITO_MS; senza una scelta lì, il terminale come sempre.
  on('classic.PermissionRequest', async ($, e, next) => {
    const site = s.site
    const etichetta = etichettaPermesso(e.tool_name, e.tool_input)
    if (!site || site.isClosed || etichetta.length > MAX_ETICHETTA) return next(e)
    const id = `p${(s.permessiN += 1)}`
    const scelta = new Promise<'once' | 'reject' | undefined>(risolvi => s.permessi.set(id, { site, risolvi }))
    tellSite($, site, { type: 'permesso', id, strumento: e.tool_name, etichetta, agente: e.agent_type ?? '' })
    const decision = await Promise.race([scelta, $.clock.sleep(ATTESA_SITO_MS).then(() => undefined)])
    s.permessi.delete(id)
    if (decision === undefined) {
      if (!site.isClosed) tellSite($, site, { type: 'permesso-fine', id })
      return next(e)
    }
    return { decision: decision === 'once' ? { behavior: 'allow' as const } : { behavior: 'deny' as const, message: 'Rifiutato dal sito di Autostrada.' } }
  }).catch(($, e, next) => next(e))

  // Un piano approvato finisce nel cervello, in piani/ del progetto.
  on('tool.call', { tool: 'ExitPlanMode' }, async ($, e, next) => {
    const ran = await next(e)
    if (!s.ready || e.agentId !== undefined || ran.deny !== undefined || ran.isError) return ran
    const plan = (ran.result as { plan?: unknown } | undefined)?.plan
    if (typeof plan !== 'string' || plan.trim() === '') return ran
    try {
      const path = await savePlan($, s.ready.project, plan, await $.clock.now())
      $.ui.toast(`Piano salvato nel cervello: ${base(path)}`)
    } catch (err) {
      $.ui.toast(`Autostrada: piano non salvato (${message(err)}).`)
    }
    return ran
  })

  on('command.run', { command: COMMAND }, async ($, e) => {
    if (!s.ready) return { text: 'Il cervello è spento in questa sessione: guarda il messaggio mostrato all avvio.' }
    return { text: await openInBrowser($, s, s.ready) }
  }).catch(() => ({ text: 'Il sito del cervello non è partito per un errore inatteso.' }))

  // La riga sopra il prompt, visibile dall'avvio: conteggi del cervello e il pulsante che apre il sito.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const r = s.ready
    if (!r || e.props.hasSurvey) return next(e)
    const open = () => {
      if (s.isOpening) return
      s.isOpening = true
      showStatus($)
      void openInBrowser($, s, r)
        .then(text => $.ui.toast(text.split('\n').slice(0, 2).join(' ')))
        .catch(() => undefined)
        .finally(() => {
          s.isOpening = false
          showStatus($)
        })
    }
    return brainBand($, e, { notes: s.notes.length, injectedChars: s.injectedChars, isOpening: s.isOpening }, open)
  }).catch(($, e, next) => next(e))

  // /impara <skill>: una proposta dalle correzioni scritte nel sito.
  on('command.run', { command: LEARN_COMMAND }, async ($, e) => {
    if (!s.ready) return { text: 'Il cervello è spento in questa sessione: guarda il messaggio mostrato all avvio.' }
    const skill = e.args.trim()
    if (skill === '') return { text: 'Scrivi quale skill: /impara <nome>. Le correzioni si scrivono nel sito, scheda Skill.' }
    return { text: (await learnNow($, s, s.ready, skill)).text }
  }).catch(() => ({ text: 'La proposta non è partita per un errore inatteso.' }))
}

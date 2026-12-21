// Il lancio di `claude -p` dal sito: con quali credenziali, in quale ambiente, con quali opzioni.
// Tutto qui è puro (tranne `statoProfilo`, che chiede a `claude auth status`): si prova a fondo senza avviare nulla.
// Regole fisse:
//  - l'ambiente del processo si costruisce da zero con una lista bianca: niente ANTHROPIC_*, CLAUDE_CODE_* o USE_* ereditati;
//  - ogni profilo ha la sua cartella di configurazione: un profilo con chiave non ricade mai sul login del piano Pro;
//  - la chiave non passa da argv né da env: Claude Code la legge con `apiKeyHelper`, un `cat` del file;
//  - ogni richiesta di permesso va al sito (hook) e senza risposta è negata; Bash gira nel sandbox, senza rete (`strictAllowlist`
//    con l'elenco vuoto) e legge e scrive solo la cartella del progetto e le sue note (`blockReads/WritesOutsideWorkingDirectories`,
//    che valgono anche per Read, Write ed Edit); i posti privati restano nascosti anche se capitassero lì;
//    le impostazioni del progetto (hook, env, MCP) non si caricano;
//  - su Windows nativo il sandbox non esiste: la corsa parte solo con l'opt-in `senzaSandbox` (vedi `modalita.ts`), senza blocco
//    `sandbox`, con i percorsi privati negati, e ogni comando, modifica e richiesta web chiede il consenso (`ask` e hook).
import { execFile } from 'node:child_process'
import fss from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { MODELLI, isEffort, isModello, type AgenteClaude, type Modello } from '../hooks/agenti.ts'
import { PIZZAROUTER_URL, SU_PIZZAROUTER } from '../hooks/pizzarouter.ts'
import { HttpError } from './brain-files.ts'
import { piattaforma, type Piattaforma } from './piattaforma.ts'

export const ABBONAMENTO = 'abbonamento'
export const PIZZAROUTER = 'pizzarouter'
/** `api:<nome>` usa la chiave Anthropic `anthropic-<nome>.key` nella cartella dei segreti: una chiave di un altro servizio non si sceglie per sbaglio. */
const PROFILO_API = /^api:([a-z0-9][a-z0-9_-]{0,31})$/
const CHIAVE_API = /^anthropic-([a-z0-9][a-z0-9_-]{0,31})\.key$/
/**
 * `provider:<nome>` è un servizio compatibile con l'API Anthropic: `provider-<nome>.json` nella cartella dei segreti dice
 * indirizzo e modelli, `provider-<nome>.key` è la chiave. Solo modelli Claude (`claude-*`): un modello di altri si aggiunge
 * solo cambiando questa regola, con l'autorizzazione dell'utente.
 */
const PROFILO_PROVIDER = /^provider:([a-z0-9][a-z0-9_-]{0,31})$/
const FILE_PROVIDER = /^provider-([a-z0-9][a-z0-9_-]{0,31})\.json$/
const MODELLO_CLAUDE = /^claude-[a-z0-9.-]{1,60}$/
const MAX_FILE_PROVIDER = 16 * 1024

export const LIMITI = {
  maxTurni: { predefinito: 30, min: 1, max: 100 },
  maxSpesa: { predefinito: 1, min: 0.01, max: 20 },
} as const
/** Le richieste di permesso scadono (rifiutate) dopo `DEFAULT_TTL_MS`; l'hook aspetta un po' di più e Claude Code ancora di più. */
export const HOOK_ATTESA_MS = 130_000
export const HOOK_TIMEOUT_S = 150

/** I soli pezzi dell'ambiente del sito che passano a Claude Code. */
const AMBIENTE_AMMESSO = ['PATH', 'HOME', 'USER', 'LOGNAME', 'LANG', 'LC_ALL', 'TMPDIR', 'SHELL'] as const
/** Su Windows: quello senza cui un programma non parte (cartelle di sistema, del profilo, temporanee) e la posizione di Git Bash, se data. */
const AMBIENTE_AMMESSO_WINDOWS = [
  'PATH',
  'PATHEXT',
  'SystemRoot',
  'windir',
  'SystemDrive',
  'ComSpec',
  'TEMP',
  'TMP',
  'USERPROFILE',
  'HOMEDRIVE',
  'HOMEPATH',
  'USERNAME',
  'APPDATA',
  'LOCALAPPDATA',
  'ProgramData',
  'ProgramFiles',
  'ProgramFiles(x86)',
  'ProgramW6432',
  'CommonProgramFiles',
  'OS',
  'PROCESSOR_ARCHITECTURE',
  'LANG',
  'LC_ALL',
  'CLAUDE_CODE_GIT_BASH_PATH',
] as const

/** Dove stanno le cose. Si passa dall'esterno così i test usano cartelle temporanee. */
export interface Dove {
  home: string
  /** Radice delle configurazioni di Claude Code, una cartella per profilo: `~/.config/autostrada/claude`. */
  configurazioni: string
  /** Le chiavi: `~/.config/opencode/secrets`. */
  segreti: string
  /** La cartella dei socket (`XDG_RUNTIME_DIR`), nascosta al sandbox. Assente se non c'è. */
  runtime: string | undefined
  /** Altri percorsi che il sandbox non deve mostrare (i socket del sito, se stanno fuori da `runtime`). */
  nascosti: string[]
  /** Sistema su cui gira Claude Code (le prove mettono un Windows finto); assente: quello vero. */
  piattaforma?: Piattaforma
}

const piattaformaDi = (dove: Dove): Piattaforma => dove.piattaforma ?? piattaforma

export function dovePredefinito(env: NodeJS.ProcessEnv = process.env): Dove {
  const home = env.HOME || os.homedir()
  return {
    home,
    configurazioni: env.AUTOSTRADA_PROFILES || path.join(home, '.config', 'autostrada', 'claude'),
    segreti: env.AUTOSTRADA_SECRETS || path.join(home, '.config', 'opencode', 'secrets'),
    runtime: env.XDG_RUNTIME_DIR || undefined,
    nascosti: [],
  }
}

export interface Accesso {
  profilo: string
  etichetta: string
  /** La cartella di configurazione di Claude Code di questo profilo. */
  configDir: string
  /** Il file della chiave; assente per l'abbonamento, che usa il login. */
  chiave: string | undefined
  /** Cosa deve dire `apiKeySource` in `system/init`: se dice altro, la corsa non usa le credenziali volute. */
  fonteChiave: 'none' | 'apiKeyHelper'
  env: Record<string, string>
  /** Per un provider generico, il modello vero per ogni alias di Claude Code; assente negli altri profili. */
  modelli?: Partial<Record<Modello, string>>
}

export interface ProviderGenerico {
  etichetta: string
  baseUrl: string
  modelli: Partial<Record<Modello, string>>
}

/** Solo https, o http verso questo computer; niente credenziali, query o frammenti nell'indirizzo. */
function indirizzoProvider(valore: unknown): string | undefined {
  if (typeof valore !== 'string' || valore.length > 200) return undefined
  let url: URL
  try {
    url = new URL(valore)
  } catch {
    return undefined
  }
  const locale = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && locale)) return undefined
  if (url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '') return undefined
  return url.href.replace(/\/+$/, '')
}

/**
 * La descrizione di un provider generico, letta e controllata. Un file che manca o non va è un errore 409 con il motivo:
 * non si ricade mai su un altro profilo.
 */
export function leggiProvider(nome: string, dove: Dove): ProviderGenerico {
  const file = path.join(dove.segreti, `provider-${nome}.json`)
  const sbaglio = (motivo: string) => new HttpError(409, `provider «${nome}»: ${motivo}`)
  const info = (() => {
    try {
      return fss.lstatSync(file)
    } catch {
      return undefined
    }
  })()
  if (info === undefined) throw sbaglio(`manca ${file}`)
  if (!info.isFile() || info.size > MAX_FILE_PROVIDER) throw sbaglio(`${file} non è un file normale o è troppo grande`)
  // Il file decide dove va la chiave: chi potesse riscriverlo se la farebbe mandare.
  const problema = piattaforma.verificaPrivatoSync(file, info, 'scrittura')
  if (problema === 'non-tuo') throw sbaglio(`${file} non è tuo`)
  if (problema === 'esposto') throw sbaglio(`${file} è modificabile da altri: ${piattaforma.rimedioPrivato(file)}`)
  if (problema === 'non-verificabile') throw sbaglio(`non riesco a controllare i permessi di ${file}`)
  let dati: unknown
  try {
    dati = JSON.parse(fss.readFileSync(file, 'utf8'))
  } catch {
    throw sbaglio(`${file} non è JSON valido`)
  }
  if (typeof dati !== 'object' || dati === null || Array.isArray(dati)) throw sbaglio('il file deve contenere un oggetto')
  const { etichetta, baseUrl, modelli } = dati as Record<string, unknown>
  const indirizzo = indirizzoProvider(baseUrl)
  if (indirizzo === undefined) throw sbaglio('baseUrl deve essere https:// (o http:// verso questo computer), senza credenziali né query')
  if (typeof modelli !== 'object' || modelli === null || Array.isArray(modelli)) throw sbaglio('manca "modelli": { "sonnet": "claude-…" }')
  const scelti: ProviderGenerico['modelli'] = {}
  for (const [alias, vero] of Object.entries(modelli)) {
    if (!isModello(alias)) throw sbaglio(`"${alias}" non è un alias di Claude Code (${MODELLI.join(', ')})`)
    if (typeof vero !== 'string' || !MODELLO_CLAUDE.test(vero)) throw sbaglio(`il modello per ${alias} deve essere un modello Claude (claude-…)`)
    scelti[alias] = vero
  }
  if (Object.keys(scelti).length === 0) throw sbaglio('serve almeno un modello')
  const nomeVisto = typeof etichetta === 'string' && etichetta.trim() !== '' ? etichetta.trim().slice(0, 60) : `Provider «${nome}»`
  return { etichetta: nomeVisto, baseUrl: indirizzo, modelli: scelti }
}

export const isProfilo = (value: unknown): value is string =>
  value === ABBONAMENTO || value === PIZZAROUTER || (typeof value === 'string' && (PROFILO_API.test(value) || PROFILO_PROVIDER.test(value)))

/** `abbonamento`, `pizzarouter`, `api:<nome>` o `provider:<nome>`: qualunque altra cosa è un errore, mai un valore di ripiego. */
export function risolviProfilo(profilo: unknown, dove: Dove): Accesso {
  const P = piattaformaDi(dove).percorsi
  if (profilo === ABBONAMENTO) {
    return { profilo, etichetta: 'Piano Pro di Claude', configDir: P.join(dove.configurazioni, ABBONAMENTO), chiave: undefined, fonteChiave: 'none', env: {} }
  }
  if (profilo === PIZZAROUTER) {
    return {
      profilo,
      etichetta: 'PizzaRouter',
      configDir: P.join(dove.configurazioni, PIZZAROUTER),
      chiave: P.join(dove.segreti, 'pizzarouter.key'),
      fonteChiave: 'apiKeyHelper',
      env: { ANTHROPIC_BASE_URL: PIZZAROUTER_URL },
    }
  }
  const generico = typeof profilo === 'string' ? PROFILO_PROVIDER.exec(profilo)?.[1] : undefined
  if (typeof profilo === 'string' && generico !== undefined) {
    const provider = leggiProvider(generico, dove)
    return {
      profilo,
      etichetta: provider.etichetta,
      configDir: P.join(dove.configurazioni, `provider-${generico}`),
      chiave: P.join(dove.segreti, `provider-${generico}.key`),
      fonteChiave: 'apiKeyHelper',
      env: { ANTHROPIC_BASE_URL: provider.baseUrl },
      modelli: provider.modelli,
    }
  }
  const api = typeof profilo === 'string' ? PROFILO_API.exec(profilo)?.[1] : undefined
  if (typeof profilo !== 'string' || api === undefined) throw new HttpError(400, 'profilo non valido: abbonamento, pizzarouter, api:<nome> o provider:<nome>')
  return {
    profilo,
    etichetta: `Chiave Anthropic «${api}»`,
    configDir: P.join(dove.configurazioni, `api-${api}`),
    chiave: P.join(dove.segreti, `anthropic-${api}.key`),
    fonteChiave: 'apiKeyHelper',
    env: {},
  }
}

/** Il modello per il profilo: su PizzaRouter e sui provider generici il nome vero, altrove l'alias di Claude Code. */
export function modelloPerProfilo(profilo: string | Accesso, alias: string): string {
  if (!isModello(alias)) throw new HttpError(400, 'modello non valido')
  const nome = typeof profilo === 'string' ? profilo : profilo.profilo
  if (typeof profilo !== 'string' && profilo.modelli !== undefined) {
    const vero = profilo.modelli[alias]
    if (vero === undefined) throw new HttpError(400, `${profilo.etichetta} non ha un modello per ${alias}`)
    return vero
  }
  if (PROFILO_PROVIDER.test(nome)) throw new HttpError(500, 'per un provider generico serve il profilo risolto')
  return nome === PIZZAROUTER ? SU_PIZZAROUTER[alias] : alias
}

/** L'ambiente del processo: solo la lista bianca, più quello che serve al profilo. Mai niente che parta da ANTHROPIC_, CLAUDE_CODE_ o USE_. */
export function ambiente(accesso: Accesso, base: NodeJS.ProcessEnv, p: Piattaforma = piattaforma): Record<string, string> {
  const env: Record<string, string> = {}
  if (p.windows) {
    // Su Windows i nomi delle variabili non distinguono le maiuscole.
    for (const key of AMBIENTE_AMMESSO_WINDOWS) {
      const value = base[Object.keys(base).find(k => k.toLowerCase() === key.toLowerCase()) ?? key]
      if (typeof value === 'string' && value !== '') env[key] = value
    }
  } else {
    for (const key of AMBIENTE_AMMESSO) {
      const value = base[key]
      if (typeof value === 'string' && value !== '') env[key] = value
    }
    env.LANG ??= 'C.UTF-8'
  }
  return {
    ...env,
    TERM: 'dumb',
    CLAUDE_CONFIG_DIR: accesso.configDir,
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    DISABLE_TELEMETRY: '1',
    DISABLE_ERROR_REPORTING: '1',
    DISABLE_AUTOUPDATER: '1',
    ...accesso.env,
  }
}

const quota = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`

/** Il comando da scrivere nel terminale per collegare il piano Pro al sito: da POSIX su Linux, da PowerShell su Windows. */
const comandoAccesso = (configDir: string, p: Piattaforma) =>
  p.windows ? `$env:CLAUDE_CONFIG_DIR='${configDir.replaceAll("'", "''")}'; claude auth login` : `CLAUDE_CONFIG_DIR=${quota(configDir)} claude auth login`

/**
 * Il comando di `apiKeyHelper` che stampa la chiave. Linux: `cat` con il percorso tra apici. Windows: Claude Code lo passa a `cmd`,
 * quindi `type` con il percorso tra virgolette doppie; dentro le virgolette `cmd` rilegge solo `"` e `%`, e per prudenza si rifiuta
 * ogni carattere che per lui è speciale (`^ & | < > !`), i nomi che Windows non ammette e tutto ciò che non è un percorso con la lettera dell'unità.
 */
function comandoChiave(file: string, p: Piattaforma): string {
  if (!p.windows) return `cat ${quota(file)}`
  if (!/^[A-Za-z]:\\[^"%^&|<>!*?:\u0000-\u001f]+$/.test(file) || file.endsWith('\\') || file.endsWith(' ') || file.endsWith('.')) {
    throw new HttpError(409, `il file della chiave (${file}) ha un percorso che non si può dare a «cmd» in sicurezza: serve una cartella sotto una lettera di unità, senza " % ^ & | < > ! * ? :`)
  }
  return `type "${file}"`
}

/** Cartelle che un agente non deve né leggere né modificare: i segreti, le configurazioni con i login, le chiavi dei servizi, le conversazioni passate. */
const CARTELLE_PRIVATE = [
  '.config/opencode',
  '.local/share/opencode',
  '.config/autostrada',
  '.claude/projects',
  '.claude/sessions',
  '.claude/session-env',
  '.claude/paste-cache',
  '.claude/file-history',
  '.local/share/fish',
  '.ssh',
  '.aws',
  '.gnupg',
  '.config/gcloud',
  '.azure',
  '.kube',
  '.config/gh',
  '.password-store',
  '.local/share/keyrings',
  '.mozilla',
  '.config/google-chrome',
  '.config/chromium',
  '.config/BraveSoftware',
]
const FILE_PRIVATI = [
  // Una copia della configurazione di opencode: ha la chiave di PizzaRouter scritta in chiaro.
  'progetti/opencode-config.json',
  '.claude/.credentials.json',
  '.claude/history.jsonl',
  '.claude.json',
  '.docker/config.json',
  '.npmrc',
  '.netrc',
  '.git-credentials',
  '.pgpass',
  '.bash_history',
  '.zsh_history',
  '.python_history',
]

/**
 * Solo Windows: i posti con login, chiavi e profili dei browser dentro `%APPDATA%` e `%LOCALAPPDATA%`. Non si nasconde tutta `AppData`:
 * le copie isolate stanno in `%LOCALAPPDATA%\autostrada\worktrees` e la corsa deve poterci lavorare.
 */
const PRIVATI_WINDOWS_CONFIG = ['gcloud', 'GitHub CLI', 'Mozilla', 'Claude', 'Docker', 'Microsoft/Credentials', 'Microsoft/Protect', 'Microsoft/Vault', 'Microsoft/Crypto']
const PRIVATI_WINDOWS_DATI = ['Google/Chrome', 'Microsoft/Edge', 'BraveSoftware', 'Mozilla', 'Docker', 'Claude', 'Microsoft/Credentials', 'Microsoft/Vault']
/** Solo Windows, senza sandbox: posti che una corsa non deve modificare nemmeno con il tuo consenso, perché cambiano cosa parte da solo (impostazioni e agenti di Claude, profili della shell, avvio automatico). */
const SCRITTURA_NEGATA_WINDOWS_HOME = ['.claude/settings.json', '.claude/settings.local.json', '.claude/agents', '.bashrc', '.bash_profile', '.profile', '.zshrc', '.gitconfig', 'Documents/PowerShell', 'Documents/WindowsPowerShell']
const SCRITTURA_NEGATA_WINDOWS_CONFIG = ['Microsoft/Windows/Start Menu/Programs/Startup']
/** Solo Windows, senza sandbox: le impostazioni di Claude possono avere chiavi nel blocco `env`, e nessun confine le nasconde: non si leggono. */
const LETTURA_NEGATA_WINDOWS_HOME = ['.claude/settings.json', '.claude/settings.local.json']

/** I percorsi privati, assoluti. Sono quelli che il sandbox nasconde a Bash (e che, senza sandbox, le regole di permesso negano). */
export function percorsiPrivati(dove: Dove): string[] {
  const p = piattaformaDi(dove)
  const dentro = [...CARTELLE_PRIVATE, ...FILE_PRIVATI].map(voce => p.percorsi.join(dove.home, voce))
  const extra = [dove.segreti, dove.configurazioni, ...dove.nascosti]
  if (p.windows) {
    dentro.push(...PRIVATI_WINDOWS_CONFIG.map(voce => p.percorsi.join(p.cartelle.config(dove.home), voce)))
    dentro.push(...PRIVATI_WINDOWS_DATI.map(voce => p.percorsi.join(p.cartelle.dati(dove.home), voce)))
    extra.push(dove.runtime ?? p.cartelle.runtime())
  } else if (dove.runtime !== undefined) extra.push(dove.runtime)
  return [...new Set([...dentro, ...extra])]
}

/** Solo Windows: i percorsi che non si leggono oltre ai privati. */
function lettureNegate(dove: Dove): string[] {
  const p = piattaformaDi(dove)
  return LETTURA_NEGATA_WINDOWS_HOME.map(voce => p.percorsi.join(dove.home, voce))
}

/** Solo Windows: i percorsi che non si modificano. */
function scritturaNegata(dove: Dove): string[] {
  const p = piattaformaDi(dove)
  return [
    ...SCRITTURA_NEGATA_WINDOWS_HOME.map(voce => p.percorsi.join(dove.home, voce)),
    ...SCRITTURA_NEGATA_WINDOWS_CONFIG.map(voce => p.percorsi.join(p.cartelle.config(dove.home), voce)),
  ]
}

/**
 * Un percorso assoluto nella forma delle regole di Claude Code: `Read(/${percorso})` vale come `//percorso` (assoluto). Su Windows
 * Claude Code porta i percorsi in forma POSIX prima del confronto (`C:\Users\a` diventa `/c/Users/a`), quindi si scrive `//c/Users/a`.
 * Non verificato su un Windows vero: vale quello che dice la documentazione di Claude Code.
 */
function perRegola(percorso: string, p: Piattaforma): string {
  if (!p.windows) return percorso
  const unita = /^([A-Za-z]):[\\/]*(.*)$/.exec(percorso)
  const resto = (unita === null ? percorso : (unita[2] ?? '')).replaceAll('\\', '/').replace(/\/+$/, '')
  return unita === null ? resto : `/${(unita[1] ?? '').toLowerCase()}${resto === '' ? '' : `/${resto}`}`
}

/**
 * Per le regole `Bash` e `PowerShell` (che guardano il testo del comando, non il percorso) un percorso diventa un frammento con `*`
 * al posto dei separatori: `.config\opencode\secrets` e `.config/opencode/secrets` danno `*.config*opencode*secrets*`. È una rete in più,
 * non un confine: chi scrive il comando in un altro modo la aggira, ed è per questo che ogni comando chiede comunque il consenso.
 */
function frammentoComando(percorso: string, dove: Dove): string | undefined {
  const p = piattaformaDi(dove)
  const relativo = p.dentroA(dove.home, percorso) ? p.percorsi.relative(dove.home, percorso) : percorso
  const pezzi = relativo.split(/[\\/]+/).filter(x => x !== '' && !/^[A-Za-z]:$/.test(x))
  const coda = p.dentroA(dove.home, percorso) ? pezzi : pezzi.slice(-2)
  const frammento = coda.map(x => (/^[\w .-]+$/.test(x) ? x : '')).join('*')
  // Un frammento senza lettere (`*`) negherebbe ogni comando.
  return /[\w]/.test(frammento) ? `*${frammento}*`.replace(/\*{2,}/g, '*') : undefined
}

/** Senza sandbox ogni cosa che può fare danno chiede il consenso (la regola `ask` precede qualunque `allow`): comandi, modifiche, rete. */
const CHIEDI_SEMPRE = ['Bash', 'PowerShell', 'Edit', 'Write', 'NotebookEdit', 'WebFetch', 'WebSearch']

export const SENZA_SANDBOX_RICHIESTO = 'su Windows le corse richiedono la modalità senza sandbox (Corse → impostazioni) oppure WSL2'

export const dentroA = (figlio: string, padre: string) => piattaforma.dentroA(padre, figlio)

/**
 * La cartella di lavoro di una corsa: reale, una cartella vera, e né dentro un posto privato né un suo antenato
 * (la casa, `/`): l'agente scrive nella cartella di lavoro, e da lì potrebbe arrivare ai segreti.
 */
export async function cartellaDiLavoro(cartella: string, dove: Dove): Promise<string> {
  if (!path.isAbsolute(cartella)) throw new HttpError(400, 'la cartella del progetto non è un percorso assoluto')
  const reale = await fs.realpath(cartella).catch(() => undefined)
  if (reale === undefined || !(await fs.stat(reale)).isDirectory()) throw new HttpError(400, 'la cartella del progetto non esiste')
  for (const privato of percorsiPrivati(dove)) {
    const vero = await fs.realpath(privato).catch(() => privato)
    if (dentroA(reale, vero) || dentroA(vero, reale)) throw new HttpError(400, `la cartella ${reale} contiene o è un posto privato (${vero}): serve la cartella del progetto`)
  }
  return reale
}

export interface Hook {
  /** Il programma che esegue lo script (il `node` di chi ci avvia). */
  node: string
  script: string
  socket: string
  /** Chi chiede: il sito accetta richieste solo da una corsa che ha avviato lui. */
  run: string
  /** Il file privato col token da mostrare al sito, se il canale lo richiede (su Windows sempre): il token non passa mai dagli argomenti. */
  tokenFile?: string
}

/** Una corsa su una copia isolata: `radice` contiene tutte le copie, `cartella` è la sola di questa corsa. Percorsi reali e assoluti. */
export interface CopiaAperta {
  radice: string
  cartella: string
}

/**
 * Le regole del sandbox e `GIT_CEILING_DIRECTORIES` valgono per percorsi assoluti, con la copia dentro la radice.
 * Il divisore dell'elenco delle cartelle limite di git (i due punti, o il punto e virgola su Windows) nel nome le farebbe leggere male:
 * git non si fermerebbe alla radice.
 */
function controllaCopia({ radice, cartella }: CopiaAperta, p: Piattaforma): void {
  if (!p.percorsi.isAbsolute(radice) || !p.percorsi.isAbsolute(cartella) || cartella === radice || !p.dentroA(radice, cartella)) {
    throw new HttpError(500, 'la copia isolata non è dentro la cartella delle copie')
  }
  // Su Windows l'elenco si divide con `;` e i due punti stanno già dopo la lettera dell'unità.
  const divisore = p.windows ? ';' : ':'
  if (radice.includes(divisore)) throw new HttpError(500, `la cartella delle copie isolate ha un «${divisore}» nel nome: cambia AUTOSTRADA_WORKTREES`)
}

/**
 * Le impostazioni passate con `--settings`: permessi, sandbox, l'hook delle approvazioni e, se serve, la chiave.
 * `lettura`: cartelle in più che si leggono senza chiedere. `copia`: le altre copie isolate (e le loro schede) non si vedono.
 * `senzaSandbox`: il consenso dell'utente a lavorare senza sandbox; conta solo dove il sandbox non esiste (Windows nativo), e lì senza di
 * esso non si genera niente. Dove il sandbox c'è (Linux) è sempre acceso, qualunque cosa si passi.
 */
export function impostazioni(accesso: Accesso, dove: Dove, hook: Hook, lettura: readonly string[] = [], copia?: CopiaAperta, senzaSandbox = false): Record<string, unknown> {
  const p = piattaformaDi(dove)
  if (copia !== undefined) controllaCopia(copia, p)
  if (!p.sandboxDisponibile && !senzaSandbox) throw new HttpError(409, SENZA_SANDBOX_RICHIESTO)
  // Il file del token (se il canale lo vuole) non si legge nemmeno dove la corsa potrebbe provarci: su Windows non c'è sandbox che lo nasconda.
  const privati = p.sandboxDisponibile || hook.tokenFile === undefined ? percorsiPrivati(dove) : [...new Set([...percorsiPrivati(dove), hook.tokenFile])]
  const regole = (tool: string, percorsi: readonly string[] = privati) => percorsi.flatMap(x => [`${tool}(/${perRegola(x, p)})`, `${tool}(/${perRegola(x, p)}/**)`])
  const hooks = {
    PermissionRequest: [
      {
        matcher: '*',
        hooks: [
          {
            type: 'command',
            command: hook.node,
            args: [hook.script, '--socket', hook.socket, '--run', hook.run, '--wait', String(HOOK_ATTESA_MS), ...(hook.tokenFile === undefined ? [] : ['--token-file', hook.tokenFile])],
            timeout: HOOK_TIMEOUT_S,
            onFailure: 'block',
          },
        ],
      },
    ],
  }
  const apiKeyHelper = accesso.chiave === undefined ? {} : { apiKeyHelper: comandoChiave(accesso.chiave, p) }
  if (p.sandboxDisponibile) {
    return {
      ...apiKeyHelper,
      permissions: {
        defaultMode: 'default',
        blockReadsOutsideWorkingDirectories: true,
        blockWritesOutsideWorkingDirectories: true,
        additionalDirectories: [...lettura],
        deny: [...regole('Read'), ...regole('Edit'), 'Read(**/.env)', 'Read(**/.env.*)'],
      },
      sandbox: {
        enabled: true,
        failIfUnavailable: true,
        allowUnsandboxedCommands: false,
        autoAllowBashIfSandboxed: false,
        network: { strictAllowlist: true },
        filesystem: copia === undefined ? { denyRead: privati } : { denyRead: [...privati, copia.radice], allowRead: [copia.cartella] },
      },
      hooks,
    }
  }
  // Senza sandbox niente confina i comandi: i percorsi privati si negano a ogni strumento (una regola `Bash` negata spegnerebbe
  // `PowerShell` con Git Bash installato, quindi le due vanno in coppia) e tutto il resto chiede il consenso.
  const frammenti = [...new Set(privati.flatMap(x => frammentoComando(x, dove) ?? []))]
  return {
    ...apiKeyHelper,
    permissions: {
      defaultMode: 'default',
      blockReadsOutsideWorkingDirectories: true,
      blockWritesOutsideWorkingDirectories: true,
      additionalDirectories: [...lettura],
      deny: [
        ...regole('Read'),
        ...regole('Read', lettureNegate(dove)),
        ...regole('Edit'),
        ...regole('Edit', scritturaNegata(dove)),
        ...frammenti.flatMap(f => [`Bash(${f})`, `PowerShell(${f})`]),
        'Read(**/.env)',
        'Read(**/.env.*)',
      ],
      ask: CHIEDI_SEMPRE,
    },
    hooks,
  }
}

export interface Richiesta {
  profilo: string
  /** Alias di Claude: haiku, sonnet, opus o fable. */
  modello: string
  maxTurni: number
  maxSpesa: number
  /** low, medium, high, xhigh o max. Assente: quello predefinito di Claude Code. */
  effort?: string
  agente?: AgenteClaude
  /** Cartelle in più che l'agente legge senza chiedere (le note del progetto nel cervello). */
  lettura?: readonly string[]
  /** Una riga di contesto per il prompt di sistema (progetto, dove stanno le note). */
  contesto?: string
  /** Se la corsa lavora su una copia isolata. */
  copia?: CopiaAperta
  /** Il consenso a lavorare senza sandbox (vedi `modalita.ts`): serve dove il sandbox non esiste, altrove non conta. */
  senzaSandbox?: boolean
}

export interface Lancio {
  argv: string[]
  env: Record<string, string>
}

/** Un numero dentro i limiti, o il valore predefinito se manca. */
export function entro(value: unknown, { predefinito, min, max }: { predefinito: number; min: number; max: number }, nome: string, intero = false): number {
  if (value === undefined || value === null || value === '') return predefinito
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max || (intero && !Number.isInteger(value))) {
    throw new HttpError(400, `${nome}: serve un numero ${intero ? 'intero ' : ''}tra ${min} e ${max}`)
  }
  return value
}

/** Il comando completo: argomenti e ambiente. Il prompt non c'è: va sullo standard input, mai in argv. */
export function costruisciLancio(richiesta: Richiesta, dove: Dove, hook: Hook, base: NodeJS.ProcessEnv): Lancio {
  const accesso = risolviProfilo(richiesta.profilo, dove)
  const modello = modelloPerProfilo(accesso, richiesta.modello)
  const maxTurni = entro(richiesta.maxTurni, LIMITI.maxTurni, 'turni massimi', true)
  const maxSpesa = entro(richiesta.maxSpesa, LIMITI.maxSpesa, 'spesa massima')
  const argv = [
    '-p',
    '--output-format',
    'stream-json',
    '--verbose',
    '--model',
    modello,
    '--max-turns',
    String(maxTurni),
    '--max-budget-usd',
    String(maxSpesa),
    '--permission-mode',
    'default',
    '--permission-prompts',
    'none',
    '--setting-sources',
    'user',
    '--settings',
    JSON.stringify(impostazioni(accesso, dove, hook, richiesta.lettura, richiesta.copia, richiesta.senzaSandbox)),
    '--strict-mcp-config',
    '--no-session-persistence',
  ]
  const { agente, contesto, effort } = richiesta
  if (effort !== undefined && effort !== '') {
    if (!isEffort(effort)) throw new HttpError(400, 'effort non valido: low, medium, high, xhigh o max')
    argv.push('--effort', effort)
  }
  if (contesto !== undefined && contesto !== '') argv.push('--append-system-prompt', contesto)
  if (agente !== undefined) {
    const definizione = {
      description: agente.description,
      prompt: agente.body,
      ...(agente.tools === undefined ? {} : { tools: agente.tools }),
      ...(agente.disallowedTools === undefined ? {} : { disallowedTools: agente.disallowedTools }),
    }
    argv.push('--agents', JSON.stringify({ [agente.name]: definizione }), '--agent', agente.name)
  }
  const env = ambiente(accesso, base, piattaformaDi(dove))
  // Senza questo git, cercando un repo nelle cartelle sopra la copia, potrebbe trovare quello di chi ha la casa sotto git.
  if (richiesta.copia !== undefined) env.GIT_CEILING_DIRECTORIES = richiesta.copia.radice
  return { argv, env }
}

// ---------- Stato dei profili ----------

export type StatoProfilo = 'pronto' | 'da-collegare' | 'errore'
export interface ProfiloVisto {
  profilo: string
  etichetta: string
  stato: StatoProfilo
  dettaglio: string
  /** Cosa scrivere nel terminale per rimediare, se c'è un rimedio. */
  comando?: string
}

export interface Esito {
  code: number | null
  stdout: string
}
export type Esegui = (file: string, args: string[], env: Record<string, string>) => Promise<Esito>

/** Avvia un programma e non fallisce mai: l'esito è il codice di uscita e l'uscita (al massimo 256 KB, 20 s). */
export const eseguiVero: Esegui = (file, args, env) =>
  new Promise(resolve => {
    execFile(file, args, { env, timeout: 20_000, maxBuffer: 256 * 1024, encoding: 'utf8' }, (err, stdout) => {
      const code = err === null ? 0 : typeof err.code === 'number' ? err.code : null
      resolve({ code, stdout: typeof stdout === 'string' ? stdout : '' })
    })
  })

/** Il file della chiave è tuo, normale e privato (600)? Non lo legge: guarda solo i suoi attributi. */
async function controllaChiave(file: string, p: Piattaforma): Promise<string | undefined> {
  const info = await fs.lstat(file).catch(() => undefined)
  if (info === undefined) return `manca il file ${file}`
  if (!info.isFile()) return `${file} non è un file normale`
  const problema = await p.verificaPrivato(file, info)
  if (problema === 'non-tuo') return `${file} non è tuo`
  if (problema === 'esposto') return `${file} è leggibile da altri: ${p.rimedioPrivato(file)}`
  if (problema === 'non-verificabile') return `non riesco a controllare i permessi di ${file}`
  if (info.size === 0 || info.size > 4096) return `${file} è vuoto o troppo grande`
  return undefined
}

export interface Dipendenze {
  /** Il percorso del binario `claude`. */
  claude: string
  base: NodeJS.ProcessEnv
  esegui?: Esegui
}

/**
 * Il profilo è pronto? Per l'abbonamento chiede a `claude auth status` (solo se la cartella esiste: non la crea);
 * per i profili con chiave guarda il file. Da `auth status` tiene solo piano e metodo: l'email e il resto non escono.
 */
export async function statoProfilo(profilo: string, dove: Dove, { claude, base, esegui = eseguiVero }: Dipendenze): Promise<ProfiloVisto> {
  let accesso: Accesso
  try {
    accesso = risolviProfilo(profilo, dove)
  } catch (err) {
    // Un provider generico descritto male: si dice cosa non va, come per una chiave mancante.
    if (err instanceof HttpError && err.status === 409) return { profilo, etichetta: profilo, stato: 'da-collegare', dettaglio: err.message }
    throw err
  }
  const visto = (stato: StatoProfilo, dettaglio: string, comando?: string): ProfiloVisto => ({ profilo, etichetta: accesso.etichetta, stato, dettaglio, ...(comando === undefined ? {} : { comando }) })
  if (accesso.chiave !== undefined) {
    const problema = await controllaChiave(accesso.chiave, piattaformaDi(dove))
    return problema === undefined ? visto('pronto', 'chiave trovata') : visto('da-collegare', problema)
  }
  const accedi = comandoAccesso(accesso.configDir, piattaformaDi(dove))
  if (!(await fs.stat(accesso.configDir).catch(() => undefined))?.isDirectory()) return visto('da-collegare', 'accesso non ancora fatto per il sito', accedi)
  const { stdout } = await esegui(claude, ['auth', 'status'], ambiente(accesso, base, piattaformaDi(dove)))
  let info: unknown
  try {
    info = JSON.parse(stdout)
  } catch {
    return visto('errore', 'non riesco a leggere lo stato dell’accesso')
  }
  const { loggedIn, authMethod, subscriptionType } = (typeof info === 'object' && info !== null ? info : {}) as Record<string, unknown>
  if (loggedIn !== true) return visto('da-collegare', 'accesso non fatto o scaduto', accedi)
  if (authMethod !== 'claude.ai') return visto('errore', 'l’accesso non è quello del piano Claude: non lo uso')
  return visto('pronto', typeof subscriptionType === 'string' ? `piano ${subscriptionType.slice(0, 20)}` : 'accesso del piano Claude')
}

/** Come `statoProfilo`, ma un profilo non pronto è un errore con il rimedio scritto. */
export async function controllaAccesso(profilo: string, dove: Dove, deps: Dipendenze): Promise<void> {
  const stato = await statoProfilo(profilo, dove, deps)
  if (stato.stato === 'pronto') return
  throw new HttpError(409, `${stato.etichetta}: ${stato.dettaglio}${stato.comando === undefined ? '' : `. Nel terminale: ${stato.comando}`}`)
}

/** I provider generici descritti nella cartella dei segreti, per nome. */
export async function providerGenerici(dove: Dove): Promise<string[]> {
  const files = await fs.readdir(dove.segreti).catch((): string[] => [])
  return files.flatMap(file => FILE_PROVIDER.exec(file)?.[1] ?? []).sort()
}

/** Tutti i profili che si possono scegliere: abbonamento, PizzaRouter, le chiavi Anthropic e i provider generici. */
export async function profiliNoti(dove: Dove): Promise<string[]> {
  const [chiavi, generici] = await Promise.all([chiaviApi(dove), providerGenerici(dove)])
  return [ABBONAMENTO, PIZZAROUTER, ...chiavi.map(nome => `api:${nome}`), ...generici.map(nome => `provider:${nome}`)]
}

/** I profili con chiave Anthropic trovati nella cartella dei segreti, per nome. */
export async function chiaviApi(dove: Dove): Promise<string[]> {
  const files = await fs.readdir(dove.segreti).catch((): string[] => [])
  return files.flatMap(file => CHIAVE_API.exec(file)?.[1] ?? []).sort()
}

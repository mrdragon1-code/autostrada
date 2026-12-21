// Le copie isolate: una corsa che non tocca il progetto. L'agente lavora su una copia dei file dell'ultimo commit (HEAD) in
// `<radice>/<id>/`; alla fine si vedono le differenze e si sceglie se tenerle (un ramo `autostrada/<id>` nel repo, mai quello
// in uso) o scartarle. Il progetto vero non lo scrive l'agente: il suo sandbox scrive solo nella copia.
//
// Il git della copia sta a parte, in `<radice>/<id>.git`, e la copia non ha un `.git`. Quello che l'agente scrive nella copia
// (file, `.gitattributes`, un suo `.git`) non è mai configurazione che leggiamo noi: ogni comando git parte da zero con
// l'ambiente ripulito (né la configurazione dell'utente né quella di sistema: nessun filtro, monitor del file system, hook o
// pager da attivare) e con `--git-dir` e `--work-tree` espliciti, così git non cerca mai un repo dentro la copia.
import { spawn } from 'node:child_process'
import crypto from 'node:crypto'
import type { Stats } from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { redact } from '../hooks/redact.ts'
import { HttpError, readRegular, writeAtomic } from './brain-files.ts'

const MB = 1024 * 1024
const ID = /^[0-9a-f]{16}$/
const SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/
const VERSIONE_MINIMA = [2, 38] as const

export const LIMITI_COPIE = {
  /** Copie contemporanee. */
  copie: 20,
  /** File di una copia, e la loro dimensione complessiva. */
  fileCopia: 20_000,
  byteCopia: 512 * MB,
  /** File modificati che si mostrano, e che si possono tenere in una volta. */
  fileElenco: 500,
  /** Un file più grande non si tiene. */
  byteFile: 50 * MB,
  /** Quanto può essere lungo l'elenco dei file di git, e una patch che si mostra. */
  byteElenco: 16 * MB,
  bytePatch: 512 * 1024,
  /** Quanto si aspetta un comando git. */
  attesaMs: 120_000,
}
export type LimitiCopie = typeof LIMITI_COPIE

export interface CopiaMeta {
  id: string
  progetto: string
  /** Cosa chiedeva la corsa: la prima riga del suo testo, per riconoscere la copia. */
  attivita: string
  /** La radice del repo, la sua cartella git, e dove tiene gli oggetti. */
  repo: string
  gitDir: string
  oggetti: string
  formato: 'sha1' | 'sha256'
  /** Il commit di partenza (HEAD al momento della copia). */
  base: string
  /** Dove sta la cartella del progetto dentro il repo (vuoto: è la radice). */
  prefisso: string
  ramo: string
  creata: number
  /** I file sono tutti scritti e l'indice è a posto. Finché non lo è (o se la preparazione si è interrotta, o la scheda è di prima che esistesse questo campo) la copia non si guarda né si tiene: si scarta. */
  completa: boolean
}

export type StatoFile = 'modificato' | 'nuovo' | 'cancellato' | 'tipo' | 'speciale'
export interface FileModificato {
  path: string
  stato: StatoFile
  aggiunte: number | null
  rimosse: number | null
  binario: boolean
}
export interface Modifiche {
  base: string
  file: FileModificato[]
  /** Ci sono più file modificati di quanti se ne mostrano. */
  troncato: boolean
  /** Cartelle che sono un altro repo git: non si tengono. */
  annidati: string[]
}
export interface Patch {
  file: string
  testo: string
  troncato: boolean
  binario: boolean
}
export interface Tenuta {
  ramo: string
  commit: string
  repo: string
  file: number
}

interface Esito {
  code: number | null
  out: Buffer
  err: string
  troncato: boolean
}
interface Prova {
  cwd: string
  env: Record<string, string>
  input?: Buffer
  max?: number
  ms?: number
}

/** Le opzioni di git su ogni comando: niente che parta da solo (monitor, hook, pulizie) e niente espansione dei percorsi. */
const GIT_BASE = [
  '--no-pager',
  '--no-optional-locks',
  '--literal-pathspecs',
  '--no-replace-objects',
  '-c',
  'core.fsmonitor=false',
  '-c',
  'core.hooksPath=/dev/null',
  '-c',
  'core.untrackedCache=false',
  '-c',
  'core.quotePath=false',
  '-c',
  'core.autocrlf=false',
  '-c',
  'gc.auto=0',
  '-c',
  'maintenance.auto=false',
  '-c',
  'core.bigFileThreshold=16m',
]
/** Il confronto con il commit di partenza: senza programmi esterni, filtri di testo, rinomine né sottomoduli. */
const DIFF = ['diff', '--no-color', '--no-renames', '--no-ext-diff', '--no-textconv', '--ignore-submodules=all']

/** L'ambiente di git: da zero, senza la configurazione dell'utente né di sistema. */
function ambienteGit(extra: Record<string, string> = {}): Record<string, string> {
  return {
    PATH: process.env.PATH || '/usr/local/bin:/usr/bin:/bin',
    LC_ALL: 'C',
    HOME: '/nonexistent',
    XDG_CONFIG_HOME: '/nonexistent',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_SYSTEM: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_ATTR_NOSYSTEM: '1',
    GIT_TERMINAL_PROMPT: '0',
    GIT_OPTIONAL_LOCKS: '0',
    GIT_PAGER: 'cat',
    GIT_NO_LAZY_FETCH: '1',
    GIT_NO_REPLACE_OBJECTS: '1',
    ...extra,
  }
}

/** Avvia git senza shell. Legge al più `max` byte di uscita (poi lo ferma e dice `troncato`) e lo ferma se ci mette troppo. */
function eseguiGit(git: string, args: readonly string[], { cwd, env, input, max = LIMITI_COPIE.byteElenco, ms = LIMITI_COPIE.attesaMs }: Prova): Promise<Esito> {
  return new Promise((resolve, reject) => {
    const figlio = spawn(git, args, { cwd, env, detached: true, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'] })
    // Ferma git e quello che ha avviato (è a capo di un gruppo suo): uno rimasto vivo terrebbe aperta l'uscita e il comando non finirebbe mai.
    const ferma = () => {
      try {
        if (figlio.pid === undefined) figlio.kill('SIGKILL')
        else process.kill(-figlio.pid, 'SIGKILL')
      } catch {
        figlio.kill('SIGKILL')
      }
    }
    const pezzi: Buffer[] = []
    let letti = 0
    let troncato = false
    let scaduto = false
    let avviato = true
    let errori = ''
    const attesa = setTimeout(() => {
      scaduto = true
      ferma()
    }, ms)
    figlio.stdout?.on('data', (pezzo: Buffer) => {
      if (troncato) return
      const resto = max - letti
      if (pezzo.length > resto) {
        pezzi.push(pezzo.subarray(0, resto))
        letti = max
        troncato = true
        ferma()
        return
      }
      pezzi.push(pezzo)
      letti += pezzo.length
    })
    figlio.stderr?.on('data', (pezzo: Buffer) => {
      errori = (errori + pezzo.toString('utf8')).slice(-4000)
    })
    if (input !== undefined) {
      figlio.stdin?.on('error', () => undefined)
      figlio.stdin?.end(input)
    }
    figlio.on('error', err => {
      clearTimeout(attesa)
      avviato = false
      if (!hasCode(err, 'ENOENT')) return reject(new HttpError(500, 'non riesco ad avviare git'))
      // Node dà lo stesso errore se manca git e se manca la cartella da cui lo si avvia.
      fs.stat(cwd).then(
        () => reject(new HttpError(500, 'git non è installato')),
        () => reject(new HttpError(409, 'la cartella del progetto o del suo repo non c’è più')),
      )
    })
    figlio.on('close', code => {
      clearTimeout(attesa)
      if (!avviato) return
      if (scaduto) return reject(new HttpError(504, 'git ci mette troppo: la copia è troppo grande, o il disco è lento'))
      resolve({ code, out: Buffer.concat(pezzi), err: errori, troncato })
    })
  })
}

const coda = (testo: string) => redact(testo).replace(/\s+/g, ' ').trim().slice(-300)

/** Un esito che deve essere riuscito, senza essere stato tagliato. */
function riuscito(esito: Esito, errore: string, stato = 500): Buffer {
  if (esito.troncato) throw new HttpError(413, `${errore}: sono troppi dati`)
  if (esito.code !== 0) throw new HttpError(stato, `${errore}${esito.err === '' ? '' : `: ${coda(esito.err)}`}`)
  return esito.out
}

const righeNul = (dati: Buffer): string[] => {
  const voci = dati.toString('utf8').split('\0')
  if (voci[voci.length - 1] === '') voci.pop()
  return voci
}

const hasCode = (err: unknown, code: string) => typeof err === 'object' && err !== null && 'code' in err && err.code === code

/** Un percorso relativo dentro il repo come lo scrive git: niente `..`, niente `/` iniziale o finale, nessun carattere nullo. */
function percorsoRelativo(valore: unknown): string {
  if (typeof valore !== 'string' || valore === '' || valore.length > 4096 || valore.includes('\0') || valore.startsWith('/') || valore.endsWith('/')) {
    throw new HttpError(400, 'file non valido')
  }
  if (valore.split('/').some(parte => parte === '' || parte === '.' || parte === '..')) throw new HttpError(400, 'file non valido')
  return valore
}

/** Toglie quello che non può stare in un nome o in un indirizzo di posta. */
const pulita = (valore: string, max: number) => valore.replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, max)

/** Uno strumento di sistema con il solo PATH. `chmod` e `rm` scendono nell'albero cartella per cartella, senza il limite di lunghezza dei percorsi (PATH_MAX) che ha Node. */
function eseguiStrumento(comando: string, argomenti: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const figlio = spawn(comando, argomenti, { env: { PATH: process.env.PATH || '/usr/local/bin:/usr/bin:/bin' }, stdio: 'ignore' })
    figlio.on('error', () => reject(new HttpError(500, 'non riesco a togliere la copia')))
    figlio.on('close', code => (code === 0 ? resolve() : reject(new HttpError(500, 'non riesco a togliere la copia'))))
  })
}

/**
 * Toglie un albero intero. Se Node non ci riesce (un albero più profondo di PATH_MAX, o cartelle chiuse o in sola lettura, come certe
 * cache) le cartelle si rendono scrivibili e si toglie con `rm`. Un collegamento si toglie, non si segue.
 */
async function togli(dir: string): Promise<void> {
  try {
    await fs.rm(dir, { recursive: true, force: true })
  } catch (err) {
    if (!hasCode(err, 'ENAMETOOLONG') && !hasCode(err, 'EACCES') && !hasCode(err, 'EPERM') && !hasCode(err, 'ENOTEMPTY')) throw err
    await eseguiStrumento('chmod', ['-R', 'u+rwX', '--', dir]).catch(() => undefined)
    await eseguiStrumento('rm', ['-rf', '--', dir])
  }
}

/** Un file della copia che git non sa confrontare né tenere in modo sicuro: né normale (una FIFO, un socket), né con un solo nome (un collegamento fisico può essere un file di fuori), né leggibile. */
const nonNormale = (info: Stats) => !info.isDirectory() && !info.isSymbolicLink() && (!info.isFile() || info.nlink > 1 || (info.mode & 0o400) === 0)

type Visto = Stats | 'assente' | 'negato'
const nonTenibile = (visto: Visto) => visto === 'negato' || (visto !== 'assente' && nonNormale(visto))

/**
 * Cosa c'è nella copia a un percorso, guardato come git: un collegamento in una cartella del percorso non si segue (il file
 * risulta assente), e una cartella che l'agente ha reso inaccessibile non vuol dire che i file che conteneva siano stati tolti.
 */
function osservatore(copia: string): (relativo: string) => Promise<Visto> {
  const visti = new Map<string, Promise<Visto>>()
  const guarda = (relativo: string): Promise<Visto> => {
    let visto = visti.get(relativo)
    if (visto === undefined) {
      visto = (async (): Promise<Visto> => {
        const su = relativo.lastIndexOf('/')
        if (su !== -1) {
          const padre = await guarda(relativo.slice(0, su))
          if (padre === 'negato') return 'negato'
          if (padre === 'assente' || !padre.isDirectory()) return 'assente'
        }
        return fs.lstat(path.join(copia, relativo)).catch((err: unknown): Visto => (hasCode(err, 'ENOENT') || hasCode(err, 'ENOTDIR') ? 'assente' : 'negato'))
      })()
      visti.set(relativo, visto)
    }
    return visto
  }
  return guarda
}

export interface OpzioniCopie {
  /** Dove stanno le copie: `~/.local/share/autostrada/worktrees`. */
  radice: string
  /** La casa dell'utente: da lì si legge il nome per i commit. */
  home?: string
  git?: string
  limiti?: Partial<LimitiCopie>
}

export function createCopie(opz: OpzioniCopie) {
  const radice = path.resolve(opz.radice)
  const git = opz.git ?? 'git'
  const home = opz.home ?? os.homedir()
  const limiti: LimitiCopie = { ...LIMITI_COPIE, ...opz.limiti }
  let controllato: Promise<void> | undefined

  const cartellaCopia = (id: string) => path.join(radice, id)
  const cartellaGit = (id: string) => path.join(radice, `${id}.git`)
  const fileMeta = (id: string) => path.join(radice, `${id}.json`)

  /** git c'è ed è abbastanza recente? Si controlla una volta; se manca, la prossima richiesta ci riprova. */
  function controllaGit(): Promise<void> {
    controllato ??= (async () => {
      const esito = await eseguiGit(git, ['--version'], { cwd: radice, env: ambienteGit(), max: 1024, ms: 10_000 }).catch((err: unknown) => {
        controllato = undefined
        throw new HttpError(503, `la copia isolata ha bisogno di git: ${err instanceof Error ? err.message : 'non lo trovo'}`)
      })
      const versione = /(\d+)\.(\d+)/.exec(esito.out.toString('utf8'))
      if (esito.code !== 0 || versione === null || Number(versione[1]) * 1000 + Number(versione[2]) < VERSIONE_MINIMA[0] * 1000 + VERSIONE_MINIMA[1]) {
        controllato = undefined
        throw new HttpError(503, `la copia isolata ha bisogno di git ${VERSIONE_MINIMA.join('.')} o più recente`)
      }
    })()
    return controllato
  }

  /** git sul git della copia, con la sua cartella come albero di lavoro e gli oggetti nel repo di partenza. */
  const sulPrivato = (meta: CopiaMeta, args: readonly string[], { indice, ...prova }: { indice?: string; input?: Buffer; max?: number } = {}) =>
    eseguiGit(git, [...GIT_BASE, '-c', 'core.bare=false', `--git-dir=${cartellaGit(meta.id)}`, `--work-tree=${cartellaCopia(meta.id)}`, ...args], {
      cwd: radice,
      env: ambienteGit({ GIT_OBJECT_DIRECTORY: meta.oggetti, ...(indice === undefined ? {} : { GIT_INDEX_FILE: indice }) }),
      max: limiti.byteElenco,
      ms: limiti.attesaMs,
      ...prova,
    })

  // ---------- Dati di una copia ----------

  function validaMeta(grezzo: unknown, id: string): CopiaMeta | undefined {
    if (typeof grezzo !== 'object' || grezzo === null) return undefined
    const m = grezzo as Record<string, unknown>
    const assoluto = (v: unknown): v is string => typeof v === 'string' && path.isAbsolute(v) && !v.includes('\0')
    const testo = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max && !v.includes('\0')
    if (
      m.id !== id ||
      !testo(m.progetto, 100) ||
      !testo(m.attivita, 400) ||
      !assoluto(m.repo) ||
      !assoluto(m.gitDir) ||
      !assoluto(m.oggetti) ||
      (m.formato !== 'sha1' && m.formato !== 'sha256') ||
      typeof m.base !== 'string' ||
      !SHA.test(m.base) ||
      !testo(m.prefisso, 4096) ||
      m.prefisso.startsWith('/') ||
      m.prefisso.split('/').some(p => p === '..' || p === '.') ||
      m.ramo !== `autostrada/${id}` ||
      typeof m.creata !== 'number' ||
      !Number.isFinite(m.creata)
    ) {
      return undefined
    }
    return { id, progetto: m.progetto, attivita: m.attivita, repo: m.repo, gitDir: m.gitDir, oggetti: m.oggetti, formato: m.formato, base: m.base, prefisso: m.prefisso, ramo: m.ramo, creata: m.creata, completa: m.completa === true }
  }

  async function leggiMeta(id: string): Promise<CopiaMeta | undefined> {
    try {
      return validaMeta(JSON.parse((await readRegular(fileMeta(id), 16 * 1024)).text), id)
    } catch {
      return undefined
    }
  }

  async function carica(id: unknown): Promise<CopiaMeta> {
    const meta = typeof id === 'string' && ID.test(id) ? await leggiMeta(id) : undefined
    if (meta === undefined) throw new HttpError(404, 'copia non trovata (forse è già stata tenuta o scartata)')
    if (!meta.completa) throw new HttpError(409, 'la copia non è ancora pronta, o la sua preparazione si è interrotta: aspetta, o scartala')
    return meta
  }

  async function idPresenti(): Promise<string[]> {
    const nomi = await fs.readdir(radice).catch((): string[] => [])
    return nomi.flatMap(nome => /^([0-9a-f]{16})\.json$/.exec(nome)?.[1] ?? [])
  }

  /** Toglie la copia, il suo git e la sua scheda; la scheda per ultima, così una copia a metà si vede ancora e si può scartare. */
  async function rimuovi(id: string): Promise<void> {
    await togli(cartellaCopia(id))
    await togli(cartellaGit(id))
    await fs.rm(fileMeta(id), { force: true })
  }

  /** Le operazioni che cambiano una copia (tenere, scartare) una alla volta. */
  const code = new Map<string, Promise<unknown>>()
  function inSerie<T>(id: string, fa: () => Promise<T>): Promise<T> {
    const questa = (code.get(id) ?? Promise.resolve()).then(fa)
    const dopo = questa.catch(() => undefined)
    code.set(id, dopo)
    void dopo.then(() => {
      if (code.get(id) === dopo) code.delete(id)
    })
    return questa
  }

  /**
   * Lavora su una copia dell'indice di git: la copia vera resta com'è, e due richieste insieme non si pestano i piedi.
   * La copia conserva il secondo in cui l'indice è stato scritto: è da lì che git sa che un file riscritto con la stessa
   * lunghezza nello stesso secondo va riletto per davvero, e non si fida di data e dimensione.
   */
  async function conIndice<T>(meta: CopiaMeta, fa: (indice: string) => Promise<T>): Promise<T> {
    const originale = path.join(cartellaGit(meta.id), 'index')
    const indice = path.join(cartellaGit(meta.id), `index.${crypto.randomBytes(6).toString('hex')}`)
    try {
      const { mtimeNs } = await fs.stat(originale, { bigint: true })
      await fs.copyFile(originale, indice)
      const secondo = Number(mtimeNs / 1_000_000_000n)
      await fs.utimes(indice, secondo, secondo)
    } catch {
      await fs.rm(indice, { force: true })
      throw new HttpError(409, 'la copia non è completa: scartala')
    }
    try {
      return await fa(indice)
    } finally {
      await fs.rm(indice, { force: true })
      await fs.rm(`${indice}.lock`, { force: true })
    }
  }

  // ---------- Creare ----------

  async function trovaRepo(cartellaProgetto: string): Promise<Pick<CopiaMeta, 'repo' | 'gitDir' | 'oggetti' | 'formato' | 'base' | 'prefisso'>> {
    // Git dà la radice del repo senza collegamenti: il percorso del progetto si confronta con quella.
    const cartella = await fs.realpath(cartellaProgetto).catch(() => {
      throw new HttpError(409, 'la cartella del progetto non esiste')
    })
    const nonGit = 'la copia isolata ha bisogno che la cartella del progetto stia dentro un repo git (con almeno un commit)'
    const chiedi = async (args: string[], errore: string) => riuscito(await eseguiGit(git, [...GIT_BASE, ...args], { cwd: cartella, env: ambienteGit(), max: 64 * 1024, ms: 30_000 }), errore, 409).toString('utf8').trim()
    const repo = await chiedi(['rev-parse', '--show-toplevel'], nonGit)
    const [gitDir, oggetti, base, formato] = await Promise.all([
      chiedi(['rev-parse', '--absolute-git-dir'], nonGit),
      chiedi(['rev-parse', '--path-format=absolute', '--git-path', 'objects'], nonGit),
      chiedi(['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'], 'il repo non ha ancora commit: la copia isolata parte dall’ultimo commit'),
      chiedi(['rev-parse', '--show-object-format'], nonGit),
    ])
    if (!path.isAbsolute(repo) || !path.isAbsolute(gitDir) || !path.isAbsolute(oggetti) || !SHA.test(base) || (formato !== 'sha1' && formato !== 'sha256')) {
      throw new HttpError(409, nonGit)
    }
    const relativo = path.relative(repo, cartella)
    if (relativo === '..' || relativo.startsWith(`..${path.sep}`) || path.isAbsolute(relativo)) throw new HttpError(409, 'la cartella del progetto non è dentro il suo repo git')
    return { repo, gitDir, oggetti, formato, base, prefisso: relativo.split(path.sep).join('/') }
  }

  /** Il git della copia: vuoto, senza configurazione propria né hook, con l'elenco di esclusione per quello che lascia Claude Code. */
  async function preparaGit(meta: CopiaMeta): Promise<void> {
    riuscito(await eseguiGit(git, [...GIT_BASE, `--git-dir=${cartellaGit(meta.id)}`, 'init', '-q', '--template=', `--object-format=${meta.formato}`], { cwd: radice, env: ambienteGit() }), 'non riesco a preparare la copia')
    await fs.chmod(cartellaGit(meta.id), 0o700)
    await fs.mkdir(path.join(cartellaGit(meta.id), 'info'), { recursive: true })
    await fs.writeFile(path.join(cartellaGit(meta.id), 'info', 'exclude'), '.claude/.cc-writes/\n')
  }

  /** Controlla quanto è grande l'albero, poi lo scrive nella copia. */
  async function materializza(meta: CopiaMeta): Promise<void> {
    const elenco = await sulPrivato(meta, ['ls-tree', '-r', '-l', '-z', meta.base])
    let file = 0
    let byte = 0
    for (const voce of righeNul(riuscito(elenco, 'non riesco a leggere il progetto', 409))) {
      const letta = /^\d+ (\w+) [0-9a-f]+ +(-|\d+)\t/.exec(voce)
      if (letta?.[1] !== 'blob') continue
      file++
      byte += Number(letta[2])
    }
    if (file > limiti.fileCopia || byte > limiti.byteCopia) {
      throw new HttpError(413, `il progetto è troppo grande per una copia isolata (${file.toLocaleString('it-IT')} file, ${Math.round(byte / MB)} MB; il massimo è ${limiti.fileCopia.toLocaleString('it-IT')} file e ${Math.round(limiti.byteCopia / MB)} MB)`)
    }
    riuscito(await sulPrivato(meta, ['read-tree', meta.base]), 'non riesco a leggere il progetto', 409)
    riuscito(await sulPrivato(meta, ['checkout-index', '-a', '-u']), 'non riesco a copiare il progetto', 409)
  }

  /** Dove sta la copia e la cartella del progetto al suo interno, a partire dalla radice reale. */
  const percorsiCopia = (vera: string, meta: CopiaMeta) => {
    const propria = path.join(vera, meta.id)
    return { propria, cwd: meta.prefisso === '' ? propria : path.join(propria, ...meta.prefisso.split('/')) }
  }

  /**
   * Una copia che c'è già, per un'altra corsa dello stesso progetto (il ciclo di correzione la riusa tra un tentativo e l'altro, così il controllo
   * vede il lavoro del correttore). Deve essere completa e del progetto: di un altro non si presta.
   */
  async function apri(id: unknown, progetto: string): Promise<{ meta: CopiaMeta; cwd: string; radice: string; cartellaCopia: string }> {
    const meta = await carica(id)
    if (meta.progetto !== progetto.slice(0, 100)) throw new HttpError(409, 'la copia è di un altro progetto')
    const vera = await fs.realpath(radice).catch(() => {
      throw new HttpError(404, 'la copia non c’è più')
    })
    const { propria, cwd } = percorsiCopia(vera, meta)
    if (!(await fs.stat(cwd).catch(() => undefined))?.isDirectory()) throw new HttpError(404, 'la copia non c’è più')
    return { meta, cwd, radice: vera, cartellaCopia: propria }
  }

  /** `radice` e `cartellaCopia` sono percorsi reali (senza collegamenti): servono a dire al sandbox quali altre copie nascondere. */
  async function crea({ progetto, cartella, attivita }: { progetto: string; cartella: string; attivita: string }): Promise<{ meta: CopiaMeta; cwd: string; radice: string; cartellaCopia: string }> {
    await fs.mkdir(radice, { recursive: true, mode: 0o700 })
    const vera = await fs.realpath(radice)
    await controllaGit()
    const id = crypto.randomBytes(8).toString('hex')
    const meta: CopiaMeta = {
      id,
      progetto: progetto.slice(0, 100),
      attivita: redact(attivita.split('\n').find(riga => riga.trim() !== '') ?? '').replace(/\s+/g, ' ').trim().slice(0, 300),
      ...(await trovaRepo(cartella)),
      ramo: `autostrada/${id}`,
      creata: Date.now(),
      completa: false,
    }
    // Il conto delle copie e la scheda che ne prenota il posto, una richiesta alla volta: due `crea` insieme non superano il tetto.
    await inSerie('crea', async () => {
      if ((await idPresenti()).length >= limiti.copie) throw new HttpError(429, `ci sono già ${limiti.copie} copie isolate: tieni o scarta quelle che non servono`)
      await writeAtomic(fileMeta(id), JSON.stringify(meta), 0o600)
    })
    try {
      await fs.mkdir(cartellaCopia(id), { mode: 0o700 })
      await preparaGit(meta)
      await materializza(meta)
      const { propria, cwd } = percorsiCopia(vera, meta)
      if (!(await fs.stat(cwd).catch(() => undefined))?.isDirectory()) throw new HttpError(409, 'la cartella del progetto non ha file nell’ultimo commit: la copia isolata parte da lì')
      // La scheda diventa «completa» solo ora; se nel frattempo la copia è stata scartata non la si rimette al mondo.
      await inSerie(id, async () => {
        if ((await leggiMeta(id)) === undefined) throw new HttpError(409, 'la copia è stata scartata mentre la preparavo')
        await writeAtomic(fileMeta(id), JSON.stringify({ ...meta, completa: true }), 0o600)
      })
      return { meta: { ...meta, completa: true }, cwd, radice: vera, cartellaCopia: propria }
    } catch (err) {
      await rimuovi(id).catch(() => undefined)
      throw err
    }
  }

  // ---------- Vedere ----------

  interface Cambi {
    /** Tutti i percorsi modificati, anche oltre quelli che si mostrano. */
    tutti: Map<string, StatoFile>
    file: FileModificato[]
    troncato: boolean
    annidati: string[]
  }

  /** Nell'indice di lavoro i percorsi che non si confrontano: git li considera uguali a come sono nel commit di partenza. */
  async function ignoraNellIndice(meta: CopiaMeta, indice: string, percorsi: readonly string[]): Promise<void> {
    if (percorsi.length === 0) return
    riuscito(await sulPrivato(meta, ['update-index', '--skip-worktree', '-z', '--stdin'], { indice, input: Buffer.from(`${percorsi.join('\0')}\0`) }), 'non riesco a leggere la copia')
  }

  /**
   * Cosa è cambiato rispetto al commit di partenza, usando un indice temporaneo: i file nuovi vi entrano "da aggiungere" così git li confronta come gli altri.
   * Quello che git non sa confrontare, o che non si deve tenere, risulta `speciale` e non si tocca: i file di tipo speciale (una FIFO, un socket),
   * con più nomi (un collegamento fisico a un file di fuori), illeggibili o con un nome che git rifiuta (`.GIT`, un `.gitmodules` che è un collegamento).
   * I sottomoduli restano come nel commit di partenza, anche se l'agente ci ha messo dentro un repo.
   */
  async function cambi(meta: CopiaMeta, indice: string): Promise<Cambi> {
    const guarda = osservatore(cartellaCopia(meta.id))
    const voci = righeNul(riuscito(await sulPrivato(meta, ['ls-files', '-s', '-z'], { indice }), 'non riesco a leggere la copia'))
    await ignoraNellIndice(meta, indice, voci.filter(voce => voce.startsWith('160000 ')).map(voce => voce.slice(voce.indexOf('\t') + 1)))
    const [nuovi, modificati] = await Promise.all([
      sulPrivato(meta, ['ls-files', '-o', '--exclude-standard', '-z'], { indice }).then(esito => righeNul(riuscito(esito, 'non riesco a leggere la copia'))),
      sulPrivato(meta, ['ls-files', '-m', '-z'], { indice }).then(esito => righeNul(riuscito(esito, 'non riesco a leggere la copia'))),
    ])
    const annidati = nuovi.filter(voce => voce.endsWith('/')).map(voce => voce.slice(0, -1))
    const nuoviFile = nuovi.filter(voce => !voce.endsWith('/'))
    const speciali = new Set<string>()
    const specialiNellIndice: string[] = []
    await Promise.all([
      ...modificati.map(async voce => {
        if (!nonTenibile(await guarda(voce))) return
        speciali.add(voce)
        specialiNellIndice.push(voce)
      }),
      ...nuoviFile.map(async voce => {
        if (nonTenibile(await guarda(voce))) speciali.add(voce)
      }),
    ])
    await ignoraNellIndice(meta, indice, specialiNellIndice)
    const daAggiungere = nuoviFile.filter(voce => !speciali.has(voce))
    if (daAggiungere.length > 0) {
      const aggiunti = await sulPrivato(meta, ['add', '-N', '--ignore-errors', '--pathspec-from-file=-', '--pathspec-file-nul'], { indice, input: Buffer.from(`${daAggiungere.join('\0')}\0`) })
      if (aggiunti.code !== 0) {
        const presenti = new Set(righeNul(riuscito(await sulPrivato(meta, ['ls-files', '-z'], { indice }), 'non riesco a leggere i file nuovi')))
        const rifiutati = daAggiungere.filter(voce => !presenti.has(voce))
        if (aggiunti.troncato || rifiutati.length === 0) riuscito(aggiunti, 'non riesco a leggere i file nuovi')
        for (const voce of rifiutati) speciali.add(voce)
      }
    }
    const [stati, numeri] = await Promise.all([
      sulPrivato(meta, [...DIFF, '--name-status', '-z', meta.base], { indice }),
      sulPrivato(meta, [...DIFF, '--numstat', '-z', meta.base], { indice }),
    ])
    const statiNul = righeNul(riuscito(stati, 'non riesco a confrontare la copia'))
    const tutti = new Map<string, StatoFile>()
    for (let i = 0; i + 1 < statiNul.length; i += 2) {
      const lettera = statiNul[i]
      const percorso = statiNul[i + 1]
      if (lettera === undefined || percorso === undefined) continue
      tutti.set(percorso, lettera.startsWith('A') ? 'nuovo' : lettera.startsWith('D') ? 'cancellato' : lettera.startsWith('T') ? 'tipo' : 'modificato')
    }
    for (const percorso of speciali) tutti.set(percorso, 'speciale')
    const conteggi = new Map<string, { aggiunte: number | null; rimosse: number | null; binario: boolean }>()
    for (const voce of righeNul(riuscito(numeri, 'non riesco a confrontare la copia'))) {
      const primo = voce.indexOf('\t')
      const secondo = voce.indexOf('\t', primo + 1)
      if (primo === -1 || secondo === -1) continue
      const aggiunte = voce.slice(0, primo)
      const rimosse = voce.slice(primo + 1, secondo)
      const binario = aggiunte === '-' || rimosse === '-'
      conteggi.set(voce.slice(secondo + 1), { aggiunte: binario ? null : Number(aggiunte), rimosse: binario ? null : Number(rimosse), binario })
    }
    const ordinati = [...tutti].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    const file = ordinati.slice(0, limiti.fileElenco).map(([percorso, stato]): FileModificato => ({ path: percorso, stato, ...(conteggi.get(percorso) ?? { aggiunte: null, rimosse: null, binario: false }) }))
    return { tutti, file, troncato: ordinati.length > file.length, annidati }
  }

  async function modifiche(id: unknown): Promise<Modifiche> {
    const meta = await carica(id)
    return conIndice(meta, async indice => {
      const { file, troncato, annidati } = await cambi(meta, indice)
      return { base: meta.base, file, troncato, annidati }
    })
  }

  async function patch(id: unknown, file: unknown): Promise<Patch> {
    const relativo = percorsoRelativo(file)
    const meta = await carica(id)
    return conIndice(meta, async indice => {
      const stato = (await cambi(meta, indice)).tutti.get(relativo)
      if (stato === undefined) throw new HttpError(404, 'questo file non risulta modificato')
      if (stato === 'speciale') return { file: relativo, testo: '', troncato: false, binario: false }
      const esito = await sulPrivato(meta, [...DIFF, '-p', meta.base, '--', relativo], { indice, max: limiti.bytePatch })
      if (!esito.troncato && esito.code !== 0) riuscito(esito, 'non riesco a leggere la differenza')
      let testo = esito.out.toString('utf8')
      if (esito.troncato) testo = testo.slice(0, Math.max(0, testo.lastIndexOf('\n')))
      return { file: relativo, testo: redact(testo), troncato: esito.troncato, binario: /^Binary files /m.test(testo) }
    })
  }

  // ---------- Tenere o scartare ----------

  /** Il nome e la posta per il commit: quelli di git dell'utente (sono solo letti), o quelli di Autostrada. */
  async function identita(meta: CopiaMeta): Promise<Record<string, string>> {
    const env = { PATH: process.env.PATH || '/usr/local/bin:/usr/bin:/bin', HOME: home, LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0' }
    const leggi = async (chiave: string, ripiego: string, max: number) => {
      const esito = await eseguiGit(git, [`--git-dir=${meta.gitDir}`, 'config', '--get', chiave], { cwd: meta.repo, env, max: 1024, ms: 10_000 }).catch(() => undefined)
      return (esito?.code === 0 ? pulita(esito.out.toString('utf8'), max) : '') || ripiego
    }
    const nome = await leggi('user.name', 'Autostrada', 100)
    const email = await leggi('user.email', 'autostrada@localhost', 100)
    return { GIT_AUTHOR_NAME: nome, GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_NAME: nome, GIT_COMMITTER_EMAIL: email }
  }

  const fileSpeciale = (relativo: string) => new HttpError(409, `«${relativo}» è un file speciale (di un tipo che git non tiene, con più nomi, illeggibile o con un nome riservato): toglilo, o scarta la copia`)

  /** Un file che si tiene è normale (o un collegamento) e non enorme. Dà la sua dimensione. */
  async function controllaFile(copia: string, relativo: string): Promise<number> {
    const visto = await osservatore(copia)(relativo)
    if (visto === 'assente') throw new HttpError(409, `«${relativo}» è cambiato mentre lo leggevo: riprova`)
    if (visto === 'negato' || nonNormale(visto)) throw fileSpeciale(relativo)
    if (visto.size > limiti.byteFile) throw new HttpError(413, `«${relativo}» è troppo grande per tenerlo da qui (${Math.round(visto.size / MB)} MB, il massimo è ${Math.round(limiti.byteFile / MB)} MB)`)
    return visto.size
  }

  function tieni(id: unknown): Promise<Tenuta> {
    return inSerie(typeof id === 'string' ? id : '', async () => {
      const meta = await carica(id)
      const copia = cartellaCopia(meta.id)
      const preso = await eseguiGit(git, [...GIT_BASE, `--git-dir=${meta.gitDir}`, 'show-ref', '--verify', '--quiet', `refs/heads/${meta.ramo}`], { cwd: meta.repo, env: ambienteGit(), max: 1024, ms: 30_000 })
      if (preso.code === 0) throw new HttpError(409, `il ramo ${meta.ramo} esiste già nel repo: non lo tocco. Cambia nome a quel ramo, o scarta la copia`)
      const { commit, file } = await conIndice(meta, async indice => {
        const trovati = await cambi(meta, indice)
        if (trovati.annidati.length > 0) {
          throw new HttpError(409, `dentro la copia c’è un altro repo git (${trovati.annidati.slice(0, 3).join(', ')}): non si tiene. Toglilo, o scarta la copia`)
        }
        if (trovati.tutti.size === 0) throw new HttpError(409, 'la copia non ha modifiche da tenere')
        if (trovati.troncato) throw new HttpError(413, `le modifiche sono troppe per tenerle da qui (più di ${limiti.fileElenco} file)`)
        let byte = 0
        for (const [percorso, stato] of trovati.tutti) {
          if (stato === 'speciale') throw fileSpeciale(percorso)
          if (stato !== 'cancellato') byte += await controllaFile(copia, percorso)
        }
        if (byte > limiti.byteCopia) throw new HttpError(413, `le modifiche sono troppo grandi per tenerle da qui (${Math.round(byte / MB)} MB, il massimo è ${Math.round(limiti.byteCopia / MB)} MB)`)
        riuscito(await sulPrivato(meta, ['add', '-A'], { indice }), 'non riesco a preparare le modifiche', 409)
        const albero = riuscito(await sulPrivato(meta, ['write-tree'], { indice }), 'non riesco a preparare le modifiche').toString('utf8').trim()
        const prima = meta.attivita.slice(0, 60)
        const messaggio = ['-m', `Autostrada: ${prima === '' ? 'modifiche di una corsa' : prima}`, '-m', `Corsa nel progetto «${meta.progetto}», copia isolata ${meta.id}.`]
        const autore = await identita(meta)
        const nuovo = riuscito(await eseguiGit(git, [...GIT_BASE, '-c', 'core.bare=false', `--git-dir=${cartellaGit(meta.id)}`, 'commit-tree', albero, '-p', meta.base, ...messaggio], { cwd: radice, env: ambienteGit({ GIT_OBJECT_DIRECTORY: meta.oggetti, ...autore }) }), 'non riesco a salvare le modifiche')
          .toString('utf8')
          .trim()
        if (!SHA.test(nuovo)) throw new HttpError(500, 'git ha dato un risultato che non capisco')
        const ramo = await eseguiGit(git, [...GIT_BASE, `--git-dir=${meta.gitDir}`, 'update-ref', '-m', `autostrada: ${meta.id}`, `refs/heads/${meta.ramo}`, nuovo, ''], { cwd: meta.repo, env: ambienteGit(autore) })
        if (ramo.code !== 0) throw new HttpError(409, `non riesco a creare il ramo ${meta.ramo} nel repo: ${coda(ramo.err) || 'esiste già?'}`)
        return { commit: nuovo, file: trovati.tutti.size }
      })
      await rimuovi(meta.id).catch(() => undefined)
      return { ramo: meta.ramo, commit, repo: meta.repo, file }
    })
  }

  function scarta(id: unknown): Promise<void> {
    return inSerie(typeof id === 'string' ? id : '', async () => {
      if (typeof id !== 'string' || !ID.test(id)) throw new HttpError(404, 'copia non trovata (forse è già stata tenuta o scartata)')
      // Anche una copia con la scheda illeggibile si toglie: se non c'è proprio niente, non c'è.
      const resti = await Promise.all([cartellaCopia(id), cartellaGit(id), fileMeta(id)].map(p => fs.lstat(p).then(() => true, () => false)))
      if (!resti.includes(true)) throw new HttpError(404, 'copia non trovata (forse è già stata tenuta o scartata)')
      await rimuovi(id)
    })
  }

  async function elenco(): Promise<CopiaMeta[]> {
    const metas = await Promise.all((await idPresenti()).slice(0, 200).map(leggiMeta))
    return metas.filter((m): m is CopiaMeta => m !== undefined).sort((a, b) => b.creata - a.creata)
  }

  return { crea, apri, elenco, modifiche, patch, tieni, scarta }
}

export type Copie = ReturnType<typeof createCopie>

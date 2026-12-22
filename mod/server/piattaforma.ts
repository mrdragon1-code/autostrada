// Tutto quello che cambia tra Linux e Windows, in un posto solo: cartelle, percorsi, permessi privati, processi, programmi da
// trovare, apertura del browser. Il resto del codice chiede qui e non guarda `process.platform`. Su Linux ogni funzione fa quello
// che il codice faceva da sé; su Windows usa le cartelle di sistema (`%LOCALAPPDATA%`, `%APPDATA%`), `icacls` e `taskkill`.
// `creaPiattaforma` prende sistema, ambiente, file e comandi dall'esterno, così i test provano anche Windows su Linux.
import { execFile, spawn, spawnSync, type ChildProcess } from 'node:child_process'
import crypto from 'node:crypto'
import fss from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export interface EsitoComando {
  code: number | null
  stdout: string
}

/** Come si avviano i programmi di sistema: sempre con argomenti separati, mai con una shell. */
export interface Esecutore {
  esegui(file: string, args: string[], env?: Record<string, string>, attesaMs?: number, cwd?: string): Promise<EsitoComando>
  eseguiSync(file: string, args: string[]): EsitoComando
  /** Lascia andare il programma per conto suo (browser): un errore di avvio si ignora. */
  avvia(file: string, args: string[], opz: { detached: boolean }): void
}

export const esecutoreVero: Esecutore = {
  esegui: (file, args, env, attesaMs = 20_000, cwd) =>
    new Promise(resolve => {
      execFile(file, args, { ...(env === undefined ? {} : { env }), ...(cwd === undefined ? {} : { cwd }), timeout: attesaMs, maxBuffer: 256 * 1024, encoding: 'utf8', windowsHide: true }, (err, stdout) => {
        resolve({ code: err === null ? 0 : typeof err.code === 'number' ? err.code : null, stdout: typeof stdout === 'string' ? stdout : '' })
      })
    }),
  eseguiSync: (file, args) => {
    const esito = spawnSync(file, args, { encoding: 'utf8', timeout: 20_000, maxBuffer: 256 * 1024, windowsHide: true })
    return { code: esito.error === undefined ? esito.status : null, stdout: esito.stdout ?? '' }
  },
  avvia: (file, args, { detached }) => {
    spawn(file, args, { stdio: 'ignore', detached, windowsHide: true }).on('error', () => undefined).unref()
  },
}

export interface Dipendenze {
  os: Pick<typeof os, 'platform' | 'homedir' | 'tmpdir' | 'userInfo' | 'devNull'>
  env: NodeJS.ProcessEnv
  fs: Pick<typeof fss, 'accessSync' | 'statSync' | 'constants'> & { promises: Pick<typeof fss.promises, 'writeFile' | 'mkdir' | 'rm' | 'readdir' | 'lstat' | 'chmod'> }
  esecutore: Esecutore
  kill: typeof process.kill
}

/** I canali privati del sito: i codici d'ingresso, il ponte con le sessioni di Claude Code, le approvazioni delle corse. */
export type NomeCanale = 'codici' | 'sessioni' | 'approva'
export type Problema = 'non-tuo' | 'esposto' | 'non-verificabile'
/** `lettura`: nessun altro deve poter leggere (una chiave). `scrittura`: nessun altro deve poter modificare (una configurazione). */
export type ModoPrivato = 'lettura' | 'scrittura'
type InfoFile = { uid: number; mode: number }

const PATH_LINUX = '/usr/local/bin:/usr/bin:/bin'
/** Solo eseguibili veri: un `.cmd` o `.bat` senza shell non parte (Node lo rifiuta), quindi non si propone. */
const ESTENSIONI_WINDOWS = ['.com', '.exe']
const AMMINISTRATORI = /^(?:builtin\\)?(?:administrators|amministratori|administratoren|administrateurs|administradores)$/i
const SISTEMA = /^(?:[^\\]+\\)?(?:system|système|sistema)$/i
/** Le sigle di `icacls` che danno il potere di modificare (o di cambiare i permessi, o di diventare proprietari). */
/** Quanto si aspetta `rm` su un albero grande: la prova di 20 s dei comandi brevi lo fermerebbe a metà. */
const ATTESA_RIMOZIONE_MS = 10 * 60_000
/**
 * Toglie, dalla cartella corrente, un albero più profondo di PATH_MAX: scende un livello alla volta con nomi relativi, così nessun
 * percorso supera il limite. Serve quando `rm` non ci riesce (i coreutils in Rust, per esempio, usano percorsi interi).
 */
const SVUOTA_ALBERO = `
const fs = require('node:fs')
const scendi = []
for (;;) {
  try { fs.chmodSync('.', 0o700) } catch {}
  let sotto
  for (const nome of fs.readdirSync('.')) {
    if (sotto === undefined && fs.lstatSync(nome).isDirectory()) sotto = nome
    else if (!fs.lstatSync(nome).isDirectory()) fs.unlinkSync(nome)
  }
  if (sotto !== undefined) { try { fs.chmodSync(sotto, 0o700) } catch {} process.chdir(sotto); scendi.push(sotto); continue }
  if (scendi.length === 0) break
  process.chdir('..')
  fs.rmdirSync(scendi.pop())
}
`
/** Gli account che possono sempre cambiare i permessi di un file: SYSTEM (S-1-5-18) e Administrators (S-1-5-32-544), anche quando `icacls` li scrive come SID. */
const SID_AMMESSI = /^\*?S-1-5-(?:18|32-544)$/i
const DIRITTI_DI_SCRITTURA = new Set(['F', 'M', 'W', 'WD', 'AD', 'WO', 'WDAC', 'GW', 'GA', 'DC', 'D'])

export function creaPiattaforma(dip: Partial<Dipendenze> = {}) {
  const sistema = dip.os ?? os
  const env = dip.env ?? process.env
  const file = dip.fs ?? fss
  const esecutore = dip.esecutore ?? esecutoreVero
  const uccidi: typeof process.kill = dip.kill ?? ((pid, segnale) => process.kill(pid, segnale))
  const windows = sistema.platform() === 'win32'
  const P = windows ? path.win32 : path.posix

  /** Su Windows i nomi delle variabili non distinguono le maiuscole (e una copia dell'ambiente le tiene come sono). */
  const variabile = (nome: string, ambiente: NodeJS.ProcessEnv = env): string | undefined => {
    if (!windows) return ambiente[nome]
    const chiave = Object.keys(ambiente).find(k => k.toLowerCase() === nome.toLowerCase())
    return chiave === undefined ? undefined : ambiente[chiave]
  }

  const casa = () => sistema.homedir()
  /** Con un'altra casa (le prove, una casa data dall'esterno) le cartelle di sistema dell'utente vero non valgono. */
  const dati = (c = casa()) => (windows ? (c === casa() && variabile('LOCALAPPDATA')) || P.join(c, 'AppData', 'Local') : P.join(c, '.local', 'share'))
  const config = (c = casa()) => (windows ? (c === casa() && variabile('APPDATA')) || P.join(c, 'AppData', 'Roaming') : P.join(c, '.config'))

  const percorsoProgrammi = (): string => {
    const dichiarato = variabile('PATH')
    if (dichiarato) return dichiarato
    if (!windows) return PATH_LINUX
    const radice = variabile('SystemRoot') || 'C:\\Windows'
    return `${P.join(radice, 'System32')};${radice}`
  }

  /** L'ambiente minimo per far partire un programma di sistema: il PATH, e su Windows le variabili senza cui non parte. */
  const ambienteSistema = (): Record<string, string> => {
    const out: Record<string, string> = { PATH: percorsoProgrammi() }
    if (windows) for (const nome of ['SystemRoot', 'windir', 'ComSpec', 'PATHEXT', 'TEMP', 'TMP']) {
      const valore = variabile(nome)
      if (valore !== undefined) out[nome] = valore
    }
    return out
  }

  /**
   * Un programma di Windows con il percorso intero: Node su Windows cerca prima nella cartella corrente e poi nel PATH, e un
   * `icacls.exe` o `taskkill.exe` messo lì al posto di quello vero verrebbe eseguito con i nostri permessi.
   */
  const programmaDiSistema = (nome: string): string => P.join(variabile('SystemRoot') || 'C:\\Windows', 'System32', `${nome}.exe`)

  const utente = () => variabile('USERNAME') || sistema.userInfo().username

  const runtime = () => (windows ? P.join(dati(), 'autostrada', 'run') : variabile('XDG_RUNTIME_DIR') || sistema.tmpdir())

  // ---------- Canali privati ----------

  /**
   * L'indirizzo di un canale. Linux: un socket Unix in `runtime` (o dove dicono `AUTOSTRADA_SOCKET` e `AUTOSTRADA_APPROVA_SOCKET`).
   * Windows: una named pipe `\\.\pipe\autostrada-<utente>-<nome>`; la sua DACL di default dà lettura a tutti, per questo chi
   * si collega mostra anche un token (vedi `canale.ts`).
   */
  const canale = (nome: NomeCanale): string => {
    const dichiarato = variabile('AUTOSTRADA_SOCKET')
    const pipe = (voce: string) => `\\\\.\\pipe\\autostrada-${utente().replace(/\W/g, '_')}-${voce}`
    const codici = dichiarato || (windows ? pipe('codici') : P.join(runtime(), 'autostrada.sock'))
    if (nome === 'codici') return codici
    if (nome === 'sessioni') return `${codici}.mod`
    if (dichiarato) return variabile('AUTOSTRADA_APPROVA_SOCKET') || `${codici}.approva`
    return variabile('AUTOSTRADA_APPROVA_SOCKET') || (windows ? pipe('approva') : P.join(runtime(), 'autostrada-approva.sock'))
  }

  /** Dove sta il token di un canale: accanto allo stato, con il nome del canale (o, per un indirizzo dato da fuori, il suo nome e un'impronta). */
  const fileToken = (indirizzo: string): string => {
    const nome = (windows ? /^\\\\\.\\pipe\\autostrada-[^-]*-(.+)$/.exec(indirizzo)?.[1] : undefined) ?? `${P.basename(indirizzo).replace(/[^\w.-]/g, '_')}-${crypto.createHash('sha256').update(indirizzo).digest('hex').slice(0, 8)}`
    return P.join(runtime(), `autostrada-${nome}.token`)
  }

  const normalizza = (p: string): string => {
    const pieno = P.resolve(p)
    return windows ? pieno.toLowerCase() : pieno
  }

  const dentroA = (radice: string, p: string): boolean => {
    const relativo = P.relative(radice, p)
    return relativo === '' || (relativo !== '..' && !relativo.startsWith(`..${P.sep}`) && !P.isAbsolute(relativo))
  }

  /**
   * Un pezzo di percorso che un utente ha scritto può stare in una cartella? Su Windows no se ha caratteri che il sistema legge in
   * un altro modo (`\\` e `:` per i percorsi e i flussi alternativi `file:flusso`, `* ? " < > |`), se finisce con punto o spazio
   * (Windows li toglie: `a.md.` è `a.md`) o se è un nome riservato (`CON`, `NUL`, `COM1`…, anche con un'estensione: `CON.md`
   * apre la console, non un file). Su Linux ogni pezzo va bene: ci pensano gli altri controlli.
   */
  const nomeSicuro = (nome: string): boolean =>
    !windows || !(/[\\:*?"<>|\u0000-\u001f]/.test(nome) || /[. ]$/.test(nome) || /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[0-9¹²³])(?:\..*)?$/i.test(nome))

  const espandiCasa = (voce: string, c = casa()): string | undefined => {
    if (voce === '~') return c
    if (voce.startsWith('~/') || (windows && voce.startsWith('~\\'))) return P.join(c, voce.slice(2))
    return undefined
  }

  const trovaEseguibile = (nome: string, ambiente: NodeJS.ProcessEnv = env): string | undefined => {
    const cartelle = (variabile('PATH', ambiente) ?? '').split(P.delimiter)
    if (windows) {
      const ammesse = (variabile('PATHEXT', ambiente) ?? '.COM;.EXE;.BAT;.CMD').toLowerCase().split(';').filter(e => ESTENSIONI_WINDOWS.includes(e))
      const conEstensione = ammesse.includes(P.extname(nome).toLowerCase())
      const candidati = conEstensione ? [nome] : ammesse.map(e => nome + e)
      for (const dir of cartelle) {
        if (!P.isAbsolute(dir)) continue
        for (const candidato of candidati) {
          const percorso = P.join(dir, candidato)
          if (file.statSync(percorso, { throwIfNoEntry: false })?.isFile()) return percorso
        }
      }
      return undefined
    }
    for (const dir of cartelle) {
      if (!P.isAbsolute(dir)) continue
      const percorso = P.join(dir, nome)
      try {
        file.accessSync(percorso, file.constants.X_OK)
        return percorso
      } catch {
        // Non è in questa cartella.
      }
    }
    return undefined
  }

  const claudePredefinito = (c = casa()) => P.join(c, '.local', 'bin', windows ? 'claude.exe' : 'claude')

  // ---------- Permessi privati ----------

  const rimedioPrivato = (percorso: string) => (windows ? `icacls "${percorso}" /inheritance:r /grant:r "${utente()}:F"` : 'chmod 600')

  const argomentiIcacls = (percorso: string, cartella: boolean) => [percorso, '/inheritance:r', '/grant:r', `${utente()}:${cartella ? '(OI)(CI)F' : 'F'}`]

  const ammesso = (principale: string): boolean => {
    const nome = principale.trim()
    const ultimo = nome.split('\\').pop() ?? nome
    return ultimo.toLowerCase() === utente().toLowerCase() || AMMINISTRATORI.test(nome) || SISTEMA.test(nome) || SID_AMMESSI.test(nome)
  }

  /** Dall'uscita di `icacls` guarda chi ha accesso: undefined se tutto è privato. Una riga che non si capisce vale come non verificabile. */
  const giudicaAcl = (uscita: string, percorso: string, modo: ModoPrivato): Problema | undefined => {
    const proprio = P.normalize(percorso).toLowerCase()
    let viste = 0
    for (const riga of uscita.split(/\r?\n/)) {
      let r = riga.trim()
      if (r.toLowerCase().startsWith(proprio)) r = r.slice(proprio.length).trim()
      const m = /^(.+?):((?:\([^)]*\))+)$/.exec(r)
      if (m === null) continue
      viste++
      const sigle = [...(m[2] ?? '').matchAll(/\(([^)]*)\)/g)].flatMap(x => (x[1] ?? '').split(','))
      if (sigle.includes('DENY') || ammesso(m[1] ?? '')) continue
      if (modo === 'lettura' || sigle.some(s => DIRITTI_DI_SCRITTURA.has(s))) return 'esposto'
    }
    return viste === 0 ? 'non-verificabile' : undefined
  }

  const giudicaUnix = (info: InfoFile, modo: ModoPrivato): Problema | undefined => {
    if (typeof process.getuid === 'function' && info.uid !== process.getuid()) return 'non-tuo'
    return (info.mode & (modo === 'lettura' ? 0o077 : 0o022)) !== 0 ? 'esposto' : undefined
  }

  /** Il file è tuo e nessun altro lo legge (o lo modifica, secondo `modo`)? Su Windows guarda le ACL: ammessi solo tu, SYSTEM e gli amministratori. */
  const verificaPrivato = async (percorso: string, info: InfoFile, modo: ModoPrivato = 'lettura'): Promise<Problema | undefined> => {
    if (!windows) return giudicaUnix(info, modo)
    const esito = await esecutore.esegui(programmaDiSistema('icacls'), [percorso]).catch((): EsitoComando => ({ code: null, stdout: '' }))
    return esito.code === 0 ? giudicaAcl(esito.stdout, percorso, modo) : 'non-verificabile'
  }

  const verificaPrivatoSync = (percorso: string, info: InfoFile, modo: ModoPrivato = 'lettura'): Problema | undefined => {
    if (!windows) return giudicaUnix(info, modo)
    const esito = esecutore.eseguiSync(programmaDiSistema('icacls'), [percorso])
    return esito.code === 0 ? giudicaAcl(esito.stdout, percorso, modo) : 'non-verificabile'
  }

  const restringi = async (percorso: string, cartella: boolean) => {
    const esito = await esecutore.esegui(programmaDiSistema('icacls'), argomentiIcacls(percorso, cartella)).catch((): EsitoComando => ({ code: null, stdout: '' }))
    if (esito.code !== 0) throw new Error(`non riesco a rendere privato ${percorso}`)
  }

  /** Scrive un file leggibile solo da te. Su Windows i permessi si stringono prima di scriverci il contenuto; se non si riesce, il file si toglie e c'è l'errore. */
  const scriviPrivato = async (percorso: string, dati: string | Uint8Array): Promise<void> => {
    if (!windows) {
      await file.promises.writeFile(percorso, dati, { mode: 0o600 })
      return
    }
    await file.promises.writeFile(percorso, '')
    try {
      await restringi(percorso, false)
      await file.promises.writeFile(percorso, dati)
    } catch (err) {
      await file.promises.rm(percorso, { force: true }).catch(() => undefined)
      throw err
    }
  }

  const creaCartellaPrivata = async (cartella: string): Promise<void> => {
    await file.promises.mkdir(cartella, { recursive: true, mode: 0o700 })
    if (windows) await restringi(cartella, true)
  }

  // ---------- Processi ----------

  const segnaliGraduali = !windows
  const opzioniFiglio = { detached: !windows, windowsHide: true } as const

  /**
   * Ferma un processo e quelli che ha avviato. Su Linux `process.kill(-pid)` colpisce il gruppo (il processo nasce con
   * `detached`), oppure con `gruppo: false` solo il processo; un errore (il gruppo non c'è più) arriva a chi chiama.
   * Su Windows `taskkill /T /F` toglie l'albero, sempre di colpo: i segnali graduali non esistono.
   */
  const chiudiAlbero = (bersaglio: number | Pick<ChildProcess, 'pid' | 'kill' | 'exitCode' | 'signalCode'>, segnale: NodeJS.Signals = 'SIGKILL', { gruppo = true } = {}): void => {
    const pid = typeof bersaglio === 'number' ? bersaglio : bersaglio.pid
    const figlio = typeof bersaglio === 'number' ? undefined : bersaglio
    if (windows) {
      // Un processo già uscito ha il suo numero libero: `taskkill` potrebbe colpire un altro programma che lo ha preso.
      if (figlio !== undefined && (figlio.exitCode != null || figlio.signalCode != null)) return
      if (pid === undefined) {
        figlio?.kill()
        return
      }
      void esecutore.esegui(programmaDiSistema('taskkill'), ['/PID', String(pid), '/T', '/F']).then(esito => {
        if (esito.code !== 0) figlio?.kill()
      })
      return
    }
    if (pid === undefined) figlio?.kill(segnale)
    else if (gruppo) uccidi(-pid, segnale)
    else if (figlio === undefined) uccidi(pid, segnale)
    else figlio.kill(segnale)
  }

  /** Ci sono ancora processi vivi nel gruppo (o, su Windows, il processo)? Un permesso negato (EPERM) vuol dire che c'è. */
  const alberoVivo = (pid: number): boolean => {
    try {
      uccidi(windows ? pid : -pid, 0)
      return true
    } catch (err) {
      return (err as NodeJS.ErrnoException).code === 'EPERM'
    }
  }

  /** Toglie un albero che `fs.rm` non riesce a togliere (più profondo di PATH_MAX, cartelle chiuse o in sola lettura). Dà errore se non ci riesce. */
  const rimuoviForzato = async (cartella: string): Promise<void> => {
    if (windows) {
      const sblocca = async (p: string): Promise<void> => {
        const info = await file.promises.lstat(p).catch(() => undefined)
        if (info === undefined || info.isSymbolicLink()) return
        await file.promises.chmod(p, info.isDirectory() ? 0o777 : 0o666).catch(() => undefined)
        if (info.isDirectory()) for (const voce of await file.promises.readdir(p).catch((): string[] => [])) await sblocca(P.join(p, voce))
      }
      await sblocca(cartella)
      await file.promises.rm(cartella, { recursive: true, force: true, maxRetries: 3 })
      return
    }
    const env = { PATH: percorsoProgrammi() }
    await esecutore.esegui('chmod', ['-R', 'u+rwX', '--', cartella], env, ATTESA_RIMOZIONE_MS)
    const esito = await esecutore.esegui('rm', ['-rf', '--', cartella], env, ATTESA_RIMOZIONE_MS)
    if (esito.code === 0) return
    const svuota = await esecutore.esegui(process.execPath, ['-e', SVUOTA_ALBERO], env, ATTESA_RIMOZIONE_MS, cartella)
    if (svuota.code !== 0) throw new Error(`non riesco a togliere ${cartella}`)
    await file.promises.rm(cartella, { recursive: true, force: true })
  }

  // ---------- Il resto del sistema ----------

  /** Apre un indirizzo web nel browser. Su Windows passa dal gestore dei protocolli (non da `cmd`, che rilegge `&` e `%`) e solo per http e https. */
  const apriBrowser = (url: string): boolean => {
    if (!windows) {
      esecutore.avvia('xdg-open', [url], { detached: true })
      return true
    }
    if (!/^https?:\/\/[^\s"<>^|]+$/i.test(url)) return false
    esecutore.avvia(programmaDiSistema('rundll32'), ['url.dll,FileProtocolHandler', url], { detached: false })
    return true
  }

  /** Apre una cartella nel gestore dei file. Su Windows solo una cartella che esiste: lo stesso gestore avvierebbe un programma. */
  const apriCartella = (cartella: string): boolean => {
    if (!windows) {
      esecutore.avvia('xdg-open', [cartella], { detached: true })
      return true
    }
    if (!P.isAbsolute(cartella) || !file.statSync(cartella, { throwIfNoEntry: false })?.isDirectory()) return false
    esecutore.avvia(programmaDiSistema('rundll32'), ['url.dll,FileProtocolHandler', P.normalize(cartella)], { detached: false })
    return true
  }

  /** Una casa finta per i programmi che leggono la configurazione dell'utente (git nelle copie): non esiste, quindi non c'è niente da leggere. */
  const homeFinta = (): Record<string, string> => {
    if (!windows) return { HOME: '/nonexistent', XDG_CONFIG_HOME: '/nonexistent' }
    const finta = `${variabile('SystemDrive') || 'C:'}\\nonexistent`
    return { HOME: finta, USERPROFILE: finta, APPDATA: finta, LOCALAPPDATA: finta, XDG_CONFIG_HOME: finta }
  }

  const flagApertura = {
    senzaSeguire: windows ? 0 : (file.constants.O_NOFOLLOW ?? 0),
    senzaBloccare: windows ? 0 : (file.constants.O_NONBLOCK ?? 0),
  } as const

  /** Dove O_NOFOLLOW non esiste (Windows) un collegamento simbolico al posto del file si rifiuta guardandolo prima di aprire. */
  const rifiutaCollegamento = async (percorso: string): Promise<void> => {
    if (flagApertura.senzaSeguire !== 0) return
    if ((await file.promises.lstat(percorso).catch(() => undefined))?.isSymbolicLink() === true) throw Object.assign(new Error('è un collegamento'), { code: 'ELOOP' })
  }

  return {
    windows,
    /** Il sandbox dei comandi di Claude Code esiste solo su Linux (e macOS, WSL2): su Windows nativo no. */
    sandboxDisponibile: !windows,
    /** Il modulo `path` di questa piattaforma: separatori e radici di Windows anche quando il codice gira altrove (le prove). */
    percorsi: P,
    /** Il comando che accende il sito, da dire a chi lo trova spento. */
    comandoAvvioSito: windows ? 'autostrada-sito --avvia' : 'systemctl --user start autostrada-sito',
    nullDevice: sistema.devNull,
    flagApertura,
    rifiutaCollegamento,
    cartelle: {
      home: casa,
      config,
      dati,
      /** Dove sta la configurazione di opencode: `~/.config/opencode` anche su Windows, che non ha un'altra cartella sua. */
      configOpencode: (c = casa()) => P.join(c, '.config', 'opencode'),
      /** Dove il servizio di opencode scrive il suo indirizzo: `~/.local/state/opencode` (o `XDG_STATE_HOME`). */
      statoOpencode: (c = casa()) => P.join((c === casa() && variabile('XDG_STATE_HOME')) || P.join(c, '.local', 'state'), 'opencode'),
      worktrees: (c = casa()) => P.join(dati(c), 'autostrada', 'worktrees'),
      /** I socket: `XDG_RUNTIME_DIR` (o la cartella temporanea) su Linux, una cartella dell'app su Windows. */
      runtime,
    },
    canale,
    fileToken,
    normalizza,
    dentroA,
    nomeSicuro,
    espandiCasa,
    trovaEseguibile,
    claudePredefinito,
    percorsoProgrammi,
    ambienteSistema,
    homeFinta,
    verificaPrivato,
    verificaPrivatoSync,
    rimedioPrivato,
    scriviPrivato,
    creaCartellaPrivata,
    segnaliGraduali,
    opzioniFiglio,
    chiudiAlbero,
    alberoVivo,
    rimuoviForzato,
    apriBrowser,
    apriCartella,
  }
}

export type Piattaforma = ReturnType<typeof creaPiattaforma>

export const piattaforma = creaPiattaforma()

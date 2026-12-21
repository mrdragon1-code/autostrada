// I canali privati del sito (codici d'ingresso, sessioni di Claude Code, approvazioni delle corse): come si aprono, come ci si
// collega e come ci si protegge. Su Linux sono socket Unix 600 e non cambia niente. Su Windows sono named pipe, che di
// default può leggere chiunque: ogni connessione deve cominciare con una riga col token di sessione, che il sito genera
// all'avvio e scrive in un file privato (`autostrada-<nome>.token`, accanto allo stato). Chi non lo mostra viene chiuso.
// `AUTOSTRADA_CANALE_TOKEN=1` lo richiede anche su Linux (per le prove); le funzioni prendono anche la scelta da fuori.
import crypto from 'node:crypto'
import fss from 'node:fs'
import net from 'node:net'
import path from 'node:path'

import { piattaforma, type Piattaforma } from './piattaforma.ts'

export const GIA_IN_ASCOLTO = 'un altro sito ascolta già su questo socket'
/** Quanto aspetta il sito la riga del token: chi non scrive niente non è un client nostro. */
const ATTESA_TOKEN_MS = 3000
/** Il token è 32 byte in esadecimale: una riga più lunga non è un token. */
const LUNGHEZZA_TOKEN = 64
const MAX_RIGA_TOKEN = 128

export type Gestore = (conn: net.Socket) => void

export interface OpzioniApri {
  /** Chiedere il token a ogni connessione. Senza, vale la scelta della piattaforma. */
  richiediToken?: boolean
  /** Dove scrivere il token. Senza, il posto dell'indirizzo (`fileToken`). */
  fileToken?: string
  attesaTokenMs?: number
}

export interface Canale {
  /** Il file del token, se il canale lo richiede. */
  fileToken: string | undefined
  chiudi(): void
}

/** Prima del gestore, ogni connessione deve mostrare il token (la prima riga); i byte dopo quella riga restano per il gestore. */
function conToken(gestore: Gestore, token: string, attesaMs: number): Gestore {
  const atteso = Buffer.from(token, 'utf8')
  return conn => {
    conn.on('error', () => undefined)
    // Un tempo solo per tutta la riga, non a ogni pezzo: chi manda un byte alla volta non tiene la connessione aperta a lungo.
    const limite = setTimeout(() => conn.destroy(), attesaMs)
    conn.once('close', () => clearTimeout(limite))
    let letti = Buffer.alloc(0)
    const alDato = (parte: Buffer) => {
      letti = Buffer.concat([letti, parte])
      const fine = letti.indexOf(0x0a)
      if (fine === -1) {
        if (letti.length > MAX_RIGA_TOKEN) conn.destroy()
        return
      }
      conn.pause()
      conn.off('data', alDato)
      const mostrato = letti.subarray(0, fine)
      if (mostrato.length !== atteso.length || !crypto.timingSafeEqual(mostrato, atteso)) return void conn.destroy()
      clearTimeout(limite)
      const resto = letti.subarray(fine + 1)
      if (resto.length > 0) conn.unshift(resto)
      gestore(conn)
      conn.resume()
    }
    conn.on('data', alDato)
  }
}

export function creaCanali(p: Piattaforma = piattaforma, env: NodeJS.ProcessEnv = process.env) {
  const richiediToken = p.windows || env.AUTOSTRADA_CANALE_TOKEN === '1'

  /** Vero se qualcuno ascolta già su questo indirizzo (un altro sito): non gli si toglie il file di sotto. Un socket rimasto da un sito morto rifiuta la connessione. */
  function inUso(indirizzo: string): Promise<boolean> {
    return new Promise(resolve => {
      const prova = net.connect(indirizzo)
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
   * Un solo sito per indirizzo, anche se due partono nello stesso istante: controllare prima chi ascolta non basta, perché se lo
   * controllano insieme poi si tolgono il socket a vicenda. Su Linux il blocco è un nome astratto: lo tiene un processo alla
   * volta e il sistema lo toglie quando il processo finisce, anche di colpo; un file di blocco resterebbe lì, stantio.
   * Su Windows il blocco è la pipe stessa: `listen` fallisce se c'è già un sito. Si tiene finché il sito ascolta.
   */
  async function prenota(indirizzo: string): Promise<() => void> {
    if (p.windows || process.platform !== 'linux') return () => undefined
    const nome = `\0autostrada-${crypto.createHash('sha256').update(path.resolve(indirizzo)).digest('hex').slice(0, 32)}`
    const blocco = net.createServer(conn => conn.destroy())
    await new Promise<void>((resolve, reject) => {
      blocco.once('error', err => reject((err as NodeJS.ErrnoException).code === 'EADDRINUSE' ? new Error(GIA_IN_ASCOLTO) : err))
      blocco.listen(nome, resolve)
    })
    // Chi si collega al blocco viene chiuso; un errore dopo l'apertura (come troppi file aperti) non deve far cadere il sito.
    blocco.on('error', () => undefined)
    blocco.unref()
    return () => {
      blocco.close()
    }
  }

  /** Toglie un socket rimasto da un sito morto. Un file che non è un socket non si tocca: il percorso l'ha scelto chi avvia il sito, ma non per farsi cancellare un file. Su una pipe non c'è niente da togliere. */
  function liberaStantio(indirizzo: string): void {
    if (p.windows) return
    const info = fss.lstatSync(indirizzo, { throwIfNoEntry: false })
    if (info === undefined) return
    if (!info.isSocket()) throw new Error(`${indirizzo} esiste e non è un socket`)
    fss.rmSync(indirizzo, { force: true })
  }

  /** Toglie il file dell'indirizzo (solo Linux: una pipe sparisce da sola). */
  function puliscimi(indirizzo: string): void {
    if (!p.windows) fss.rmSync(indirizzo, { force: true })
  }

  /** Apre l'ascolto. Su Linux il socket nasce già privato (umask 177: nessuna finestra in cui un altro utente possa aprirlo) e si controlla; su Windows non ci sono permessi da guardare. */
  function inAscolto(server: net.Server, indirizzo: string): Promise<void> {
    return new Promise((resolve, reject) => {
      server.once('error', reject)
      const prima = p.windows ? undefined : process.umask(0o177)
      try {
        server.listen(indirizzo, () => {
          server.off('error', reject)
          try {
            if (!p.windows && (fss.statSync(indirizzo).mode & 0o077) !== 0) throw new Error('il socket non è privato')
            resolve()
          } catch (err) {
            server.close()
            reject(err instanceof Error ? err : new Error(String(err)))
          }
        })
      } finally {
        if (prima !== undefined) process.umask(prima)
      }
    })
  }

  /**
   * Apre un canale: un solo sito per indirizzo, nessun file stantio, ascolto privato e, se serve, il token. Il token si scrive
   * solo dopo aver preso l'indirizzo: chi perde la corsa non tocca il file di chi ascolta già.
   */
  async function apri(indirizzo: string, gestore: Gestore, opz: OpzioniApri = {}): Promise<Canale> {
    const serveToken = opz.richiediToken ?? richiediToken
    const lascia = await prenota(indirizzo)
    const token = serveToken ? crypto.randomBytes(32).toString('hex') : undefined
    const server = net.createServer(token === undefined ? gestore : conToken(gestore, token, opz.attesaTokenMs ?? ATTESA_TOKEN_MS))
    const file = token === undefined ? undefined : (opz.fileToken ?? p.fileToken(indirizzo))
    try {
      if (await inUso(indirizzo)) throw new Error(GIA_IN_ASCOLTO)
      liberaStantio(indirizzo)
      try {
        await inAscolto(server, indirizzo)
      } catch (err) {
        throw (err as NodeJS.ErrnoException).code === 'EADDRINUSE' ? new Error(GIA_IN_ASCOLTO) : err
      }
      // Dopo l'apertura un errore (come troppi file aperti) non deve far cadere il sito.
      server.on('error', () => undefined)
      if (token !== undefined && file !== undefined) {
        await p.creaCartellaPrivata(path.dirname(file))
        // Un file rimasto da un sito morto (o un collegamento messo lì) non si riempie: si toglie e se ne crea uno nuovo.
        fss.rmSync(file, { force: true })
        await p.scriviPrivato(file, token)
      }
    } catch (err) {
      const ascoltava = server.listening
      server.close()
      if (ascoltava) {
        puliscimi(indirizzo)
        if (file !== undefined) fss.rmSync(file, { force: true })
      }
      lascia()
      throw err
    }
    let chiuso = false
    return {
      fileToken: file,
      chiudi() {
        if (chiuso) return
        chiuso = true
        server.close()
        puliscimi(indirizzo)
        if (file !== undefined) fss.rmSync(file, { force: true })
        lascia()
      },
    }
  }

  /**
   * Il token che il client deve mostrare, o `undefined` se il canale non ne ha. Il file deve essere privato (tuo, senza accessi
   * per altri): se un altro lo può scrivere o leggere, il client non si collega.
   */
  function leggiToken(indirizzo: string, file?: string): string | undefined {
    if (file === undefined && !richiediToken) return undefined
    const percorso = file ?? p.fileToken(indirizzo)
    const mancante = () => new Error('il sito non è acceso (manca il file del token)')
    const prima = fss.lstatSync(percorso, { throwIfNoEntry: false })
    if (prima === undefined || !prima.isFile()) throw mancante()
    // Si apre senza seguire collegamenti e si guarda il file aperto, non il percorso: nessuno può cambiarlo tra il controllo e la lettura.
    let fd: number
    try {
      fd = fss.openSync(percorso, fss.constants.O_RDONLY | (fss.constants.O_NOFOLLOW ?? 0))
    } catch {
      throw new Error(`il file del token ${percorso} non si può aprire`)
    }
    let letto: string
    try {
      const info = fss.fstatSync(fd)
      if (!info.isFile()) throw mancante()
      if (p.verificaPrivatoSync(percorso, info) !== undefined) throw new Error(`il file del token ${percorso} non è privato: non mi collego`)
      letto = fss.readFileSync(fd, 'utf8')
    } finally {
      fss.closeSync(fd)
    }
    const token = letto.trim()
    if (token.length !== LUNGHEZZA_TOKEN || !/^[0-9a-f]+$/.test(token)) throw new Error('il file del token non è valido')
    return token
  }

  /** Chi sta alla porta non è un altro utente? Su Linux guarda di chi è il socket; su una pipe non c'è un file da guardare. */
  function controlla(indirizzo: string): 'assente' | 'altro-utente' | undefined {
    if (p.windows) return undefined
    const info = fss.statSync(indirizzo, { throwIfNoEntry: false })
    if (info === undefined || !info.isSocket()) return 'assente'
    return typeof process.getuid === 'function' && info.uid !== process.getuid() ? 'altro-utente' : undefined
  }

  return {
    richiediToken,
    indirizzo: p.canale,
    fileToken: p.fileToken,
    inUso,
    prenota,
    liberaStantio,
    puliscimi,
    inAscolto,
    apri,
    leggiToken,
    controlla,
  }
}

export const canali = creaCanali()

// L'esecuzione di un piano dei compiti (vedi `piani.ts`): il sito lancia i compiti uno alla volta, in ordine, tutti nella stessa copia isolata (il primo la
// crea, gli altri la riaprono). Parte solo da un tuo clic e non tocca mai il progetto vero: le modifiche restano nella copia, che poi tieni o scarti dalle
// Copie isolate; ogni modifica e ogni comando chiedono il tuo consenso in Approvazioni. Il profilo è quello scelto all'inizio, per tutto il piano. Il
// piano si ferma al primo intoppo: stop, una corsa che non finisce, il tetto di spesa, una verifica che non dà «ok», uno script dei controlli cambiato
// in package.json; i compiti che restano diventano «saltato». Vive in memoria (un riavvio del sito lo interrompe, la copia resta); alla fine ne resta il
// riassunto, senza richieste né istruzioni, in `<cervello>/.storico/piani.jsonl` (600).
import { randomBytes } from 'node:crypto'

import { HttpError } from './brain-files.ts'
import { centesimi } from './ciclo.ts'
import { AGENTE_VERIFICATORE, pulisci, rigaPulita, type Controllo, type EsitoControllo, type NomeControllo } from './controlli.ts'
import type { Corsa } from './esecuzione.ts'
import { controlliDelPiano, haVerifiche, promptCompito, LIMITI_PIANO, type NotaContesto, type Piano } from './piani.ts'
import { aggiungiRiga, leggiRigheJson } from './storico.ts'

/** Sotto questa cifra rimasta non si lancia più niente. */
const SPESA_MINIMA = 0.05
const MAX_MOTIVO = 200

export type StatoCompito = 'in-attesa' | 'in-corso' | 'fatto' | 'fallito' | 'fermato' | 'saltato'
export type StatoEsecuzione = 'in-corso' | 'completato' | 'non-completato' | 'interrotto'
const STATI_COMPITO: readonly StatoCompito[] = ['in-attesa', 'in-corso', 'fatto', 'fallito', 'fermato', 'saltato']
const STATI_FINALI: readonly StatoEsecuzione[] = ['completato', 'non-completato', 'interrotto']

export interface CompitoVisto {
  id: string
  titolo: string
  tipo: 'agente' | 'verifica'
  stato: StatoCompito
  costo: number
  motivo: string
}
export interface Esecuzione {
  id: string
  progetto: string
  profilo: string
  maxSpesa: number
  stato: StatoEsecuzione
  motivo: string
  /** La copia isolata dove lavorano i compiti (si tiene o si scarta dalle Copie isolate); vuoto finché non c'è. */
  copia: string
  inizio: number
  fine: number | null
  speso: number
  compiti: CompitoVisto[]
  /** Cosa sta facendo adesso. */
  attivita: string
}

type CorsaFinita = Pick<Corsa, 'stato' | 'costo' | 'errore'>

export interface DipendenzePiani {
  /** Il piano salvato del progetto. */
  piano: (progetto: string) => Promise<Piano | null>
  /** I nomi degli agenti che esistono adesso. */
  agenti: () => Promise<ReadonlySet<string>>
  /** Il testo delle note del contesto, com'è adesso (lancia se una non c'è o non è del progetto). */
  note: (progetto: string, percorsi: readonly string[]) => Promise<NotaContesto[]>
  /** I controlli del progetto com'è scritto adesso e quelli della copia: per accorgersi che un compito ha cambiato uno script. */
  controlliProgetto: (progetto: string) => Promise<Controllo[]>
  controlliCopia: (progetto: string, copia: string) => Promise<Controllo[]>
  /** Il perché non si può partire adesso (un ciclo o una verifica dello stesso progetto), o niente. */
  ostacolo: (progetto: string) => string | undefined
  avviaAgente: (a: { progetto: string; profilo: string; agente: string; prompt: string; copia?: string; maxSpesa: number; maxTurni: number }) => Promise<{ id: string; copia: string | null }>
  avviaVerifica: (a: { progetto: string; controlli: NomeControllo[]; profilo: string; copia: string; maxSpesa: number }) => Promise<{ id: string }>
  attendiCorsa: (id: string) => Promise<CorsaFinita>
  attendiVerifica: (id: string) => Promise<{ corsa: CorsaFinita; esiti: EsitoControllo[] }>
  ferma: (id: string) => boolean
  registro: RegistroPiani
  ora?: () => number
  onChange?: () => void
}

interface Attivo {
  esecuzione: Esecuzione
  /** Il piano com'era al clic: quello salvato può cambiare mentre gira. */
  piano: Piano
  fermato: boolean
  corrente: string
}

export function creaEsecutorePiani(dip: DipendenzePiani) {
  const ora = dip.ora ?? Date.now
  let attivo: Attivo | undefined
  const cambiato = () => {
    try {
      dip.onChange?.()
    } catch {
      // Chi ascolta non deve rompere il piano.
    }
  }

  const chiudi = async (a: Attivo, stato: Exclude<StatoEsecuzione, 'in-corso'>, motivo: string) => {
    const e = a.esecuzione
    for (const c of e.compiti) if (c.stato === 'in-attesa') c.stato = 'saltato'
    e.stato = stato
    e.motivo = pulisci(motivo, MAX_MOTIVO)
    e.fine = ora()
    e.attivita = ''
    if (attivo === a) attivo = undefined
    cambiato()
    await dip.registro.registra(e)
  }

  const finisci = (c: CompitoVisto, stato: Exclude<StatoCompito, 'in-attesa' | 'in-corso'>, motivo = '') => {
    c.stato = stato
    c.motivo = pulisci(motivo, MAX_MOTIVO)
    cambiato()
  }

  /** Quello che si è speso: se la corsa non dice il costo si conta il suo tetto, mai meno. */
  const spendi = (e: Esecuzione, c: CompitoVisto, corsa: CorsaFinita, tetto: number) => {
    const costo = corsa.costo ?? tetto
    c.costo = centesimi(c.costo + costo)
    e.speso = centesimi(e.speso + costo)
  }

  const dettaglio = (corsa: CorsaFinita) => (corsa.errore === '' ? '' : `: ${corsa.errore}`)

  async function esegui(a: Attivo, scripts: ReadonlyMap<NomeControllo, string>) {
    const { esecuzione: e, piano } = a
    const controlliPiano = controlliDelPiano(piano)
    try {
      for (const [i, compito] of piano.compiti.entries()) {
        const visto = e.compiti[i]
        if (visto === undefined) continue
        if (a.fermato) return await chiudi(a, 'interrotto', 'lo hai fermato tu')
        const rimasto = centesimi(piano.maxSpesa - e.speso)
        if (rimasto < SPESA_MINIMA) return await chiudi(a, 'non-completato', 'il tetto di spesa è raggiunto')
        visto.stato = 'in-corso'
        e.attivita = `compito ${i + 1} di ${piano.compiti.length}: «${pulisci(compito.titolo, LIMITI_PIANO.titolo)}»`
        cambiato()
        const tetto = Math.min(compito.maxSpesa, rimasto)

        let corsa: { id: string }
        if (compito.tipo === 'agente') {
          if (!(await dip.agenti()).has(compito.agente)) {
            finisci(visto, 'fallito', `l’agente «${compito.agente}» non esiste più`)
            return await chiudi(a, 'non-completato', 'un agente del piano non esiste più')
          }
          const note = await dip.note(e.progetto, compito.contesto)
          const nuova = await dip.avviaAgente({ progetto: e.progetto, profilo: e.profilo, agente: compito.agente, prompt: promptCompito(piano, i, note), copia: e.copia === '' ? undefined : e.copia, maxSpesa: tetto, maxTurni: compito.maxTurni })
          if (e.copia === '' && nuova.copia !== null) e.copia = nuova.copia
          corsa = nuova
        } else {
          corsa = await dip.avviaVerifica({ progetto: e.progetto, controlli: compito.controlli, profilo: e.profilo, copia: e.copia, maxSpesa: tetto })
        }
        a.corrente = corsa.id
        cambiato()
        // Fermato mentre la corsa partiva: la si ferma subito.
        if (a.fermato) dip.ferma(corsa.id)

        if (compito.tipo === 'agente') {
          const fatta = await dip.attendiCorsa(corsa.id)
          spendi(e, visto, fatta, tetto)
          if (a.fermato) {
            finisci(visto, 'fermato', 'lo hai fermato tu')
            return await chiudi(a, 'interrotto', 'lo hai fermato tu')
          }
          if (fatta.stato !== 'finita') {
            const perche = `la corsa non ha finito${dettaglio(fatta)}`
            finisci(visto, fatta.stato === 'fermata' ? 'fermato' : 'fallito', perche)
            return await chiudi(a, 'interrotto', perche)
          }
          if (e.copia === '') {
            finisci(visto, 'fallito', 'la copia isolata non si è creata')
            return await chiudi(a, 'interrotto', 'la copia isolata non si è creata')
          }
          // Un compito non deve aver cambiato i comandi dei controlli: altrimenti «ok» non vorrebbe dire niente.
          if (controlliPiano.length > 0) {
            const dopo = new Map((await dip.controlliCopia(e.progetto, e.copia)).map(x => [x.nome, x.script]))
            const cambiati = controlliPiano.filter(nome => dopo.get(nome) !== scripts.get(nome))
            if (cambiati.length > 0) {
              const perche = `lo script di ${cambiati.map(nome => `«${nome}»`).join(', ')} in package.json è cambiato: non lo accetto`
              finisci(visto, 'fallito', perche)
              return await chiudi(a, 'interrotto', perche)
            }
          }
          finisci(visto, 'fatto')
          continue
        }

        const { corsa: fatta, esiti } = await dip.attendiVerifica(corsa.id)
        spendi(e, visto, fatta, tetto)
        if (a.fermato) {
          finisci(visto, 'fermato', 'lo hai fermato tu')
          return await chiudi(a, 'interrotto', 'lo hai fermato tu')
        }
        if (fatta.stato !== 'finita') {
          const perche = `la verifica non ha finito${dettaglio(fatta)}`
          finisci(visto, fatta.stato === 'fermata' ? 'fermato' : 'fallito', perche)
          return await chiudi(a, 'interrotto', perche)
        }
        const nonOk = esiti.filter(x => x.esito !== 'ok')
        if (nonOk.length > 0 || esiti.length !== compito.controlli.length) {
          const perche = `controlli non a posto: ${nonOk.map(x => `«${x.controllo}»`).join(', ') || 'esito incompleto'}`
          finisci(visto, 'fallito', perche)
          return await chiudi(a, 'non-completato', perche)
        }
        finisci(visto, 'fatto')
      }
      await chiudi(a, 'completato', '')
    } catch (err) {
      const aperto = e.compiti.find(c => c.stato === 'in-corso')
      const perche = err instanceof Error ? err.message : 'errore'
      if (aperto !== undefined) finisci(aperto, 'fallito', perche)
      await chiudi(a, 'interrotto', perche)
    }
  }

  return {
    /** L'esecuzione in corso, se c'è (le finite sono nel registro). */
    inCorso: (): Esecuzione | null => structuredClone(attivo?.esecuzione ?? null),
    /** L'esecuzione in corso lavora su questa copia: vale anche negli intervalli tra un compito e l'altro, quando nessun processo la usa. */
    usaCopia: (id: string): boolean => id !== '' && attivo?.esecuzione.copia === id,

    /**
     * Avvia il piano salvato del progetto. Controlla subito ciò che si può (agenti, note, script dei controlli) e poi lancia il primo compito: se non
     * parte, lo si vede nell'esecuzione. Uno solo alla volta.
     */
    async avvia(input: { progetto: unknown; profilo: unknown }): Promise<Esecuzione> {
      const { progetto, profilo } = input
      if (typeof progetto !== 'string' || progetto === '') throw new HttpError(400, 'scegli il progetto')
      if (typeof profilo !== 'string' || !PROFILO.test(profilo)) throw new HttpError(400, 'scegli con cosa lanciare')
      if (attivo !== undefined) throw new HttpError(409, 'un piano è già in corso: aspetta che finisca o fermalo')
      const salvato = await dip.piano(progetto)
      if (salvato === null) throw new HttpError(409, 'non c’è un piano salvato per questo progetto')
      const piano = structuredClone(salvato)
      const agenti = await dip.agenti()
      const mancanti = [...new Set(piano.compiti.flatMap(c => (c.tipo === 'agente' && !agenti.has(c.agente) ? [c.agente] : [])))]
      if (mancanti.length > 0) throw new HttpError(409, `nel piano ci sono agenti che non esistono: ${mancanti.map(n => `«${n}»`).join(', ')}`)
      if (haVerifiche(piano) && !agenti.has(AGENTE_VERIFICATORE.name)) throw new HttpError(409, 'il piano ha delle verifiche: serve l’agente verificatore, crealo prima (Controlli)')
      for (const c of piano.compiti) if (c.tipo === 'agente') await dip.note(progetto, c.contesto)
      const scripts = new Map<NomeControllo, string>()
      if (haVerifiche(piano)) {
        const attuali = new Map((await dip.controlliProgetto(progetto)).map(x => [x.nome, x.script]))
        for (const nome of controlliDelPiano(piano)) {
          const script = attuali.get(nome)
          if (script === undefined) throw new HttpError(409, `il progetto non ha più il controllo «${nome}»: guarda il suo package.json`)
          scripts.set(nome, script)
        }
      }
      // Un piano parte da uno stato che nessun altro sta usando: ricontrollato dopo le attese qui sopra.
      if (attivo !== undefined) throw new HttpError(409, 'un piano è già in corso: aspetta che finisca o fermalo')
      const ostacolo = dip.ostacolo(progetto)
      if (ostacolo !== undefined) throw new HttpError(409, ostacolo)

      const esecuzione: Esecuzione = {
        id: `p${randomBytes(6).toString('hex')}`,
        progetto,
        profilo,
        maxSpesa: piano.maxSpesa,
        stato: 'in-corso',
        motivo: '',
        copia: '',
        inizio: ora(),
        fine: null,
        speso: 0,
        compiti: piano.compiti.map(c => ({ id: c.id, titolo: pulisci(c.titolo, LIMITI_PIANO.titolo), tipo: c.tipo, stato: 'in-attesa', costo: 0, motivo: '' })),
        attivita: 'sto per cominciare',
      }
      const a: Attivo = { esecuzione, piano, fermato: false, corrente: '' }
      attivo = a
      cambiato()
      void esegui(a, scripts)
      return structuredClone(esecuzione)
    },

    /** Ferma il piano: ferma la corsa in corso e non ne parte un'altra. La copia resta. */
    ferma(): Esecuzione {
      if (attivo === undefined) throw new HttpError(404, 'nessun piano in corso')
      attivo.fermato = true
      // Tra un compito e l'altro non c'è niente da fermare: lo stop lo vede il piano quando riparte.
      if (attivo.corrente !== '') dip.ferma(attivo.corrente)
      return structuredClone(attivo.esecuzione)
    },
  }
}
export type Piani = ReturnType<typeof creaEsecutorePiani>

// ---------- Registro dei piani finiti ----------

const ID = /^p[0-9a-f]{12}$/
const PROFILO = /^[A-Za-z0-9_.:-]{1,80}$/
const ID_COMPITO = /^[a-z0-9-]{1,30}$/

const spesaValida = (x: unknown, max: number): x is number => typeof x === 'number' && Number.isFinite(x) && x >= 0 && x <= max

/** Un piano finito letto dal file: ciò che non torna si scarta. */
function daRiga(x: unknown): Esecuzione | undefined {
  if (typeof x !== 'object' || x === null || Array.isArray(x)) return undefined
  const r = x as Record<string, unknown>
  const inizio = typeof r.inizio === 'string' ? Date.parse(r.inizio) : Number.NaN
  const fine = typeof r.fine === 'string' ? Date.parse(r.fine) : Number.NaN
  const { id, progetto, profilo, maxSpesa, stato, motivo, copia, speso, compiti } = r
  if (typeof id !== 'string' || !ID.test(id) || !Number.isFinite(inizio) || !Number.isFinite(fine)) return undefined
  if (typeof progetto !== 'string' || progetto === '' || progetto.length > 100 || !rigaPulita(progetto, 100)) return undefined
  if (typeof profilo !== 'string' || !PROFILO.test(profilo)) return undefined
  if (!spesaValida(maxSpesa, LIMITI_PIANO.spesa.max)) return undefined
  if (typeof stato !== 'string' || !(STATI_FINALI as readonly string[]).includes(stato)) return undefined
  if (typeof motivo !== 'string' || (motivo !== '' && !rigaPulita(motivo, MAX_MOTIVO))) return undefined
  if (typeof copia !== 'string' || !/^(?:[0-9a-f]{16})?$/.test(copia)) return undefined
  if (!spesaValida(speso, 1000)) return undefined
  if (!Array.isArray(compiti) || compiti.length < LIMITI_PIANO.compiti.min || compiti.length > LIMITI_PIANO.compiti.max) return undefined
  const visti: CompitoVisto[] = []
  for (const c of compiti) {
    if (typeof c !== 'object' || c === null || Array.isArray(c)) return undefined
    const { id: idCompito, titolo, tipo, stato: statoCompito, costo, motivo: motivoCompito } = c as Record<string, unknown>
    if (typeof idCompito !== 'string' || !ID_COMPITO.test(idCompito) || !rigaPulita(titolo, LIMITI_PIANO.titolo)) return undefined
    if (tipo !== 'agente' && tipo !== 'verifica') return undefined
    if (typeof statoCompito !== 'string' || !(STATI_COMPITO as readonly string[]).includes(statoCompito) || !spesaValida(costo, 1000)) return undefined
    if (typeof motivoCompito !== 'string' || (motivoCompito !== '' && !rigaPulita(motivoCompito, MAX_MOTIVO))) return undefined
    visti.push({ id: idCompito, titolo, tipo, stato: statoCompito as StatoCompito, costo, motivo: motivoCompito })
  }
  return { id, progetto, profilo, maxSpesa, stato: stato as StatoEsecuzione, motivo, copia, inizio, fine, speso, compiti: visti, attivita: '' }
}

/** I piani finiti, uno per riga: si aggiunge in coda e si legge dal più recente. Non fallisce mai in scrittura. */
export function creaRegistroPiani({ file, onChange }: { file: string; onChange?: () => void }) {
  let coda: Promise<void> = Promise.resolve()
  let errore = ''
  return {
    registra(e: Esecuzione): Promise<void> {
      coda = coda
        .then(() => aggiungiRiga(file, JSON.stringify({ ...e, inizio: new Date(e.inizio).toISOString(), fine: new Date(e.fine ?? e.inizio).toISOString(), attivita: undefined })))
        .then(
          () => {
            errore = ''
            try {
              onChange?.()
            } catch {
              // Chi ascolta non deve rompere la coda.
            }
          },
          (err: unknown) => {
            errore = `il registro dei piani non si scrive (${(err as NodeJS.ErrnoException).code ?? 'errore'})`
          },
        )
      return coda
    },
    async leggi(): Promise<Esecuzione[]> {
      const [vecchie, nuove] = await Promise.all([leggiRigheJson(`${file}.1`), leggiRigheJson(file)])
      return [...vecchie, ...nuove].flatMap(r => daRiga(r) ?? []).sort((a, b) => (b.fine ?? 0) - (a.fine ?? 0))
    },
    errore: (): string => errore,
  }
}
export type RegistroPiani = ReturnType<typeof creaRegistroPiani>

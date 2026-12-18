// I dati del grafo del cervello per il sito e per le note: nodi (progetti, note, sessioni di Claude Code) e archi, ognuno con tipo,
// peso e la prova da cui nasce. Gli archi scritti (`[[link]]`) e quelli dedotti (titoli nominati, file e argomenti in comune, vedi
// `hooks/archi.ts`) sono gli stessi che usano i puntatori «Collegate a queste»; quelli delle sessioni vengono da `sessioni.ts`.
import os from 'node:os'
import path from 'node:path'

import { deduci, type Voce } from '../hooks/archi.ts'
import { creaGrafo, creaRisolutore, type NodoNota } from '../hooks/grafo.ts'
import { toNote, type Note } from '../hooks/notes.ts'
import { redact } from '../hooks/redact.ts'
import { readRegular, type BrainScan, type NoteInfo } from './brain-files.ts'
import { archiSessioni, indicizzaSessioni, nodoSessione } from './sessioni.ts'
import { creaRisolutoreVault, leggiVault, type NotaVault, type Vault } from './vault.ts'

export type TipoNodo = 'progetto' | 'memoria' | 'note' | 'piani' | 'utente' | 'sessione' | 'vault' | 'obsidian'
export type TipoArcoGrafo = 'link' | 'menzione' | 'file' | 'simile' | 'membro' | 'sessione' | 'origine' | 'progetto'

export interface NodoGrafo {
  id: string
  label: string
  tipo: TipoNodo
  /** Il percorso della nota, se è una nota. */
  path?: string
  progetto?: string
  /** Per una sessione: dove leggerla nella cronologia. */
  sessione?: { slug: string; id: string; fineMs: number }
  /** Per una nota di Obsidian (`obsidian`) o per il suo vault (`vault`): l'indirizzo `obsidian://` che la apre. */
  obsidian?: string
}
export interface ArcoGrafo {
  da: string
  a: string
  tipo: TipoArcoGrafo
  peso: number
  prova: string
}
export interface DatiGrafo {
  nodi: NodoGrafo[]
  archi: ArcoGrafo[]
  /** Falso se l'indice delle sessioni è ancora in costruzione. */
  sessioniComplete: boolean
}

/** Il peso con cui un arco `membro` (la nota sta nel progetto) tiene vicine le note del progetto: poco, non è un collegamento. */
const PESO_MEMBRO = 0.3
const MAX_SESSIONI = 200

/** In ordine di percorso: l'ordine delle cartelle dipende dal disco, e da questo quello degli archi dedotti e i pareggi tra note simili. */
const tuttele = (scan: BrainScan): NoteInfo[] => [...scan.utente, ...scan.projects.flatMap(p => p.notes)].sort((a, b) => a.path.localeCompare(b.path))
const carta = (nome: string) => `progetti/${nome}/progetto.md`

/** Le note come le vedono gli hook di Claude Code (con i loro collegamenti), oscurate. I piani ci sono, ma portano solo i `[[link]]`. */
export async function leggiNote(brain: string, scan: BrainScan): Promise<{ info: NoteInfo; note: Note }[]> {
  const out: { info: NoteInfo; note: Note }[] = []
  for (const info of tuttele(scan)) {
    const testo = await readRegular(path.join(brain, ...info.path.split('/'))).then(r => r.text, () => undefined)
    if (testo === undefined) continue
    const kind = info.kind === 'utente' ? 'utente' : info.kind === 'memoria' ? 'memoria' : 'nota'
    out.push({ info, note: toNote(path.join(brain, ...info.path.split('/')), info.project, kind, redact(testo)) })
  }
  return out
}

type NodoLink = NodoNota & { links: readonly string[] }

/**
 * I nodi con cui si risolvono i `[[link]]` del cervello. Come nell'indice del sito, un link può puntare anche a una MEMORY.md: si risolve lì
 * (e l'arco, senza nodo, si scarta) invece di cadere su un'altra nota.
 */
export function nodiLink(lette: readonly { info: NoteInfo; note: Note }[], scan: BrainScan): NodoLink[] {
  const nomi = new Set([...lette.map(({ info }) => info.path), ...scan.projects.map(p => carta(p.name))])
  return [
    ...lette.map(({ info, note }) => ({ id: info.path, title: note.title, links: note.links })),
    ...scan.projects.map(p => ({ id: carta(p.name), title: '', links: [] as string[] })),
    ...scan.destinazioni.filter(d => !nomi.has(d)).map(d => ({ id: d, title: '', links: [] as string[] })),
  ]
}

/**
 * I `[[link]]` del cervello che lì non portano a niente ma sì a una nota di un vault: in Obsidian resterebbero rotti, qui si seguono.
 * Solo in questa direzione: il vault non sa del cervello, e un link a una nota del cervello non esce mai da una sua nota.
 */
export function linkAlVault(nodi: readonly NodoLink[], vault: readonly Vault[]): { da: string; a: NotaVault }[] {
  if (vault.every(v => v.note.length === 0)) return []
  const nelCervello = creaRisolutore(nodi)
  const nelVault = creaRisolutoreVault(vault)
  const visti = new Set<string>()
  const out: { da: string; a: NotaVault }[] = []
  for (const nodo of nodi) {
    for (const target of nodo.links) {
      if (nelCervello(target, nodo.id) !== undefined) continue
      const a = nelVault(target)
      if (a === undefined || visti.has(`${nodo.id}\n${a.id}`)) continue
      visti.add(`${nodo.id}\n${a.id}`)
      out.push({ da: nodo.id, a })
    }
  }
  return out
}

/** Tutto il grafo: ogni nota e progetto, gli archi scritti e dedotti, le sessioni che hanno scritto, letto o dato origine a qualche nota e i vault di Obsidian. */
export async function datiGrafo(brain: string, claude: string, scan: BrainScan, casa = os.homedir()): Promise<DatiGrafo> {
  const lette = await leggiNote(brain, scan)
  const nodi: NodoGrafo[] = [
    ...scan.projects.map((p): NodoGrafo => ({ id: carta(p.name), label: p.name, tipo: 'progetto' })),
    ...lette.map(({ info }): NodoGrafo => ({ id: info.path, label: info.title, tipo: info.kind as TipoNodo, path: info.path, progetto: info.project })),
  ]
  const esistono = new Set(nodi.map(n => n.id))
  const archi: ArcoGrafo[] = []

  const link = nodiLink(lette, scan)
  const grafo = creaGrafo(link)
  const scritti = new Set<string>()
  const coppia = (x: string, y: string) => (x < y ? `${x}\n${y}` : `${y}\n${x}`)
  for (const { info } of lette) {
    for (const a of grafo.uscenti(info.path)) {
      if (!esistono.has(a)) continue
      archi.push({ da: info.path, a, tipo: 'link', peso: 1, prova: '' })
      scritti.add(coppia(info.path, a))
    }
    if (info.project !== '' && esistono.has(carta(info.project))) archi.push({ da: info.path, a: carta(info.project), tipo: 'membro', peso: PESO_MEMBRO, prova: '' })
  }
  // Dove c'è un link scritto, i dedotti non aggiungono niente.
  const voci: Voce[] = lette.filter(({ info }) => info.kind !== 'piani').map(({ info, note }) => ({ id: info.path, note }))
  for (const a of deduci(voci)) if (!scritti.has(coppia(a.da, a.a))) archi.push(a)

  const indice = await indicizzaSessioni(claude, brain).catch(() => ({ sessioni: [], completo: false }))
  const diSessioni = archiSessioni(indice.sessioni, scan)
  // Una sessione che ha toccato solo file senza nodo (la MEMORY.md) non entra: sarebbe un nodo senza archi che occupa un posto del tetto.
  const conNote = new Set(diSessioni.filter(a => a.tipo !== 'progetto' && esistono.has(a.tipo === 'origine' ? a.da : a.a)).map(a => (a.tipo === 'origine' ? a.a : a.da)))
  for (const s of indice.sessioni) {
    if (!conNote.has(nodoSessione(s.id)) || nodi.length >= scan.projects.length + lette.length + MAX_SESSIONI) continue
    nodi.push({ id: nodoSessione(s.id), label: s.titolo || s.cartella || s.id, tipo: 'sessione', sessione: { slug: s.slug, id: s.id, fineMs: s.fineMs } })
    esistono.add(nodoSessione(s.id))
  }
  for (const a of diSessioni) if (esistono.has(a.da) && esistono.has(a.a)) archi.push(a)

  // Obsidian, in coda: i nodi dei vault non contano nel tetto delle sessioni. Tra note del vault valgono i loro link e le stesse deduzioni; col cervello solo
  // i link scritti dal cervello (`linkAlVault`), perché le deduzioni non passano da un ambito all'altro.
  const vault = await leggiVault(brain, casa).catch((): Vault[] => [])
  for (const v of vault) {
    const radice = `obsidian/${v.nome}`
    nodi.push({ id: radice, label: v.nome, tipo: 'vault', obsidian: v.uri })
    const perRel = new Map(v.note.map(n => [n.rel, n]))
    const interno = creaGrafo(v.note.map(n => ({ id: n.rel, title: n.note.title, links: n.note.links })))
    const scrittiVault = new Set<string>()
    for (const n of v.note) {
      nodi.push({ id: n.id, label: n.note.title, tipo: 'obsidian', obsidian: n.uri })
      archi.push({ da: n.id, a: radice, tipo: 'membro', peso: PESO_MEMBRO, prova: '' })
      for (const rel of interno.uscenti(n.rel)) {
        const altra = perRel.get(rel)
        if (altra === undefined) continue
        archi.push({ da: n.id, a: altra.id, tipo: 'link', peso: 1, prova: '' })
        scrittiVault.add(coppia(n.id, altra.id))
      }
    }
    for (const a of deduci(v.note.map(n => ({ id: n.id, note: n.note })))) if (!scrittiVault.has(coppia(a.da, a.a))) archi.push(a)
  }
  for (const { da, a } of linkAlVault(link, vault)) if (esistono.has(da)) archi.push({ da, a: a.id, tipo: 'link', peso: 1, prova: '' })
  return { nodi, archi, sessioniComplete: indice.completo }
}

export interface Collegata {
  id: string
  titolo: string
  tipo: TipoNodo
  path?: string
  sessione?: { slug: string; id: string; fineMs: number }
  obsidian?: string
  arco: TipoArcoGrafo
  peso: number
  prova: string
  /** `esce`: è questa nota a legarsi all'altra (la cita, la nomina…); `entra`: il contrario. */
  verso: 'esce' | 'entra'
}

const ORDINE: Record<TipoArcoGrafo, number> = { link: 0, origine: 1, sessione: 2, menzione: 3, file: 4, simile: 5, progetto: 6, membro: 7 }

/** Con cosa è collegato un nodo, dal legame più forte: scritti, sessioni, poi i dedotti. Il progetto di appartenenza non c'è. */
export function collegateA(dati: DatiGrafo, id: string, tetto = 30): Collegata[] {
  const perId = new Map(dati.nodi.map(n => [n.id, n]))
  return dati.archi
    .flatMap((a): Collegata[] => {
      if (a.tipo === 'membro' || (a.da !== id && a.a !== id)) return []
      const altro = perId.get(a.da === id ? a.a : a.da)
      if (altro === undefined) return []
      return [{ id: altro.id, titolo: altro.label, tipo: altro.tipo, path: altro.path, sessione: altro.sessione, obsidian: altro.obsidian, arco: a.tipo, peso: a.peso, prova: a.prova, verso: a.da === id ? 'esce' : 'entra' }]
    })
    .sort((x, y) => ORDINE[x.arco] - ORDINE[y.arco] || y.peso - x.peso || x.titolo.localeCompare(y.titolo) || x.id.localeCompare(y.id))
    .slice(0, tetto)
}

/**
 * Un risultato calcolato di recente (il grafo, la biblioteca), per non rifarlo a ogni nota aperta o a ogni pagina che si aggiorna: con un vault
 * grande costa centinaia di millisecondi. Chi chiede nello stesso momento aspetta lo stesso calcolo; un errore non resta in cache. Vale `ttlMs`
 * (i vault e le sessioni cambiano fuori dal cervello e nessuno ci avvisa) o fino a `svuota()`, che si chiama quando il cervello cambia.
 */
export function creaCacheBreve<T>(calcola: () => Promise<T>, ttlMs = 5000, adesso: () => number = Date.now) {
  let corrente: { quando: number; dati: Promise<T> } | undefined
  return {
    leggi(): Promise<T> {
      const ora = adesso()
      if (corrente === undefined || ora - corrente.quando >= ttlMs) {
        const voce = { quando: ora, dati: calcola() }
        corrente = voce
        voce.dati.catch(() => {
          if (corrente === voce) corrente = undefined
        })
      }
      return corrente.dati
    },
    svuota(): void {
      corrente = undefined
    },
  }
}

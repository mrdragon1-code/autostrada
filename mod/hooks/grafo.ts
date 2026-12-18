// Il grafo del cervello: i [[collegamenti]] tra le note letti e risolti come fa Obsidian, e le note collegate a quelle scelte.
// Nessun modello, nessuna dipendenza: solo testo, sempre lo stesso risultato. Lo usano gli hook, opencode, l'indice e il sito.
import { deduci, senzaCodice, type Arco } from './archi.ts'
import type { Note } from './notes.ts'
import { bonusRinforzo, noteDiCoppia, type Rinforzi } from './uso-note.ts'

/** Tetto del blocco «Collegate» e del numero di puntatori. */
export const MAX_COLLEGATE = 5
export const MAX_CHARS_COLLEGATE = 600
/** Una nota citata o che cita tante altre (una scheda, un indice) non dice niente di una in particolare: non è un puntatore. */
export const MAX_GRADO = 12

/**
 * I destinatari dei collegamenti `[[destinazione#titolo|testo]]` e degli incorporamenti `![[destinazione]]` di un testo, nell'ordine
 * in cui compaiono. Nessuna parte può contenere `[`: un `[[` ripetuto senza chiusura resta lineare.
 */
export function collegamenti(text: string): string[] {
  const out: string[] = []
  for (const m of senzaCodice(text).matchAll(/\[\[([^\]|#[]+)(?:#[^\]|[]*)?(?:\|[^\][]*)?\]\]/g)) {
    const target = (m[1] ?? '').trim()
    if (target !== '') out.push(target)
  }
  return out
}

/** Un nodo da cui si può arrivare con un collegamento: `id` è il percorso nel cervello, con `.md` e le barre in avanti. */
export interface NodoNota {
  id: string
  title: string
}

const chiave = (text: string) => text.trim().replace(/\\/g, '/').replace(/^(?:\.?\/)+/, '').replace(/\.md$/i, '').toLowerCase()
const progettoDi = (id: string) => (id.startsWith('progetti/') ? (id.split('/')[1] ?? '') : '')

/**
 * Chi risolve un destinazione con le regole di Obsidian: il percorso intero, la sua coda (`cartella/nota`), il solo nome del file o,
 * per ultimo, il titolo; maiuscole e `.md` non contano. A parità vince la nota dello stesso progetto, poi il percorso più corto.
 * Risponde l'`id` del nodo, o `undefined` se non c'è.
 */
export function creaRisolutore(nodi: Iterable<NodoNota>): (target: string, da: string) => string | undefined {
  const code = new Map<string, string[]>()
  const titoli = new Map<string, string[]>()
  const aggiungi = (mappa: Map<string, string[]>, k: string, id: string) => {
    const lista = mappa.get(k)
    if (lista === undefined) mappa.set(k, [id])
    else lista.push(id)
  }
  for (const nodo of nodi) {
    const parti = chiave(nodo.id).split('/')
    for (let i = 0; i < parti.length; i++) aggiungi(code, parti.slice(i).join('/'), nodo.id)
    aggiungi(titoli, chiave(nodo.title), nodo.id)
  }
  return (target, da) => {
    const k = chiave(target)
    if (k === '') return undefined
    const candidati = code.get(k) ?? titoli.get(k)
    if (candidati === undefined) return undefined
    const proprio = progettoDi(da)
    return [...candidati].sort(
      (a, b) =>
        Number(chiave(b) === k) - Number(chiave(a) === k) ||
        Number(progettoDi(b) === proprio) - Number(progettoDi(a) === proprio) ||
        a.split('/').length - b.split('/').length ||
        a.localeCompare(b),
    )[0]
  }
}

/** Il percorso di `full` dentro il cervello, con le barre in avanti; invariato se sta fuori. */
export function relativo(brain: string, full: string): string {
  const base = brain.replace(/\\/g, '/').replace(/\/+$/, '')
  const p = full.replace(/\\/g, '/')
  return p.startsWith(`${base}/`) ? p.slice(base.length + 1) : p
}

export interface Grafo {
  /** Gli id delle note a cui `id` rimanda. */
  uscenti(id: string): readonly string[]
  /** Gli id delle note che rimandano a `id`. */
  entranti(id: string): readonly string[]
}

/** Il grafo dei collegamenti tra le note; un collegamento che non porta a una nota, o che porta a se stessa, non conta. */
export function creaGrafo(nodi: readonly (NodoNota & { links: readonly string[] })[]): Grafo {
  const risolvi = creaRisolutore(nodi)
  const fuori = new Map<string, Set<string>>()
  const dentro = new Map<string, Set<string>>()
  const collega = (da: string, a: string) => {
    for (const [mappa, k, v] of [[fuori, da, a], [dentro, a, da]] as const) mappa.set(k, (mappa.get(k) ?? new Set()).add(v))
  }
  for (const nodo of nodi) {
    for (const target of nodo.links) {
      const a = risolvi(target, nodo.id)
      if (a !== undefined && a !== nodo.id) collega(nodo.id, a)
    }
  }
  const lista = (mappa: Map<string, Set<string>>, id: string) => [...(mappa.get(id) ?? [])].sort()
  return { uscenti: id => lista(fuori, id), entranti: id => lista(dentro, id) }
}

/** Le note che non servono più: entrano solo se nominate, e non sono mai puntatori. */
export const RITIRATE = new Set(['superseded', 'stale', 'scartata', 'fatta', 'archiviata'])

export interface Puntatori {
  text: string
  /** I percorsi (quelli delle note) indicati. */
  paths: string[]
}

/** Quanto si allontana dalle note scelte: 0,5 vuol dire che dopo due salti resta poco. */
const DAMPING = 0.5
const ITERAZIONI = 20
/** Una nota vicina meno di un quarto della più vicina è troppo lontana per essere un puntatore (e mai sotto il minimo assoluto). */
const MIN_RELATIVO = 0.25
const MIN_ASSOLUTO = 0.002
const PRECISIONE = 1e-9

type Adiacenza = ReadonlyMap<string, ReadonlyMap<string, number>>

/**
 * PageRank personalizzato: parte dalle note scelte e si diffonde lungo gli archi in proporzione al peso, tornando ogni volta al punto
 * di partenza con probabilità `1 - DAMPING`. Dà la «vicinanza» di ogni nota a quelle scelte; sempre lo stesso risultato.
 */
function vicinanza(adiacenza: Adiacenza, semi: ReadonlySet<string>): Map<string, number> {
  const ritorno = 1 / semi.size
  const totali = new Map([...adiacenza].map(([id, vicini]) => [id, [...vicini.values()].reduce((a, b) => a + b, 0)]))
  let p = new Map<string, number>([...semi].map(s => [s, ritorno]))
  for (let giro = 0; giro < ITERAZIONI; giro++) {
    const prossimo = new Map<string, number>()
    const dai = (id: string, valore: number) => prossimo.set(id, (prossimo.get(id) ?? 0) + valore)
    for (const s of semi) dai(s, (1 - DAMPING) * ritorno)
    for (const [u, pu] of p) {
      const vicini = adiacenza.get(u)
      const totale = totali.get(u) ?? 0
      if (vicini === undefined || totale === 0) {
        // Un nodo senza vicini restituisce il suo punteggio alle note di partenza.
        for (const s of semi) dai(s, DAMPING * pu * ritorno)
        continue
      }
      for (const [v, w] of vicini) dai(v, DAMPING * pu * (w / totale))
    }
    p = prossimo
  }
  return p
}

const ALTRO = (a: Arco, id: string) => (a.da === id ? a.a : a.da)

interface Struttura {
  perId: Map<string, Note>
  peso: Map<string, Map<string, number>>
  perNodo: Map<string, Arco[]>
}

/** L'ultima struttura costruita: le note non cambiano da un prompt all'altro (gli stessi oggetti, se il file non è cambiato). */
let ultima: { brain: string; notes: readonly Note[]; struttura: Struttura } | undefined

/** Gli archi (scritti e dedotti) tra le note, con il peso di ogni coppia e gli archi di ogni nota. */
function struttura(notes: readonly Note[], brain: string): Struttura {
  if (ultima !== undefined && ultima.brain === brain && ultima.notes.length === notes.length && ultima.notes.every((n, i) => n === notes[i])) return ultima.struttura
  const perId = new Map(notes.map(n => [relativo(brain, n.path), n]))
  const voci = notes.map(n => ({ id: relativo(brain, n.path), note: n }))
  const grafo = creaGrafo(voci.map(v => ({ id: v.id, title: v.note.title, links: v.note.links })))
  const archi: Arco[] = [...voci.flatMap(v => grafo.uscenti(v.id).map((a): Arco => ({ da: v.id, a, tipo: 'link', peso: 1, prova: '' }))), ...deduci(voci)]
  const peso = new Map<string, Map<string, number>>()
  const perNodo = new Map<string, Arco[]>()
  const metti = (x: string, y: string, w: number) => {
    const riga = peso.get(x) ?? new Map<string, number>()
    riga.set(y, Math.max(riga.get(y) ?? 0, w))
    peso.set(x, riga)
  }
  for (const a of archi) {
    metti(a.da, a.a, a.peso)
    metti(a.a, a.da, a.peso)
    for (const id of [a.da, a.a]) {
      const lista = perNodo.get(id)
      if (lista === undefined) perNodo.set(id, [a])
      else lista.push(a)
    }
  }
  const fatta = { perId, peso, perNodo }
  ultima = { brain, notes: [...notes], struttura: fatta }
  return fatta
}

/**
 * Le note vicine a quelle scelte, come puntatori («titolo, percorso, perché»): il testo si apre solo se serve. Il grafo ha gli archi
 * scritti (`[[link]]`, peso 1) e quelli dedotti (titolo nominato, stessi file o simboli, argomenti simili: vedi `archi.ts`, solo dentro
 * lo stesso progetto o con le note dell'utente). Le più vicine sono quelle raggiunte più volte e con archi più forti, fino a due salti.
 * `semi` sono i percorsi delle note già date, `skip` quelli già indicati. Restano fuori idee, note ritirate e le note che stanno in
 * troppi collegamenti (un indice non dice niente di una in particolare, né fa da ponte).
 * `rinforzi` sono i legami che l'uso ha rinforzato (vedi `uso-note.ts`): si sommano al peso degli archi, anche dove non ce n'erano; con `ora`
 * (di default adesso) il rinforzo si indebolisce da solo, e i `[[link]]` scritti non cambiano mai.
 */
export function collegate(
  notes: readonly Note[],
  brain: string,
  semi: readonly string[],
  skip: ReadonlySet<string> = new Set(),
  rinforzi: Rinforzi = {},
  ora: number = Date.now(),
): Puntatori | undefined {
  const { perId, peso, perNodo } = struttura(notes, brain)
  const dei = new Set(semi.map(p => relativo(brain, p)).filter(id => perId.has(id)))
  if (dei.size === 0) return undefined
  // Un indice o una scheda (tanti vicini) non fa da ponte: fuori dal cammino, a meno che sia una nota di partenza.
  const hub = new Set([...peso].filter(([id, vicini]) => vicini.size > MAX_GRADO && !dei.has(id)).map(([id]) => id))
  const bonus = (x: string, y: string) => bonusRinforzo(rinforzi, x, y, ora)
  const adiacenza = new Map<string, Map<string, number>>()
  for (const [id, vicini] of peso) {
    if (!hub.has(id)) adiacenza.set(id, new Map([...vicini].filter(([altro]) => !hub.has(altro)).map(([altro, w]) => [altro, w + bonus(id, altro)])))
  }
  // Un legame che l'uso ha rinforzato anche dove non c'era un arco: due note che servono insieme sono vicine.
  for (const chiave of Object.keys(rinforzi)) {
    const coppia = noteDiCoppia(chiave)
    if (coppia === undefined || !perId.has(coppia[0]) || !perId.has(coppia[1]) || hub.has(coppia[0]) || hub.has(coppia[1]) || peso.get(coppia[0])?.has(coppia[1])) continue
    const b = bonus(coppia[0], coppia[1])
    if (b <= 0) continue
    // Una nota senza archi non ha ancora una riga.
    for (const [x, y] of [[coppia[0], coppia[1]], [coppia[1], coppia[0]]] as const) adiacenza.set(x, (adiacenza.get(x) ?? new Map<string, number>()).set(y, b))
  }
  const punti = vicinanza(adiacenza, dei)

  const titolo = (id: string) => perId.get(id)?.title ?? id
  const motivo = (id: string): { testo: string; altri: number; vicendevole: boolean } => {
    const dirette = (perNodo.get(id) ?? []).filter(a => dei.has(ALTRO(a, id)))
    if (dirette.length === 0) {
      const appreso = [...dei].map(seme => ({ seme, b: bonus(seme, id) })).filter(x => x.b > 0).sort((a, b) => b.b - a.b || a.seme.localeCompare(b.seme))[0]
      if (appreso !== undefined) return { testo: `di solito si apre dopo «${titolo(appreso.seme)}»`, altri: 0, vicendevole: false }
      const ponte = [...(adiacenza.get(id) ?? [])].sort((a, b) => (punti.get(b[0]) ?? 0) * b[1] - (punti.get(a[0]) ?? 0) * a[1] || a[0].localeCompare(b[0]))[0]?.[0]
      return { testo: ponte === undefined ? 'vicina' : `legata a «${titolo(ponte)}»`, altri: 0, vicendevole: false }
    }
    const migliore = [...dirette].sort((a, b) => b.peso - a.peso || a.tipo.localeCompare(b.tipo) || ALTRO(a, id).localeCompare(ALTRO(b, id)))[0]!
    const seme = ALTRO(migliore, id)
    const altri = new Set(dirette.map(a => ALTRO(a, id))).size - 1
    const vicendevole = migliore.tipo === 'link' && dirette.some(a => a.tipo === 'link' && a.da === id && a.a === seme) && dirette.some(a => a.tipo === 'link' && a.da === seme && a.a === id)
    const nome = titolo(seme)
    const testo =
      migliore.tipo === 'link'
        ? vicendevole
          ? `si citano a vicenda con «${nome}»`
          : migliore.da === seme
            ? `«${nome}» la cita`
            : `cita «${nome}»`
        : migliore.tipo === 'menzione'
          ? migliore.da === seme
            ? `«${nome}» ne parla`
            : `parla di «${nome}»`
          : migliore.tipo === 'file'
            ? `cita lo stesso file: ${migliore.prova}`
            : `argomenti simili a «${nome}»`
    return { testo, altri, vicendevole }
  }

  // Una nota di un altro progetto compare solo se una nota scelta la cita con un [[link]] scritto: passando da una nota dell'utente non vale.
  const progetti = new Set([...dei].map(id => perId.get(id)!.project.toLowerCase()).filter(Boolean))
  const ammessa = (id: string, nota: Note) =>
    nota.kind === 'utente' || progetti.has(nota.project.toLowerCase()) || (perNodo.get(id) ?? []).some(a => a.tipo === 'link' && dei.has(ALTRO(a, id)))
  const possibili = [...punti].flatMap(([id, punteggio]) => {
    const nota = perId.get(id)
    if (nota === undefined || dei.has(id) || hub.has(id) || skip.has(nota.path) || nota.type === 'idea' || RITIRATE.has(nota.status) || !ammessa(id, nota)) return []
    return [{ nota, punteggio, id }]
  })
  const soglia = Math.max(MIN_ASSOLUTO, MIN_RELATIVO * Math.max(0, ...possibili.map(c => c.punteggio)))
  const candidate = possibili
    .filter(c => c.punteggio >= soglia)
    .map(c => ({ ...c, ...motivo(c.id) }))
    .sort(
      (a, b) =>
        (Math.abs(a.punteggio - b.punteggio) > PRECISIONE ? b.punteggio - a.punteggio : 0) ||
        Number(b.vicendevole) - Number(a.vicendevole) ||
        a.nota.title.localeCompare(b.nota.title) ||
        a.nota.path.localeCompare(b.nota.path),
    )

  const header = 'Collegate a queste (puntatori: apri il file solo se serve):'
  const righe: string[] = []
  const paths: string[] = []
  let size = header.length
  for (const { nota, testo, altri } of candidate) {
    if (righe.length === MAX_COLLEGATE) break
    const riga = `- ${nota.title} (${nota.path}): ${testo}${altri > 0 ? ` e altre ${altri}` : ''}`
    if (size + riga.length + 1 > MAX_CHARS_COLLEGATE) continue
    righe.push(riga)
    paths.push(nota.path)
    size += riga.length + 1
  }
  return righe.length === 0 ? undefined : { text: [header, ...righe].join('\n'), paths }
}

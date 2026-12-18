// I collegamenti dedotti tra le note, senza modelli: chi nomina il titolo di un'altra, chi cita gli stessi file o simboli, chi parla degli
// stessi argomenti. Ogni arco ha un tipo, un peso e la prova da cui nasce, così si può spiegare e, se rumoroso, togliere.
import type { Note } from './notes.ts'

export type TipoArco = 'link' | 'menzione' | 'file' | 'simile'

export interface Arco {
  da: string
  a: string
  tipo: TipoArco
  /** Da 0 a 1: un collegamento scritto vale 1, i dedotti meno. */
  peso: number
  /** Il motivo in poche parole: il titolo nominato, il file citato… */
  prova: string
}

export interface Voce {
  id: string
  note: Note
}

/** Ordine per unità di codice, uguale ovunque (a differenza di `localeCompare`, che cambia con la lingua del sistema): serve a un risultato che non dipende dalla macchina. */
export const confronta = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

/** Un titolo più corto si trova per caso in troppi testi per dire che una nota ne parla. */
export const MIN_TITOLO = 8
export const PESO_MENZIONE = 0.6
export const PESO_FILE = 0.5
export const PESO_MAX_SIMILE = 0.4
/** Coseno minimo per dire che due note parlano della stessa cosa. */
const MIN_COSENO = 0.2
/** Con meno di tanti termini rari in comune, la somiglianza è un caso. */
const MIN_TERMINI = 2
/** Ogni nota si lega alle sue tre più simili, e solo se vale anche al contrario. */
const VICINI_SIMILI = 3
/** Oltre questo numero di note i confronti per argomento costano troppo: restano menzioni e file. */
const MAX_NOTE_SIMILI = 1500
/** Un termine presente in più note di così non distingue niente. */
const MAX_DF = 30
/** Un file o simbolo citato da più note di così pesa quasi niente e farebbe migliaia di coppie (il quadrato di quante lo citano). */
const MAX_NOTE_PER_FILE = 12
/** Ogni nota si lega a non più di tante altre per i file in comune: le più forti, così il grafo di un vault grande non esplode. */
const MAX_ARCHI_FILE_PER_NOTA = 6

/** Il testo senza i blocchi di codice e il codice in linea: lì `[[x]]` non è un collegamento. */
export const senzaCodice = (text: string) => text.replace(/^(```|~~~)[^\n]*\n[\s\S]*?^\1[^\n]*$/gm, '').replace(/`[^`\n]*`/g, '')

const parole = (text: string) => text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean)

/** Aggiunge un valore a una lista della mappa, creandola se manca. */
function aggiungi<K, V>(mappa: Map<K, V[]>, chiave: K, valore: V): void {
  const lista = mappa.get(chiave)
  if (lista === undefined) mappa.set(chiave, [valore])
  else lista.push(valore)
}

/** Due note si possono collegare per deduzione solo se sono dello stesso progetto o se una è dell'utente: le altre solo con un `[[link]]` scritto. */
const stessoAmbito = (a: Note, b: Note) => a.kind === 'utente' || b.kind === 'utente' || a.project.toLowerCase() === b.project.toLowerCase()

const chiavePaio = (i: number, j: number) => (i < j ? i * 100_003 + j : j * 100_003 + i)

/** Una nota che ne nomina più di tante è un elenco, non un discorso: le prime (per posizione) bastano a collegarla. */
const MAX_MENZIONI = 30

interface Albero {
  figli: Map<string, Albero>
  /** Le note il cui titolo finisce qui. */
  fine: number[]
}

/** Chi nomina per intero il titolo di un'altra nota (almeno `MIN_TITOLO` caratteri), fuori dal codice. I titoli stanno in un albero di parole: il costo per ogni parola del testo dipende solo dalla lunghezza dei titoli, non da quanti ne iniziano allo stesso modo. */
export function menzioni(voci: readonly Voce[]): Arco[] {
  const radice: Albero = { figli: new Map(), fine: [] }
  voci.forEach((v, id) => {
    const nome = parole(v.note.title)
    if (v.note.title.length < MIN_TITOLO || nome.length === 0) return
    let nodo = radice
    for (const p of nome) {
      let figlio = nodo.figli.get(p)
      if (figlio === undefined) {
        figlio = { figli: new Map(), fine: [] }
        nodo.figli.set(p, figlio)
      }
      nodo = figlio
    }
    nodo.fine.push(id)
  })
  const out: Arco[] = []
  voci.forEach((v, da) => {
    const testo = parole(senzaCodice(v.note.body))
    const nominate = new Set<number>()
    for (let i = 0; i < testo.length; i++) {
      let nodo: Albero | undefined = radice
      for (let k = i; nodo !== undefined && k < testo.length; k++) {
        nodo = nodo.figli.get(testo[k]!)
        for (const id of nodo?.fine ?? []) nominate.add(id)
      }
    }
    const scelte = [...nominate].filter(id => id !== da && stessoAmbito(v.note, voci[id]!.note)).sort((a, b) => a - b)
    for (const id of scelte.slice(0, MAX_MENZIONI)) {
      const altra = voci[id]!
      out.push({ da: v.id, a: altra.id, tipo: 'menzione', peso: PESO_MENZIONE, prova: altra.note.title })
    }
  })
  return out
}

const NOME_FILE = /(?<![\w./-])[\w-]+(?:\/[\w.-]+)+(?![\w/])|(?<![\w./-])[\w-]+\.(?:tsx?|jsx?|mjs|cjs|json|md|py|sh|toml|ya?ml|css|html|sql|rs|go)(?![\w])/gi

/** I file e i simboli di una nota: percorsi, nomi di file e codice in linea fatto come un identificatore (niente spazi). */
export function simboli(testo: string): Set<string> {
  const out = new Set<string>()
  // Un punto o un trattino a fine frase non fa parte del nome.
  for (const m of testo.matchAll(NOME_FILE)) out.add(m[0].toLowerCase().replace(/[.-]+$/, ''))
  for (const m of testo.matchAll(/`([^`\s]{3,60})`/g)) {
    const s = (m[1] ?? '').replace(/\(\)$/, '')
    if (/[._/\-(]|[a-z][A-Z]/.test(s)) out.add(s.toLowerCase())
  }
  return out
}

/** Chi cita lo stesso file o simbolo, se è abbastanza raro: più è in comune a molte note, meno pesa. */
export function condivisi(voci: readonly Voce[]): Arco[] {
  const posting = new Map<string, number[]>()
  voci.forEach((v, i) => {
    for (const s of simboli(v.note.body)) aggiungi(posting, s, i)
  })
  const tetto = Math.min(MAX_NOTE_PER_FILE, Math.max(4, Math.floor(voci.length * 0.1)))
  const migliori = new Map<number, { i: number; j: number; peso: number; prova: string }>()
  for (const [simbolo, indici] of [...posting].sort((a, b) => confronta(a[0], b[0]))) {
    if (indici.length < 2 || indici.length > tetto) continue
    const peso = (PESO_FILE * 2) / indici.length
    for (let x = 0; x < indici.length; x++) {
      for (let y = x + 1; y < indici.length; y++) {
        const i = indici[x]!
        const j = indici[y]!
        if (!stessoAmbito(voci[i]!.note, voci[j]!.note)) continue
        const k = chiavePaio(i, j)
        if ((migliori.get(k)?.peso ?? 0) < peso) migliori.set(k, { i, j, peso, prova: simbolo.slice(0, 60) })
      }
    }
  }
  // Dai più forti: un arco entra solo se nessuna delle due note ha già il suo massimo (a parità, l'ordine dei percorsi).
  const presi = new Array<number>(voci.length).fill(0)
  const scelti = [...migliori.values()].sort((a, b) => b.peso - a.peso || confronta(voci[a.i]!.id, voci[b.i]!.id) || confronta(voci[a.j]!.id, voci[b.j]!.id))
  const out: Arco[] = []
  for (const { i, j, peso, prova } of scelti) {
    if (presi[i]! >= MAX_ARCHI_FILE_PER_NOTA || presi[j]! >= MAX_ARCHI_FILE_PER_NOTA) continue
    presi[i]!++
    presi[j]!++
    out.push({ da: voci[i]!.id, a: voci[j]!.id, tipo: 'file', peso, prova })
  }
  return out
}

/**
 * I termini che contano per la somiglianza: quelli in almeno due note e in non più di `tetto` (un termine in tutte le note ha peso 0 e non
 * distingue niente, e con norma 0 il coseno sarebbe NaN: `tetto` non supera n - 1). Con la loro rarità (idf) e la norma di ogni nota.
 */
function termini(voci: readonly Voce[], tetto: number) {
  const n = voci.length
  const posting = new Map<string, number[]>()
  voci.forEach((v, i) => {
    for (const t of new Set([...v.note.head, ...v.note.words])) aggiungi(posting, t, i)
  })
  const idf = new Map<string, number>()
  const norma = new Array<number>(n).fill(0)
  for (const [t, indici] of posting) {
    if (indici.length < 2 || indici.length > tetto) continue
    const peso = Math.log(n / indici.length)
    idf.set(t, peso)
    for (const i of indici) norma[i]! += peso * peso
  }
  return { posting, idf, norma }
}

/** Chi parla degli stessi argomenti: coseno TF-IDF sui termini rari, ognuna con le sue tre più simili e solo se reciproche. */
function simili(voci: readonly Voce[]): Arco[] {
  const n = voci.length
  if (n < 3 || n > MAX_NOTE_SIMILI) return []
  const { posting, idf, norma } = termini(voci, Math.min(MAX_DF, Math.max(4, Math.floor(n * 0.1)), n - 1))
  const punti = new Map<number, { i: number; j: number; dot: number; comuni: number }>()
  for (const [t, peso] of idf) {
    const indici = posting.get(t)!
    for (let x = 0; x < indici.length; x++) {
      for (let y = x + 1; y < indici.length; y++) {
        const i = indici[x]!
        const j = indici[y]!
        if (!stessoAmbito(voci[i]!.note, voci[j]!.note)) continue
        const k = chiavePaio(i, j)
        const voce = punti.get(k) ?? { i, j, dot: 0, comuni: 0 }
        voce.dot += peso * peso
        voce.comuni += 1
        punti.set(k, voce)
      }
    }
  }
  const vicini = new Map<number, { altro: number; coseno: number }[]>()
  for (const { i, j, dot, comuni } of punti.values()) {
    if (comuni < MIN_TERMINI) continue
    const coseno = dot / Math.sqrt(norma[i]! * norma[j]!)
    if (coseno < MIN_COSENO) continue
    aggiungi(vicini, i, { altro: j, coseno })
    aggiungi(vicini, j, { altro: i, coseno })
  }
  const scelti = new Map<number, Map<number, number>>()
  for (const [i, lista] of vicini) {
    lista.sort((a, b) => b.coseno - a.coseno || confronta(voci[a.altro]!.id, voci[b.altro]!.id))
    scelti.set(i, new Map(lista.slice(0, VICINI_SIMILI).map(v => [v.altro, v.coseno])))
  }
  const out: Arco[] = []
  for (const [i, mappa] of scelti) {
    for (const [j, coseno] of mappa) if (i < j && scelti.get(j)?.has(i)) out.push({ da: voci[i]!.id, a: voci[j]!.id, tipo: 'simile', peso: Math.min(PESO_MAX_SIMILE, coseno), prova: '' })
  }
  return out
}

/**
 * Le `k` note più simili a ciascuna, anche se la somiglianza non è reciproca e per un vault grande: un termine conta se sta in al più il 5% delle
 * note (almeno trenta), non solo in trenta come in `deduci`, perché le parole di un argomento da cinquanta note sono proprio quelle che servono.
 * Il conto è per nota (non una mappa di tutte le coppie), quindi la memoria resta quella di una riga. Un arco per coppia, peso uguale al coseno
 * (al massimo `PESO_MAX_SIMILE`), nell'ordine delle note e poi della somiglianza.
 */
export function viciniSimili(voci: readonly Voce[], k: number): Arco[] {
  const n = voci.length
  if (n < 3) return []
  const { posting, idf, norma } = termini(voci, Math.min(Math.max(MAX_DF, Math.floor(n * 0.05)), n - 1))
  const dellaNota: string[][] = Array.from({ length: n }, () => [])
  for (const termine of idf.keys()) for (const i of posting.get(termine)!) dellaNota[i]!.push(termine)
  const punti = new Float64Array(n)
  const comuni = new Uint32Array(n)
  const visti = new Set<number>()
  const out: Arco[] = []
  for (let i = 0; i < n; i++) {
    const toccate: number[] = []
    for (const termine of dellaNota[i]!) {
      const peso = idf.get(termine)!
      for (const j of posting.get(termine)!) {
        if (j === i || !stessoAmbito(voci[i]!.note, voci[j]!.note)) continue
        if (comuni[j] === 0) toccate.push(j)
        punti[j]! += peso * peso
        comuni[j]! += 1
      }
    }
    const vicine: { altro: number; coseno: number }[] = []
    for (const j of toccate) {
      const coseno = punti[j]! / Math.sqrt(norma[i]! * norma[j]!)
      if (comuni[j]! >= MIN_TERMINI && coseno >= MIN_COSENO) vicine.push({ altro: j, coseno })
      punti[j] = 0
      comuni[j] = 0
    }
    vicine.sort((x, y) => y.coseno - x.coseno || confronta(voci[x.altro]!.id, voci[y.altro]!.id))
    for (const { altro, coseno } of vicine.slice(0, k)) {
      const chiave = chiavePaio(i, altro)
      if (visti.has(chiave)) continue
      visti.add(chiave)
      const [da, a] = i < altro ? [i, altro] : [altro, i]
      out.push({ da: voci[da]!.id, a: voci[a]!.id, tipo: 'simile', peso: Math.min(PESO_MAX_SIMILE, coseno), prova: '' })
    }
  }
  return out
}

/** Tutti gli archi dedotti, sempre nello stesso ordine per le stesse note. */
export function deduci(voci: readonly Voce[]): Arco[] {
  return [...menzioni(voci), ...condivisi(voci), ...simili(voci)]
}

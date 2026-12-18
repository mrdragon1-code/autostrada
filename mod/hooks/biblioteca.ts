// La biblioteca: le note di un vault grande raggruppate in scaffali, così chi cerca apre l'indice, uno scaffale e poi la nota,
// invece di scorrerne duemila. Tutto senza modelli e senza dipendenze, sempre lo stesso risultato per gli stessi dati.
import { condivisi, confronta, menzioni, senzaCodice, viciniSimili, type Voce } from './archi.ts'
import { creaRisolutore } from './grafo.ts'
import { stem, words, type Note } from './notes.ts'
import { redact } from './redact.ts'

/** Al più tanti tag per nota: un elenco di cento tag non descrive niente. */
const MAX_TAG_NOTA = 20
const MAX_LUNGHEZZA_TAG = 40

/** Un tag deve avere almeno una lettera (`#2026` è un numero) e una lunghezza ragionevole. */
const tagValido = (tag: string) => tag.length >= 2 && tag.length <= MAX_LUNGHEZZA_TAG && /\p{L}/u.test(tag)

/**
 * I tag di una nota di Obsidian: quelli del frontmatter (`tags: [a, b]`, `tags: a, b`, o l'elenco `- a`) e i `#tag` nel testo, fuori dal
 * codice. Minuscoli, senza `#`, senza doppioni, nell'ordine in cui compaiono. I tag nidificati (`#idee/cucina`) restano interi.
 */
export function estraiTag(testo: string): string[] {
  const trovati = new Set<string>()
  const aggiungi = (grezzo: string) => {
    const tag = grezzo.trim().replace(/^["']|["']$/g, '').replace(/^#/, '').replace(/[-/]+$/, '').toLowerCase()
    if (tagValido(tag)) trovati.add(tag)
  }
  const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(testo)
  if (frontmatter !== null) {
    let inElenco = false
    for (const riga of (frontmatter[1] ?? '').split(/\r?\n/)) {
      const chiave = /^tags?\s*:\s*(.*)$/i.exec(riga)
      if (chiave !== null) {
        const valore = (chiave[1] ?? '').trim()
        inElenco = valore === ''
        if (!inElenco) for (const parte of valore.replace(/^\[|\]$/g, '').split(/[,\s]+/)) aggiungi(parte)
      } else if (inElenco) {
        const voce = /^\s*-\s+(.+)$/.exec(riga)
        if (voce !== null) aggiungi(voce[1] ?? '')
        else if (/^\S/.test(riga)) inElenco = false
      }
    }
  }
  const corpo = frontmatter === null ? testo : testo.slice(frontmatter[0].length)
  // Un `#` è un tag se non segue una lettera, un numero, `/`, `#` o `&` (così non lo sono gli ancoraggi `pagina#sezione` né i titoli `## x`).
  for (const m of senzaCodice(corpo).matchAll(/(?<![\p{L}\p{N}_/#&])#([\p{L}\p{N}_][\p{L}\p{N}_/-]*)/gu)) aggiungi(m[1] ?? '')
  return [...trovati].slice(0, MAX_TAG_NOTA)
}

/** Quante note ha al meno e al più uno scaffale; una fusione può arrivare a `MAX_FUSIONE`, uno scaffale troppo grande si divide fino a `MAX_PROFONDITA` livelli. */
export const MIN_SCAFFALE = 5
export const MAX_SCAFFALE = 60
const MAX_FUSIONE = 75
const MAX_PROFONDITA = 3
/** Oltre tanti scaffali in cima, si riuniscono in sezioni. */
const MAX_PRIMO_LIVELLO = 40
/** Le note più simili che contano per ciascuna, e il peso massimo di una coppia (link, menzione, file e somiglianza si sommano). */
const VICINI = 5
const MAX_PESO_COPPIA = 1.5
const PAROLE_CHIAVE = 6
const PAROLE_NOME = 3
const SEPARATORE = ', '
const TAG_INDICE = 4
/** Del corpo di una nota si guardano le prime parole per i nomi: il resto è dettaglio. */
const TESTO_NOMI = 2000
const EPS = 1e-9
const MAX_GIRI = 25
const MAX_LIVELLI = 4

export interface NotaBiblioteca {
  id: string
  /** Il percorso nel vault: unico, ordina le note e rende il risultato lo stesso in qualunque ordine arrivino. */
  rel: string
  note: Note
  tags: readonly string[]
}

export interface Scaffale {
  /**
   * Senza spazi né accenti e unico in tutta la biblioteca. Uno scaffale nuovo che somiglia a uno dello stato di prima (almeno metà delle note in comune sull'insieme dei due)
   * ne eredita l'id; gli altri lo ricavano dal primo elemento del nome (la parola più distintiva, il tag o la cartella), non dal padre,
   * il cui nome cambierebbe l'id di tutti i figli. Senza stato precedente l'id è solo questo, e con dati rumorosi cambia se cambia la divisione.
   */
  id: string
  nome: string
  /** Le parole che lo distinguono, dalla più alla meno. */
  parole: string[]
  /** I tag più frequenti, senza `#`. */
  tag: string[]
  /** Le cartelle in cui stanno più note, con la più frequente prima. */
  cartelle: string[]
  /** Gli id delle note, in ordine di percorso; vuoto in uno scaffale che ne contiene altri. */
  note: string[]
  figli: Scaffale[]
  /** Le note in tutto, anche quelle dei sotto-scaffali. */
  totale: number
}

export interface Biblioteca {
  scaffali: Scaffale[]
  note: number
  /** Cosa tenere per il calcolo dopo: gli id e le note di ogni scaffale. Vedi `StatoBiblioteca`. */
  stato: StatoBiblioteca
}

/**
 * Cosa si ricorda di un vault da un calcolo al successivo, perché gli scaffali che restano quasi gli stessi tengano lo stesso id: per ogni scaffale
 * (anche i padri) l'id e le note che contiene. Le note sono una sigla del percorso (non il percorso), così il file non porta nomi di file.
 * È un suggerimento: chi lo legge lo valida (`validaStato`) e, se manca o non vale, il risultato è quello di sempre.
 */
export interface StatoBiblioteca {
  v: 1
  nodi: NodoStato[]
  /** Quante note sono entrate o uscite dall'ultima volta che si è rifatto tutto da capo, e quante erano allora: serve a decidere quando rifarlo. */
  cumulata: number
  base: number
}

export interface NodoStato {
  id: string
  /** Le note dello scaffale, anche quelle dei suoi sotto-scaffali. */
  n: string[]
  /** Gli id dei sotto-scaffali; assente in uno scaffale che contiene note. */
  f?: string[]
  /** Il nome fisso degli scaffali che non si ricavano dalle note («Note», «Altre note», «Altri scaffali»). */
  x?: string
}

/** Uno scaffale nuovo prende l'id di uno vecchio se hanno in comune almeno questa parte delle note (intersezione su unione). Sopra 1/2 l'abbinamento è unico. */
const SOGLIA_EREDITA = 0.5
const MAX_ID_STATO = 48
const MAX_NODI_STATO = 600
const MAX_CHIAVI_NODO = 4000
const MAX_CHIAVI_STATO = 20_000
const ID_VALIDO = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const CHIAVE_VALIDA = /^[0-9a-f]{14}$/
const NOME_FISSO = /^(?:Note|Altre note|Altri scaffali)(?: [0-9]{1,3})?$/
const MAX_CONTATORE = 1_000_000
/** Oltre questa parte di note entrate o uscite dall'ultimo rifacimento si raggruppa di nuovo tutto; sotto, le note già note restano dove sono. */
const SOGLIA_DERIVA = 0.2
const MAX_PROFONDITA_STATO = 6
const MAX_RIBILANCIAMENTI = 400

/** La sigla di una nota nello stato: un hash di 53 bit del percorso (cyrb53), in 14 cifre esadecimali. Non è segreta e non serve a niente di sicuro, solo a riconoscere. */
export function chiaveNota(rel: string): string {
  let h1 = 0xdeadbeef
  let h2 = 0x41c6ce57
  for (let i = 0; i < rel.length; i++) {
    const c = rel.charCodeAt(i)
    h1 = Math.imul(h1 ^ c, 2654435761)
    h2 = Math.imul(h2 ^ c, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, '0')
}

/**
 * Uno stato letto da fuori (un file che qualcuno può aver cambiato) come suggerimento: non lancia mai, tiene solo id fatti di lettere minuscole,
 * cifre e trattini, senza segreti e unici, e sigle di 14 cifre esadecimali, con dei tetti; il resto lo scarta. Niente di valido: `undefined`.
 */
export function validaStato(grezzo: unknown): StatoBiblioteca | undefined {
  if (typeof grezzo !== 'object' || grezzo === null || Array.isArray(grezzo)) return undefined
  const { v, nodi } = grezzo as { v?: unknown; nodi?: unknown }
  if (v !== 1 || !Array.isArray(nodi)) return undefined
  const out: NodoStato[] = []
  const visti = new Set<string>()
  let chiaviTotali = 0
  for (const nodo of nodi.slice(0, MAX_NODI_STATO) as unknown[]) {
    if (typeof nodo !== 'object' || nodo === null || Array.isArray(nodo)) continue
    const { id, n, f, x } = nodo as { id?: unknown; n?: unknown; f?: unknown; x?: unknown }
    if (typeof id !== 'string' || id.length > MAX_ID_STATO || !ID_VALIDO.test(id) || redact(id) !== id || visti.has(id) || !Array.isArray(n)) continue
    const chiavi = new Set<string>()
    for (const c of n.slice(0, MAX_CHIAVI_NODO) as unknown[]) if (typeof c === 'string' && CHIAVE_VALIDA.test(c)) chiavi.add(c)
    if (chiavi.size === 0) continue
    chiaviTotali += chiavi.size
    if (chiaviTotali > MAX_CHIAVI_STATO) break
    visti.add(id)
    const voce: NodoStato = { id, n: [...chiavi].sort(confronta) }
    if (Array.isArray(f)) voce.f = (f.slice(0, MAX_NODI_STATO) as unknown[]).filter((c): c is string => typeof c === 'string')
    if (typeof x === 'string' && NOME_FISSO.test(x)) voce.x = x
    out.push(voce)
  }
  if (out.length === 0) return undefined
  // I sotto-scaffali devono esistere: gli id che non ci sono si scartano (un nodo senza più figli torna uno scaffale di note).
  for (const voce of out) {
    if (voce.f === undefined) continue
    voce.f = [...new Set(voce.f)].filter(c => c !== voce.id && visti.has(c))
    if (voce.f.length === 0) delete voce.f
  }
  const contatore = (valore: unknown) => (typeof valore === 'number' && Number.isFinite(valore) && valore >= 0 ? Math.min(MAX_CONTATORE, Math.floor(valore)) : 0)
  const { cumulata, base } = grezzo as { cumulata?: unknown; base?: unknown }
  return { v: 1, nodi: out, cumulata: contatore(cumulata), base: contatore(base) }
}

const cartellaDi = (rel: string) => rel.slice(0, Math.max(0, rel.lastIndexOf('/')))
const ultimo = (percorso: string) => percorso.slice(percorso.lastIndexOf('/') + 1)
const haLettere = (testo: string) => /\p{L}/u.test(testo)

function aggiungi<K, V>(mappa: Map<K, V[]>, chiave: K, valore: V): void {
  const lista = mappa.get(chiave)
  if (lista === undefined) mappa.set(chiave, [valore])
  else lista.push(valore)
}

// ── Louvain: raggruppa i nodi di un grafo pesato dove i legami interni sono più fitti di quelli attesi per caso ──
// Sempre lo stesso risultato per lo stesso grafo: nodi in ordine, vicini in ordine, a parità vince la comunità col numero più basso.

type ArcoPesato = readonly [number, number, number]
interface Grafo {
  n: number
  vicini: number[][]
  pesi: number[][]
  /** Il peso dei legami interni di un nodo che è già un gruppo di nodi (dopo l'aggregazione). */
  auto: number[]
}

function grafoDa(n: number, archi: readonly ArcoPesato[], auto: number[] = new Array<number>(n).fill(0)): Grafo {
  const mappe = Array.from({ length: n }, () => new Map<number, number>())
  for (const [a, b, peso] of archi) {
    if (a === b || peso <= 0) continue
    mappe[a]!.set(b, (mappe[a]!.get(b) ?? 0) + peso)
    mappe[b]!.set(a, (mappe[b]!.get(a) ?? 0) + peso)
  }
  const vicini = mappe.map(m => [...m.keys()].sort((x, y) => x - y))
  return { n, vicini, pesi: vicini.map((lista, i) => lista.map(j => mappe[i]!.get(j)!)), auto }
}

/** Sposta i nodi nella comunità che fa guadagnare di più, finché qualcosa si muove; `gamma` più alto vuole comunità più piccole. */
function passoLocale(g: Grafo, gamma: number): { comunita: number[]; mosso: boolean } {
  const grado = g.vicini.map((_, i) => g.pesi[i]!.reduce((somma, peso) => somma + peso, 0) + 2 * g.auto[i]!)
  const doppio = grado.reduce((somma, k) => somma + k, 0)
  const comunita = Array.from({ length: g.n }, (_, i) => i)
  if (doppio === 0) return { comunita, mosso: false }
  const totale = [...grado]
  let mosso = false
  for (let giro = 0; giro < MAX_GIRI; giro++) {
    let cambiato = false
    for (let i = 0; i < g.n; i++) {
      const verso = new Map<number, number>()
      g.vicini[i]!.forEach((j, x) => verso.set(comunita[j]!, (verso.get(comunita[j]!) ?? 0) + g.pesi[i]![x]!))
      const attuale = comunita[i]!
      totale[attuale]! -= grado[i]!
      const valore = (c: number) => (verso.get(c) ?? 0) - (gamma * totale[c]! * grado[i]!) / doppio
      let migliore = attuale
      let guadagno = valore(attuale)
      for (const c of [...verso.keys()].sort((a, b) => a - b)) {
        const v = valore(c)
        if (c !== attuale && v > guadagno + EPS) {
          migliore = c
          guadagno = v
        }
      }
      totale[migliore]! += grado[i]!
      comunita[i] = migliore
      if (migliore !== attuale) cambiato = true
    }
    if (!cambiato) break
    mosso = true
  }
  return { comunita, mosso }
}

/** Etichette da 0 in poi, nell'ordine in cui le comunità compaiono scorrendo i nodi. */
function rinumera(comunita: readonly number[]): { etichette: number[]; quante: number } {
  const nuove = new Map<number, number>()
  const etichette = comunita.map(c => {
    let e = nuove.get(c)
    if (e === undefined) {
      e = nuove.size
      nuove.set(c, e)
    }
    return e
  })
  return { etichette, quante: nuove.size }
}

function aggrega(g: Grafo, etichette: readonly number[], quante: number): Grafo {
  const auto = new Array<number>(quante).fill(0)
  const archi: ArcoPesato[] = []
  for (let i = 0; i < g.n; i++) {
    const ci = etichette[i]!
    auto[ci]! += g.auto[i]!
    g.vicini[i]!.forEach((j, x) => {
      if (j < i) return
      const cj = etichette[j]!
      if (ci === cj) auto[ci]! += g.pesi[i]![x]!
      else archi.push([Math.min(ci, cj), Math.max(ci, cj), g.pesi[i]![x]!])
    })
  }
  return grafoDa(quante, archi, auto)
}

/** La comunità di ogni nodo, numerata dal nodo con l'indice più basso. */
function louvain(n: number, archi: readonly ArcoPesato[], gamma: number): number[] {
  let g = grafoDa(n, archi)
  let membro = Array.from({ length: n }, (_, i) => i)
  for (let livello = 0; livello < MAX_LIVELLI; livello++) {
    const { comunita, mosso } = passoLocale(g, gamma)
    if (!mosso) break
    const { etichette, quante } = rinumera(comunita)
    membro = membro.map(m => etichette[m]!)
    g = aggrega(g, etichette, quante)
  }
  return rinumera(membro).etichette
}

// ── Il grafo delle note ──

interface Contesto {
  voci: readonly NotaBiblioteca[]
  /** Per ogni nota, le altre con cui è legata e il peso, in ordine di indice. */
  vicini: { j: number; w: number }[][]
  cartella: string[]
  /** Le radici delle parole di ciascuna nota (titolo, descrizione, inizio del testo), e in quante note compare ogni radice. */
  radici: Set<string>[]
  frequenza: Map<string, number>
  /** La forma intera più usata di ogni radice, per mostrarla. */
  forme: Map<string, string>
}

function contesto(voci: readonly NotaBiblioteca[]): Contesto {
  const n = voci.length
  const posizione = new Map(voci.map((v, i) => [v.rel, i]))
  const dedotti: Voce[] = voci.map(v => ({ id: v.rel, note: v.note }))
  const pesi = new Map<number, number>()
  const somma = (da: string, a: string, peso: number) => {
    const i = posizione.get(da)
    const j = posizione.get(a)
    if (i === undefined || j === undefined || i === j) return
    const chiave = i < j ? i * n + j : j * n + i
    pesi.set(chiave, Math.min(MAX_PESO_COPPIA, (pesi.get(chiave) ?? 0) + peso))
  }
  const risolvi = creaRisolutore(voci.map(v => ({ id: v.rel, title: v.note.title })))
  for (const v of voci) for (const link of v.note.links) {
    const trovata = risolvi(link, v.rel)
    if (trovata !== undefined) somma(v.rel, trovata, 1)
  }
  for (const arco of [...menzioni(dedotti), ...condivisi(dedotti), ...viciniSimili(dedotti, VICINI)]) somma(arco.da, arco.a, arco.peso)
  const vicini: { j: number; w: number }[][] = Array.from({ length: n }, () => [])
  for (const chiave of [...pesi.keys()].sort((a, b) => a - b)) {
    const i = Math.floor(chiave / n)
    const j = chiave % n
    const w = pesi.get(chiave)!
    vicini[i]!.push({ j, w })
    vicini[j]!.push({ j: i, w })
  }
  const radici: Set<string>[] = []
  const frequenza = new Map<string, number>()
  const conteggioForme = new Map<string, Map<string, number>>()
  for (const v of voci) {
    const testo = `${v.note.title} ${v.note.description} ${v.note.body.slice(0, TESTO_NOMI)}`
    const consentite = words(testo)
    const proprie = new Set<string>()
    for (const parola of testo.toLowerCase().split(/[^\p{L}\p{N}]+/u)) {
      const radice = stem(parola)
      if (parola.length < 4 || !consentite.has(radice)) continue
      proprie.add(radice)
      const forme = conteggioForme.get(radice) ?? new Map<string, number>()
      forme.set(parola, (forme.get(parola) ?? 0) + 1)
      conteggioForme.set(radice, forme)
    }
    for (const radice of proprie) frequenza.set(radice, (frequenza.get(radice) ?? 0) + 1)
    radici.push(proprie)
  }
  const forme = new Map<string, string>()
  for (const [radice, conta] of conteggioForme) {
    forme.set(radice, [...conta].sort((a, b) => b[1] - a[1] || a[0].length - b[0].length || confronta(a[0], b[0]))[0]![0])
  }
  return { voci, vicini, cartella: voci.map(v => cartellaDi(v.rel)), radici, frequenza, forme }
}

/**
 * Le comunità di un insieme di note (indici in ordine). Ai legami tra note si aggiungono due nodi di appoggio: uno per ogni tag che ha almeno due
 * note e non troppe, uno per ogni cartella; fanno da collante e poi si scartano.
 */
function dividiInGruppi(ctx: Contesto, indici: readonly number[], gamma: number): number[][] {
  const locale = new Map(indici.map((g, l) => [g, l]))
  const m = indici.length
  const archi: ArcoPesato[] = []
  indici.forEach((g, l) => {
    for (const { j, w } of ctx.vicini[g]!) {
      const lj = locale.get(j)
      if (lj !== undefined && lj > l) archi.push([l, lj, w])
    }
  })
  const perTag = new Map<string, number[]>()
  const perCartella = new Map<string, number[]>()
  indici.forEach((g, l) => {
    for (const tag of ctx.voci[g]!.tags) aggiungi(perTag, tag, l)
    if (ctx.cartella[g] !== '') aggiungi(perCartella, ctx.cartella[g]!, l)
  })
  let nodi = m
  const tetto = Math.max(60, Math.ceil(m * 0.05))
  for (const tag of [...perTag.keys()].sort(confronta)) {
    const membri = perTag.get(tag)!
    if (membri.length < 2 || membri.length > tetto) continue
    const appoggio = nodi++
    for (const l of membri) archi.push([l, appoggio, 1 / Math.sqrt(membri.length)])
  }
  for (const cartella of [...perCartella.keys()].sort(confronta)) {
    const membri = perCartella.get(cartella)!
    if (membri.length < 2) continue
    const appoggio = nodi++
    for (const l of membri) archi.push([l, appoggio, 0.5 / Math.sqrt(membri.length)])
  }
  const comunita = louvain(nodi, archi, gamma)
  const gruppi = new Map<number, number[]>()
  for (let l = 0; l < m; l++) aggiungi(gruppi, comunita[l]!, indici[l]!)
  return [...gruppi.values()]
}

/**
 * Unisce i gruppi troppo piccoli al vicino con più legami in comune, purché non superi `tetto`; chi non ha un vicino adatto resta tra gli avanzi.
 */
function sistema(ctx: Contesto, gruppi: readonly (readonly number[])[], tetto: number): { gruppi: number[][]; avanzi: number[] } {
  const vivi: (number[] | undefined)[] = gruppi.map(g => [...g])
  const quale = new Map<number, number>()
  vivi.forEach((g, k) => g!.forEach(i => quale.set(i, k)))
  const avanzi: number[] = []
  for (;;) {
    let piccolo = -1
    vivi.forEach((g, k) => {
      if (g !== undefined && g.length < MIN_SCAFFALE && (piccolo < 0 || g.length < vivi[piccolo]!.length)) piccolo = k
    })
    if (piccolo < 0) break
    const g = vivi[piccolo]!
    const verso = new Map<number, number>()
    for (const i of g) for (const { j, w } of ctx.vicini[i]!) {
      const k = quale.get(j)
      if (k !== undefined && k !== piccolo) verso.set(k, (verso.get(k) ?? 0) + w)
    }
    let scelto = -1
    let migliore = 0
    for (const k of [...verso.keys()].sort((a, b) => a - b)) {
      const peso = verso.get(k)!
      if (vivi[k]!.length + g.length <= tetto && peso > migliore + EPS) {
        scelto = k
        migliore = peso
      }
    }
    vivi[piccolo] = undefined
    if (scelto < 0) {
      for (const i of g) {
        avanzi.push(i)
        quale.delete(i)
      }
    } else {
      for (const i of g) quale.set(i, scelto)
      vivi[scelto] = [...vivi[scelto]!, ...g].sort((a, b) => a - b)
    }
  }
  return { gruppi: vivi.filter((g): g is number[] => g !== undefined), avanzi: avanzi.sort((a, b) => a - b) }
}

interface Gruppo {
  indici: number[]
  figli: Gruppo[]
  /** Il nome già deciso (gli scaffali delle note rimaste fuori); altrimenti lo si ricava dalle note. */
  nome?: string
}

/** I gruppi di un insieme di note, e quelli troppo grandi divisi a loro volta. */
function ramifica(ctx: Contesto, indici: readonly number[], profondita: number, tetto: number): { gruppi: Gruppo[]; avanzi: number[] } {
  let pezzi = dividiInGruppi(ctx, indici, 1)
  // Un blocco solo e troppo grande: si riprova chiedendo comunità più piccole.
  if (pezzi.length === 1 && indici.length > MAX_SCAFFALE) {
    const piu = dividiInGruppi(ctx, indici, 2)
    if (piu.length > 1) pezzi = piu
  }
  const { gruppi, avanzi } = sistema(ctx, pezzi, tetto)
  const out: Gruppo[] = gruppi.map(g => ({ indici: g, figli: [] }))
  for (const gruppo of out) {
    if (gruppo.indici.length <= MAX_SCAFFALE || profondita >= MAX_PROFONDITA) continue
    const sotto = ramifica(ctx, gruppo.indici, profondita + 1, Infinity)
    if (sotto.gruppi.length < 2) continue
    // Chi dentro non ha trovato posto va nel sotto-gruppo più grande: nel padre c'era.
    if (sotto.avanzi.length > 0) {
      const grande = sotto.gruppi.reduce((a, b) => (b.indici.length > a.indici.length ? b : a))
      grande.indici = [...grande.indici, ...sotto.avanzi].sort((a, b) => a - b)
    }
    gruppo.figli = sotto.gruppi
  }
  return { gruppi: out, avanzi }
}

/** Una lista in blocchi di al più `massimo`, della stessa dimensione (non 60, 60 e 2). */
function aBlocchi<T>(lista: readonly T[], massimo: number): T[][] {
  const quanti = Math.ceil(lista.length / massimo)
  const dimensione = Math.ceil(lista.length / Math.max(1, quanti))
  const out: T[][] = []
  for (let da = 0; da < lista.length; da += dimensione) out.push(lista.slice(da, da + dimensione))
  return out
}

/** Le note rimaste fuori, senza legami con nessuno: «Altre note», in ordine di percorso e a blocchi. */
function perAvanzi(avanzi: readonly number[]): Gruppo[] {
  const blocchi = aBlocchi(avanzi, MAX_SCAFFALE)
  return blocchi.map((blocco, k) => ({ indici: blocco, figli: [], nome: blocchi.length > 1 ? `Altre note ${k + 1}` : 'Altre note' }))
}

/** Troppi scaffali in cima: si riuniscono in sezioni con lo stesso metodo, sui legami tra uno scaffale e l'altro. */
function inSezioni(ctx: Contesto, cima: Gruppo[]): Gruppo[] {
  if (cima.length <= MAX_PRIMO_LIVELLO) return cima
  const di = new Map<number, number>()
  cima.forEach((g, k) => g.indici.forEach(i => di.set(i, k)))
  const pesi = new Map<number, number>()
  cima.forEach((g, k) => {
    for (const i of g.indici) for (const { j, w } of ctx.vicini[i]!) {
      const altro = di.get(j)
      if (altro !== undefined && altro > k) pesi.set(k * cima.length + altro, (pesi.get(k * cima.length + altro) ?? 0) + w)
    }
  })
  const archi: ArcoPesato[] = [...pesi.keys()].sort((a, b) => a - b).map(chiave => [Math.floor(chiave / cima.length), chiave % cima.length, pesi.get(chiave)!])
  const comunita = louvain(cima.length, archi, 1)
  const sezioni = new Map<number, Gruppo[]>()
  cima.forEach((g, k) => aggiungi(sezioni, comunita[k]!, g))
  const out: Gruppo[] = []
  const sole: Gruppo[] = []
  for (const membri of sezioni.values()) {
    if (membri.length === 1) sole.push(membri[0]!)
    else out.push({ indici: membri.flatMap(g => g.indici).sort((a, b) => a - b), figli: membri })
  }
  // Gli scaffali senza legami con gli altri non fanno una sezione vera: stanno insieme, ma non più di tanti per volta.
  const blocchi = aBlocchi(sole, MAX_PRIMO_LIVELLO)
  blocchi.forEach((blocco, k) => {
    if (blocco.length === 1) out.push(blocco[0]!)
    else out.push({ indici: blocco.flatMap(g => g.indici).sort((a, b) => a - b), figli: blocco, nome: blocchi.length > 1 ? `Altri scaffali ${k + 1}` : 'Altri scaffali' })
  })
  return out
}

// ── Nomi, parole chiave e id ──

/**
 * Le parole che distinguono un gruppo dal resto del vault: in quante note del gruppo compaiono, per quanto sono rare altrove. Copertura e rarità
 * si contano a gradini (decimi, mezzi punti): una nota in più o in meno non deve scambiare l'ordine di due parole quasi alla pari, che a parità vanno in ordine alfabetico.
 */
function parolePerGruppo(ctx: Contesto, indici: readonly number[], quante: number): string[] {
  const nelGruppo = new Map<string, number>()
  for (const i of indici) for (const radice of ctx.radici[i]!) nelGruppo.set(radice, (nelGruppo.get(radice) ?? 0) + 1)
  const minimo = Math.min(indici.length, Math.max(2, Math.ceil(indici.length * 0.3)))
  const totale = ctx.voci.length
  const punteggio = new Map<string, number>()
  for (const [radice, conta] of nelGruppo) {
    const forma = ctx.forme.get(radice)
    if (conta >= minimo && forma !== undefined && haLettere(forma)) punteggio.set(radice, Math.round((conta / indici.length) * 10) * (Math.round(Math.log(totale / ctx.frequenza.get(radice)!) * 2) / 2))
  }
  return [...punteggio]
    .filter(([, punti]) => punti > 0)
    .sort((a, b) => b[1] - a[1] || confronta(a[0], b[0]))
    .slice(0, quante)
    .map(([radice]) => ctx.forme.get(radice)!)
}

function piuFrequenti(valori: Iterable<string>): { valore: string; conta: number }[] {
  const conta = new Map<string, number>()
  for (const v of valori) conta.set(v, (conta.get(v) ?? 0) + 1)
  return [...conta].map(([valore, n]) => ({ valore, conta: n })).sort((a, b) => b.conta - a.conta || confronta(a.valore, b.valore))
}

/** Il nome di un gruppo: il tag che hanno quasi tutte, o la cartella dove stanno quasi tutte, o le parole che le distinguono. */
function nomeDi(ctx: Contesto, indici: readonly number[], parole: readonly string[]): string {
  const [tag] = piuFrequenti(indici.flatMap(i => ctx.voci[i]!.tags)).filter(t => haLettere(t.valore))
  if (tag !== undefined && indici.length >= 3 && tag.conta >= Math.ceil(indici.length * 0.5)) return `#${tag.valore}`
  const [cartella] = piuFrequenti(indici.map(i => ctx.cartella[i]!).filter(c => c !== '' && haLettere(ultimo(c))))
  if (cartella !== undefined && cartella.conta >= Math.ceil(indici.length * 0.6)) return ultimo(cartella.valore)
  if (parole.length > 0) return parole.slice(0, PAROLE_NOME).join(SEPARATORE)
  return `Note di «${ctx.voci[indici[0]!]!.note.title}»`
}

const slug = (nome: string) =>
  nome
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '') || 'scaffale'

/** Uno scaffale in costruzione: i suoi gruppi di note, il nome e l'id (che si decide dopo, vedi `assegnaId`). */
interface Nodo {
  gruppo: Gruppo
  nome: string
  parole: string[]
  /** La radice dell'id (dal nome) e l'id che avrebbe senza stato: la radice, con un numero se è già presa. */
  base: string
  nuovo: string
  figli: Nodo[]
  id: string
}

function alberoNodi(ctx: Contesto, gruppi: Gruppo[], usati: Set<string>): Nodo[] {
  // Chi ha le note con il percorso più in alto sceglie per primo: un nome uguale a un altro prende un numero.
  const ordinati = [...gruppi].sort((a, b) => a.indici[0]! - b.indici[0]!)
  return ordinati.map(gruppo => {
    const parole = parolePerGruppo(ctx, gruppo.indici, PAROLE_CHIAVE)
    let nome = gruppo.nome ?? nomeDi(ctx, gruppo.indici, parole)
    // Il nome di una cartella non è oscurato come il testo delle note: l'id finisce nei nomi dei file e nelle risposte, quindi si oscura qui.
    const base = slug(redact(gruppo.nome ?? nome.split(SEPARATORE)[0]!))
    let nuovo = base
    for (let numero = 2; usati.has(nuovo); numero++) nuovo = `${base}-${numero}`
    usati.add(nuovo)
    // Due scaffali con lo stesso nome si distinguono anche da chi legge, non solo dall'id.
    if (nuovo !== base) nome = `${nome} ${nuovo.slice(base.length + 1)}`
    return { gruppo, nome, parole, base, nuovo, figli: gruppo.figli.length > 0 ? alberoNodi(ctx, gruppo.figli, usati) : [], id: '' }
  })
}

const inFila = (nodi: readonly Nodo[]): Nodo[] => nodi.flatMap(n => [n, ...inFila(n.figli)])

/**
 * Gli id: uno scaffale che ha in comune con uno del calcolo precedente almeno metà delle note (e a parità il più simile) prende il suo id, così un vault
 * che cambia un poco non cambia i nomi dei file né gli id che l'IA ha già visto. Gli altri prendono l'id che avrebbero senza stato, con un numero
 * se è già preso. Sopra 1/2 un vecchio scaffale può somigliare a uno solo dei nuovi (due insiemi senza note in comune non superano entrambi 1/2).
 */
function assegnaId(ctx: Contesto, nodi: readonly Nodo[], precedente: StatoBiblioteca | undefined): void {
  const tutti = inFila(nodi)
  const presi = new Set<string>()
  if (precedente !== undefined) {
    const dove = new Map<string, number[]>()
    precedente.nodi.forEach((vecchio, k) => vecchio.n.forEach(c => aggiungi(dove, c, k)))
    const sigle = ctx.voci.map(v => chiaveNota(v.rel))
    const candidati: { somiglianza: number; vecchio: number; nuovo: number }[] = []
    tutti.forEach((nodo, a) => {
      const comuni = new Map<number, number>()
      for (const i of nodo.gruppo.indici) for (const k of dove.get(sigle[i]!) ?? []) comuni.set(k, (comuni.get(k) ?? 0) + 1)
      for (const [k, conta] of comuni) {
        const somiglianza = conta / (nodo.gruppo.indici.length + precedente.nodi[k]!.n.length - conta)
        if (somiglianza >= SOGLIA_EREDITA) candidati.push({ somiglianza, vecchio: k, nuovo: a })
      }
    })
    candidati.sort((x, y) => y.somiglianza - x.somiglianza || confronta(precedente.nodi[x.vecchio]!.id, precedente.nodi[y.vecchio]!.id) || x.nuovo - y.nuovo)
    const usatiVecchi = new Set<number>()
    for (const { vecchio, nuovo } of candidati) {
      if (usatiVecchi.has(vecchio) || tutti[nuovo]!.id !== '') continue
      usatiVecchi.add(vecchio)
      tutti[nuovo]!.id = precedente.nodi[vecchio]!.id
      presi.add(tutti[nuovo]!.id)
    }
  }
  for (const nodo of tutti) {
    if (nodo.id !== '') continue
    let id = nodo.nuovo
    for (let numero = 2; presi.has(id); numero++) id = `${nodo.base}-${numero}`
    nodo.id = id
    presi.add(id)
  }
}

function aScaffali(ctx: Contesto, nodi: readonly Nodo[]): Scaffale[] {
  return nodi
    .map(nodo => {
      const figli = aScaffali(ctx, nodo.figli)
      return {
        id: nodo.id,
        nome: nodo.nome,
        parole: nodo.parole,
        tag: piuFrequenti(nodo.gruppo.indici.flatMap(i => ctx.voci[i]!.tags)).slice(0, TAG_INDICE).map(t => t.valore),
        cartelle: piuFrequenti(nodo.gruppo.indici.map(i => ctx.cartella[i]!).filter(c => c !== '')).slice(0, 2).map(c => c.valore),
        note: figli.length > 0 ? [] : nodo.gruppo.indici.map(i => ctx.voci[i]!.id),
        figli,
        totale: nodo.gruppo.indici.length,
      }
    })
    .sort((a, b) => b.totale - a.totale || confronta(a.id, b.id))
}

/** Lo stato da ricordare: per ogni scaffale l'id, le sigle delle sue note e i suoi sotto-scaffali, in ordine di id. */
function statoDi(ctx: Contesto, nodi: readonly Nodo[], cumulata: number, base: number): StatoBiblioteca {
  return {
    v: 1,
    nodi: inFila(nodi)
      .map(nodo => ({
        id: nodo.id,
        n: nodo.gruppo.indici.map(i => chiaveNota(ctx.voci[i]!.rel)).sort(confronta),
        ...(nodo.figli.length > 0 ? { f: nodo.figli.map(f => f.id) } : {}),
        ...(nodo.gruppo.nome !== undefined ? { x: nodo.gruppo.nome } : {}),
      }))
      .sort((a, b) => confronta(a.id, b.id)),
    cumulata,
    base,
  }
}

function costruisciScaffali(ctx: Contesto, gruppi: Gruppo[], precedente: StatoBiblioteca | undefined, cumulata: number, base: number): { scaffali: Scaffale[]; stato: StatoBiblioteca } {
  const nodi = alberoNodi(ctx, gruppi, new Set())
  assegnaId(ctx, nodi, precedente)
  return { scaffali: aScaffali(ctx, nodi), stato: statoDi(ctx, nodi, cumulata, base) }
}

// ── Raggruppare di nuovo senza rimescolare: le note già note restano nel loro scaffale, quelle nuove vanno dove sono più legate ──

const foglieDi = (gruppi: readonly Gruppo[]): Gruppo[] => gruppi.flatMap(g => (g.figli.length > 0 ? foglieDi(g.figli) : [g]))

/** Gli indici di un gruppo che contiene altri gruppi sono quelli dei suoi figli. */
function ricalcolaIndici(g: Gruppo): void {
  if (g.figli.length === 0) return
  for (const f of g.figli) ricalcolaIndici(f)
  g.indici = g.figli.flatMap(f => f.indici).sort((a, b) => a - b)
}

/** Toglie i gruppi vuoti e fa salire al posto del padre un figlio unico; poi rimette in ordine gli indici. */
function pulisciAlbero(gruppi: readonly Gruppo[]): Gruppo[] {
  const out: Gruppo[] = []
  for (const g of gruppi) {
    if (g.figli.length > 0) {
      const figli = pulisciAlbero(g.figli)
      if (figli.length === 0) continue
      if (figli.length === 1) {
        out.push(figli[0]!)
        continue
      }
      g.figli = figli
    } else if (g.indici.length === 0) continue
    out.push(g)
  }
  for (const g of out) ricalcolaIndici(g)
  return out
}

/**
 * Ricostruisce i gruppi del calcolo precedente con le note di adesso: ogni nota già nota torna nel suo scaffale, quelle che non ci sono più escono.
 * `undefined` se lo stato non descrive un albero (un figlio con due padri, un giro, nodi che non si raggiungono).
 */
function alberoDaStato(ctx: Contesto, stato: StatoBiblioteca): { cima: Gruppo[]; nuove: number[]; tolte: number; chiavi: number } | undefined {
  const perId = new Map(stato.nodi.map(nodo => [nodo.id, nodo]))
  const figliDi = new Set(stato.nodi.flatMap(nodo => nodo.f ?? []))
  const posizione = new Map(ctx.voci.map((v, i) => [chiaveNota(v.rel), i]))
  const assegnate = new Set<number>()
  const visitati = new Set<string>()
  let chiaviFoglie = 0
  let valido = true
  const costruisciNodo = (nodo: NodoStato, profondita: number): Gruppo | undefined => {
    if (profondita > MAX_PROFONDITA_STATO || visitati.has(nodo.id)) {
      valido = false
      return undefined
    }
    visitati.add(nodo.id)
    if (nodo.f === undefined) {
      const indici: number[] = []
      chiaviFoglie += nodo.n.length
      for (const c of nodo.n) {
        const i = posizione.get(c)
        if (i === undefined || assegnate.has(i)) continue
        assegnate.add(i)
        indici.push(i)
      }
      return indici.length === 0 ? undefined : { indici: indici.sort((a, b) => a - b), figli: [], ...(nodo.x !== undefined ? { nome: nodo.x } : {}) }
    }
    const figli = nodo.f.flatMap(f => {
      const figlio = perId.get(f)
      const gruppo = figlio === undefined ? undefined : costruisciNodo(figlio, profondita + 1)
      return gruppo === undefined ? [] : [gruppo]
    })
    return figli.length === 0 ? undefined : { indici: [], figli, ...(nodo.x !== undefined ? { nome: nodo.x } : {}) }
  }
  const cima = stato.nodi.filter(nodo => !figliDi.has(nodo.id)).flatMap(nodo => costruisciNodo(nodo, 0) ?? [])
  if (!valido || visitati.size !== stato.nodi.length) return undefined
  const nuove = ctx.voci.map((_, i) => i).filter(i => !assegnate.has(i))
  return { cima: pulisciAlbero(cima), nuove, tolte: chiaviFoglie - assegnate.size, chiavi: chiaviFoglie }
}

/**
 * Mette ogni nota nuova nello scaffale a cui è più legata: i legami diretti con le sue note, più la parte dei suoi tag e della sua cartella che
 * sta già lì. Chi non ha legami con nessuno (anche dopo che le altre nuove sono entrate) va tra «Altre note».
 */
function assegnaNuove(ctx: Contesto, cima: Gruppo[], nuove: readonly number[]): Gruppo[] {
  const foglie = foglieDi(cima)
  const n = ctx.voci.length
  const quale = new Int32Array(n).fill(-1)
  foglie.forEach((f, k) => f.indici.forEach(i => (quale[i] = k)))
  const tettoTag = Math.max(60, Math.ceil(n * 0.05))
  const dfTag = new Map<string, number>()
  const dfCartella = new Map<string, number>()
  const tagDi = ctx.voci.map(v => [...new Set(v.tags)])
  tagDi.forEach(tags => tags.forEach(tag => dfTag.set(tag, (dfTag.get(tag) ?? 0) + 1)))
  for (const c of ctx.cartella) if (c !== '') dfCartella.set(c, (dfCartella.get(c) ?? 0) + 1)
  const contaTag = foglie.map(() => new Map<string, number>())
  const contaCartella = foglie.map(() => new Map<string, number>())
  const registra = (i: number, k: number) => {
    quale[i] = k
    for (const tag of tagDi[i]!) contaTag[k]!.set(tag, (contaTag[k]!.get(tag) ?? 0) + 1)
    if (ctx.cartella[i] !== '') contaCartella[k]!.set(ctx.cartella[i]!, (contaCartella[k]!.get(ctx.cartella[i]!) ?? 0) + 1)
  }
  foglie.forEach((f, k) => f.indici.forEach(i => registra(i, k)))
  let attesa = [...nuove]
  for (let giro = 0; giro < 3 && attesa.length > 0; giro++) {
    const rimaste: number[] = []
    for (const i of attesa) {
      const punti = new Float64Array(foglie.length)
      for (const { j, w } of ctx.vicini[i]!) if (quale[j]! >= 0) punti[quale[j]!]! += w
      for (const tag of tagDi[i]!) {
        const df = dfTag.get(tag)!
        if (df < 2 || df > tettoTag) continue
        foglie.forEach((_, k) => (punti[k]! += (contaTag[k]!.get(tag) ?? 0) / df))
      }
      const cartella = ctx.cartella[i]!
      if (cartella !== '' && dfCartella.get(cartella)! >= 2) foglie.forEach((_, k) => (punti[k]! += (0.5 * (contaCartella[k]!.get(cartella) ?? 0)) / dfCartella.get(cartella)!))
      let scelta = -1
      let migliore = EPS
      for (let k = 0; k < foglie.length; k++) {
        if (punti[k]! > migliore + EPS) {
          scelta = k
          migliore = punti[k]!
        }
      }
      if (scelta < 0) rimaste.push(i)
      else {
        foglie[scelta]!.indici.push(i)
        registra(i, scelta)
      }
    }
    if (rimaste.length === attesa.length) break
    attesa = rimaste
  }
  for (const f of foglie) f.indici.sort((a, b) => a - b)
  return attesa.length === 0 ? cima : conAltreNote(cima, attesa)
}

const ALTRE = /^Altre note(?: [0-9]+)?$/

/** Mette delle note tra «Altre note»: nel primo blocco che ha posto, o in uno nuovo. */
function conAltreNote(cima: Gruppo[], indici: readonly number[]): Gruppo[] {
  let resto = [...indici]
  for (const f of foglieDi(cima)) {
    if (resto.length === 0) break
    if (f.nome === undefined || !ALTRE.test(f.nome)) continue
    const posto = MAX_SCAFFALE - f.indici.length
    if (posto <= 0) continue
    f.indici = [...f.indici, ...resto.slice(0, posto)].sort((a, b) => a - b)
    resto = resto.slice(posto)
  }
  if (resto.length === 0) return cima
  const esistenti = foglieDi(cima).filter(f => f.nome !== undefined && ALTRE.test(f.nome)).length
  const blocchi = aBlocchi(resto, MAX_SCAFFALE)
  return [...cima, ...blocchi.map((blocco, k) => ({ indici: blocco, figli: [], nome: esistenti + k === 0 ? 'Altre note' : `Altre note ${esistenti + k + 1}` }))]
}

/**
 * Rimette in regola gli scaffali dopo che sono entrate o uscite note: uno troppo grande si divide (resta lui il padre), uno troppo piccolo si
 * unisce al vicino più legato che ha posto, o finisce tra «Altre note». Gli scaffali dal nome fisso non si toccano. `undefined` se non si riesce.
 */
function ribilancia(ctx: Contesto, inizio: Gruppo[]): Gruppo[] | undefined {
  let cima = pulisciAlbero(inizio)
  const provati = new Set<Gruppo>()
  for (let giro = 0; giro < MAX_RIBILANCIAMENTI; giro++) {
    const foglie = foglieDi(cima).filter(f => f.nome === undefined)
    const grande = foglie.find(f => f.indici.length > MAX_FUSIONE && !provati.has(f))
    if (grande !== undefined) {
      provati.add(grande)
      const sotto = ramifica(ctx, grande.indici, 1, Infinity)
      if (sotto.gruppi.length < 2) continue
      if (sotto.avanzi.length > 0) {
        const piu = sotto.gruppi.reduce((a, b) => (b.indici.length > a.indici.length ? b : a))
        piu.indici = [...piu.indici, ...sotto.avanzi].sort((a, b) => a - b)
      }
      grande.figli = sotto.gruppi
      continue
    }
    const piccole = foglie.filter(f => f.indici.length < MIN_SCAFFALE).sort((a, b) => a.indici.length - b.indici.length || a.indici[0]! - b.indici[0]!)
    const piccola = piccole[0]
    if (piccola === undefined) return cima
    const tutte = foglieDi(cima)
    const quale = new Map<number, number>()
    tutte.forEach((f, k) => f.indici.forEach(i => quale.set(i, k)))
    const verso = new Map<number, number>()
    for (const i of piccola.indici) for (const { j, w } of ctx.vicini[i]!) {
      const k = quale.get(j)
      if (k !== undefined && tutte[k] !== piccola) verso.set(k, (verso.get(k) ?? 0) + w)
    }
    let scelto = -1
    let migliore = 0
    for (const k of [...verso.keys()].sort((a, b) => a - b)) {
      const peso = verso.get(k)!
      if (tutte[k]!.nome === undefined && tutte[k]!.indici.length + piccola.indici.length <= MAX_FUSIONE && peso > migliore + EPS) {
        scelto = k
        migliore = peso
      }
    }
    if (scelto >= 0) {
      tutte[scelto]!.indici = [...tutte[scelto]!.indici, ...piccola.indici].sort((a, b) => a - b)
      piccola.indici = []
      cima = pulisciAlbero(cima)
    } else {
      // «Altre note» può stare dentro una sezione: si rimettono in ordine gli indici dei padri dopo averle aggiunte, non prima.
      const spostate = piccola.indici
      piccola.indici = []
      cima = pulisciAlbero(conAltreNote(cima, spostate))
    }
  }
  return undefined
}

/** Il raggruppamento di prima con le note di adesso, se le note cambiate sono poche; altrimenti `undefined` e si rifà tutto. */
function incrementale(ctx: Contesto, stato: StatoBiblioteca): { cima: Gruppo[]; cumulata: number; base: number } | undefined {
  const ricostruito = alberoDaStato(ctx, stato)
  if (ricostruito === undefined || ricostruito.cima.length === 0) return undefined
  const cumulata = stato.cumulata + ricostruito.nuove.length + ricostruito.tolte
  // Dopo un rifacimento le sigle nelle foglie sono `base`, e poi cambiano al più di `cumulata`: una `base` più grande non è nostra e rimanderebbe il rifacimento per sempre.
  const base = Math.min(stato.base, ricostruito.chiavi + stato.cumulata)
  if (cumulata > SOGLIA_DERIVA * Math.max(ctx.voci.length, base)) return undefined
  const cima = ribilancia(ctx, assegnaNuove(ctx, ricostruito.cima, ricostruito.nuove))
  if (cima === undefined || cima.length > MAX_PRIMO_LIVELLO) return undefined
  return { cima, cumulata, base }
}

/**
 * Le note di un vault raggruppate in scaffali di 5-60 note con un nome leggibile (più scaffali in sezioni, uno troppo grande in sotto-scaffali).
 * Senza modelli: legami scritti, citazioni, file in comune, somiglianza dei testi, tag e cartelle. Stesse note, stesso risultato, in qualunque ordine.
 */
export function costruisciBiblioteca(voci: readonly NotaBiblioteca[], precedente?: unknown): Biblioteca {
  const ordinate = [...voci].sort((a, b) => confronta(a.rel, b.rel) || confronta(a.id, b.id))
  if (ordinate.length === 0) return { scaffali: [], note: 0, stato: { v: 1, nodi: [], cumulata: 0, base: 0 } }
  const ctx = contesto(ordinate)
  const tutte = ordinate.map((_, i) => i)
  const ricordato = validaStato(precedente)
  // Poche note non si dividono: un solo scaffale si legge meglio di due da quattro.
  if (ordinate.length < 2 * MIN_SCAFFALE) return { ...costruisciScaffali(ctx, [{ indici: tutte, figli: [], nome: 'Note' }], ricordato, 0, ordinate.length), note: ordinate.length }
  // Poche note cambiate dall'ultimo rifacimento: restano dove sono, e gli id non si muovono. Altrimenti si raggruppa da capo e gli id si abbinano ai vecchi.
  const poco = ricordato === undefined ? undefined : incrementale(ctx, ricordato)
  if (poco !== undefined) return { ...costruisciScaffali(ctx, poco.cima, ricordato, poco.cumulata, poco.base), note: ordinate.length }
  const { gruppi, avanzi } = ramifica(ctx, tutte, 0, MAX_FUSIONE)
  const cima = inSezioni(ctx, [...gruppi, ...perAvanzi(avanzi)])
  return { ...costruisciScaffali(ctx, cima, ricordato, 0, ordinate.length), note: ordinate.length }
}

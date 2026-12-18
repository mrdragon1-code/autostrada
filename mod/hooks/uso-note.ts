// Quanto servono le note iniettate: quante volte una nota è entrata nel contesto e quante volte Claude l'ha poi aperta.
// Una nota che entra spesso e non si apre quasi mai è rumore: la selezione le chiede di più (vedi `relevant`). Solo conteggi,
// nessun testo e nessun modello.

export interface UsoNota {
  /** Quante volte è entrata nel contesto. */
  date: number
  /** In quante di quelle conversazioni Claude l'ha aperta. */
  aperte: number
}
export type UsoNote = Record<string, UsoNota>

/** Prima di queste iniezioni non si giudica: troppo pochi dati. */
export const MIN_DATE = 6
/** Sotto questa parte di aperture la nota è "poco usata". */
export const MIN_APERTE = 0.1
/** Al massimo tante note nel registro: le altre (le meno date) escono. */
const MAX_VOCI = 2000

/** Legge il registro salvato, scartando tutto quello che non è un conteggio valido. */
export function leggiUso(raw: unknown): UsoNote {
  const out: UsoNote = {}
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return out
  for (const [path, value] of Object.entries(raw)) {
    const { date, aperte } = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>
    if (Number.isInteger(date) && Number.isInteger(aperte) && (date as number) >= 0 && (aperte as number) >= 0) {
      out[path] = { date: date as number, aperte: Math.min(aperte as number, date as number) }
    }
  }
  return out
}

/** Il registro con le note appena date contate una volta in più; tiene solo le note che esistono ancora. */
export function contaDate(uso: UsoNote, paths: readonly string[], esistenti: ReadonlySet<string>): UsoNote {
  const out: UsoNote = {}
  for (const [path, voce] of Object.entries(uso)) if (esistenti.has(path)) out[path] = voce
  for (const path of paths) {
    const voce = out[path] ?? { date: 0, aperte: 0 }
    out[path] = { ...voce, date: voce.date + 1 }
  }
  const voci = Object.entries(out)
  if (voci.length <= MAX_VOCI) return out
  return Object.fromEntries(voci.sort((a, b) => b[1].date - a[1].date).slice(0, MAX_VOCI))
}

/** Il registro con una nota aperta in più (mai più aperture che iniezioni). */
export function contaAperta(uso: UsoNote, path: string): UsoNote {
  const voce = uso[path]
  if (voce === undefined) return uso
  return { ...uso, [path]: { ...voce, aperte: Math.min(voce.aperte + 1, voce.date) } }
}

/** Le note date abbastanza volte e aperte quasi mai. */
export function pocoUsate(uso: UsoNote): Set<string> {
  const out = new Set<string>()
  for (const [path, { date, aperte }] of Object.entries(uso)) if (date >= MIN_DATE && aperte / date < MIN_APERTE) out.add(path)
  return out
}

/** Il percorso di un file letto da uno strumento (Read, Grep, Glob...), con le barre in avanti; undefined se non c'è. */
export function fileLetto(input: Record<string, unknown>): string | undefined {
  const value = [input.file_path, input.path, input.filePath].find((v): v is string => typeof v === 'string')
  return value?.replace(/\\/g, '/')
}

// ---------- Il rinforzo dei collegamenti ----------
// Come due ricordi che si usano insieme: quando Claude apre una nota che era un puntatore, il legame tra quella e le note per cui era stata
// indicata si rinforza. Il rinforzo si indebolisce da solo (mezza vita di 30 giorni): un legame che non serve più torna com'era. I `[[link]]`
// scritti non cambiano mai, il rinforzo si aggiunge e basta. Solo numeri e percorsi, nessun testo e nessun modello.

/** Quanto valeva un legame all'ultima apertura (`valore`) e quando (`ms`). */
export interface Rinforzo {
  valore: number
  ms: number
}
export type Rinforzi = Record<string, Rinforzo>

export const MEZZA_VITA_MS = 30 * 86_400_000
/** Quanto pesa, nel grafo, ogni apertura rimasta intera, e il massimo (come un legame «simile» al meglio). */
export const BONUS_PER_APERTURA = 0.15
export const BONUS_MAX = 0.4
/** Un legame aperto di continuo non cresce all'infinito, e sotto una soglia si dimentica. */
const MAX_VALORE = 6
const MIN_VALORE = 0.05
const MAX_RINFORZI = 1000
const MAX_CHIAVE = 600

/** La chiave di una coppia di note (percorsi nel cervello): la stessa in tutti e due i versi. */
export const chiaveCoppia = (a: string, b: string) => (a < b ? `${a}\n${b}` : `${b}\n${a}`)

/** Le due note di una chiave; `undefined` se non è una chiave fatta da `chiaveCoppia`. */
export function noteDiCoppia(chiave: string): [string, string] | undefined {
  const parti = chiave.split('\n')
  return parti.length === 2 && parti[0] !== '' && parti[1] !== '' && parti[0]! < parti[1]! ? [parti[0]!, parti[1]!] : undefined
}

/** Quanto vale un rinforzo a `ora`: dimezza ogni 30 giorni (un orologio indietro non lo fa crescere). */
export const valoreAl = (r: Rinforzo, ora: number) => r.valore * 0.5 ** (Math.max(0, ora - r.ms) / MEZZA_VITA_MS)

/** Il registro salvato dei rinforzi, scartando tutto ciò che non è una coppia di note con un valore valido; un'apertura «nel futuro» (orologio sbagliato, store alterato) vale adesso, così il rinforzo non resta per sempre. */
export function leggiRinforzi(raw: unknown): Rinforzi {
  const out: Rinforzi = {}
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return out
  const adesso = Date.now()
  for (const [chiave, value] of Object.entries(raw)) {
    const { valore, ms } = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>
    if (chiave.length > MAX_CHIAVE || noteDiCoppia(chiave) === undefined) continue
    if (typeof valore !== 'number' || !Number.isFinite(valore) || valore <= 0 || typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) continue
    out[chiave] = { valore: Math.min(valore, MAX_VALORE), ms: Math.min(ms, adesso) }
  }
  return fine(out, adesso)
}

/** Toglie i rinforzi ormai spenti e, se sono troppi, tiene i più forti. */
function fine(rinforzi: Rinforzi, ora: number): Rinforzi {
  const vivi = Object.entries(rinforzi).filter(([, r]) => valoreAl(r, ora) >= MIN_VALORE)
  vivi.sort((a, b) => valoreAl(b[1], ora) - valoreAl(a[1], ora) || a[0].localeCompare(b[0]))
  return Object.fromEntries(vivi.slice(0, MAX_RINFORZI))
}

/** Il registro con il legame tra `a` e `b` rinforzato di uno (percorsi nel cervello, con le barre in avanti). */
export function rinforza(rinforzi: Rinforzi, a: string, b: string, ora: number): Rinforzi {
  if (a === b || a === '' || b === '') return rinforzi
  const chiave = chiaveCoppia(a, b)
  if (chiave.length > MAX_CHIAVE) return rinforzi
  const prima = Object.hasOwn(rinforzi, chiave) ? valoreAl(rinforzi[chiave]!, ora) : 0
  return fine({ ...rinforzi, [chiave]: { valore: Math.min(MAX_VALORE, prima + 1), ms: ora } }, ora)
}

/** Quanto si aggiunge al peso del legame tra `a` e `b`: 0 se non è mai servito. */
export function bonusRinforzo(rinforzi: Rinforzi, a: string, b: string, ora: number): number {
  const chiave = chiaveCoppia(a, b)
  const valore = Object.hasOwn(rinforzi, chiave) ? valoreAl(rinforzi[chiave]!, ora) : 0
  // Sotto la soglia il legame è dimenticato, come nel registro: senza questo il rinforzo non sparirebbe mai del tutto e cambierebbe ancora i pareggi.
  return valore < MIN_VALORE ? 0 : Math.min(BONUS_MAX, BONUS_PER_APERTURA * valore)
}

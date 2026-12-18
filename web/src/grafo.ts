// Il grafo del cervello lato sito: i gruppi di collegamenti che si possono accendere e spegnere, la vista locale a uno o due salti
// e le frasi che dicono perché due note sono legate. Funzioni pure: il disegno è in graph.js.
import type { ArcoGrafo, Collegata, DatiGrafo, NodoGrafo, TipoArcoGrafo, TipoNodo } from './api'

export interface Gruppo {
  id: string
  label: string
  tipi: readonly TipoArcoGrafo[]
  colore: string
}

/** Un gruppo per ogni modo in cui due cose possono essere legate: scritto da te, dedotto dal testo, dalle sessioni. */
export const GRUPPI: readonly Gruppo[] = [
  { id: 'link', label: 'Collegamenti scritti', tipi: ['link'], colore: '#c9b26b' },
  { id: 'menzione', label: 'Titolo nominato', tipi: ['menzione'], colore: '#e08e6a' },
  { id: 'file', label: 'File in comune', tipi: ['file'], colore: '#6cb4e0' },
  { id: 'simile', label: 'Argomenti simili', tipi: ['simile'], colore: '#a98ce0' },
  { id: 'sessione', label: 'Sessioni di Claude Code', tipi: ['sessione', 'origine', 'progetto'], colore: '#5fc4ae' },
  { id: 'membro', label: 'Progetto o vault di appartenenza', tipi: ['membro'], colore: '#8b939b' },
]

export const TUTTI_I_GRUPPI: ReadonlySet<string> = new Set(GRUPPI.map(g => g.id))

export const COLORE_ARCO: Record<TipoArcoGrafo, string> = Object.fromEntries(GRUPPI.flatMap(g => g.tipi.map(t => [t, g.colore]))) as Record<TipoArcoGrafo, string>

export const COLORE_NODO: Record<TipoNodo, string> = {
  progetto: '#e6e8ea',
  memoria: '#7d9bd1',
  note: '#c9b26b',
  piani: '#b58ccf',
  utente: '#6fb3a6',
  sessione: '#e08ec4',
  vault: '#8f7ae0',
  obsidian: '#b5a6f0',
}

/** L'indirizzo che apre Obsidian, solo se è proprio quello: `open` con `path` o `vault`, senza altro. Il resto non diventa un collegamento. */
export const uriObsidian = (uri?: string): string | undefined => (uri !== undefined && /^obsidian:\/\/open\?(?:path|vault)=[A-Za-z0-9%._~-]+$/.test(uri) ? uri : undefined)

const gruppoDi = (tipo: TipoArcoGrafo) => GRUPPI.find(g => g.tipi.includes(tipo))?.id

export interface Vista {
  nodi: NodoGrafo[]
  archi: ArcoGrafo[]
}

/**
 * Quello che si disegna: gli archi dei gruppi accesi e, con un `centro`, solo ciò che sta entro `salti` salti da lì. Le sessioni senza
 * nessun arco acceso e le note di Obsidian senza nessun collegamento acceso non si mostrano. Un centro che non c'è (la nota è stata cancellata) vale come nessun centro.
 */
export function vista(dati: DatiGrafo, gruppi: ReadonlySet<string>, centro?: string, salti = 1): Vista {
  const archi = dati.archi.filter(a => gruppi.has(gruppoDi(a.tipo) ?? ''))
  if (centro !== undefined && dati.nodi.some(n => n.id === centro)) {
    const vicini = new Map<string, string[]>()
    for (const a of archi) {
      vicini.set(a.da, [...(vicini.get(a.da) ?? []), a.a])
      vicini.set(a.a, [...(vicini.get(a.a) ?? []), a.da])
    }
    const dentro = new Set([centro])
    let confine = [centro]
    for (let giro = 0; giro < salti; giro++) {
      confine = confine.flatMap(id => vicini.get(id) ?? []).filter(id => !dentro.has(id))
      for (const id of confine) dentro.add(id)
    }
    return { nodi: dati.nodi.filter(n => dentro.has(n.id)), archi: archi.filter(a => dentro.has(a.da) && dentro.has(a.a)) }
  }
  const conArchi = new Set(archi.flatMap(a => [a.da, a.a]))
  return { nodi: dati.nodi.filter(n => (n.tipo !== 'sessione' && n.tipo !== 'obsidian') || conArchi.has(n.id)), archi }
}

/** Perché c'è un arco, in una frase. */
export function descriviArco(arco: ArcoGrafo, da: string, a: string): string {
  switch (arco.tipo) {
    case 'link':
      return `«${da}» cita «${a}»`
    case 'menzione':
      return `«${da}» nomina il titolo di «${a}»`
    case 'file':
      return `«${da}» e «${a}» citano lo stesso file: ${arco.prova}`
    case 'simile':
      return `«${da}» e «${a}» parlano di argomenti simili (${Math.round(arco.peso * 100)}%)`
    case 'membro':
      return `«${da}» sta in «${a}»`
    case 'sessione':
      return `La sessione «${da}» ${arco.prova === 'scritta' ? 'ha scritto' : 'ha letto'} «${a}»`
    case 'origine':
      return `«${da}» è nata nella sessione «${a}»`
    case 'progetto':
      return `La sessione «${da}» è del progetto «${a}»`
  }
}

/** Il legame di un'altra nota o sessione con questa, visto da questa. */
export function descriviCollegata(c: Collegata): string {
  const entra = c.verso === 'entra'
  switch (c.arco) {
    case 'link':
      return entra ? 'la cita' : 'è citata da questa nota'
    case 'menzione':
      return entra ? 'nomina questa nota' : 'è nominata da questa nota'
    case 'file':
      return `cita lo stesso file: ${c.prova}`
    case 'simile':
      return `argomenti simili (${Math.round(c.peso * 100)}%)`
    case 'sessione':
      return c.prova === 'scritta' ? 'ha scritto questa nota' : 'ha letto questa nota'
    case 'origine':
      return 'questa nota è nata qui'
    case 'membro':
      return entra ? 'ne fa parte' : 'è dove sta questa nota'
    case 'progetto':
      return entra ? 'è una sessione di questo progetto' : 'è il progetto di questa sessione'
  }
}

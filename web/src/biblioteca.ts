// La pagina Biblioteca: filtri sugli scaffali e sulle note di uno scaffale. Funzioni pure, provate in test/biblioteca-web.test.mjs.
import type { RigaBib, ScaffaleBib } from './api'

const parole = (testo: string) => testo.toLowerCase().split(/\s+/).filter(Boolean)
const contiene = (pagliaio: string, cercate: readonly string[]) => cercate.every(p => pagliaio.includes(p))

const pagliaioScaffale = (s: ScaffaleBib) => [s.nome, ...s.parole, ...s.tag.map(t => `#${t}`), ...s.cartelle].join(' ').toLowerCase()

/**
 * Gli scaffali che contengono tutte le parole cercate (nel nome, nelle parole chiave, nei tag, nelle cartelle). Uno scaffale che le ha tiene tutti i
 * suoi figli; uno che non le ha ma le ha un figlio resta, con solo i figli che le hanno. Senza testo, tutti.
 */
export function filtraScaffali(scaffali: readonly ScaffaleBib[], testo: string): ScaffaleBib[] {
  const cercate = parole(testo)
  if (cercate.length === 0) return [...scaffali]
  const giro = (lista: readonly ScaffaleBib[]): ScaffaleBib[] =>
    lista.flatMap(s => {
      if (contiene(pagliaioScaffale(s), cercate)) return [s]
      const figli = giro(s.figli)
      return figli.length > 0 ? [{ ...s, figli }] : []
    })
  return giro(scaffali)
}

/** Gli scaffali in fila, ognuno con il suo livello di rientro. */
export function inFila(scaffali: readonly ScaffaleBib[], livello = 0): { scaffale: ScaffaleBib; livello: number }[] {
  return scaffali.flatMap(s => [{ scaffale: s, livello }, ...inFila(s.figli, livello + 1)])
}

/** Le note di un catalogo che hanno tutte le parole cercate nel titolo, nella descrizione o nel percorso. */
export function filtraRighe(righe: readonly RigaBib[], testo: string): RigaBib[] {
  const cercate = parole(testo)
  if (cercate.length === 0) return [...righe]
  return righe.filter(r => contiene(`${r.titolo} ${r.descrizione} ${r.rel}`.toLowerCase(), cercate))
}

/** La riga sotto il nome di uno scaffale: quante note e le prime parole che lo distinguono. */
export const dettaglio = (s: ScaffaleBib) => `${s.totale} ${s.totale === 1 ? 'nota' : 'note'}${s.parole.length > 0 ? ` · ${s.parole.slice(0, 4).join(', ')}` : ''}`

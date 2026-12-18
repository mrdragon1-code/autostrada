// La voce del sito: cosa dire (funzioni pure, provate da sole) e come dirlo (la sintesi del browser, senza rete né dipendenze).
import type { Approval, Corsa, Office } from './api'

/** Quanto indietro guarda "cosa ho fatto": le azioni e le corse finite nell'ultima mezz'ora. */
export const FINESTRA_MS = 30 * 60_000

const elenco = (voci: string[]) => (voci.length <= 1 ? (voci[0] ?? '') : `${voci.slice(0, -1).join(', ')} e ${voci.at(-1)}`)
const plurale = (n: number, uno: string, tanti: string) => `${n} ${n === 1 ? uno : tanti}`
/** Le etichette degli strumenti sono "bash: npm test": a voce basta la parte dopo i due punti, senza simboli. */
const pulita = (testo: string) =>
  testo
    .replace(/^[^:]{1,30}:\s*/, '')
    .replace(/[`*_#<>|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80)

const ESITI: Record<Corsa['stato'], string> = { 'in-corso': 'in corso', finita: 'finita bene', fallita: 'fallita', fermata: 'fermata' }

/** "Cosa stai facendo?": chi lavora e su cosa, cosa è finito da poco, cosa aspetta una tua decisione. */
export function riassunto(office: Office | undefined, corse: Corsa[], approvazioni: Approval[], ora = Date.now()): string {
  const frasi: string[] = []
  const agenti = office?.agents ?? []
  const attivi = agenti.filter(a => a.state === 'lavora')
  if (attivi.length === 0 && corse.every(c => c.stato !== 'in-corso')) frasi.push('In questo momento nessun agente sta lavorando.')
  for (const a of attivi.slice(0, 4)) {
    const cosa = a.monitor !== '' ? pulita(a.monitor) : a.task !== '' ? pulita(a.task) : 'sta ragionando'
    frasi.push(`${a.type} sta lavorando: ${cosa}.`)
  }
  if (attivi.length > 4) frasi.push(`E altri ${attivi.length - 4} agenti.`)
  for (const c of corse.filter(x => x.stato === 'in-corso').slice(0, 3)) {
    frasi.push(`Corsa in ${c.progetto}${c.attivita !== '' ? `: ${pulita(c.attivita)}` : ''}.`)
  }

  const fatte = agenti.flatMap(a => a.recent.filter(r => ora - r.t < FINESTRA_MS).map(r => ({ ...r, chi: a.type })))
  if (fatte.length > 0) {
    const ok = fatte.filter(r => r.ok).length
    const ultime = fatte
      .sort((x, y) => y.t - x.t)
      .slice(0, 3)
      .map(r => pulita(r.label))
      .filter(Boolean)
    const dettaglio = ultime.length > 0 ? ` Le ultime: ${elenco(ultime)}.` : ''
    frasi.push(`Nell'ultima mezz'ora: ${plurale(fatte.length, 'azione', 'azioni')}, ${plurale(ok, 'riuscita', 'riuscite')}.${dettaglio}`)
  }
  const finite = corse.filter(c => c.stato !== 'in-corso' && c.fine !== null && ora - c.fine < FINESTRA_MS)
  for (const c of finite.slice(0, 3)) frasi.push(`Corsa in ${c.progetto} ${ESITI[c.stato]}.`)

  if (approvazioni.length > 0) frasi.push(`${plurale(approvazioni.length, 'richiesta aspetta', 'richieste aspettano')} una tua decisione.`)
  const inTondo = agenti.filter(a => a.loop !== null)
  if (inTondo.length > 0) frasi.push(`${elenco(inTondo.map(a => a.type))} ${inTondo.length === 1 ? 'gira' : 'girano'} in tondo.`)
  return frasi.join(' ')
}

export interface Avviso {
  chiave: string
  testo: string
}

/**
 * Gli avvisi da dire adesso: approvazioni in attesa, agenti che girano in tondo, agenti in errore, corse fallite.
 * Ognuno ha una chiave stabile: chi li dice ricorda le chiavi già dette, così nessun avviso si ripete, e le dimentica quando
 * l'avviso sparisce (un agente che torna a girare in tondo dopo essersi ripreso si annuncia di nuovo).
 */
export function avvisi(office: Office | undefined, corse: Corsa[], approvazioni: Approval[]): Avviso[] {
  const out: Avviso[] = []
  for (const a of approvazioni) out.push({ chiave: `approva:${a.id}`, testo: `${a.agente || a.fonte} chiede il permesso: ${pulita(a.etichetta || a.strumento)}.` })
  for (const a of office?.agents ?? []) {
    if (a.loop !== null) out.push({ chiave: `tondo:${a.id}`, testo: `${a.type} gira in tondo: ripete gli stessi passi ${a.loop.volte} volte.` })
    if (a.state === 'errore') out.push({ chiave: `errore:${a.id}`, testo: `${a.type} si è fermato con un errore.` })
  }
  for (const c of corse) if (c.stato === 'fallita') out.push({ chiave: `fallita:${c.id}`, testo: `La corsa in ${c.progetto} è fallita${c.errore !== '' ? `: ${pulita(c.errore)}` : ''}.` })
  return out
}

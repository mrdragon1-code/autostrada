// Il ciclo di automiglioramento degli agenti, senza modelli: dallo storico delle corse (vedi `storico.ts`) si ricavano proposte
// per ogni agente. Sono solo proposte da leggere nella pagina Salute: niente si cambia da solo, nessuna chiamata a un modello.
import type { VoceStorico } from './storico.ts'

export type TipoProposta = 'turni-finiti' | 'spesa-finita' | 'fallisce-spesso' | 'fermato-spesso' | 'costoso'
export interface Proposta {
  agente: string
  tipo: TipoProposta
  /** Cosa fare, in una frase. */
  testo: string
  /** Su quante corse si basa. */
  corse: number
}

/** Si guardano solo le corse degli ultimi 30 giorni, al massimo le ultime 20 per agente. */
const FINESTRA_MS = 30 * 24 * 60 * 60_000
const ULTIME = 20
/** Sotto questo numero di corse un agente non si giudica. */
const MIN_CORSE = 3
/** Un agente che costa in media almeno tante volte la mediana degli altri è "costoso". */
const MOLTIPLICATORE_COSTO = 2

const mediana = (valori: number[]) => {
  const ordinati = [...valori].sort((a, b) => a - b)
  const mezzo = Math.floor(ordinati.length / 2)
  return ordinati.length % 2 === 1 ? ordinati[mezzo]! : (ordinati[mezzo - 1]! + ordinati[mezzo]!) / 2
}
const parte = (n: number, di: number) => `${n} corse su ${di}`

/** Le proposte per gli agenti con abbastanza corse recenti, la più utile prima per ogni agente. Le corse senza agente non contano. */
export function proposteAgenti(voci: readonly VoceStorico[], ora: number): Proposta[] {
  const perAgente = new Map<string, VoceStorico[]>()
  for (const v of [...voci].sort((a, b) => b.fine - a.fine)) {
    if (v.agente === '' || ora - v.fine > FINESTRA_MS) continue
    const lista = perAgente.get(v.agente) ?? []
    if (lista.length < ULTIME) lista.push(v)
    perAgente.set(v.agente, lista)
  }

  const costoMedio = new Map<string, number>()
  for (const [agente, lista] of perAgente) {
    const costi = lista.flatMap(v => (v.costo === null ? [] : [v.costo]))
    if (costi.length >= MIN_CORSE) costoMedio.set(agente, costi.reduce((a, b) => a + b, 0) / costi.length)
  }

  const out: Proposta[] = []
  for (const [agente, lista] of [...perAgente].sort((a, b) => a[0].localeCompare(b[0]))) {
    const n = lista.length
    if (n < MIN_CORSE) continue
    const conta = (filtro: (v: VoceStorico) => boolean) => lista.filter(filtro).length
    const proponi = (tipo: TipoProposta, testo: string) => out.push({ agente, tipo, testo, corse: n })

    const turni = conta(v => v.errore === 'error_max_turns')
    if (turni >= 2) proponi('turni-finiti', `${parte(turni, n)} finiscono i turni: alza i turni massimi nella scheda dell'agente o dagli compiti più piccoli.`)
    const spesa = conta(v => v.errore === 'error_max_budget_usd')
    if (spesa >= 2) proponi('spesa-finita', `${parte(spesa, n)} arrivano alla spesa massima: alzala, o prova un modello più leggero.`)

    const fallite = lista.filter(v => v.esito === 'fallita')
    if (fallite.length * 2 >= n) {
      const errori = new Map<string, number>()
      for (const v of fallite) if (v.errore !== '') errori.set(v.errore, (errori.get(v.errore) ?? 0) + 1)
      const frequente = [...errori].sort((a, b) => b[1] - a[1])[0]?.[0]
      proponi('fallisce-spesso', `${parte(fallite.length, n)} falliscono${frequente === undefined ? '' : ` (più spesso: ${frequente})`}: rivedi le istruzioni dell'agente.`)
    }
    const fermate = conta(v => v.esito === 'fermata')
    if (fermate * 2 >= n) proponi('fermato-spesso', `${parte(fermate, n)} le hai fermate tu: il compito o la descrizione dell'agente forse non sono chiari.`)

    const mio = costoMedio.get(agente)
    const altri = [...costoMedio].filter(([nome]) => nome !== agente).map(([, c]) => c)
    if (mio !== undefined && altri.length > 0) {
      const riferimento = mediana(altri)
      if (riferimento > 0 && mio >= MOLTIPLICATORE_COSTO * riferimento) {
        const modelli = new Set(lista.map(v => v.modello).filter(Boolean))
        const consiglio = modelli.has('opus') || modelli.has('fable') ? 'prova sonnet per i compiti semplici' : 'controlla se il compito si può accorciare'
        proponi('costoso', `costa in media ${mio.toFixed(2)} $ a corsa, ${(mio / riferimento).toFixed(1)} volte gli altri agenti: ${consiglio}.`)
      }
    }
  }
  return out
}

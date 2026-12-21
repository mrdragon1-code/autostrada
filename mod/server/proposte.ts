// Il ciclo di automiglioramento degli agenti, senza modelli: dallo storico delle corse (vedi `storico.ts`) si ricavano proposte
// per ogni agente. Sono solo proposte, da leggere nella pagina Salute e in Approvazioni (vedi `correzioni.ts`): niente si cambia da solo, nessuna chiamata a un modello.
import { REGOLE_PREDEFINITE, type Regole } from './regole.ts'
import type { VoceStorico } from './storico.ts'

export const TIPI_PROPOSTA = ['turni-finiti', 'spesa-finita', 'fallisce-spesso', 'fermato-spesso', 'costoso'] as const
export type TipoProposta = (typeof TIPI_PROPOSTA)[number]
export interface Proposta {
  agente: string
  tipo: TipoProposta
  /** Cosa fare, in una frase. */
  testo: string
  /** Su quante corse si basa. */
  corse: number
}

const GIORNO_MS = 24 * 60 * 60_000

const mediana = (valori: number[]) => {
  const ordinati = [...valori].sort((a, b) => a - b)
  const mezzo = Math.floor(ordinati.length / 2)
  return ordinati.length % 2 === 1 ? ordinati[mezzo]! : (ordinati[mezzo - 1]! + ordinati[mezzo]!) / 2
}
const parte = (n: number, di: number) => `${n} corse su ${di}`
/** `k` corse su `n` sono almeno la `quota` (con un margine per i decimali: 0,07 × 100 viene 7,000000000000001). */
const quotaRaggiunta = (k: number, n: number, quota: number) => k >= quota * n - 1e-9

/**
 * Le proposte per gli agenti con abbastanza corse recenti, la più utile prima per ogni agente. Le corse senza agente non contano.
 * Le soglie sono le `regole` (vedi `regole.ts`): senza, quelle predefinite (30 giorni, ultime 20 corse, almeno 3).
 */
export function proposteAgenti(voci: readonly VoceStorico[], ora: number, regole: Regole = REGOLE_PREDEFINITE): Proposta[] {
  const perAgente = new Map<string, VoceStorico[]>()
  for (const v of [...voci].sort((a, b) => b.fine - a.fine)) {
    if (v.agente === '' || ora - v.fine > regole.finestraGiorni * GIORNO_MS) continue
    const lista = perAgente.get(v.agente) ?? []
    if (lista.length < regole.ultime) lista.push(v)
    perAgente.set(v.agente, lista)
  }

  const costoMedio = new Map<string, number>()
  for (const [agente, lista] of perAgente) {
    const costi = lista.flatMap(v => (v.costo === null ? [] : [v.costo]))
    if (costi.length >= regole.minCorse) costoMedio.set(agente, costi.reduce((a, b) => a + b, 0) / costi.length)
  }

  const out: Proposta[] = []
  for (const [agente, lista] of [...perAgente].sort((a, b) => a[0].localeCompare(b[0]))) {
    const n = lista.length
    if (n < regole.minCorse) continue
    const conta = (filtro: (v: VoceStorico) => boolean) => lista.filter(filtro).length
    const proponi = (tipo: TipoProposta, testo: string) => out.push({ agente, tipo, testo, corse: n })

    const turni = conta(v => v.errore === 'error_max_turns')
    if (turni >= regole.minRipetizioni) proponi('turni-finiti', `${parte(turni, n)} finiscono i turni: alza i turni massimi nella scheda dell'agente o dagli compiti più piccoli.`)
    const spesa = conta(v => v.errore === 'error_max_budget_usd')
    if (spesa >= regole.minRipetizioni) proponi('spesa-finita', `${parte(spesa, n)} arrivano alla spesa massima: alzala, o prova un modello più leggero.`)

    const fallite = lista.filter(v => v.esito === 'fallita')
    if (quotaRaggiunta(fallite.length, n, regole.quotaProblemi)) {
      const errori = new Map<string, number>()
      for (const v of fallite) if (v.errore !== '') errori.set(v.errore, (errori.get(v.errore) ?? 0) + 1)
      const frequente = [...errori].sort((a, b) => b[1] - a[1])[0]?.[0]
      proponi('fallisce-spesso', `${parte(fallite.length, n)} falliscono${frequente === undefined ? '' : ` (più spesso: ${frequente})`}: rivedi le istruzioni dell'agente.`)
    }
    const fermate = conta(v => v.esito === 'fermata')
    if (quotaRaggiunta(fermate, n, regole.quotaProblemi)) proponi('fermato-spesso', `${parte(fermate, n)} le hai fermate tu: il compito o la descrizione dell'agente forse non sono chiari.`)

    const mio = costoMedio.get(agente)
    const altri = [...costoMedio].filter(([nome]) => nome !== agente).map(([, c]) => c)
    if (mio !== undefined && altri.length > 0) {
      const riferimento = mediana(altri)
      if (riferimento > 0 && mio >= regole.moltiplicatoreCosto * riferimento) {
        const modelli = new Set(lista.map(v => v.modello).filter(Boolean))
        const consiglio = modelli.has('opus') || modelli.has('fable') ? 'prova sonnet per i compiti semplici' : 'controlla se il compito si può accorciare'
        proponi('costoso', `costa in media ${mio.toFixed(2)} $ a corsa, ${(mio / riferimento).toFixed(1)} volte gli altri agenti: ${consiglio}.`)
      }
    }
  }
  return out
}

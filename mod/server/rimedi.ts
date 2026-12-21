// Cosa cambierebbe una correzione nella scheda di un agente. Solo tre voci, mai strumenti, permessi, profilo o backend, e il nuovo valore
// si calcola qui dal tipo di proposta e dalla scheda di adesso: il testo che hai scritto tu non conta, e nessun valore arriva dal browser.
import { EFFORT_LIVELLI } from '../hooks/agenti.ts'
import { LIMITI } from './lancio.ts'
import type { TipoProposta } from './proposte.ts'

export const CAMPI_RIMEDIO = ['maxTurns', 'maxSpesa', 'effort'] as const
export type CampoRimedio = (typeof CAMPI_RIMEDIO)[number]

/** Una modifica: `da` e `a` sono il valore com'è scritto nella scheda, vuoto se la voce non c'è. */
export interface Rimedio {
  campo: CampoRimedio
  da: string
  a: string
}

/** Le voci della scheda che servono qui (`AgenteVista` le ha tutte). */
export interface Scheda {
  maxTurns: number | null
  maxSpesa: number | null
  effort: string
  /** Un file normale: le voci del file non si cambiano se è un collegamento. */
  modificabile: boolean
}

/** Il valore di una voce, come testo. */
export const valoreDi = (scheda: Pick<Scheda, CampoRimedio>, campo: CampoRimedio): string => (campo === 'effort' ? scheda.effort : String(scheda[campo] ?? ''))

/** Un valore che si può scrivere nella scheda per quella voce (vuoto: la voce non c'è). */
export function valoreValido(campo: CampoRimedio, valore: string): boolean {
  if (valore === '') return true
  if (campo === 'effort') return (EFFORT_LIVELLI as readonly string[]).includes(valore)
  if (campo === 'maxTurns') return /^\d{1,3}$/.test(valore) && Number(valore) >= LIMITI.maxTurni.min && Number(valore) <= LIMITI.maxTurni.max
  return /^\d{1,2}(\.\d{1,2})?$/.test(valore) && Number(valore) >= LIMITI.maxSpesa.min && Number(valore) <= LIMITI.maxSpesa.max
}

const duecifre = (n: number) => Math.round(n * 100) / 100

/**
 * La modifica che la proposta chiede, se la scheda la permette; `null` se non c'è niente da applicare in automatico (il rimedio sta nelle
 * istruzioni o nella descrizione dell'agente, o il valore è già al limite) e va fatto a mano dalla scheda.
 */
export function rimedioPer(tipo: TipoProposta, scheda: Scheda): Rimedio | null {
  if (tipo === 'turni-finiti' && scheda.modificabile) {
    // Un po' di più alla volta: la metà in più, al più il limite.
    const base = scheda.maxTurns ?? LIMITI.maxTurni.predefinito
    const nuovo = Math.min(LIMITI.maxTurni.max, Math.ceil(base * 1.5))
    return nuovo > base ? { campo: 'maxTurns', da: valoreDi(scheda, 'maxTurns'), a: String(nuovo) } : null
  }
  if (tipo === 'spesa-finita') {
    const base = scheda.maxSpesa ?? LIMITI.maxSpesa.predefinito
    const nuovo = duecifre(Math.min(LIMITI.maxSpesa.max, base * 1.5))
    // Una spesa scritta a mano con più di due decimali la tabella la tiene, ma `cambiaSe` non la accetta come valore atteso: si cambia dalla scheda.
    const da = valoreDi(scheda, 'maxSpesa')
    return nuovo > base && valoreValido('maxSpesa', da) ? { campo: 'maxSpesa', da, a: String(nuovo) } : null
  }
  if (tipo === 'costoso' && scheda.modificabile) {
    // Un gradino in meno di ragionamento, solo se la scheda ne ha uno scelto: quello ereditato non si tocca.
    const i = (EFFORT_LIVELLI as readonly string[]).indexOf(scheda.effort)
    return i > 0 ? { campo: 'effort', da: scheda.effort, a: EFFORT_LIVELLI[i - 1]! } : null
  }
  return null
}

/** Quello che la pagina mostra per una correzione: la modifica possibile adesso (se è ancora una proposta) o se si può annullare quella fatta. */
export function vistaRimedio(voce: { stato: string; tipo: TipoProposta; applicata?: { campo: CampoRimedio; a: string } }, scheda: Scheda | undefined): { rimedio: Rimedio | null; annullabile: boolean } {
  if (scheda === undefined) return { rimedio: null, annullabile: false }
  if (voce.stato === 'proposta') return { rimedio: rimedioPer(voce.tipo, scheda), annullabile: false }
  const { applicata } = voce
  return { rimedio: null, annullabile: voce.stato === 'applicata' && applicata !== undefined && valoreDi(scheda, applicata.campo) === applicata.a && (applicata.campo === 'maxSpesa' || scheda.modificabile) }
}

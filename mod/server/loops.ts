// Un agente che ripete lo stesso passo: si segnala, non si ferma niente. Guarda gli ultimi passi di una scrivania e
// riconosce lo stesso passo di fila o una coppia/terna di passi che si alternano.

export interface Ciclo {
  /** I passi che si ripetono, nell'ordine in cui avvengono. */
  passi: string[]
  /** Quante volte di fila si sono ripetuti. */
  volte: number
}

/** Passi uguali di fila prima dell'avviso. */
export const SOGLIA_UGUALI = 6
/** Giri completi di un'alternanza (A B A B A B A B = 4 giri) prima dell'avviso: un modifica-e-prova su un file va in tre giri senza essere un ciclo. */
export const SOGLIA_GIRI = 4
/** Quanti passi si ricordano per scrivania. */
export const FINESTRA = 24

/** Il ciclo che chiude la serie di passi, o `null`. Il più corto vince: A A A A A A è un passo ripetuto, non tre giri di A A. */
export function cercaCiclo(passi: readonly string[]): Ciclo | null {
  for (const periodo of [1, 2, 3]) {
    const giri = periodo === 1 ? SOGLIA_UGUALI : SOGLIA_GIRI
    const servono = periodo * giri
    if (passi.length < servono) continue
    const coda = passi.slice(-periodo)
    if (periodo > 1 && new Set(coda).size < periodo) continue
    let volte = 0
    for (let fine = passi.length; fine - periodo >= 0; fine -= periodo) {
      if (passi.slice(fine - periodo, fine).every((passo, i) => passo === coda[i])) volte++
      else break
    }
    if (volte >= giri) return { passi: [...coda], volte }
  }
  return null
}

/** Aggiunge un passo alla memoria di una scrivania, che resta entro `FINESTRA`. */
export function ricorda(passi: string[], passo: string): void {
  passi.push(passo)
  if (passi.length > FINESTRA) passi.splice(0, passi.length - FINESTRA)
}

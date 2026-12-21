// I modelli che PizzaRouter offre, chiesti al suo `/v1/models` con la chiave di `<segreti>/pizzarouter.key`, e quali di questi
// opencode vede già. Solo da guardare: il sito non aggiunge modelli. I modelli non Claude si usano solo se scelti a mano per un
// agente, mai come ripiego. La chiave non esce mai: né nella risposta, né negli errori.
import fs from 'node:fs/promises'
import path from 'node:path'

import { piattaforma } from './piattaforma.ts'

const URL_MODELLI = 'https://app.pizzarouter.xyz/v1/models'
const VALIDITA_MS = 10 * 60_000
/** Anche con «chiedi di nuovo», PizzaRouter si chiede al più una volta in questo tempo. */
const MIN_INTERVALLO_MS = 15_000
const MAX_CHIAVE = 4096
const MAX_MODELLI = 500

export interface ModelloPizza {
  id: string
  /** Un modello Claude: gli altri si usano solo se scelti a mano per un agente. */
  claude: boolean
  /** È già tra i modelli di PizzaRouter in opencode (anche come alias). */
  inOpencode: boolean
}
export interface ElencoPizza {
  modelli: ModelloPizza[]
  /** Vuoto se l'elenco è arrivato. */
  errore: string
  aggiornato: number
}

/** Un errore scritto qui, sicuro da mostrare: gli altri (di fetch, del JSON) possono contenere la chiave o la risposta. */
class ErrorePizza extends Error {}

const isClaude = (id: string) => /^claude-/.test(id)

async function leggiChiave(segreti: string): Promise<string> {
  const file = path.join(segreti, 'pizzarouter.key')
  const info = await fs.lstat(file).catch(() => undefined)
  if (info === undefined) throw new ErrorePizza('manca la chiave di PizzaRouter')
  if (!info.isFile() || info.size > MAX_CHIAVE) throw new ErrorePizza('il file della chiave di PizzaRouter non è un file normale')
  const problema = await piattaforma.verificaPrivato(file, info)
  if (problema === 'non-tuo') throw new ErrorePizza('il file della chiave di PizzaRouter non è tuo')
  if (problema === 'esposto') throw new ErrorePizza(`il file della chiave di PizzaRouter è leggibile da altri: ${piattaforma.rimedioPrivato(file)}`)
  if (problema === 'non-verificabile') throw new ErrorePizza('non riesco a controllare i permessi del file della chiave di PizzaRouter')
  const chiave = (await fs.readFile(file, 'utf8')).trim()
  if (chiave === '') throw new ErrorePizza('la chiave di PizzaRouter è vuota')
  if (!/^[\x21-\x7e]+$/.test(chiave)) throw new ErrorePizza('la chiave di PizzaRouter contiene caratteri non validi')
  return chiave
}

/** I nomi dei modelli di PizzaRouter che opencode conosce: le chiavi e i `modelID` degli alias. */
async function inOpencode(config: string): Promise<Set<string>> {
  try {
    const dati = JSON.parse(await fs.readFile(config, 'utf8')) as { providers?: { pizzarouter?: { models?: Record<string, { modelID?: unknown }> } } }
    const modelli = dati.providers?.pizzarouter?.models ?? {}
    return new Set(Object.entries(modelli).flatMap(([nome, m]) => [nome, ...(typeof m?.modelID === 'string' ? [m.modelID] : [])]))
  } catch {
    return new Set()
  }
}

export function createModelliPizza({ segreti, config, fetchFn = fetch, now = Date.now }: { segreti: string; config: string; fetchFn?: typeof fetch; now?: () => number }) {
  let ultimo: ElencoPizza | undefined
  let inCorso: Promise<ElencoPizza> | undefined

  async function chiedi(): Promise<ElencoPizza> {
    const conosciuti = await inOpencode(config)
    try {
      const chiave = await leggiChiave(segreti)
      const risposta = await fetchFn(URL_MODELLI, {
        headers: { authorization: `Bearer ${chiave}`, accept: 'application/json', 'user-agent': 'autostrada' },
        signal: AbortSignal.timeout(15_000),
      })
      if (!risposta.ok) throw new ErrorePizza(`PizzaRouter risponde ${risposta.status}`)
      const dati = (await risposta.json().catch(() => {
        throw new ErrorePizza('PizzaRouter non risponde con JSON')
      })) as { data?: unknown }
      const ids = Array.isArray(dati?.data) ? dati.data.flatMap(m => (typeof m?.id === 'string' && /^[\w.:/-]{1,100}$/.test(m.id) ? [m.id as string] : [])) : []
      const modelli = [...new Set(ids)]
        .slice(0, MAX_MODELLI)
        .sort((a, b) => Number(isClaude(b)) - Number(isClaude(a)) || a.localeCompare(b))
        .map(id => ({ id, claude: isClaude(id), inOpencode: conosciuti.has(id) }))
      return { modelli, errore: '', aggiornato: now() }
    } catch (err) {
      const messaggio = err instanceof ErrorePizza ? err.message : 'PizzaRouter non risponde'
      return { modelli: ultimo?.modelli ?? [], errore: messaggio.slice(0, 200), aggiornato: now() }
    }
  }

  return async function elenco(forza = false): Promise<ElencoPizza> {
    if (ultimo !== undefined) {
      const eta = now() - ultimo.aggiornato
      if (eta < MIN_INTERVALLO_MS || (!forza && ultimo.errore === '' && eta < VALIDITA_MS)) return ultimo
    }
    // Più richieste insieme aspettano la stessa risposta.
    inCorso ??= chiedi().then(r => {
      ultimo = r
      inCorso = undefined
      return r
    })
    return inCorso
  }
}

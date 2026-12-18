// Le richieste di permesso di questa sessione passano prima dal sito, se è aperto: lì si decidono entro ATTESA_SITO_MS, altrimenti
// la domanda torna al terminale come sempre. Senza risposta non si consente mai: decide il terminale.

/** Quanto si aspetta il sito prima di lasciare la domanda al terminale (il sito toglie la richiesta allo stesso tempo). */
export const ATTESA_SITO_MS = 30_000
/** Oltre questa lunghezza la richiesta non si legge per intero sul sito: la decide solo il terminale. */
export const MAX_ETICHETTA = 2000

const testo = (input: Record<string, unknown>, campo: string) => (typeof input[campo] === 'string' && input[campo] !== '' ? (input[campo] as string) : undefined)

/** Quello che si approva: per Bash il comando intero, per i file il percorso, per il resto gli argomenti. */
export function etichettaPermesso(tool: string, input: unknown): string {
  const campi: Record<string, string> = {
    Bash: 'command',
    PowerShell: 'command',
    Read: 'file_path',
    Edit: 'file_path',
    Write: 'file_path',
    MultiEdit: 'file_path',
    NotebookEdit: 'notebook_path',
    WebFetch: 'url',
    WebSearch: 'query',
  }
  const oggetto = typeof input === 'object' && input !== null ? (input as Record<string, unknown>) : {}
  const campo = campi[tool]
  const base = (campo === undefined ? undefined : testo(oggetto, campo)) ?? JSON.stringify(oggetto)
  // Quello che cambia come gira il comando si deve vedere prima del comando.
  const avvisi = [oggetto.dangerouslyDisableSandbox === true ? '[senza sandbox]' : '', oggetto.run_in_background === true ? '[in background]' : ''].filter(Boolean)
  return avvisi.length === 0 ? base : `${avvisi.join(' ')} ${base}`
}

/** La risposta del sito, se valida. */
export function esitoPermesso(decision: unknown): 'once' | 'reject' | undefined {
  return decision === 'once' || decision === 'reject' ? decision : undefined
}

// Lo chiama Claude Code a ogni richiesta di permesso (hook PermissionRequest): la gira al sito e aspetta la scelta
// dell'utente. Ogni errore, ritardo, risposta strana o comando troppo lungo da leggere per intero è "nega":
// non c'è modo di consentire per sbaglio. Solo moduli di Node, nessuna dipendenza.
import net from 'node:net'

const MAX_INGRESSO = 4 * 1024 * 1024
const MAX_ETICHETTA = 1200
const MAX_RISPOSTA = 1024
const MAX_MESSAGGIO = 300

const opzioni = new Map()
for (let i = 2; i + 1 < process.argv.length; i += 2) opzioni.set(process.argv[i], process.argv[i + 1])
const attesa = Number(opzioni.get('--wait'))

/** La prima risposta vince: una volta scritta, il processo esce e le altre non contano. */
let finito = false
function esci(behavior, message) {
  if (finito) return
  finito = true
  const decision = behavior === 'allow' ? { behavior } : { behavior, message }
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision } }), () => process.exit(0))
}
const nega = message => esci('deny', message)

// Qualunque cosa succeda, a un certo punto si nega.
setTimeout(() => nega('Nessuna risposta in tempo: richiesta negata.'), Number.isFinite(attesa) && attesa > 0 ? attesa : 130_000).unref()

const primoTesto = (input, nome) => (typeof input?.[nome] === 'string' && input[nome] !== '' ? input[nome] : undefined)

/** Quello che l'utente vede e approva: per Bash il comando intero, per i file il percorso, per il resto gli argomenti. */
function etichetta(tool, input) {
  const campo = { Bash: 'command', PowerShell: 'command', Read: 'file_path', Edit: 'file_path', Write: 'file_path', MultiEdit: 'file_path', NotebookEdit: 'notebook_path', WebFetch: 'url', WebSearch: 'query' }[tool]
  return (campo === undefined ? undefined : primoTesto(input, campo)) ?? JSON.stringify(input ?? {})
}

async function principale() {
  const pezzi = []
  let dimensione = 0
  for await (const pezzo of process.stdin) {
    dimensione += pezzo.length
    if (dimensione > MAX_INGRESSO) return nega('Richiesta troppo grande: negata.')
    pezzi.push(pezzo)
  }
  let richiesta
  try {
    richiesta = JSON.parse(Buffer.concat(pezzi).toString('utf8'))
  } catch {
    return nega('Richiesta di permesso illeggibile: negata.')
  }
  const tool = typeof richiesta?.tool_name === 'string' ? richiesta.tool_name : ''
  const run = opzioni.get('--run')
  const socket = opzioni.get('--socket')
  if (tool === '' || typeof run !== 'string' || typeof socket !== 'string') return nega('Richiesta incompleta: negata.')

  const testo = etichetta(tool, richiesta.tool_input)
  if (testo.length > MAX_ETICHETTA) return nega(`Richiesta troppo lunga da approvare (${testo.length} caratteri, al massimo ${MAX_ETICHETTA}): dividila in passi più piccoli.`)

  // Il token, se il canale lo vuole, sta in un file privato: si legge solo allora, e non passa mai dagli argomenti.
  const fileToken = opzioni.get('--token-file')
  let token
  if (fileToken !== undefined) {
    try {
      token = (await import('./canale.ts')).canali.leggiToken(socket, fileToken)
    } catch {
      return nega('Il token del sito non è leggibile o non è privato: richiesta negata.')
    }
  }
  const conn = net.connect(socket)
  let ricevuto = ''
  conn.setEncoding('utf8')
  conn.on('connect', () => conn.write(`${token === undefined ? '' : `${token}\n`}${JSON.stringify({ run, tool, etichetta: testo })}\n`))
  conn.on('data', parte => {
    ricevuto += parte
    if (ricevuto.length > MAX_RISPOSTA) return nega('Risposta del sito non valida: negata.')
    const fineRiga = ricevuto.indexOf('\n')
    if (fineRiga === -1) return undefined
    let risposta
    try {
      risposta = JSON.parse(ricevuto.slice(0, fineRiga))
    } catch {
      return nega('Risposta del sito non valida: negata.')
    }
    if (risposta?.decision === 'allow') return esci('allow')
    return nega(typeof risposta?.message === 'string' && risposta.message !== '' ? risposta.message.slice(0, MAX_MESSAGGIO) : 'Rifiutato dall’utente dal sito di Autostrada.')
  })
  conn.on('error', () => nega('Il sito non risponde: richiesta negata.'))
  conn.on('close', () => nega('Il sito ha chiuso senza una risposta: richiesta negata.'))
  return undefined
}

principale().catch(() => nega('Errore imprevisto: richiesta negata.'))

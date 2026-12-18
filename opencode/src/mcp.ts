// Server MCP "autostrada-opencode": lascia a Claude Code delegare un compito a un agente di opencode,
// scegliendo se gira sul piano Claude, su PizzaRouter o su entrambi. Nessuna dipendenza: JSON-RPC a righe su stdio.
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

import { redact } from '../../mod/hooks/redact.ts'
import { BACKENDS, leggiAgenti, leggiTabellaFile, LETTORE, MODELLI, modelloPer, sceltaPer, type Backend, type Modello } from './agenti.ts'

const BRAIN = process.env.AUTOSTRADA_CERVELLO || join(homedir(), '.claude', 'cervello')
const AGENTI = process.env.AUTOSTRADA_AGENTI || join(homedir(), '.claude', 'agents')
const OPENCODE = process.env.AUTOSTRADA_OPENCODE || 'opencode'
const TIMEOUT_MS = Number(process.env.AUTOSTRADA_TIMEOUT_MS) || 15 * 60_000
const MAX_OUTPUT = 20_000
const tabella = () => leggiTabellaFile(join(BRAIN, 'sistema', 'agenti.json'))
const agentiClaude = () => leggiAgenti(AGENTI)

export interface Richiesta {
  compito: string
  agente?: string
  backend?: Backend
  modello?: Modello
  cartella?: string
}

/** Gli argomenti di `opencode run` per una richiesta. Lancia un errore con un testo per Claude se qualcosa non va. */
export function argomenti(req: Richiesta, claude = agentiClaude(), table = tabella()): { args: string[]; cwd: string } {
  if (typeof req.compito !== 'string' || req.compito.trim() === '') throw new Error('Manca il compito.')
  const agente = req.agente ?? LETTORE
  if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(agente)) throw new Error(`Nome di agente non valido: ${agente}`)
  if (req.backend !== undefined && !BACKENDS.includes(req.backend)) throw new Error(`Backend sconosciuto: ${req.backend}`)
  if (req.modello !== undefined && !MODELLI.includes(req.modello)) throw new Error(`Modello sconosciuto: ${req.modello}`)
  const def = claude.find(a => a.name === agente)
  const args = ['run', '--format', 'json', '--agent', agente, '--title', `Claude: ${redact(req.compito.trim()).slice(0, 60)}`]
  // Un modello chiesto per questo lancio vince su quello di PizzaRouter scelto nel sito; dove gira resta come prima.
  const scelta = req.backend || req.modello ? { backend: req.backend ?? sceltaPer(table, agente).backend, modello: req.modello } : sceltaPer(table, agente)
  // Un agente solo di opencode (lettore, explore, general, build) usa il modello del suo profilo, a meno che Claude non ne scelga uno.
  if (def || req.backend || req.modello) {
    const m = modelloPer(scelta, req.modello ?? def?.model ?? 'sonnet', def?.effort)
    args.push('--model', `${m.providerID}/${m.id}${m.variant ? `#${m.variant}` : ''}`)
  }
  // Dopo `--` un compito che inizia con `-` resta un messaggio e non diventa un'opzione di opencode.
  args.push('--', req.compito)
  const cwd = req.cartella ?? process.cwd()
  if (!existsSync(cwd)) throw new Error(`La cartella non esiste: ${cwd}`)
  return { args, cwd }
}

/** Il testo della risposta, dalle righe JSON di `opencode run --format json`. */
export function testoDa(output: string): string {
  const parts: string[] = []
  for (const line of output.split('\n')) {
    try {
      const ev = JSON.parse(line) as { type?: string; part?: { type?: string; text?: string } }
      if (ev.type === 'text' && typeof ev.part?.text === 'string') parts.push(ev.part.text)
    } catch {
      /* righe che non sono JSON: log o avvisi di opencode */
    }
  }
  return parts.join('\n\n').trim()
}

/** Gli errori che `opencode run --format json` scrive tra le righe della risposta. */
export function erroreDa(output: string): string {
  const messages: string[] = []
  for (const line of output.split('\n')) {
    try {
      const ev = JSON.parse(line) as { type?: string; error?: { message?: string } }
      if (ev.type === 'error' && ev.error?.message) messages.push(ev.error.message)
    } catch {
      /* righe che non sono JSON */
    }
  }
  return messages.join(' ')
}

function esegui(args: string[], cwd: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(OPENCODE, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], env: process.env })
    let out = ''
    let err = ''
    const timer = setTimeout(() => {
      child.kill('SIGTERM')
      reject(new Error(`opencode non ha finito entro ${Math.round(TIMEOUT_MS / 60000)} minuti.`))
    }, TIMEOUT_MS)
    // Come testo: un carattere diviso tra due blocchi non si rovina.
    child.stdout.setEncoding('utf8').on('data', chunk => (out += chunk))
    child.stderr.setEncoding('utf8').on('data', chunk => (err = (err + chunk).slice(-2000)))
    child.on('error', e => {
      clearTimeout(timer)
      reject(new Error(`opencode non si avvia: ${e.message}`))
    })
    child.on('close', code => {
      clearTimeout(timer)
      const text = testoDa(out)
      if (text !== '') resolve(text.length > MAX_OUTPUT ? `${text.slice(0, MAX_OUTPUT)}\n[risposta tagliata]` : text)
      else reject(new Error(redact(`opencode è finito (codice ${code}) senza una risposta. ${erroreDa(out)} ${err}`.trim())))
    })
  })
}

const STRUMENTI = [
  {
    name: 'opencode_agenti',
    description: 'Elenca gli agenti che opencode può eseguire e su quale backend girano (piano Claude, PizzaRouter o entrambi).',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'opencode_esegui',
    description:
      'Affida un compito a un agente di opencode e aspetta la risposta. Serve per far girare un agente su PizzaRouter o su un altro backend. ' +
      `Senza "agente" parla con "${LETTORE}", che legge e non modifica. Gli altri agenti possono modificare file ed eseguire comandi.`,
    inputSchema: {
      type: 'object',
      properties: {
        compito: { type: 'string', description: 'Cosa deve fare l’agente, con tutto il contesto che serve.' },
        agente: { type: 'string', description: `Nome dell’agente (vedi opencode_agenti). Predefinito: ${LETTORE}.` },
        backend: { type: 'string', enum: [...BACKENDS], description: 'Dove gira: piano-claude (solo piano Pro), pizzarouter (solo PizzaRouter), entrambi (piano Claude, poi PizzaRouter se finisce). Se manca, vale la scelta salvata per l’agente.' },
        modello: { type: 'string', enum: [...MODELLI], description: 'Modello Claude da usare (con pizzarouter diventa il più vicino disponibile).' },
        cartella: { type: 'string', description: 'Cartella di lavoro. Predefinita: quella corrente.' },
      },
      required: ['compito'],
      additionalProperties: false,
    },
  },
]

function elenco(): string {
  const claude = agentiClaude()
  const table = tabella()
  const lines = claude.map(a => {
    const s = sceltaPer(table, a.name)
    const m = modelloPer(s, a.model, a.effort)
    return `- ${a.name}: ${s.backend}, ${m.providerID}/${m.id}${m.variant ? `#${m.variant}` : ''} (agente di Claude Code)`
  })
  return [
    `- ${LETTORE}: legge soltanto (predefinito), usa il modello di opencode`,
    '- explore, general, build, plan: agenti di opencode, usano il modello di opencode (PizzaRouter se non diversamente scelto); possono eseguire comandi',
    ...lines,
  ].join('\n')
}

async function chiama(name: string, input: unknown): Promise<string> {
  if (name === 'opencode_agenti') return elenco()
  if (name === 'opencode_esegui') {
    const { args, cwd } = argomenti((input ?? {}) as Richiesta)
    return await esegui(args, cwd)
  }
  throw new Error(`Strumento sconosciuto: ${name}`)
}

interface Messaggio {
  jsonrpc: '2.0'
  id?: number | string
  method?: string
  params?: { name?: string; arguments?: unknown; protocolVersion?: string }
}

const send = (message: object) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)

async function gestisci(msg: Messaggio): Promise<void> {
  if (msg.id === undefined) return
  const id = msg.id
  switch (msg.method) {
    case 'initialize':
      return send({ id, result: { protocolVersion: msg.params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'autostrada-opencode', version: '0.1.0' } } })
    case 'ping':
      return send({ id, result: {} })
    case 'tools/list':
      return send({ id, result: { tools: STRUMENTI } })
    case 'tools/call':
      try {
        const text = await chiama(String(msg.params?.name), msg.params?.arguments)
        return send({ id, result: { content: [{ type: 'text', text }] } })
      } catch (err) {
        return send({ id, result: { isError: true, content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }] } })
      }
    default:
      return send({ id, error: { code: -32601, message: `Metodo sconosciuto: ${msg.method}` } })
  }
}

if (import.meta.main ?? process.argv[1]?.endsWith('mcp.ts')) {
  const pending = new Set<Promise<void>>()
  const rl = createInterface({ input: process.stdin })
  rl.on('line', line => {
    let msg: Messaggio
    try {
      msg = JSON.parse(line) as Messaggio
    } catch {
      return send({ id: null, error: { code: -32700, message: 'JSON non valido' } })
    }
    if (typeof msg !== 'object' || msg === null) return send({ id: null, error: { code: -32600, message: 'richiesta non valida' } })
    const job = gestisci(msg).finally(() => pending.delete(job))
    pending.add(job)
  })
  rl.on('close', () => void Promise.all(pending).then(() => process.exit(0)))
}

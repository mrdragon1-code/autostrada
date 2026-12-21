// Il ponte tra una sessione di Claude Code e il sito acceso da solo (porta fissa): la mod lo avvia al posto del server e gli
// parla come al server, righe JSON su stdin e stdout; il ponte le gira al socket delle sessioni del sito e viceversa.
// Se il sito acceso da solo non c'è, scrive `{"type":"error"}` ed esce: la mod avvia allora un sito suo.
import net from 'node:net'

import { canali } from './canale.ts'

const SOCKET = canali.indirizzo('sessioni')
const CLAUDE_PID = Number(process.env.CLAUDE_PID)

const fallito = motivo => {
  process.stdout.write(`${JSON.stringify({ type: 'error', message: motivo })}\n`)
  process.exitCode = 1
}

// Il socket deve essere tuo: in una cartella condivisa un altro utente potrebbe crearne uno finto e farsi mandare il catalogo.
const stato = canali.controlla(SOCKET)
let token
let motivoToken
try {
  token = canali.leggiToken(SOCKET)
} catch (err) {
  motivoToken = err.message
}
if (stato === 'assente') fallito('il sito acceso da solo non c’è')
else if (stato === 'altro-utente') fallito('il socket delle sessioni è di un altro utente')
else if (motivoToken !== undefined) fallito(motivoToken)
else {
  const conn = net.connect(SOCKET)
  let collegato = false
  // Chi non risponde subito non è il sito: la mod non resta appesa e avvia un sito suo.
  conn.setTimeout(5000, () => {
    if (!collegato) conn.destroy()
  })
  conn.on('connect', () => {
    collegato = true
    conn.setTimeout(0)
    if (token !== undefined) conn.write(`${token}\n`)
    process.stdin.pipe(conn)
    conn.pipe(process.stdout)
  })
  conn.on('error', () => {
    if (!collegato) fallito('il sito acceso da solo non risponde')
  })
  conn.on('close', () => process.exit(process.exitCode ?? 0))
  // La mod chiude l'ingresso quando la sessione finisce: il sito vede la sessione andarsene.
  process.stdin.on('end', () => conn.end())

  // Rete di sicurezza: se Claude Code muore senza chiudere, il ponte se ne va comunque.
  if (Number.isInteger(CLAUDE_PID) && CLAUDE_PID > 0) {
    setInterval(() => {
      try {
        process.kill(CLAUDE_PID, 0)
      } catch {
        conn.destroy()
      }
    }, 2000).unref()
  }
}

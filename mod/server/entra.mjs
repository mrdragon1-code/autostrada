#!/usr/bin/env node
// `autostrada-sito`: chiede al sito in esecuzione un link d'ingresso nuovo (vale una volta, 5 minuti) e lo apre nel browser.
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'

const SOCKET = process.env.AUTOSTRADA_SOCKET || path.join(process.env.XDG_RUNTIME_DIR || os.tmpdir(), 'autostrada.sock')

// Il socket deve essere tuo: in una cartella condivisa un altro utente potrebbe crearne uno finto.
const owner = fs.statSync(SOCKET, { throwIfNoEntry: false })?.uid
if (owner !== undefined && process.getuid && owner !== process.getuid()) {
  console.error(`Il socket ${SOCKET} è di un altro utente: non mi collego.`)
  process.exit(1)
}

const conn = net.connect(SOCKET)
let data = ''
let troppoLunga = false
// Chi non risponde entro pochi secondi non è il sito: il comando non resta appeso.
conn.setTimeout(5000, () => conn.destroy())
conn.on('data', chunk => {
  data += chunk
  // La risposta vera è una riga breve: chi risponde di più non è il sito, nemmeno se il JSON è valido.
  if (data.length > 1024) {
    troppoLunga = true
    conn.destroy()
  }
})
conn.on('error', () => {
  console.error('Il sito non è acceso. Avvialo con: systemctl --user start autostrada-sito')
  process.exitCode = 1
})
conn.on('close', () => {
  if (process.exitCode) return
  let risposta
  try {
    risposta = troppoLunga ? undefined : JSON.parse(data)
  } catch {
    risposta = undefined
  }
  const { code, port } = risposta ?? {}
  if (!Number.isInteger(port) || port < 1 || port > 65535 || typeof code !== 'string') {
    console.error('Il socket ha risposto in un modo che non è del sito: non apro niente.')
    process.exitCode = 1
    return
  }
  const url = `http://127.0.0.1:${port}/?c=${encodeURIComponent(code)}`
  console.log(url)
  if (!process.argv.includes('--stampa')) spawn('xdg-open', [url], { stdio: 'ignore', detached: true }).on('error', () => undefined).unref()
})

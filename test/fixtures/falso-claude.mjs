#!/usr/bin/env node
// Un "claude" finto per le prove del sito: parla come `claude -p --output-format stream-json` e fa quello che dice il prompt,
// che è un JSON: { dump, init, ignora, passi: [...] }. Quello che dichiara all'inizio dipende da come lo si è avviato
// (chiave, indirizzo, sandbox), come il vero; `init` serve a farlo mentire.
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const argv = process.argv.slice(2)
if (argv[0] === 'auth') {
  console.log(JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', subscriptionType: 'pro' }))
  process.exit(0)
}
const dopo = nome => argv[argv.indexOf(nome) + 1]
const impostazioni = JSON.parse(dopo('--settings'))
let prompt = ''
for await (const parte of process.stdin) prompt += parte
// Una richiesta che non è un JSON (come quelle del verificatore e del correttore, scritte dal sito) la fa rispondere da una finta verifica:
// - «Correggi gli errori…» (il correttore): scrive `corretto.txt` nella cartella di lavoro e dice che ha corretto;
// - altrimenti, se c'è `rapporti-finti.json` (un elenco di testi), dà il successivo a ogni richiesta (tiene il conto in `.giro`);
// - altrimenti il rapporto che trova in `rapporto-finto.md`, o un testo qualunque.
let scenario
try {
  scenario = JSON.parse(prompt)
} catch {
  const cartella = process.cwd()
  const serie = path.join(cartella, 'rapporti-finti.json')
  const file = path.join(cartella, 'rapporto-finto.md')
  let testo = 'nessun rapporto'
  if (/^Correggi gli errori/.test(prompt)) {
    fs.writeFileSync(path.join(cartella, 'corretto.txt'), 'toccato dal correttore\n')
    // Con `sabota.txt` nel progetto il correttore bara: cambia lo script del test in package.json.
    if (fs.existsSync(path.join(cartella, 'sabota.txt'))) {
      const pacchetto = path.join(cartella, 'package.json')
      const dati = JSON.parse(fs.readFileSync(pacchetto, 'utf8'))
      dati.scripts.test = 'true'
      fs.writeFileSync(pacchetto, JSON.stringify(dati))
    }
    testo = 'Ho corretto.'
  } else if (fs.existsSync(serie)) {
    const lista = JSON.parse(fs.readFileSync(serie, 'utf8'))
    const conto = path.join(cartella, '.giro')
    const n = fs.existsSync(conto) ? Number(fs.readFileSync(conto, 'utf8')) : 0
    fs.writeFileSync(conto, String(n + 1))
    testo = lista[Math.min(n, lista.length - 1)]
  } else if (fs.existsSync(file)) {
    testo = fs.readFileSync(file, 'utf8')
  }
  scenario = { passi: [{ risultato: { result: testo, total_cost_usd: 0.01 } }] }
}
const emetti = evento => process.stdout.write(`${JSON.stringify(evento)}\n`)
const dormi = ms => new Promise(resolve => setTimeout(resolve, ms))

for (const segnale of scenario.ignora ?? []) process.on(segnale, () => undefined)
if (scenario.dump) {
  fs.writeFileSync(scenario.dump, JSON.stringify({ argv, env: process.env, cwd: process.cwd(), prompt, pid: process.pid, impostazioni }))
}

if (!scenario.senzaInit) {
  emetti({
    type: 'system',
    subtype: 'init',
    apiKeySource: impostazioni.apiKeyHelper === undefined ? 'none' : 'apiKeyHelper',
    served_by_anthropic: process.env.ANTHROPIC_BASE_URL === undefined,
    sandbox_enabled: impostazioni.sandbox?.enabled === true,
    permissionMode: dopo('--permission-mode'),
    ...scenario.init,
  })
}

let n = 0
for (const passo of scenario.passi ?? []) {
  n++
  const id = `t${n}`
  if (passo.strumento !== undefined) {
    emetti({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name: passo.strumento, input: passo.input ?? {} }] } })
    let errore = false
    let contenuto = 'ok'
    if (passo.chiedi) {
      const hook = impostazioni.hooks.PermissionRequest[0].hooks[0]
      const esito = spawnSync(hook.command, hook.args, { input: JSON.stringify({ tool_name: passo.strumento, tool_input: passo.input ?? {} }), encoding: 'utf8' })
      const decisione = JSON.parse(esito.stdout).hookSpecificOutput.decision
      errore = decisione.behavior !== 'allow'
      contenuto = decisione.message ?? 'ok'
    }
    emetti({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, is_error: errore, content: contenuto }] } })
  }
  if (passo.attendi !== undefined) await dormi(passo.attendi)
  if (passo.scrivi !== undefined) process.stdout.write(`${passo.scrivi}\n`)
  for (const [nome, testo] of Object.entries(passo.file ?? {})) {
    fs.mkdirSync(path.dirname(nome), { recursive: true })
    fs.writeFileSync(nome, testo)
  }
  if (passo.enorme !== undefined) process.stdout.write(`${'x'.repeat(passo.enorme)}\n`)
  if (passo.stderr !== undefined) process.stderr.write(`${passo.stderr}\n`)
  if (passo.figlio !== undefined) {
    const figlio = spawn('sleep', ['300'], { stdio: 'ignore' })
    figlio.unref()
    fs.writeFileSync(passo.figlio, String(figlio.pid))
  }
  if (passo.limite !== undefined) emetti({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: passo.limite } })
  if (passo.risultato !== undefined) {
    emetti({ type: 'result', subtype: 'success', is_error: false, result: 'fatto', num_turns: 1, total_cost_usd: 0, terminal_reason: 'completed', ...passo.risultato })
  }
  if (passo.esci !== undefined) process.exit(passo.esci)
}

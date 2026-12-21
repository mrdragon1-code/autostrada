// Il lancio di `claude -p`: con quali credenziali, in quale ambiente, con quali opzioni. Tutto senza avviare Claude Code.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import { SU_PIZZAROUTER } from '../mod/hooks/pizzarouter.ts'
import {
  ambiente,
  cartellaDiLavoro,
  chiaviApi,
  controllaAccesso,
  costruisciLancio,
  entro,
  impostazioni,
  LIMITI,
  modelloPerProfilo,
  percorsiPrivati,
  profiliNoti,
  risolviProfilo,
  statoProfilo,
} from '../mod/server/lancio.ts'

const SOLO_POSIX = process.platform === 'win32' && 'presuppone Linux: permessi 0o600, FIFO, socket Unix o script #!/bin/sh'

const SENTINELLA = 'SENTINELLA-SEGRETA-9f3a1c7d5e2b4a68-NON-DEVE-USCIRE'

/** Una casa finta con i segreti dentro: ogni prova parte da zero. */
function mondo() {
  const casa = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'lancio-')))
  const segreti = path.join(casa, '.config', 'opencode', 'secrets')
  const configurazioni = path.join(casa, '.config', 'autostrada', 'claude')
  fs.mkdirSync(segreti, { recursive: true })
  fs.mkdirSync(path.join(casa, '.ssh'))
  fs.mkdirSync(path.join(casa, 'progetti', 'uno'), { recursive: true })
  for (const nome of ['pizzarouter.key', 'anthropic-lavoro.key']) fs.writeFileSync(path.join(segreti, nome), `${SENTINELLA}\n`, { mode: 0o600 })
  const dove = { home: casa, configurazioni, segreti, runtime: path.join(casa, 'run'), nascosti: [path.join(casa, 'altro.sock')] }
  const hook = { node: '/usr/bin/node', script: '/sito/approva-hook.mjs', socket: path.join(casa, 'run', 'approva.sock'), run: 'abc123' }
  return { casa, dove, hook, pulisci: () => fs.rmSync(casa, { recursive: true, force: true }) }
}

const ESTRANEE = {
  PATH: '/usr/bin:/bin',
  HOME: '/home/prova',
  USER: 'prova',
  LANG: 'it_IT.UTF-8',
  ANTHROPIC_API_KEY: SENTINELLA,
  ANTHROPIC_AUTH_TOKEN: SENTINELLA,
  ANTHROPIC_BASE_URL: 'https://altrove.example',
  CLAUDE_CODE_OAUTH_TOKEN: SENTINELLA,
  CLAUDE_CODE_USE_BEDROCK: '1',
  USE_VERTEX: '1',
  AWS_SECRET_ACCESS_KEY: SENTINELLA,
  GITHUB_TOKEN: SENTINELLA,
  CLAUDE_CONFIG_DIR: '/altrove',
}

const tutto = (valore) => JSON.stringify(valore)

test('i profili: solo abbonamento, pizzarouter e api:<nome>; ogni altra cosa è un errore', () => {
  const { dove, pulisci } = mondo()
  try {
    assert.equal(risolviProfilo('abbonamento', dove).chiave, undefined)
    assert.equal(risolviProfilo('abbonamento', dove).fonteChiave, 'none')
    const piz = risolviProfilo('pizzarouter', dove)
    assert.equal(piz.chiave, path.join(dove.segreti, 'pizzarouter.key'))
    assert.equal(piz.fonteChiave, 'apiKeyHelper')
    assert.equal(piz.env.ANTHROPIC_BASE_URL, 'https://app.pizzarouter.xyz')
    const api = risolviProfilo('api:lavoro', dove)
    assert.equal(api.chiave, path.join(dove.segreti, 'anthropic-lavoro.key'))
    assert.equal(api.configDir, path.join(dove.configurazioni, 'api-lavoro'))
    assert.deepEqual(api.env, {})
    // Ogni profilo ha la sua cartella: uno con chiave non ricade mai sul login del piano.
    assert.equal(new Set(['abbonamento', 'pizzarouter', 'api:lavoro'].map(p => risolviProfilo(p, dove).configDir)).size, 3)
    for (const cattivo of [undefined, null, 42, '', 'API:x', 'api:', 'api:../x', 'api:a/b', 'api:A', 'api:pizzarouter.key', `api:${'a'.repeat(33)}`, 'api:a b', 'pizzarouter ', 'Abbonamento', 'default']) {
      assert.throws(() => risolviProfilo(cattivo, dove), { status: 400 }, String(cattivo))
    }
  } finally {
    pulisci()
  }
})

test('l ambiente si costruisce da zero: niente chiavi, token o variabili di altri servizi ereditati', { skip: SOLO_POSIX }, () => {
  const { dove, pulisci } = mondo()
  try {
    for (const profilo of ['abbonamento', 'pizzarouter', 'api:lavoro']) {
      const env = ambiente(risolviProfilo(profilo, dove), ESTRANEE)
      assert.ok(!tutto(env).includes(SENTINELLA), profilo)
      for (const nome of Object.keys(env)) assert.ok(!/^(?:USE_|AWS_|GITHUB_)/.test(nome) && !/^CLAUDE_CODE_USE_/.test(nome) && nome !== 'CLAUDE_CODE_OAUTH_TOKEN', `${profilo}: ${nome}`)
      assert.equal(env.CLAUDE_CONFIG_DIR, risolviProfilo(profilo, dove).configDir)
      assert.equal(env.PATH, '/usr/bin:/bin')
      assert.equal(env.HOME, '/home/prova')
      assert.equal(env.DISABLE_TELEMETRY, '1')
      assert.equal(env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC, '1')
    }
    const conBase = Object.keys(ambiente(risolviProfilo('pizzarouter', dove), ESTRANEE)).filter(n => n.startsWith('ANTHROPIC_'))
    assert.deepEqual(conBase, ['ANTHROPIC_BASE_URL'])
    assert.equal(ambiente(risolviProfilo('pizzarouter', dove), ESTRANEE).ANTHROPIC_BASE_URL, 'https://app.pizzarouter.xyz')
    for (const profilo of ['abbonamento', 'api:lavoro']) {
      assert.ok(!Object.keys(ambiente(risolviProfilo(profilo, dove), ESTRANEE)).some(n => n.startsWith('ANTHROPIC_')), profilo)
    }
    // Senza LANG e senza altro, l'ambiente resta valido e minimo.
    const minimo = ambiente(risolviProfilo('abbonamento', dove), {})
    assert.equal(minimo.LANG, 'C.UTF-8')
    assert.ok(!('PATH' in minimo))
  } finally {
    pulisci()
  }
})

test('la chiave non esce mai: né da argv, né dall ambiente, né dalle impostazioni; si legge solo con apiKeyHelper', { skip: SOLO_POSIX }, () => {
  const { dove, hook, pulisci } = mondo()
  try {
    for (const profilo of ['pizzarouter', 'api:lavoro']) {
      const lancio = costruisciLancio({ profilo, modello: 'sonnet', maxTurni: 10, maxSpesa: 0.5 }, dove, hook, ESTRANEE)
      assert.ok(!tutto(lancio).includes(SENTINELLA), profilo)
      const index = lancio.argv.indexOf('--settings')
      const settings = JSON.parse(lancio.argv[index + 1])
      const chiave = risolviProfilo(profilo, dove).chiave
      assert.equal(settings.apiKeyHelper, `cat '${chiave}'`)
    }
    const abbonamento = costruisciLancio({ profilo: 'abbonamento', modello: 'sonnet', maxTurni: 10, maxSpesa: 0.5 }, dove, hook, ESTRANEE)
    assert.ok(!('apiKeyHelper' in JSON.parse(abbonamento.argv[abbonamento.argv.indexOf('--settings') + 1])))
    // Un apice nel percorso non rompe il comando.
    const strano = { ...dove, segreti: path.join(dove.casa ?? dove.home, "o'k") }
    const settings = impostazioni(risolviProfilo('pizzarouter', strano), strano, hook)
    assert.equal(settings.apiKeyHelper, `cat '${path.join(strano.segreti, 'pizzarouter.key').replaceAll("'", `'\\''`)}'`)
  } finally {
    pulisci()
  }
})

test('le opzioni di ogni corsa: impostazioni dell utente soltanto, niente MCP del progetto, niente storia, permessi chiesti al sito', { skip: SOLO_POSIX }, () => {
  const { dove, hook, pulisci } = mondo()
  try {
    const { argv } = costruisciLancio({ profilo: 'pizzarouter', modello: 'opus', maxTurni: 12, maxSpesa: 0.75, contesto: 'Progetto uno.', lettura: ['/note/uno'] }, dove, hook, {})
    const valore = nome => argv[argv.indexOf(nome) + 1]
    assert.equal(argv[0], '-p')
    assert.equal(valore('--output-format'), 'stream-json')
    assert.ok(argv.includes('--verbose'))
    assert.equal(valore('--model'), SU_PIZZAROUTER.opus)
    assert.equal(valore('--max-turns'), '12')
    assert.equal(valore('--max-budget-usd'), '0.75')
    assert.equal(valore('--permission-mode'), 'default')
    assert.equal(valore('--permission-prompts'), 'none')
    assert.equal(valore('--setting-sources'), 'user')
    assert.equal(valore('--append-system-prompt'), 'Progetto uno.')
    assert.ok(argv.includes('--strict-mcp-config'))
    assert.ok(argv.includes('--no-session-persistence'))
    for (const vietata of ['--bare', '--dangerously-skip-permissions', '--allow-dangerously-skip-permissions', '--mcp-config', '--add-dir', '--resume', '--continue']) assert.ok(!argv.includes(vietata), vietata)

    const s = JSON.parse(valore('--settings'))
    assert.equal(s.sandbox.enabled, true)
    assert.equal(s.sandbox.failIfUnavailable, true)
    assert.equal(s.sandbox.allowUnsandboxedCommands, false)
    assert.equal(s.sandbox.autoAllowBashIfSandboxed, false)
    assert.equal(s.sandbox.network.strictAllowlist, true)
    assert.equal(s.permissions.defaultMode, 'default')
    assert.equal(s.permissions.blockReadsOutsideWorkingDirectories, true)
    assert.equal(s.permissions.blockWritesOutsideWorkingDirectories, true)
    assert.deepEqual(s.permissions.additionalDirectories, ['/note/uno'])
    const [gruppo] = s.hooks.PermissionRequest
    assert.equal(gruppo.matcher, '*')
    const [azione] = gruppo.hooks
    assert.equal(azione.type, 'command')
    assert.equal(azione.command, '/usr/bin/node')
    assert.deepEqual(azione.args, ['/sito/approva-hook.mjs', '--socket', hook.socket, '--run', 'abc123', '--wait', '130000'])
    assert.equal(azione.onFailure, 'block')
    assert.ok(azione.timeout > 130)
    assert.deepEqual(Object.keys(s.hooks), ['PermissionRequest'])
  } finally {
    pulisci()
  }
})

test('il sandbox nasconde i segreti, le configurazioni, i socket e la cartella runtime; le regole negano Read e Edit', { skip: SOLO_POSIX }, () => {
  const { dove, hook, pulisci } = mondo()
  try {
    const privati = percorsiPrivati(dove)
    for (const atteso of [dove.segreti, dove.configurazioni, dove.runtime, path.join(dove.home, '.ssh'), path.join(dove.home, '.config', 'opencode'), path.join(dove.home, '.claude', '.credentials.json'), path.join(dove.home, '.claude', 'projects'), path.join(dove.home, '.claude', 'history.jsonl'), path.join(dove.home, '.bash_history'), path.join(dove.home, 'progetti', 'opencode-config.json'), path.join(dove.home, 'altro.sock')]) {
      assert.ok(privati.includes(atteso), atteso)
    }
    const s = impostazioni(risolviProfilo('abbonamento', dove), dove, hook)
    assert.deepEqual(s.sandbox.filesystem.denyRead, privati)
    for (const tool of ['Read', 'Edit']) {
      assert.ok(s.permissions.deny.includes(`${tool}(/${dove.segreti})`), tool)
      assert.ok(s.permissions.deny.includes(`${tool}(/${dove.segreti}/**)`), tool)
      assert.ok(s.permissions.deny.includes(`${tool}(/${dove.runtime}/**)`), tool)
    }
    assert.ok(s.permissions.deny.includes('Read(**/.env)'))
    // Senza XDG_RUNTIME_DIR non c'è nulla da nascondere lì.
    assert.ok(!percorsiPrivati({ ...dove, runtime: undefined }).includes(dove.runtime))
  } finally {
    pulisci()
  }
})

test('una corsa su una copia isolata: le altre copie e le loro schede restano nascoste, la propria si legge e git non sale oltre', { skip: SOLO_POSIX }, () => {
  const { casa, dove, hook, pulisci } = mondo()
  try {
    const radice = path.join(casa, '.local', 'share', 'autostrada', 'worktrees')
    const copia = { radice, cartella: path.join(radice, 'a1b2c3d4e5f60718') }
    const accesso = risolviProfilo('abbonamento', dove)
    const con = impostazioni(accesso, dove, hook, [], copia)
    assert.deepEqual(con.sandbox.filesystem.denyRead, [...percorsiPrivati(dove), radice])
    assert.deepEqual(con.sandbox.filesystem.allowRead, [copia.cartella])
    assert.ok(!(con.permissions.additionalDirectories ?? []).includes(copia.cartella), 'la copia non entra tra le cartelle aggiuntive, che concedono anche la scrittura')
    const senza = impostazioni(accesso, dove, hook, [])
    assert.deepEqual(senza.sandbox.filesystem.denyRead, percorsiPrivati(dove))
    assert.equal(senza.sandbox.filesystem.allowRead, undefined)

    const richiesta = { profilo: 'pizzarouter', modello: 'sonnet', maxTurni: 5, maxSpesa: 1 }
    const lancio = costruisciLancio({ ...richiesta, copia }, dove, hook, { ...ESTRANEE, GIT_CEILING_DIRECTORIES: '/altrove' })
    assert.equal(lancio.env.GIT_CEILING_DIRECTORIES, radice)
    const impostate = JSON.parse(lancio.argv[lancio.argv.indexOf('--settings') + 1])
    assert.deepEqual(impostate.sandbox.filesystem.allowRead, [copia.cartella])
    const normale = costruisciLancio(richiesta, dove, hook, { ...ESTRANEE, GIT_CEILING_DIRECTORIES: '/altrove' })
    assert.equal(normale.env.GIT_CEILING_DIRECTORIES, undefined, 'senza copia non si ereditano nemmeno le variabili di git')
  } finally {
    pulisci()
  }
})

test('una copia isolata con percorsi che il sandbox o git non saprebbero rispettare non si lancia', { skip: SOLO_POSIX }, () => {
  const { casa, dove, hook, pulisci } = mondo()
  try {
    const richiesta = { profilo: 'pizzarouter', modello: 'sonnet', maxTurni: 5, maxSpesa: 1 }
    const radice = path.join(casa, 'copie')
    const rifiutata = (copia, parola) => assert.throws(() => costruisciLancio({ ...richiesta, copia }, dove, hook, {}), err => err.status === 500 && parola.test(err.message), JSON.stringify(copia))
    rifiutata({ radice: 'copie', cartella: 'copie/a1b2c3d4e5f60718' }, /dentro la cartella delle copie/)
    rifiutata({ radice, cartella: path.join(casa, 'altrove', 'a1b2c3d4e5f60718') }, /dentro la cartella delle copie/)
    rifiutata({ radice, cartella: path.join(radice, '..', 'altrove') }, /dentro la cartella delle copie/)
    rifiutata({ radice, cartella: radice }, /dentro la cartella delle copie/)
    // I due punti dividono l'elenco delle cartelle limite di git: con quelli la radice non sarebbe più un limite.
    const strana = path.join(casa, 'a:b')
    rifiutata({ radice: strana, cartella: path.join(strana, 'a1b2c3d4e5f60718') }, /«:»/)
    // Spazi e caratteri da glob nel nome sono letterali per il sandbox (provato con claude vero): passano.
    const speciale = path.join(casa, 'copie [1]{a,b}*? x')
    const { env } = costruisciLancio({ ...richiesta, copia: { radice: speciale, cartella: path.join(speciale, 'a1b2c3d4e5f60718') } }, dove, hook, {})
    assert.equal(env.GIT_CEILING_DIRECTORIES, speciale)
  } finally {
    pulisci()
  }
})

test('un agente di Claude Code: descrizione, prompt e strumenti passano; i suoi hook e il suo modello no', { skip: SOLO_POSIX }, () => {
  const { dove, hook, pulisci } = mondo()
  try {
    const agente = { name: 'revisore', description: 'Rivede il codice', body: 'Sei un revisore.', tools: ['Read', 'Grep', 'Bash'], disallowedTools: ['WebFetch'], model: 'opus', effort: 'high', maxTurns: 40, color: undefined }
    const { argv } = costruisciLancio({ profilo: 'abbonamento', modello: 'sonnet', maxTurni: 30, maxSpesa: 1, agente }, dove, hook, {})
    assert.deepEqual(JSON.parse(argv[argv.indexOf('--agents') + 1]), { revisore: { description: 'Rivede il codice', prompt: 'Sei un revisore.', tools: ['Read', 'Grep', 'Bash'], disallowedTools: ['WebFetch'] } })
    assert.equal(argv[argv.indexOf('--agent') + 1], 'revisore')
    assert.equal(argv[argv.indexOf('--model') + 1], 'sonnet')
    const senzaLimiti = costruisciLancio({ profilo: 'abbonamento', modello: 'sonnet', maxTurni: 30, maxSpesa: 1, agente: { ...agente, tools: undefined, disallowedTools: undefined } }, dove, hook, {})
    assert.deepEqual(JSON.parse(senzaLimiti.argv[senzaLimiti.argv.indexOf('--agents') + 1]).revisore, { description: 'Rivede il codice', prompt: 'Sei un revisore.' })
  } finally {
    pulisci()
  }
})

test('il ragionamento passa a Claude Code solo se è uno dei livelli noti; senza, resta il suo predefinito', { skip: SOLO_POSIX }, () => {
  const { dove, hook, pulisci } = mondo()
  try {
    const base = { profilo: 'abbonamento', modello: 'sonnet', maxTurni: 30, maxSpesa: 1 }
    const valori = argv => argv.flatMap((voce, i) => (voce === '--effort' ? [argv[i + 1]] : []))
    for (const livello of ['low', 'medium', 'high', 'xhigh', 'max']) assert.deepEqual(valori(costruisciLancio({ ...base, effort: livello }, dove, hook, {}).argv), [livello])
    for (const assente of [undefined, '']) assert.deepEqual(valori(costruisciLancio({ ...base, effort: assente }, dove, hook, {}).argv), [])
    for (const cattivo of ['altissimo', 'HIGH', '--help', 'high --model opus', 5]) assert.throws(() => costruisciLancio({ ...base, effort: cattivo }, dove, hook, {}), { status: 400 })
  } finally {
    pulisci()
  }
})

test('i modelli: su PizzaRouter il nome vero, altrove l alias; un alias sconosciuto è un errore', () => {
  const vero = { haiku: 'claude-haiku-5-5', sonnet: 'claude-sonnet-5-6', opus: 'claude-opus-5-6', fable: 'claude-fable-5-2' }
  for (const [alias, nome] of Object.entries(vero)) assert.equal(modelloPerProfilo('pizzarouter', alias), nome)
  for (const profilo of ['abbonamento', 'api:lavoro']) for (const alias of ['haiku', 'sonnet', 'opus', 'fable']) assert.equal(modelloPerProfilo(profilo, alias), alias)
  for (const cattivo of ['gpt-5', '', 'claude-sonnet-5-5', undefined, '--help']) assert.throws(() => modelloPerProfilo('pizzarouter', cattivo), { status: 400 })
})

test('i limiti: dentro l intervallo, o il valore predefinito se manca', () => {
  assert.equal(entro(undefined, LIMITI.maxTurni, 'turni'), 30)
  assert.equal(entro('', LIMITI.maxSpesa, 'spesa'), 1)
  assert.equal(entro(5, LIMITI.maxTurni, 'turni'), 5)
  assert.equal(entro(0.25, LIMITI.maxSpesa, 'spesa'), 0.25)
  for (const cattivo of [0, 101, -1, Number.NaN, Infinity, '5', true, [], {}]) assert.throws(() => entro(cattivo, LIMITI.maxTurni, 'turni'), { status: 400 })
  for (const cattivo of [0, 0.001, 20.01, 1e9]) assert.throws(() => entro(cattivo, LIMITI.maxSpesa, 'spesa'), { status: 400 })
  assert.equal(entro(5, LIMITI.maxTurni, 'turni', true), 5)
  assert.throws(() => entro(2.5, LIMITI.maxTurni, 'turni', true), { status: 400 })
})

test('anche il comando completo rifiuta turni e spesa fuori misura, mai in argv', { skip: SOLO_POSIX }, () => {
  const { dove, hook, pulisci } = mondo()
  try {
    const base = { profilo: 'abbonamento', modello: 'sonnet', maxTurni: 5, maxSpesa: 1 }
    assert.ok(costruisciLancio(base, dove, hook, ESTRANEE).argv.includes('5'))
    for (const cattivo of [{ maxTurni: 2.5 }, { maxTurni: 0 }, { maxTurni: '5; rm' }, { maxSpesa: 0 }, { maxSpesa: 21 }, { maxSpesa: '1' }]) {
      assert.throws(() => costruisciLancio({ ...base, ...cattivo }, dove, hook, ESTRANEE), { status: 400 }, tutto(cattivo))
    }
  } finally {
    pulisci()
  }
})

test('la cartella di lavoro è reale, non è la casa né un suo antenato né un posto privato', async () => {
  const { casa, dove, pulisci } = mondo()
  try {
    const uno = path.join(casa, 'progetti', 'uno')
    assert.equal(await cartellaDiLavoro(uno, dove), uno)
    fs.symlinkSync(uno, path.join(casa, 'scorciatoia'))
    assert.equal(await cartellaDiLavoro(path.join(casa, 'scorciatoia'), dove), uno)
    fs.symlinkSync(casa, path.join(casa, 'progetti', 'verso-casa'))
    fs.writeFileSync(path.join(casa, 'progetti', 'file.txt'), 'x')
    const rifiutate = [
      casa,
      path.dirname(casa),
      path.parse(casa).root,
      dove.segreti,
      path.join(dove.segreti, '..'),
      path.join(casa, '.ssh'),
      path.join(casa, '.config'),
      path.join(casa, '.config', 'opencode', 'secrets'),
      path.join(casa, 'progetti'),
      path.join(casa, 'progetti', 'verso-casa'),
      path.join(casa, 'progetti', 'non-esiste'),
      path.join(casa, 'progetti', 'file.txt'),
      'progetti/uno',
      '',
    ]
    for (const cartella of rifiutate) await assert.rejects(cartellaDiLavoro(cartella, dove), { status: 400 }, cartella)
    // Una cartella che inizia con due punti non è «fuori»: dentro un posto privato resta privata.
    const strana = path.join(casa, '.ssh', '..nascosta')
    fs.mkdirSync(strana)
    await assert.rejects(cartellaDiLavoro(strana, dove), { status: 400 })
  } finally {
    pulisci()
  }
})

/** Un `claude auth status` finto. */
const finto = (stdout, code = 0) => async () => ({ code, stdout })
const deps = esegui => ({ claude: 'claude', base: ESTRANEE, esegui })

test('lo stato dell abbonamento: login non fatto, fatto, di un altro tipo, illeggibile; l email non esce', { skip: SOLO_POSIX }, async () => {
  const { dove, pulisci } = mondo()
  try {
    const mai = await statoProfilo('abbonamento', dove, deps(finto('')))
    assert.equal(mai.stato, 'da-collegare')
    assert.equal(mai.comando, `CLAUDE_CONFIG_DIR='${path.join(dove.configurazioni, 'abbonamento')}' claude auth login`)
    fs.mkdirSync(path.join(dove.configurazioni, 'abbonamento'), { recursive: true })

    let visto
    const spia = async (file, args, env) => ((visto = { file, args, env }), { code: 0, stdout: JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', subscriptionType: 'pro', email: 'qualcuno@example.com', orgName: 'Privata' }) })
    const pronto = await statoProfilo('abbonamento', dove, deps(spia))
    assert.equal(pronto.stato, 'pronto')
    assert.equal(pronto.dettaglio, 'piano pro')
    assert.ok(!tutto(pronto).includes('example.com') && !tutto(pronto).includes('Privata'))
    assert.deepEqual(visto.args, ['auth', 'status'])
    assert.equal(visto.env.CLAUDE_CONFIG_DIR, path.join(dove.configurazioni, 'abbonamento'))
    assert.ok(!tutto(visto.env).includes(SENTINELLA))

    assert.equal((await statoProfilo('abbonamento', dove, deps(finto(JSON.stringify({ loggedIn: false, authMethod: 'none' }))))).stato, 'da-collegare')
    assert.equal((await statoProfilo('abbonamento', dove, deps(finto(JSON.stringify({ loggedIn: true, authMethod: 'api_key' }))))).stato, 'errore')
    assert.equal((await statoProfilo('abbonamento', dove, deps(finto('non è json', 1)))).stato, 'errore')
    assert.equal((await statoProfilo('abbonamento', dove, deps(finto('null')))).stato, 'da-collegare')
  } finally {
    pulisci()
  }
})

test('lo stato di un profilo con chiave: il file c è, è tuo, normale e privato; la chiave non si legge', { skip: SOLO_POSIX }, async () => {
  const { dove, pulisci } = mondo()
  try {
    const mai = async () => assert.fail('un profilo con chiave non chiede a claude')
    assert.equal((await statoProfilo('pizzarouter', dove, deps(mai))).stato, 'pronto')
    assert.equal((await statoProfilo('api:lavoro', dove, deps(mai))).stato, 'pronto')
    assert.ok(!tutto(await statoProfilo('pizzarouter', dove, deps(mai))).includes(SENTINELLA))
    assert.equal((await statoProfilo('api:manca', dove, deps(mai))).stato, 'da-collegare')

    const chiave = path.join(dove.segreti, 'pizzarouter.key')
    fs.chmodSync(chiave, 0o644)
    assert.match((await statoProfilo('pizzarouter', dove, deps(mai))).dettaglio, /chmod 600/)
    fs.chmodSync(chiave, 0o600)
    fs.writeFileSync(chiave, '', { mode: 0o600 })
    assert.equal((await statoProfilo('pizzarouter', dove, deps(mai))).stato, 'da-collegare')
    fs.rmSync(chiave)
    fs.symlinkSync(path.join(dove.segreti, 'anthropic-lavoro.key'), chiave)
    assert.equal((await statoProfilo('pizzarouter', dove, deps(mai))).stato, 'da-collegare')
  } finally {
    pulisci()
  }
})

test('un profilo non pronto non si lancia: errore 409 con il comando da eseguire', async () => {
  const { dove, pulisci } = mondo()
  try {
    await assert.rejects(controllaAccesso('abbonamento', dove, deps(finto(''))), err => err.status === 409 && err.message.includes('claude auth login'))
    await assert.rejects(controllaAccesso('api:manca', dove, deps(finto(''))), { status: 409 })
    await controllaAccesso('pizzarouter', dove, deps(finto('')))
  } finally {
    pulisci()
  }
})

test('le chiavi Anthropic si riconoscono dal nome del file e solo quelle', async () => {
  const { dove, pulisci } = mondo()
  try {
    for (const nome of ['anthropic-b.key', 'anthropic-a_1.key', 'anthropic-.key', 'anthropic-A.key', 'altro.key', 'anthropic-x.txt', 'anthropic-../y.key']) {
      fs.writeFileSync(path.join(dove.segreti, path.basename(nome)), 'x', { mode: 0o600 })
    }
    assert.deepEqual(await chiaviApi(dove), ['a_1', 'b', 'lavoro'])
    assert.deepEqual(await chiaviApi({ ...dove, segreti: path.join(dove.home, 'non-esiste') }), [])
  } finally {
    pulisci()
  }
})

/** Un provider generico scritto nella cartella dei segreti, con la sua chiave. */
function scriviProvider(dove, nome, descrizione) {
  fs.writeFileSync(path.join(dove.segreti, `provider-${nome}.json`), JSON.stringify(descrizione))
  fs.writeFileSync(path.join(dove.segreti, `provider-${nome}.key`), `${SENTINELLA}\n`, { mode: 0o600 })
}

test('un provider generico: indirizzo e modelli dal suo file, chiave solo con apiKeyHelper, cartella sua', { skip: SOLO_POSIX }, () => {
  const { dove, hook, pulisci } = mondo()
  try {
    scriviProvider(dove, 'casa', { etichetta: 'Il mio router', baseUrl: 'https://router.example.com/', modelli: { sonnet: 'claude-sonnet-5-5', opus: 'claude-opus-5-5' } })
    const acc = risolviProfilo('provider:casa', dove)
    assert.equal(acc.etichetta, 'Il mio router')
    assert.equal(acc.env.ANTHROPIC_BASE_URL, 'https://router.example.com')
    assert.equal(acc.chiave, path.join(dove.segreti, 'provider-casa.key'))
    assert.equal(acc.fonteChiave, 'apiKeyHelper')
    assert.equal(acc.configDir, path.join(dove.configurazioni, 'provider-casa'))
    assert.equal(modelloPerProfilo(acc, 'opus'), 'claude-opus-5-5')
    assert.throws(() => modelloPerProfilo(acc, 'haiku'), { status: 400 })
    assert.throws(() => modelloPerProfilo('provider:casa', 'sonnet'), { status: 500 })
    const lancio = costruisciLancio({ profilo: 'provider:casa', modello: 'sonnet', maxTurni: 5, maxSpesa: 1 }, dove, hook, { PATH: '/usr/bin', ANTHROPIC_BASE_URL: 'https://altro.example' })
    assert.equal(lancio.argv[lancio.argv.indexOf('--model') + 1], 'claude-sonnet-5-5')
    assert.equal(lancio.env.ANTHROPIC_BASE_URL, 'https://router.example.com')
    assert.ok(!tutto(lancio).includes(SENTINELLA))
  } finally {
    pulisci()
  }
})

test('un provider generico descritto male non si usa: solo modelli Claude, solo https o questo computer', { skip: SOLO_POSIX }, async () => {
  const { dove, pulisci } = mondo()
  try {
    const cattivi = {
      altri: { baseUrl: 'https://x.example', modelli: { sonnet: 'deepseek-v4' } },
      http: { baseUrl: 'http://x.example', modelli: { sonnet: 'claude-sonnet-5-5' } },
      utente: { baseUrl: 'https://io:pw@x.example', modelli: { sonnet: 'claude-sonnet-5-5' } },
      query: { baseUrl: 'https://x.example/?k=1', modelli: { sonnet: 'claude-sonnet-5-5' } },
      alias: { baseUrl: 'https://x.example', modelli: { gpt: 'claude-sonnet-5-5' } },
      vuoto: { baseUrl: 'https://x.example', modelli: {} },
      lista: [],
    }
    for (const [nome, descrizione] of Object.entries(cattivi)) {
      scriviProvider(dove, nome, descrizione)
      assert.throws(() => risolviProfilo(`provider:${nome}`, dove), { status: 409 }, nome)
    }
    assert.throws(() => risolviProfilo('provider:manca', dove), { status: 409 })
    for (const cattivo of ['provider:', 'provider:../x', 'provider:A', 'Provider:x']) assert.throws(() => risolviProfilo(cattivo, dove), { status: 400 }, cattivo)

    scriviProvider(dove, 'locale', { baseUrl: 'http://127.0.0.1:4000', modelli: { sonnet: 'claude-sonnet-5-5' } })
    assert.equal(risolviProfilo('provider:locale', dove).env.ANTHROPIC_BASE_URL, 'http://127.0.0.1:4000')
    // Il file decide dove va la chiave: se altri possono riscriverlo non si usa.
    fs.chmodSync(path.join(dove.segreti, 'provider-locale.json'), 0o666)
    assert.throws(() => risolviProfilo('provider:locale', dove), { status: 409, message: /chmod 600/ })
    fs.chmodSync(path.join(dove.segreti, 'provider-locale.json'), 0o644)

    const mai = async () => assert.fail('un provider generico non chiede a claude')
    assert.equal((await statoProfilo('provider:locale', dove, deps(mai))).stato, 'pronto')
    const altri = await statoProfilo('provider:altri', dove, deps(mai))
    assert.equal(altri.stato, 'da-collegare')
    assert.match(altri.dettaglio, /modello Claude/)
    assert.deepEqual((await profiliNoti(dove)).filter(p => p.startsWith('provider:')), [...Object.keys(cattivi), 'locale'].sort().map(n => `provider:${n}`))
  } finally {
    pulisci()
  }
})

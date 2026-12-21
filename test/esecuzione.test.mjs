// Le corse di Claude Code lanciate dal sito, con un "claude" finto (test/fixtures/falso-claude.mjs): cosa si avvia e con cosa,
// come arrivano le richieste di permesso, quando si ferma una corsa, cosa succede se Claude dice di usare altro da quello che
// si è chiesto. L'hook delle approvazioni e il socket sono quelli veri.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import { createApprovals } from '../mod/server/approvazioni.ts'
import { HttpError } from '../mod/server/brain-files.ts'
import { createCopie } from '../mod/server/copie.ts'
import { createEsecuzione, trovaClaude } from '../mod/server/esecuzione.ts'
import { createStorico } from '../mod/server/storico.ts'

const SOLO_POSIX = process.platform === 'win32' && 'presuppone Linux: permessi 0o600, FIFO, socket Unix o script #!/bin/sh'

const FALSO = path.join(import.meta.dirname, 'fixtures', 'falso-claude.mjs')
fs.chmodSync(FALSO, 0o755)
const SENTINELLA = 'SENTINELLA-SEGRETA-9f3a1c7d5e2b4a68-NON-DEVE-USCIRE'

const aspetta = async (condizione, ms = 6000, cosa = 'la condizione') => {
  const limite = Date.now() + ms
  for (;;) {
    const valore = await condizione()
    if (valore) return valore
    if (Date.now() > limite) assert.fail(`tempo scaduto: ${cosa}`)
    await new Promise(resolve => setTimeout(resolve, 15))
  }
}
const viva = pid => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
const scenario = (passi, extra = {}) => JSON.stringify({ passi, ...extra })
const finita = (esecuzione, id) => aspetta(() => esecuzione.elenco().find(c => c.id === id && c.stato !== 'in-corso'), 8000, `la corsa ${id} finisce`)
const senzaFine = scenario([{ attendi: 60_000 }])

/** Una casa finta con tutto quello che serve: un progetto, un agente, le chiavi, l'accesso del piano Pro. */
async function mondo({ conCopie = false, conStorico = false, radiceCopie = 'copie', ...extra } = {}, ttlMs = 10_000) {
  const radice = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'esec-')))
  const casa = path.join(radice, 'casa')
  const brain = path.join(radice, 'cervello')
  const claudeDir = path.join(radice, 'claude')
  const segreti = path.join(casa, '.config', 'opencode', 'secrets')
  const configurazioni = path.join(casa, '.config', 'autostrada', 'claude')
  const lavoro = path.join(casa, 'progetti', 'uno')
  for (const dir of [segreti, path.join(configurazioni, 'abbonamento'), path.join(casa, '.ssh'), lavoro, path.join(casa, 'run'), path.join(claudeDir, 'agents'), path.join(brain, 'sistema')]) {
    fs.mkdirSync(dir, { recursive: true })
  }
  fs.writeFileSync(path.join(segreti, 'pizzarouter.key'), `${SENTINELLA}\n`, { mode: 0o600 })
  const scheda = (nome, righe) => {
    fs.mkdirSync(path.join(brain, 'progetti', nome), { recursive: true })
    fs.writeFileSync(path.join(brain, 'progetti', nome, 'progetto.md'), `---\nname: ${nome}\n${righe}---\n# ${nome}\n`)
  }
  scheda('uno', `cartella: ${lavoro}\n`)
  scheda('senza', '')
  scheda('privato', `cartella: ${path.join(casa, '.ssh')}\n`)
  fs.writeFileSync(path.join(claudeDir, 'agents', 'revisore.md'), '---\nname: revisore\ndescription: Rivede.\nmodel: sonnet\neffort: high\nmaxTurns: 12\n---\nSei un revisore.\n')
  fs.writeFileSync(path.join(brain, 'sistema', 'agenti.json'), JSON.stringify({ revisore: { backend: 'entrambi', maxSpesa: 0.4 } }))
  const socket = path.join(casa, 'run', 'a.sock')
  const dove = { home: casa, configurazioni, segreti, runtime: path.join(casa, 'run'), nascosti: [socket] }
  const approvals = createApprovals({ ttlMs })
  const eventi = []
  const cambi = { n: 0 }
  const base = { PATH: process.env.PATH, HOME: casa, USER: 'prova', ANTHROPIC_API_KEY: SENTINELLA, ANTHROPIC_AUTH_TOKEN: SENTINELLA, CLAUDE_CODE_OAUTH_TOKEN: SENTINELLA, GITHUB_TOKEN: SENTINELLA }
  const copie = conCopie ? createCopie({ radice: path.join(radice, radiceCopie), home: casa }) : undefined
  const fileStorico = path.join(brain, '.storico', 'corse.jsonl')
  const storico = conStorico ? createStorico({ file: fileStorico }) : undefined
  const esecuzione = createEsecuzione({
    claude: FALSO,
    dove,
    base,
    socket,
    approvals,
    brain,
    claudeDir,
    copie,
    storico,
    onEvent: evento => eventi.push(evento),
    onChange: () => void cambi.n++,
    ...extra,
  })
  await esecuzione.ascolta()
  return {
    radice, casa, lavoro, socket, segreti, configurazioni, esecuzione, approvals, eventi, cambi, copie, storico, fileStorico,
    avvia: (body = {}) => esecuzione.avvia({ profilo: 'pizzarouter', progetto: 'uno', prompt: senzaFine, ...body }),
    pulisci: () => {
      esecuzione.fermaTutte()
      esecuzione.chiudi()
      fs.rmSync(radice, { recursive: true, force: true })
    },
  }
}

/** Il progetto di `mondo()` diventa un repo git con un commit; ritorna un `git` per guardarci dentro. */
function repoGit(cartella) {
  const git = (...args) =>
    execFileSync('git', args, {
      cwd: cartella,
      env: { PATH: process.env.PATH, HOME: cartella, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'Prova', GIT_AUTHOR_EMAIL: 'prova@esempio.test', GIT_COMMITTER_NAME: 'Prova', GIT_COMMITTER_EMAIL: 'prova@esempio.test' },
      encoding: 'utf8',
    }).trim()
  fs.writeFileSync(path.join(cartella, 'a.txt'), 'uno\n')
  git('init', '-q', '-b', 'main')
  git('add', '-A')
  git('commit', '-q', '-m', 'base')
  return git
}

/** Parla al socket come farebbe l'hook; risponde con quello che ha ricevuto quando la connessione si chiude. */
const alSocket = (socket, scrivi, { chiudiTu = false } = {}) =>
  new Promise((resolve, reject) => {
    const conn = net.connect(socket)
    let ricevuto = ''
    conn.setEncoding('utf8')
    conn.on('connect', () => {
      if (scrivi !== undefined) conn.write(scrivi)
      if (chiudiTu) conn.end()
    })
    conn.on('data', parte => (ricevuto += parte))
    conn.on('error', reject)
    conn.on('close', () => resolve(ricevuto))
  })

test('una corsa riuscita: argomenti, ambiente, cartella e prompt; gli eventi arrivano all ufficio', { skip: SOLO_POSIX }, async () => {
  const m = await mondo()
  try {
    const dump = path.join(m.radice, 'dump.json')
    const prompt = scenario([{ strumento: 'Read', input: { file_path: '/x/y.txt' } }, { risultato: { result: 'fatto **bene**', num_turns: 3, total_cost_usd: 0.0123 } }], { dump })
    const { id } = await m.avvia({ agente: 'revisore', prompt })
    const fine = await finita(m.esecuzione, id)
    assert.equal(fine.stato, 'finita')
    assert.equal(fine.errore, '')
    assert.equal(fine.turni, 3)
    assert.equal(fine.costo, 0.0123)
    assert.equal(fine.risultato, 'fatto **bene**')
    assert.equal(fine.attivita, '')
    assert.equal(fine.agente, 'revisore')
    assert.equal(fine.modello, 'claude-sonnet-5-5')
    assert.equal(typeof fine.fine, 'number')

    const visto = JSON.parse(fs.readFileSync(dump, 'utf8'))
    const valoreDi = nome => visto.argv[visto.argv.indexOf(nome) + 1]
    assert.equal(valoreDi('--effort'), 'high')
    assert.equal(valoreDi('--agent'), 'revisore')
    assert.equal(valoreDi('--max-turns'), '12')
    assert.equal(valoreDi('--max-budget-usd'), '0.4')
    assert.equal(valoreDi('--model'), 'claude-sonnet-5-5')
    assert.equal(valoreDi('--setting-sources'), 'user')
    assert.ok(visto.argv.includes('--strict-mcp-config') && visto.argv.includes('--no-session-persistence'))
    assert.ok(!visto.argv.some(a => a.includes('file_path')), 'il prompt non passa da argv')
    assert.equal(visto.prompt, prompt)
    assert.equal(visto.cwd, m.lavoro)
    assert.equal(visto.env.CLAUDE_CONFIG_DIR, path.join(m.configurazioni, 'pizzarouter'))
    assert.equal(visto.env.ANTHROPIC_BASE_URL, 'https://app.pizzarouter.xyz')
    for (const nome of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN', 'GITHUB_TOKEN']) assert.equal(visto.env[nome], undefined, nome)
    assert.ok(!JSON.stringify(visto).includes(SENTINELLA), 'la chiave non compare né in argv, né nell ambiente, né nelle impostazioni')
    assert.deepEqual(visto.impostazioni.permissions.additionalDirectories, [path.join(m.radice, 'cervello', 'progetti', 'uno')])
    assert.equal(visto.impostazioni.sandbox.filesystem.allowRead, undefined)
    assert.equal(visto.env.GIT_CEILING_DIRECTORIES, undefined)
    assert.ok(fs.statSync(path.join(m.configurazioni, 'pizzarouter')).isDirectory())

    const mio = m.eventi.filter(e => e.agent === `claude:${id}`)
    assert.deepEqual(mio.map(e => e.kind), ['spawn', 'turn', 'tool', 'tool-end', 'turn-end', 'report'])
    assert.deepEqual({ parent: mio[0].parent, type: mio[0].type, model: mio[0].model, effort: mio[0].effort }, { parent: 'main', type: 'revisore', model: 'claude-sonnet-5-5', effort: 'high' })
    assert.equal(mio[2].label, 'Read · /x/y.txt')
    assert.equal(mio[3].id, mio[2].id)
    assert.equal(mio[3].ok, true)
    assert.equal(mio[5].status, 'completed')
    assert.ok(m.cambi.n > 0)
  } finally {
    m.pulisci()
  }
})

test('senza agente il modello e i limiti sono quelli chiesti, o quelli predefiniti', { skip: SOLO_POSIX }, async () => {
  const m = await mondo()
  try {
    const dump = path.join(m.radice, 'dump.json')
    const { id } = await m.avvia({ modello: 'opus', effort: 'max', maxTurni: 7, maxSpesa: 2.5, prompt: scenario([{ risultato: {} }], { dump }) })
    await finita(m.esecuzione, id)
    const { argv } = JSON.parse(fs.readFileSync(dump, 'utf8'))
    const valoreDi = nome => argv[argv.indexOf(nome) + 1]
    assert.deepEqual([valoreDi('--model'), valoreDi('--effort'), valoreDi('--max-turns'), valoreDi('--max-budget-usd')], ['claude-sonnet-5-5', 'max', '7', '2.5'])
    assert.ok(!argv.includes('--agent'))

    const { id: altro } = await m.avvia({ prompt: scenario([{ risultato: {} }], { dump }) })
    await finita(m.esecuzione, altro)
    const predefiniti = JSON.parse(fs.readFileSync(dump, 'utf8')).argv
    assert.deepEqual([predefiniti[predefiniti.indexOf('--max-turns') + 1], predefiniti[predefiniti.indexOf('--max-budget-usd') + 1]], ['30', '1'])
    assert.ok(!predefiniti.includes('--effort'))
  } finally {
    m.pulisci()
  }
})

test('le richieste di permesso passano dal sito: consenti una volta, nega, e la corsa continua', { skip: SOLO_POSIX }, async () => {
  const m = await mondo()
  try {
    const prompt = scenario([
      { strumento: 'Bash', input: { command: 'ls -la' }, chiedi: true },
      { strumento: 'Write', input: { file_path: '/x/nuovo.txt' }, chiedi: true },
      { risultato: {} },
    ])
    const { id } = await m.avvia({ agente: 'revisore', prompt })
    const prima = await aspetta(() => m.approvals.list()[0], 6000, 'la prima richiesta')
    assert.deepEqual(
      { fonte: prima.fonte, agente: prima.agente, strumento: prima.strumento, etichetta: prima.etichetta, fermabile: prima.fermabile, parziale: prima.parziale },
      { fonte: 'claude', agente: 'revisore', strumento: 'Bash', etichetta: 'ls -la', fermabile: true, parziale: false },
    )
    assert.ok(m.approvals.decide(prima.id, 'once'))
    const seconda = await aspetta(() => m.approvals.list()[0], 6000, 'la seconda richiesta')
    assert.equal(seconda.strumento, 'Write')
    assert.equal(seconda.etichetta, '/x/nuovo.txt')
    assert.ok(m.approvals.decide(seconda.id, 'reject'))
    const fine = await finita(m.esecuzione, id)
    assert.equal(fine.stato, 'finita')
    assert.deepEqual(m.eventi.filter(e => e.kind === 'tool-end').map(e => e.ok), [true, false])
    assert.deepEqual(m.approvals.list(), [])
  } finally {
    m.pulisci()
  }
})

test('se nessuno risponde la richiesta scade, è negata e la corsa va avanti', { skip: SOLO_POSIX }, async () => {
  const m = await mondo({}, 150)
  try {
    const { id } = await m.avvia({ prompt: scenario([{ strumento: 'Bash', input: { command: 'rm -rf /' }, chiedi: true }, { risultato: {} }]) })
    await aspetta(() => m.approvals.list().length === 1, 6000, 'la richiesta')
    const fine = await finita(m.esecuzione, id)
    assert.equal(fine.stato, 'finita')
    assert.deepEqual(m.eventi.filter(e => e.kind === 'tool-end').map(e => e.ok), [false])
    assert.deepEqual(m.approvals.list(), [])
  } finally {
    m.pulisci()
  }
})

test('al socket si risponde solo a una corsa viva con una richiesta intera; il resto si chiude senza risposta', { skip: SOLO_POSIX }, async () => {
  const m = await mondo({ letturaMs: 250 })
  try {
    const { id } = await m.avvia()
    const buona = { run: id, tool: 'Bash', etichetta: 'ls' }
    const riga = valore => `${JSON.stringify(valore)}\n`

    assert.equal(await alSocket(m.socket, riga({ ...buona, run: 'inesistente' })), '')
    assert.equal(await alSocket(m.socket, 'non è json\n'), '')
    assert.equal(await alSocket(m.socket, riga({ ...buona, tool: '' })), '')
    assert.equal(await alSocket(m.socket, riga({ run: id, tool: 'Bash' })), '', 'senza etichetta')
    assert.equal(await alSocket(m.socket, 'x'.repeat(40_000)), '', 'una richiesta troppo grande')
    assert.equal(await alSocket(m.socket), '', 'un client muto viene scollegato')
    assert.equal(await alSocket(m.socket, JSON.stringify(buona), { chiudiTu: true }), '', 'una riga mai finita')
    assert.deepEqual(m.approvals.list(), [], 'nessuna di queste è arrivata alle approvazioni')

    m.esecuzione.ferma(id)
    await finita(m.esecuzione, id)
    assert.equal(await alSocket(m.socket, riga(buona)), '', 'una corsa finita non chiede più')
    assert.deepEqual(m.approvals.list(), [])
  } finally {
    m.pulisci()
  }
})

test('una connessione che cade toglie la richiesta; ogni corsa ha un numero massimo di richieste aperte', { skip: SOLO_POSIX }, async () => {
  const m = await mondo()
  try {
    const { id } = await m.avvia()
    const conn = net.connect(m.socket)
    conn.on('error', () => undefined)
    await new Promise(resolve => conn.on('connect', resolve))
    conn.write(`${JSON.stringify({ run: id, tool: 'Bash', etichetta: 'sleep 1' })}\n`)
    await aspetta(() => m.approvals.list().length === 1, 4000, 'la richiesta arriva')
    conn.destroy()
    await aspetta(() => m.approvals.list().length === 0, 4000, 'la richiesta sparisce con la connessione')

    const aperte = []
    for (let i = 0; i < 12; i++) {
      const c = net.connect(m.socket)
      c.on('error', () => undefined)
      await new Promise(resolve => c.on('connect', resolve))
      c.write(`${JSON.stringify({ run: id, tool: 'Bash', etichetta: `n${i}` })}\n`)
      aperte.push(c)
    }
    await aspetta(() => m.approvals.list().length === 8, 4000, 'otto richieste aperte')
    await new Promise(resolve => setTimeout(resolve, 150))
    assert.equal(m.approvals.list().length, 8, 'le altre vengono chiuse')
    m.esecuzione.ferma(id)
    await finita(m.esecuzione, id)
    assert.equal(m.approvals.list().length, 0, 'a fine corsa le richieste aperte spariscono')
    for (const c of aperte) c.destroy()
  } finally {
    m.pulisci()
  }
})

test('fermare una corsa: prima con calma, poi con SIGTERM e SIGKILL; i figli di Claude muoiono con lui', { skip: SOLO_POSIX }, async () => {
  const m = await mondo({ scalaMs: [150, 400] })
  try {
    const dump = path.join(m.radice, 'dump.json')
    const figlio = path.join(m.radice, 'figlio.pid')
    const { id } = await m.avvia({ prompt: scenario([{ figlio }, { attendi: 60_000 }], { dump, ignora: ['SIGINT', 'SIGTERM'] }) })
    await aspetta(() => fs.existsSync(figlio) && fs.readFileSync(figlio, 'utf8') !== '', 6000, 'il figlio parte')
    const pidFiglio = Number(fs.readFileSync(figlio, 'utf8'))
    const pid = JSON.parse(fs.readFileSync(dump, 'utf8')).pid
    assert.ok(viva(pid) && viva(pidFiglio))
    assert.equal(m.esecuzione.ferma(id), true)
    const fine = await finita(m.esecuzione, id)
    assert.equal(fine.stato, 'fermata')
    assert.equal(fine.errore, '')
    await aspetta(() => !viva(pid) && !viva(pidFiglio), 6000, 'il processo e il suo figlio sono morti')
    assert.equal(m.esecuzione.ferma(id), false, 'una corsa finita non si ferma di nuovo')
    assert.equal(m.eventi.findLast(e => e.kind === 'report').status, 'stopped')
    assert.equal(m.esecuzione.ferma('non-esiste'), false)
  } finally {
    m.pulisci()
  }
})

test('uno stop gentile basta a chi ascolta: non serve insistere', { skip: SOLO_POSIX }, async () => {
  const m = await mondo()
  try {
    const dump = path.join(m.radice, 'dump.json')
    const { id } = await m.avvia({ prompt: scenario([{ attendi: 60_000 }], { dump }) })
    await aspetta(() => fs.existsSync(dump) && fs.readFileSync(dump, 'utf8') !== '', 6000, 'il processo parte')
    const pid = JSON.parse(fs.readFileSync(dump, 'utf8')).pid
    const inizio = Date.now()
    m.esecuzione.ferma(id)
    assert.equal((await finita(m.esecuzione, id)).stato, 'fermata')
    assert.ok(Date.now() - inizio < 3000)
    await aspetta(() => !viva(pid), 3000, 'il processo è morto')
  } finally {
    m.pulisci()
  }
})

test('se Claude dice di usare altro da quello che si è chiesto, la corsa si ferma subito', { skip: SOLO_POSIX }, async () => {
  const m = await mondo()
  try {
    const casi = [
      [{ apiKeySource: 'none' }, 'credenziali'],
      [{ apiKeySource: 'ANTHROPIC_API_KEY' }, 'credenziali'],
      [{ served_by_anthropic: true }, 'servizio diverso'],
      [{ sandbox_enabled: false }, 'sandbox'],
      [{ sandbox_enabled: null }, 'sandbox'],
      [{ permissionMode: 'bypassPermissions' }, 'permessi'],
    ]
    for (const [init, parte] of casi) {
      const dump = path.join(m.radice, `dump-${JSON.stringify(init)}.json`)
      const { id } = await m.avvia({ prompt: scenario([{ attendi: 60_000 }], { dump, init }) })
      const fine = await finita(m.esecuzione, id)
      assert.equal(fine.stato, 'fallita', JSON.stringify(init))
      assert.ok(fine.errore.includes(parte), `${JSON.stringify(init)}: ${fine.errore}`)
      const { pid } = JSON.parse(fs.readFileSync(dump, 'utf8'))
      await aspetta(() => !viva(pid), 3000, `il processo ${JSON.stringify(init)} è morto`)
    }

    const abbonamento = await m.avvia({ profilo: 'abbonamento', prompt: scenario([{ risultato: {} }]) })
    assert.equal((await finita(m.esecuzione, abbonamento.id)).stato, 'finita', 'col piano Pro la fonte giusta è «none»')
    const sbagliata = await m.avvia({ profilo: 'abbonamento', prompt: scenario([{ attendi: 60_000 }], { init: { apiKeySource: 'apiKeyHelper' } }) })
    assert.equal((await finita(m.esecuzione, sbagliata.id)).stato, 'fallita')
  } finally {
    m.pulisci()
  }
})

test('senza un system/init che torni, la corsa non lavora: si ferma al primo messaggio', { skip: SOLO_POSIX }, async () => {
  const m = await mondo()
  try {
    const dump = path.join(m.radice, 'dump-senza-init.json')
    const { id } = await m.avvia({ prompt: scenario([{ strumento: 'Bash', input: { command: 'ls' } }, { attendi: 60_000 }], { dump, senzaInit: true }) })
    const fine = await finita(m.esecuzione, id)
    assert.equal(fine.stato, 'fallita')
    assert.match(fine.errore, /senza dichiarare/)
    assert.deepEqual(m.eventi.filter(e => e.kind === 'tool' || e.kind === 'turn'), [])
    const { pid } = JSON.parse(fs.readFileSync(dump, 'utf8'))
    await aspetta(() => !viva(pid), 3000, 'il processo è morto')
  } finally {
    m.pulisci()
  }
})

test('fermare una corsa toglie subito le sue richieste di permesso; a una corsa in chiusura il socket non risponde', { skip: SOLO_POSIX }, async () => {
  const m = await mondo()
  try {
    const { id } = await m.avvia({ prompt: scenario([{ strumento: 'Bash', input: { command: 'ls' }, chiedi: true }, { attendi: 60_000 }]) })
    await aspetta(() => m.approvals.list()[0], 6000, 'la richiesta')
    assert.ok(m.esecuzione.ferma(id))
    assert.deepEqual(m.approvals.list(), [])
    const risposta = await alSocket(m.socket, `${JSON.stringify({ run: id, tool: 'Bash', etichetta: 'ls' })}\n`)
    assert.equal(risposta, '')
    assert.deepEqual(m.approvals.list(), [])
    assert.equal((await finita(m.esecuzione, id)).stato, 'fermata')
  } finally {
    m.pulisci()
  }
})

test('limiti: una sola corsa col piano Pro, tre in tutto; chi parte insieme non li scavalca', { skip: SOLO_POSIX }, async () => {
  const m = await mondo()
  try {
    const rifiuto = valore => valore.status === 'rejected' && valore.reason.status === 429
    const insieme = await Promise.allSettled([m.avvia({ profilo: 'abbonamento' }), m.avvia({ profilo: 'abbonamento' })])
    assert.equal(insieme.filter(v => v.status === 'fulfilled').length, 1)
    assert.equal(insieme.filter(rifiuto).length, 1)
    const pro = insieme.find(v => v.status === 'fulfilled').value

    await assert.rejects(() => m.avvia({ profilo: 'abbonamento' }), { status: 429 })
    const due = await m.avvia()
    const tre = await m.avvia()
    await assert.rejects(() => m.avvia(), { status: 429 })
    assert.equal(m.esecuzione.elenco().filter(c => c.stato === 'in-corso').length, 3)

    m.esecuzione.ferma(due.id)
    await finita(m.esecuzione, due.id)
    const quattro = await m.avvia()
    assert.equal(quattro.stato, 'in-corso')
    for (const c of [pro, tre, quattro]) m.esecuzione.ferma(c.id)
    for (const c of [pro, tre, quattro]) await finita(m.esecuzione, c.id)
    assert.equal((await m.avvia({ profilo: 'abbonamento' })).stato, 'in-corso', 'finita la corsa, il posto si libera')
  } finally {
    m.pulisci()
  }
})

test('una corsa che dura troppo si ferma e risulta fallita', { skip: SOLO_POSIX }, async () => {
  const m = await mondo({ tempoMaxMs: 300 })
  try {
    const { id } = await m.avvia()
    const fine = await finita(m.esecuzione, id)
    assert.equal(fine.stato, 'fallita')
    assert.match(fine.errore, /tempo massimo/)
  } finally {
    m.pulisci()
  }
})

test('quello che Claude lascia in giro muore con lui, anche se la corsa è finita bene', { skip: SOLO_POSIX }, async () => {
  const m = await mondo()
  try {
    const figlio = path.join(m.radice, 'figlio.pid')
    const { id } = await m.avvia({ prompt: scenario([{ figlio }, { risultato: {} }]) })
    assert.equal((await finita(m.esecuzione, id)).stato, 'finita')
    const pidFiglio = Number(fs.readFileSync(figlio, 'utf8'))
    await aspetta(() => !viva(pidFiglio), 6000, 'il figlio è morto')
  } finally {
    m.pulisci()
  }
})

test('senza un risultato la corsa è fallita, con quello che Claude ha detto sull errore, senza segreti', { skip: SOLO_POSIX }, async () => {
  const m = await mondo()
  try {
    const { id } = await m.avvia({ prompt: scenario([{ stderr: `boom: token=${SENTINELLA}` }, { esci: 3 }]) })
    const fine = await finita(m.esecuzione, id)
    assert.equal(fine.stato, 'fallita')
    assert.match(fine.errore, /boom/)
    assert.ok(!fine.errore.includes(SENTINELLA))
    assert.equal(m.eventi.findLast(e => e.kind === 'report').status, 'failed')

    const muta = await m.avvia({ prompt: scenario([{ esci: 4 }], { senzaInit: true }) })
    assert.match((await finita(m.esecuzione, muta.id)).errore, /codice 4/)
  } finally {
    m.pulisci()
  }
})

test('un risultato in errore e il limite del piano si leggono nel sito', { skip: SOLO_POSIX }, async () => {
  const m = await mondo()
  try {
    const turni = await m.avvia({ prompt: scenario([{ risultato: { subtype: 'error_max_turns', is_error: true, result: '' } }]) })
    const a = await finita(m.esecuzione, turni.id)
    assert.equal(a.stato, 'fallita')
    assert.match(a.errore, /numero massimo di turni/)

    const limite = await m.avvia({ prompt: scenario([{ limite: Math.floor(Date.now() / 1000) + 3600 }, { risultato: { is_error: true, result: 'You have hit your limit' } }]) })
    const b = await finita(m.esecuzione, limite.id)
    assert.equal(b.stato, 'fallita')
    assert.match(b.errore, /^Limite d’uso raggiunto, si riapre /)
    assert.equal(b.risultato, 'You have hit your limit')
  } finally {
    m.pulisci()
  }
})

test('righe che non sono JSON o enormi non fermano la corsa', { skip: SOLO_POSIX }, async () => {
  const m = await mondo()
  try {
    const prompt = scenario([
      { scrivi: 'questo non è json' },
      { enorme: 5_000_000 },
      { scrivi: '[1,2]' },
      { strumento: 'Bash', input: { command: `echo token=${SENTINELLA}` } },
      { risultato: { result: `esito con password=${SENTINELLA}` } },
    ])
    const { id } = await m.avvia({ prompt })
    const fine = await finita(m.esecuzione, id)
    assert.equal(fine.stato, 'finita')
    assert.ok(!JSON.stringify(fine).includes(SENTINELLA), 'il risultato è redatto')
    const label = m.eventi.find(e => e.kind === 'tool')?.label
    assert.ok(label?.startsWith('Bash · echo token='), label)
    assert.ok(!label.includes(SENTINELLA))
  } finally {
    m.pulisci()
  }
})

test('una richiesta sbagliata non avvia niente e non occupa nessun posto', { skip: SOLO_POSIX }, async () => {
  const m = await mondo()
  fs.rmSync(path.join(m.configurazioni, 'abbonamento'), { recursive: true })
  try {
    const lungo = 'a'.repeat(20_001)
    const casi = [
      [{ profilo: undefined }, 400],
      [{ profilo: 'boh' }, 400],
      [{ profilo: 'api:../x' }, 400],
      [{ prompt: '   ' }, 400],
      [{ prompt: lungo }, 400],
      [{ prompt: 42 }, 400],
      [{ progetto: undefined }, 400],
      [{ progetto: '..' }, 400],
      [{ progetto: '../uno' }, 400],
      [{ progetto: 'uno/../uno' }, 400],
      [{ progetto: 'non-esiste' }, 404],
      [{ progetto: 'senza' }, 400],
      [{ progetto: 'privato' }, 400],
      [{ agente: '../x' }, 400],
      [{ agente: 'fantasma' }, 404],
      [{ agente: 7 }, 400],
      [{ maxTurni: 0 }, 400],
      [{ maxTurni: '5' }, 400],
      [{ maxTurni: 101 }, 400],
      [{ maxSpesa: 21 }, 400],
      [{ maxSpesa: -1 }, 400],
      [{ modello: 'gpt' }, 400],
      [{ effort: 'ultra' }, 400],
      [{ profilo: 'api:lavoro' }, 409],
      [{ profilo: 'abbonamento' }, 409],
    ]
    for (const [cambio, stato] of casi) {
      await assert.rejects(() => m.avvia(cambio), { status: stato }, JSON.stringify(cambio).slice(0, 60))
    }
    assert.deepEqual(m.esecuzione.elenco(), [])
    assert.equal(m.eventi.length, 0)
    const valida = await m.avvia({ prompt: scenario([{ risultato: {} }]) })
    assert.equal((await finita(m.esecuzione, valida.id)).stato, 'finita')
  } finally {
    m.pulisci()
  }
})

test('senza il socket delle approvazioni non parte niente; il socket è privato e sparisce alla chiusura', { skip: SOLO_POSIX }, async () => {
  const m = await mondo()
  try {
    assert.equal(fs.statSync(m.socket).mode & 0o777, 0o600)
    m.esecuzione.chiudi()
    assert.equal(fs.existsSync(m.socket), false)
    await assert.rejects(() => m.avvia(), { status: 503 })

    const spenta = createEsecuzione({
      claude: FALSO,
      dove: { home: m.casa, configurazioni: m.configurazioni, segreti: m.segreti, runtime: undefined, nascosti: [] },
      base: { PATH: process.env.PATH },
      socket: path.join(m.casa, 'run', 'mai.sock'),
      approvals: m.approvals,
      brain: path.join(m.radice, 'cervello'),
      claudeDir: path.join(m.radice, 'claude'),
      onEvent: () => undefined,
      onChange: () => undefined,
    })
    await assert.rejects(() => spenta.avvia({ profilo: 'pizzarouter', progetto: 'uno', prompt: 'x' }), { status: 503 })
  } finally {
    m.pulisci()
  }
})

function altroSito(m, socket) {
  return createEsecuzione({
    claude: FALSO,
    dove: { home: m.casa, configurazioni: m.configurazioni, segreti: m.segreti, runtime: undefined, nascosti: [] },
    base: { PATH: process.env.PATH },
    socket,
    approvals: m.approvals,
    brain: path.join(m.radice, 'cervello'),
    claudeDir: path.join(m.radice, 'claude'),
    onEvent: () => undefined,
    onChange: () => undefined,
  })
}

/** Un socket rimasto da un sito morto: il file c'è, ma nessuno ascolta. */
async function socketRimasto(percorso) {
  const morto = spawn(process.execPath, ['-e', "require('node:net').createServer().listen(process.argv[1], () => console.log('pronto'))", percorso], { stdio: ['ignore', 'pipe', 'inherit'] })
  await new Promise(resolve => morto.stdout.once('data', resolve))
  morto.kill('SIGKILL')
  await new Promise(resolve => morto.once('exit', resolve))
  assert.equal(fs.existsSync(percorso), true, 'il sito è morto ma il file è rimasto')
  return percorso
}

function connetti(percorso) {
  return new Promise((resolve, reject) => {
    const c = net.connect(percorso)
    c.once('connect', () => {
      c.destroy()
      resolve()
    })
    c.once('error', reject)
  })
}

test('un secondo sito non toglie il socket a chi ascolta già; quello lasciato da un sito morto si riprende', { skip: SOLO_POSIX }, async () => {
  const m = await mondo()
  const aperte = []
  try {
    const altra = socket => {
      const e = altroSito(m, socket)
      aperte.push(e)
      return e
    }
    const inode = fs.statSync(m.socket).ino
    const intrusa = altra(m.socket)
    await assert.rejects(() => intrusa.ascolta(), /ascolta già/)
    intrusa.chiudi()
    assert.equal(fs.statSync(m.socket).ino, inode, 'il socket dell altro sito non si tocca, nemmeno alla chiusura')
    await connetti(m.socket)

    const rimasto = await socketRimasto(path.join(m.casa, 'run', 'rimasto.sock'))
    const nuova = altra(rimasto)
    await nuova.ascolta()
    assert.equal(fs.statSync(rimasto).mode & 0o777, 0o600)
    nuova.chiudi()
    assert.equal(fs.existsSync(rimasto), false)
  } finally {
    for (const e of aperte) e.chiudi()
    m.pulisci()
  }
})

const SOLO_LINUX = { skip: process.platform !== 'linux' && 'il blocco dei socket è solo per Linux' }

test('due siti che partono nello stesso istante su un socket rimasto da un sito morto: ne parte uno solo, e chi perde non gli toglie il socket', SOLO_LINUX, async () => {
  const m = await mondo()
  const siti = []
  try {
    const rimasto = await socketRimasto(path.join(m.casa, 'run', 'insieme.sock'))
    siti.push(altroSito(m, rimasto), altroSito(m, rimasto))
    const esiti = await Promise.allSettled(siti.map(s => s.ascolta()))
    assert.deepEqual(esiti.map(e => e.status).sort(), ['fulfilled', 'rejected'])
    const vincente = siti[esiti.findIndex(e => e.status === 'fulfilled')]
    const perdente = siti[esiti.findIndex(e => e.status === 'rejected')]
    assert.match(esiti.find(e => e.status === 'rejected').reason.message, /ascolta già su questo socket/)

    const inode = fs.statSync(rimasto).ino
    perdente.chiudi()
    assert.equal(fs.statSync(rimasto).ino, inode, 'chi perde non toglie il socket a chi ha vinto')
    await connetti(rimasto)

    vincente.chiudi()
    assert.equal(fs.existsSync(rimasto), false)
    const dopo = altroSito(m, rimasto)
    siti.push(dopo)
    await dopo.ascolta()
    await connetti(rimasto)
  } finally {
    for (const s of siti) s.chiudi()
    m.pulisci()
  }
})

test('chi ascolta già senza blocco (un sito di prima) non si spodesta, e se l apertura fallisce il blocco si lascia', SOLO_LINUX, async () => {
  const m = await mondo()
  const percorso = path.join(path.dirname(m.socket), 'di-prima.sock')
  const sito = altroSito(m, percorso)
  const dellAltro = net.createServer()
  try {
    await new Promise(resolve => dellAltro.listen(percorso, resolve))
    await assert.rejects(() => sito.ascolta(), /ascolta già su questo socket/)
    assert.equal(fs.existsSync(percorso), true, 'il socket di chi ascolta già non si tocca')
    await new Promise(resolve => dellAltro.close(resolve))
    await sito.ascolta()
    await connetti(percorso)
  } finally {
    sito.chiudi()
    dellAltro.close()
    m.pulisci()
  }
})

test('se il sito si ferma, fermaTutte uccide ogni corsa all istante', { skip: SOLO_POSIX }, async () => {
  const m = await mondo()
  try {
    const dump = path.join(m.radice, 'dump.json')
    const { id } = await m.avvia({ prompt: scenario([{ attendi: 60_000 }], { dump }) })
    await aspetta(() => fs.existsSync(dump) && fs.readFileSync(dump, 'utf8') !== '', 6000, 'il processo parte')
    const pid = JSON.parse(fs.readFileSync(dump, 'utf8')).pid
    m.esecuzione.fermaTutte()
    await aspetta(() => !viva(pid), 3000, 'il processo è morto')
    await finita(m.esecuzione, id)
  } finally {
    m.pulisci()
  }
})

test('lo stato dei profili: piano, PizzaRouter e le chiavi Anthropic trovate; si ricorda per qualche secondo', { skip: SOLO_POSIX }, async () => {
  const m = await mondo()
  try {
    fs.writeFileSync(path.join(m.segreti, 'anthropic-lavoro.key'), `${SENTINELLA}\n`, { mode: 0o600 })
    fs.writeFileSync(path.join(m.segreti, 'anthropic-aperta.key'), `${SENTINELLA}\n`, { mode: 0o644 })
    const profili = await m.esecuzione.profili()
    assert.deepEqual(
      profili.map(p => [p.profilo, p.stato]),
      [['abbonamento', 'pronto'], ['pizzarouter', 'pronto'], ['api:aperta', 'da-collegare'], ['api:lavoro', 'pronto']],
    )
    assert.ok(!JSON.stringify(profili).includes(SENTINELLA))
    assert.equal(m.esecuzione.profili(), m.esecuzione.profili(), 'la seconda richiesta riusa la prima')
  } finally {
    m.pulisci()
  }
})

test('dove sta claude: la variabile, poi il PATH, poi la cartella dell installer', { skip: SOLO_POSIX }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trova-'))
  try {
    fs.mkdirSync(path.join(dir, 'bin'))
    fs.writeFileSync(path.join(dir, 'bin', 'claude'), '#!/bin/sh\n', { mode: 0o755 })
    assert.equal(trovaClaude({ AUTOSTRADA_CLAUDE_BIN: '/altro/claude', PATH: path.join(dir, 'bin') }, dir), '/altro/claude')
    assert.equal(trovaClaude({ PATH: `relativo:${path.join(dir, 'bin')}` }, dir), path.join(dir, 'bin', 'claude'))
    assert.equal(trovaClaude({ PATH: '/non/esiste' }, dir), path.join(dir, '.local', 'bin', 'claude'))
    assert.equal(trovaClaude({}, dir), path.join(dir, '.local', 'bin', 'claude'))
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('una corsa su una copia isolata lavora sulla copia e non sul progetto; le modifiche si vedono e si tengono in un ramo', { skip: SOLO_POSIX }, async () => {
  const m = await mondo({ conCopie: true })
  try {
    const git = repoGit(m.lavoro)
    const dump = path.join(m.radice, 'dump.json')
    const prompt = scenario([{ file: { 'a.txt': 'cambiato\n', 'src/nuovo.txt': 'ciao\n' } }, { attendi: 400 }, { risultato: {} }], { dump })
    const corsa = await m.avvia({ copiaIsolata: true, prompt })
    assert.match(corsa.copia, /^[0-9a-f]{16}$/)
    assert.equal(m.esecuzione.copiaInUso(corsa.copia), true, 'finché la corsa lavora la copia è in uso')
    assert.equal((await finita(m.esecuzione, corsa.id)).stato, 'finita')
    assert.equal(m.esecuzione.copiaInUso(corsa.copia), false)
    assert.equal(m.esecuzione.elenco()[0].copia, corsa.copia)

    const visto = JSON.parse(fs.readFileSync(dump, 'utf8'))
    assert.equal(visto.cwd, path.join(m.radice, 'copie', corsa.copia), 'Claude parte dalla copia')
    assert.match(visto.argv[visto.argv.indexOf('--append-system-prompt') + 1], /copia isolata/)
    const radiceCopie = path.join(m.radice, 'copie')
    assert.deepEqual(visto.impostazioni.sandbox.filesystem.allowRead, [path.join(radiceCopie, corsa.copia)], 'si legge solo la propria copia')
    assert.ok(visto.impostazioni.sandbox.filesystem.denyRead.includes(radiceCopie), 'le altre copie e le loro schede restano nascoste')
    assert.equal(visto.env.GIT_CEILING_DIRECTORIES, radiceCopie, 'git non risale fino al repo del progetto')
    assert.equal(fs.readFileSync(path.join(m.lavoro, 'a.txt'), 'utf8'), 'uno\n')
    assert.equal(git('status', '--porcelain'), '', 'il progetto non è stato toccato')

    const cambi = await m.copie.modifiche(corsa.copia)
    assert.deepEqual(cambi.file.map(f => [f.path, f.stato]).sort(), [['a.txt', 'modificato'], ['src/nuovo.txt', 'nuovo']])
    const tenuta = await m.copie.tieni(corsa.copia)
    assert.equal(tenuta.ramo, `autostrada/${corsa.copia}`)
    assert.equal(git('show', `${tenuta.ramo}:src/nuovo.txt`), 'ciao')
    assert.equal(git('rev-parse', '--abbrev-ref', 'HEAD'), 'main')
    assert.equal(git('status', '--porcelain'), '')
    assert.deepEqual(await m.copie.elenco(), [])
  } finally {
    m.pulisci()
  }
})

test('una corsa fermata lascia la copia con quello che aveva fatto', { skip: SOLO_POSIX }, async () => {
  const m = await mondo({ conCopie: true })
  try {
    repoGit(m.lavoro)
    const corsa = await m.avvia({ copiaIsolata: true, prompt: scenario([{ file: { 'fatto.txt': 'a metà\n' } }, { attendi: 60_000 }]) })
    const copia = path.join(m.radice, 'copie', corsa.copia)
    await aspetta(() => fs.existsSync(path.join(copia, 'fatto.txt')), 6000, 'la corsa scrive nella copia')
    assert.equal(m.esecuzione.ferma(corsa.id), true)
    await finita(m.esecuzione, corsa.id)
    assert.equal(m.esecuzione.copiaInUso(corsa.copia), false)
    assert.deepEqual((await m.copie.modifiche(corsa.copia)).file.map(f => [f.path, f.stato]), [['fatto.txt', 'nuovo']])
    assert.equal(fs.existsSync(path.join(m.lavoro, 'fatto.txt')), false)
    await m.copie.scarta(corsa.copia)
    assert.equal(fs.existsSync(copia), false)
  } finally {
    m.pulisci()
  }
})

test('la copia isolata si rifiuta se non si può fare, e allora non parte niente', { skip: SOLO_POSIX }, async () => {
  const m = await mondo({ conCopie: true })
  try {
    await assert.rejects(m.avvia({ copiaIsolata: true }), err => err.status === 409 && /git/.test(err.message))
    assert.deepEqual(m.esecuzione.elenco(), [])
    assert.deepEqual(await m.copie.elenco(), [])
    await assert.rejects(m.avvia({ copiaIsolata: 'sì' }), err => err.status === 400 && /copiaIsolata/.test(err.message))
    repoGit(m.lavoro)
    const normale = await m.avvia({ prompt: scenario([{ risultato: {} }]) })
    assert.equal(normale.copia, null, 'senza chiederla il lavoro è nel progetto')
    assert.equal((await finita(m.esecuzione, normale.id)).stato, 'finita')
    assert.deepEqual(await m.copie.elenco(), [])
  } finally {
    m.pulisci()
  }
})

test('se le copie stanno in un posto privato la corsa non parte e la copia si toglie', { skip: SOLO_POSIX }, async () => {
  const m = await mondo({ conCopie: true, radiceCopie: path.join('casa', '.config', 'autostrada', 'copie') })
  try {
    repoGit(m.lavoro)
    await assert.rejects(m.avvia({ copiaIsolata: true }), err => err.status === 500 && /AUTOSTRADA_WORKTREES/.test(err.message))
    assert.deepEqual(m.esecuzione.elenco(), [])
    assert.deepEqual(await m.copie.elenco(), [])
  } finally {
    m.pulisci()
  }
})

test('senza il modulo delle copie, chiederne una dà un errore chiaro', { skip: SOLO_POSIX }, async () => {
  const m = await mondo()
  try {
    await assert.rejects(m.avvia({ copiaIsolata: true }), err => err.status === 503 && /copie isolate/.test(err.message))
    assert.deepEqual(m.esecuzione.elenco(), [])
  } finally {
    m.pulisci()
  }
})

test('se claude non parte, la copia si toglie', { skip: SOLO_POSIX }, async () => {
  const m = await mondo({ conCopie: true, claude: path.join(os.tmpdir(), 'non-esiste', 'claude') })
  try {
    repoGit(m.lavoro)
    const corsa = await m.avvia({ copiaIsolata: true })
    const fine = await finita(m.esecuzione, corsa.id)
    assert.equal(fine.stato, 'fallita')
    assert.match(fine.errore, /non riesco ad avviare/)
    await aspetta(async () => (await m.copie.elenco()).length === 0, 4000, 'la copia sparisce')
    assert.equal(m.esecuzione.copiaInUso(corsa.copia), false)
  } finally {
    m.pulisci()
  }
})

test('una corsa finita tiene la copia in uso finché il suo gruppo di processi ha dei membri', { skip: SOLO_POSIX }, async () => {
  const m = await mondo({ conCopie: true })
  const kill = process.kill
  let membri = true
  // Come se, dopo l'uscita di claude, un suo figlio fosse ancora in vita: per chi guarda col segnale 0 il gruppo c'è.
  process.kill = (pid, segnale) => (segnale === 0 && pid < 0 && membri ? true : kill(pid, segnale))
  try {
    repoGit(m.lavoro)
    const corsa = await m.avvia({ copiaIsolata: true, prompt: scenario([{ risultato: {} }]) })
    assert.equal((await finita(m.esecuzione, corsa.id)).stato, 'finita')
    assert.equal(m.esecuzione.copiaInUso(corsa.copia), true, 'un processo del gruppo potrebbe ancora scrivere nella copia')
    membri = false
    assert.equal(m.esecuzione.copiaInUso(corsa.copia), false, 'il gruppo non c\'è più')
    membri = true
    assert.equal(m.esecuzione.copiaInUso(corsa.copia), false, 'una volta morto il gruppo non si guarda più: il suo numero potrebbe essere riusato')
  } finally {
    process.kill = kill
    m.pulisci()
  }
})

test('mentre la copia si crea il posto è occupato e nessuna copia si tiene o si scarta; se fallisce tutto si libera', { skip: SOLO_POSIX }, async () => {
  const richieste = []
  const lenta = {
    crea: () =>
      new Promise((_, rifiuta) => {
        richieste.push(rifiuta)
      }),
    scarta: async () => undefined,
  }
  const m = await mondo({ copie: lenta })
  try {
    assert.equal(m.esecuzione.copiaInUso('0123456789abcdef'), false)
    const tentativi = [1, 2, 3].map(() => m.avvia({ copiaIsolata: true }).catch(err => err))
    await aspetta(() => richieste.length === 3, 6000, 'tre copie in creazione')
    // Con tre corse che stanno partendo non ce n'è per una quarta, con o senza copia.
    await assert.rejects(m.avvia({ copiaIsolata: true }), err => err.status === 429)
    await assert.rejects(m.avvia(), err => err.status === 429)
    assert.equal(m.esecuzione.copiaInUso('0123456789abcdef'), true, 'la scheda di una copia in creazione c\'è prima che i file siano tutti scritti')
    for (const rifiuta of richieste) rifiuta(new HttpError(409, 'copia fallita'))
    for (const esito of await Promise.all(tentativi)) assert.ok(esito instanceof HttpError && esito.status === 409)
    assert.equal(m.esecuzione.copiaInUso('0123456789abcdef'), false)
    assert.deepEqual(m.esecuzione.elenco(), [])
    const dopo = await m.avvia({ prompt: scenario([{ risultato: {} }]) })
    assert.equal((await finita(m.esecuzione, dopo.id)).stato, 'finita', 'i posti riservati sono stati liberati')
  } finally {
    m.pulisci()
  }
})

test('se la cartella del progetto è, nella copia, un collegamento che esce dalla copia, la corsa non parte e la copia si toglie', { skip: SOLO_POSIX }, async () => {
  const m = await mondo({ conCopie: true })
  try {
    const fuori = path.join(m.radice, 'fuori')
    fs.mkdirSync(fuori)
    const sub = path.join(m.lavoro, 'sub')
    fs.symlinkSync(fuori, sub)
    repoGit(m.lavoro)
    // Nell'ultimo commit `sub` è un collegamento; nella cartella di lavoro è una cartella vera, ed è lì che sta il progetto.
    fs.rmSync(sub)
    fs.mkdirSync(sub)
    fs.mkdirSync(path.join(m.radice, 'cervello', 'progetti', 'sub'), { recursive: true })
    fs.writeFileSync(path.join(m.radice, 'cervello', 'progetti', 'sub', 'progetto.md'), `---\nname: sub\ncartella: ${sub}\n---\n# sub\n`)
    await assert.rejects(m.avvia({ copiaIsolata: true, progetto: 'sub' }), err => err.status === 409 && /collegamento/.test(err.message))
    assert.deepEqual(m.esecuzione.elenco(), [])
    assert.deepEqual(await m.copie.elenco(), [])
    assert.equal(m.esecuzione.copiaInUso('0123456789abcdef'), false)
    assert.deepEqual(fs.readdirSync(fuori), [], 'fuori dalla copia non si è toccato niente')
  } finally {
    m.pulisci()
  }
})

const RISERVATO = 'RICHIESTA-RISERVATA-4c1d8e-NON-VA-NEL-REGISTRO'

/** Aspetta che nel registro ci siano `n` corse (si scrive subito dopo la fine, ma non nello stesso istante). */
const nelRegistro = (m, n) => aspetta(async () => ((await m.storico.leggi()).length === n ? m.storico.leggi() : false), 6000, `il registro ha ${n} corse`)

test('ogni corsa finita lascia una riga nel registro: consumi, modello, costo e come è finita, mai il testo della richiesta', { skip: SOLO_POSIX }, async () => {
  const m = await mondo({ conStorico: true })
  try {
    const risultato = {
      result: `ecco ${RISERVATO}`,
      num_turns: 4,
      total_cost_usd: 0.0456,
      session_id: 'sess-abc',
      stop_reason: 'end_turn',
      usage: { input_tokens: 12, output_tokens: 340, cache_creation_input_tokens: 2000, cache_read_input_tokens: 30000 },
      modelUsage: {
        'claude-sonnet-5': { inputTokens: 12, outputTokens: 340, cacheReadInputTokens: 30000, cacheCreationInputTokens: 2000, costUSD: 0.04 },
        'claude-haiku-4-5': { inputTokens: 100, outputTokens: 10, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, costUSD: 0.0056 },
      },
    }
    const { id } = await m.avvia({ agente: 'revisore', prompt: scenario([{ risultato }], { nota: RISERVATO }) })
    const fine = await finita(m.esecuzione, id)
    const [voce] = await nelRegistro(m, 1)
    assert.deepEqual(voce, {
      id,
      inizio: fine.inizio,
      fine: fine.fine,
      agente: 'revisore',
      profilo: 'pizzarouter',
      progetto: 'uno',
      modello: 'claude-sonnet-5-5',
      modelloUsato: 'claude-sonnet-5',
      effort: 'high',
      esito: 'finita',
      errore: '',
      motivoFine: 'end_turn',
      turni: 4,
      costo: 0.0456,
      consumi: { input: 32112, output: 350, cacheLetti: 30000, cacheScritti: 2000 },
      sessione: 'sess-abc',
      copia: false,
      sandbox: true,
    })
    const testo = fs.readFileSync(m.fileStorico, 'utf8')
    assert.ok(!testo.includes(RISERVATO), 'né la richiesta né il risultato entrano nel registro')
    assert.ok(!testo.includes(m.radice), 'nessun percorso del disco entra nel registro')
    assert.ok(!testo.includes(SENTINELLA))
    assert.equal(JSON.parse(testo.trim())['gen_ai.usage.input_tokens'], 32112, 'l ingresso comprende i token della cache, come vuole OpenTelemetry')
    assert.equal(fs.statSync(m.fileStorico).mode & 0o777, 0o600)
  } finally {
    m.pulisci()
  }
})

test('senza modelUsage i consumi vengono da usage; senza niente, nel registro non ci sono consumi', { skip: SOLO_POSIX }, async () => {
  const m = await mondo({ conStorico: true })
  try {
    const a = await m.avvia({ prompt: scenario([{ risultato: { usage: { input_tokens: 5, output_tokens: 7, cache_read_input_tokens: 100 } } }]) })
    await finita(m.esecuzione, a.id)
    const b = await m.avvia({ prompt: scenario([{ risultato: {} }]) })
    await finita(m.esecuzione, b.id)
    const voci = await nelRegistro(m, 2)
    const di = id => voci.find(v => v.id === id)
    assert.deepEqual(di(a.id).consumi, { input: 105, output: 7, cacheLetti: 100, cacheScritti: 0 })
    assert.equal(di(a.id).modelloUsato, '')
    assert.equal(di(b.id).consumi, null)
    assert.equal(di(b.id).costo, 0)
    assert.equal(di(b.id).esito, 'finita')
  } finally {
    m.pulisci()
  }
})

test('nel registro una corsa fermata, una fallita e una senza risultato restano con il loro motivo', { skip: SOLO_POSIX }, async () => {
  const m = await mondo({ conStorico: true })
  try {
    const turni = await m.avvia({ prompt: scenario([{ risultato: { subtype: 'error_max_turns', is_error: true, result: '', num_turns: 30, total_cost_usd: 0.3 } }]) })
    await finita(m.esecuzione, turni.id)
    const limite = await m.avvia({ prompt: scenario([{ limite: Math.floor(Date.now() / 1000) + 3600 }, { risultato: { is_error: true, result: 'You have hit your limit' } }]) })
    await finita(m.esecuzione, limite.id)
    const muta = await m.avvia({ prompt: scenario([{ stderr: `boom ${RISERVATO}` }, { esci: 3 }]) })
    await finita(m.esecuzione, muta.id)
    const ferma = await m.avvia()
    await aspetta(() => m.esecuzione.elenco().find(c => c.id === ferma.id)?.stato === 'in-corso' && m.eventi.some(e => e.agent === `claude:${ferma.id}` && e.kind === 'spawn'), 6000, 'la corsa è partita')
    assert.equal(m.esecuzione.ferma(ferma.id), true)
    await finita(m.esecuzione, ferma.id)

    const voci = await nelRegistro(m, 4)
    const di = id => voci.find(v => v.id === id)
    assert.deepEqual({ esito: di(turni.id).esito, errore: di(turni.id).errore, costo: di(turni.id).costo, turni: di(turni.id).turni }, { esito: 'fallita', errore: 'error_max_turns', costo: 0.3, turni: 30 })
    assert.deepEqual({ esito: di(limite.id).esito, errore: di(limite.id).errore }, { esito: 'fallita', errore: 'rate_limit' })
    assert.deepEqual({ esito: di(muta.id).esito, errore: di(muta.id).errore, consumi: di(muta.id).consumi, costo: di(muta.id).costo }, { esito: 'fallita', errore: 'no_result', consumi: null, costo: null })
    assert.deepEqual({ esito: di(ferma.id).esito, errore: di(ferma.id).errore, consumi: di(ferma.id).consumi }, { esito: 'fermata', errore: 'stopped', consumi: null })
    assert.ok(!fs.readFileSync(m.fileStorico, 'utf8').includes(RISERVATO), 'quello che Claude scrive sull errore non entra nel registro')
  } finally {
    m.pulisci()
  }
})

test('nel registro entrano solo sigle: una frase al posto del tipo di errore o del motivo di fine non si scrive; modelUsage vuoto cede a usage', { skip: SOLO_POSIX }, async () => {
  const m = await mondo({ conStorico: true })
  try {
    const frase = `errore: ${RISERVATO}`
    const a = await m.avvia({ prompt: scenario([{ risultato: { subtype: frase, is_error: true, stop_reason: frase, result: '' } }]) })
    await finita(m.esecuzione, a.id)
    const b = await m.avvia({ prompt: scenario([{ risultato: { modelUsage: { 'claude-sonnet-5': { costUSD: 0.1 } }, usage: { input_tokens: 3, output_tokens: 4 } } }]) })
    await finita(m.esecuzione, b.id)
    const voci = await nelRegistro(m, 2)
    const di = id => voci.find(v => v.id === id)
    assert.deepEqual({ errore: di(a.id).errore, motivoFine: di(a.id).motivoFine }, { errore: 'error', motivoFine: '' })
    assert.deepEqual({ consumi: di(b.id).consumi, modelloUsato: di(b.id).modelloUsato }, { consumi: { input: 3, output: 4, cacheLetti: 0, cacheScritti: 0 }, modelloUsato: 'claude-sonnet-5' })
    assert.ok(!fs.readFileSync(m.fileStorico, 'utf8').includes(RISERVATO))
  } finally {
    m.pulisci()
  }
})

test('una corsa che dura troppo si ricorda come fallita', { skip: SOLO_POSIX }, async () => {
  const m = await mondo({ conStorico: true, tempoMaxMs: 300 })
  try {
    const { id } = await m.avvia()
    assert.equal((await finita(m.esecuzione, id)).stato, 'fallita')
    const [voce] = await nelRegistro(m, 1)
    assert.deepEqual({ esito: voce.esito, errore: voce.errore }, { esito: 'fallita', errore: 'aborted' })
  } finally {
    m.pulisci()
  }
})

test('se il registro non si può scrivere la corsa finisce lo stesso', { skip: SOLO_POSIX }, async () => {
  const m = await mondo({ conStorico: true })
  try {
    fs.mkdirSync(path.dirname(path.dirname(m.fileStorico)), { recursive: true })
    fs.writeFileSync(path.dirname(m.fileStorico), 'sono un file, non la cartella del registro')
    const { id } = await m.avvia({ prompt: scenario([{ risultato: {} }]) })
    assert.equal((await finita(m.esecuzione, id)).stato, 'finita', 'la corsa non risente del registro')
    await aspetta(() => m.storico.errore() !== '', 4000, 'il registro dice che non si scrive')
    assert.deepEqual(await m.storico.leggi(), [])
  } finally {
    m.pulisci()
  }
})

test('senza registro le corse funzionano come prima', { skip: SOLO_POSIX }, async () => {
  const m = await mondo()
  try {
    const { id } = await m.avvia({ prompt: scenario([{ risultato: {} }]) })
    assert.equal((await finita(m.esecuzione, id)).stato, 'finita')
    assert.equal(fs.existsSync(path.dirname(m.fileStorico)), false)
  } finally {
    m.pulisci()
  }
})

test('una corsa può riaprire la copia isolata di quella di prima (solo da dentro, mai dal corpo della richiesta) e ne vede il lavoro', { skip: SOLO_POSIX }, async () => {
  const finite = []
  const m = await mondo({ conCopie: true, alTermine: corsa => finite.push([corsa.id, corsa.stato, corsa.copia]) })
  try {
    repoGit(m.lavoro)
    const prima = await m.avvia({ copiaIsolata: true, prompt: scenario([{ file: { 'a.txt': 'cambiato\n' } }, { risultato: {} }]) })
    assert.equal((await finita(m.esecuzione, prima.id)).stato, 'finita')

    const dump = path.join(m.radice, 'dump2.json')
    const seconda = await m.esecuzione.avvia({ profilo: 'pizzarouter', progetto: 'uno', prompt: scenario([{ risultato: {} }], { dump }) }, { copia: prima.copia })
    assert.equal(seconda.copia, prima.copia, 'la stessa copia, non una nuova')
    assert.equal((await finita(m.esecuzione, seconda.id)).stato, 'finita')
    const visto = JSON.parse(fs.readFileSync(dump, 'utf8'))
    assert.equal(visto.cwd, path.join(m.radice, 'copie', prima.copia))
    assert.equal(fs.readFileSync(path.join(m.radice, 'copie', prima.copia, 'a.txt'), 'utf8'), 'cambiato\n', 'il lavoro della prima corsa c’è')
    assert.equal((await m.copie.elenco()).length, 1)
    assert.deepEqual(finite.map(f => [f[1], f[2]]), [['finita', prima.copia], ['finita', prima.copia]])

    // Dal corpo di una richiesta non si può chiedere una copia che c'è già: serve il ciclo, dentro il server.
    assert.equal((await m.avvia({ copia: prima.copia })).copia, null, 'un campo «copia» nel corpo non fa niente')
    await assert.rejects(m.esecuzione.avvia({ profilo: 'pizzarouter', progetto: 'uno', prompt: senzaFine, copiaIsolata: true }, { copia: prima.copia }), err => err.status === 400)
    // Una copia che non c'è o che non è di quel progetto non si riapre.
    for (const id of ['0000000000000000', 'x', '../x']) {
      await assert.rejects(m.esecuzione.avvia({ profilo: 'pizzarouter', progetto: 'uno', prompt: senzaFine }, { copia: id }), err => err.status === 404, id)
    }
    assert.equal((await m.copie.elenco()).length, 1, 'nessuna copia nuova, nessuna scartata')
  } finally {
    m.pulisci()
  }
})

test('una copia riaperta che sta ancora lavorando non si presta; se la corsa non parte la copia resta (non è sua da scartare)', { skip: SOLO_POSIX }, async () => {
  const m = await mondo({ conCopie: true, attesaCopiaMs: 300 })
  try {
    repoGit(m.lavoro)
    const prima = await m.avvia({ copiaIsolata: true })
    const nuova = () => m.esecuzione.avvia({ profilo: 'pizzarouter', progetto: 'uno', prompt: senzaFine }, { copia: prima.copia })
    const t0 = Date.now()
    await assert.rejects(nuova(), err => err.status === 409 && /sta ancora lavorando/.test(err.message))
    assert.ok(Date.now() - t0 >= 250, 'aspetta un poco prima di rifiutare')
    // Due richieste insieme sulla stessa copia libera: una sola la ottiene.
    m.esecuzione.ferma(prima.id)
    await finita(m.esecuzione, prima.id)
    const esiti = await Promise.allSettled([nuova(), nuova()])
    assert.deepEqual(esiti.map(e => e.status).sort(), ['fulfilled', 'rejected'])
    assert.equal(esiti.find(e => e.status === 'rejected').reason.status, 409)
  } finally {
    m.pulisci()
  }

  // Se la corsa non parte per un errore della richiesta (qui un ragionamento che non esiste), una copia riaperta resta e si libera; una nuova si scarta.
  const storta = await mondo({ conCopie: true })
  try {
    repoGit(storta.lavoro)
    const copia = await storta.copie.crea({ progetto: 'uno', cartella: storta.lavoro, attivita: 'x' })
    await assert.rejects(storta.esecuzione.avvia({ profilo: 'pizzarouter', progetto: 'uno', prompt: senzaFine, effort: 'turbo' }, { copia: copia.meta.id }), err => err.status === 400 && /effort/.test(err.message))
    assert.deepEqual((await storta.copie.elenco()).map(c => c.id), [copia.meta.id], 'la copia riaperta resta')
    assert.equal(storta.esecuzione.copiaInUso(copia.meta.id), false, 'e non resta prenotata')
    await assert.rejects(storta.avvia({ copiaIsolata: true, effort: 'turbo' }), err => err.status === 400)
    assert.deepEqual((await storta.copie.elenco()).map(c => c.id), [copia.meta.id], 'quella nuova, mai partita, non resta')
  } finally {
    storta.pulisci()
  }

  // Con un claude che non parte, una copia nuova si scarta e una riaperta no.
  const guasto = await mondo({ conCopie: true, claude: '/non/esiste/claude' })
  try {
    repoGit(guasto.lavoro)
    const copia = await guasto.copie.crea({ progetto: 'uno', cartella: guasto.lavoro, attivita: 'x' })
    const corsa = await guasto.esecuzione.avvia({ profilo: 'pizzarouter', progetto: 'uno', prompt: senzaFine }, { copia: copia.meta.id })
    assert.equal((await finita(guasto.esecuzione, corsa.id)).stato, 'fallita')
    await new Promise(resolve => setTimeout(resolve, 300))
    assert.deepEqual((await guasto.copie.elenco()).map(c => c.id), [copia.meta.id], 'la copia di prima resta')
    const nuovaCopia = await guasto.avvia({ copiaIsolata: true })
    assert.equal((await finita(guasto.esecuzione, nuovaCopia.id)).stato, 'fallita')
    await aspetta(async () => (await guasto.copie.elenco()).length === 1, 4000, 'la copia nuova, mai partita, si scarta')
  } finally {
    guasto.pulisci()
  }
})

test('chi aspetta la fine di una corsa la trova dopo che avvia è tornata, anche se il processo non parte', { skip: SOLO_POSIX }, async () => {
  const ordine = []
  const m = await mondo({ claude: '/non/esiste/claude', alTermine: corsa => ordine.push(`fine:${corsa.stato}`) })
  try {
    const corsa = await m.avvia()
    ordine.push('avviata')
    await aspetta(() => ordine.length === 2, 3000, 'la fine')
    assert.deepEqual(ordine, ['avviata', 'fine:fallita'], corsa.id)
  } finally {
    m.pulisci()
  }
})

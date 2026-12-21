// Le corse su Windows nativo, dove il sandbox di Claude Code non esiste: partono solo con il consenso scritto in `corse.json`, senza
// blocco `sandbox`, con i posti privati negati e il consenso per ogni comando. Windows si prova da Linux con un sistema finto; su
// Linux niente cambia (il confronto è con un'istantanea generata prima della modifica: test/fixtures/impostazioni-linux.json).
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import { HttpError } from '../mod/server/brain-files.ts'
import { createEsecuzione } from '../mod/server/esecuzione.ts'
import { ambiente, costruisciLancio, impostazioni, risolviProfilo, SENZA_SANDBOX_RICHIESTO } from '../mod/server/lancio.ts'
import { cambiaModalita, leggiModalita, salvaModalita } from '../mod/server/modalita.ts'
import { creaPiattaforma, piattaforma } from '../mod/server/piattaforma.ts'
import { createApprovals } from '../mod/server/approvazioni.ts'
import { createStorico } from '../mod/server/storico.ts'

const SOLO_POSIX = process.platform === 'win32' && 'presuppone Linux: permessi 0o600, FIFO, socket Unix o script #!/bin/sh'

const FALSO = path.join(import.meta.dirname, 'fixtures', 'falso-claude.mjs')
fs.chmodSync(FALSO, 0o755)

const windows = creaPiattaforma({
  os: { platform: () => 'win32', homedir: () => 'C:\\Users\\sasha', tmpdir: () => 'C:\\Temp', userInfo: () => ({ username: 'sasha' }), devNull: 'NUL' },
  env: { LOCALAPPDATA: 'C:\\Users\\sasha\\AppData\\Local', APPDATA: 'C:\\Users\\sasha\\AppData\\Roaming' },
})
const doveWin = (extra = {}) => ({
  home: 'C:\\Users\\sasha',
  configurazioni: 'C:\\Users\\sasha\\.config\\autostrada\\claude',
  segreti: 'C:\\Users\\sasha\\.config\\opencode\\secrets',
  runtime: 'C:\\Users\\sasha\\AppData\\Local\\autostrada\\run',
  nascosti: ['C:\\Users\\sasha\\AppData\\Local\\autostrada\\run\\approva.sock'],
  piattaforma: windows,
  ...extra,
})
const hookWin = { node: 'C:\\Program Files\\nodejs\\node.exe', script: 'C:\\sito\\approva-hook.mjs', socket: '\\\\.\\pipe\\autostrada-approva', run: 'abc123' }
const impostazioniWin = (profilo = 'pizzarouter', dove = doveWin(), senzaSandbox = true) => impostazioni(risolviProfilo(profilo, dove), dove, hookWin, ['C:\\Users\\sasha\\.claude\\cervello\\progetti\\uno'], undefined, senzaSandbox)

test('Windows: niente blocco sandbox; i posti privati si negano a Read, Edit, Bash e PowerShell; ogni strumento chiede il consenso', () => {
  const s = impostazioniWin()
  assert.equal('sandbox' in s, false)
  const { deny, ask } = s.permissions
  for (const voce of ['.ssh', '.aws', '.gnupg', '.config/opencode/secrets', 'AppData/Roaming/Microsoft/Credentials', 'AppData/Local/Google/Chrome', 'AppData/Local/autostrada/run', '.claude/.credentials.json', '.claude/projects']) {
    for (const strumento of ['Read', 'Edit']) {
      assert.ok(deny.includes(`${strumento}(//c/Users/sasha/${voce})`), `${strumento} ${voce}`)
      assert.ok(deny.includes(`${strumento}(//c/Users/sasha/${voce}/**)`), `${strumento} ${voce}/**`)
    }
  }
  assert.ok(deny.includes('Edit(//c/Users/sasha/.claude/settings.json)'), 'le impostazioni di Claude non si cambiano')
  assert.ok(deny.includes('Edit(//c/Users/sasha/Documents/PowerShell)'), 'né il profilo della shell')
  assert.ok(deny.includes('Read(//c/Users/sasha/.claude/settings.json)') && deny.includes('Read(//c/Users/sasha/.claude/settings.local.json)'), 'le impostazioni di Claude (con il blocco env) non si leggono')
  assert.ok(deny.includes('Bash(*.ssh*)') && deny.includes('PowerShell(*.ssh*)'), 'le regole dei comandi vanno in coppia')
  assert.ok(deny.includes('Bash(*.config*opencode*secrets*)') && deny.includes('PowerShell(*.config*opencode*secrets*)'))
  assert.ok(deny.includes('Read(**/.env)'))
  assert.equal(deny.filter(r => r.startsWith('Bash(')).length, deny.filter(r => r.startsWith('PowerShell(')).length)
  assert.ok(deny.every(r => !r.includes('\\')), 'le regole di percorso non hanno barre rovesciate')
  assert.ok(deny.every(r => r !== 'Bash(**)' && r !== 'Bash(*)' && r !== 'Bash(**)' && !/^(Bash|PowerShell)\(\*+\)$/.test(r)), 'nessuna regola nega ogni comando')
  assert.deepEqual(ask, ['Bash', 'PowerShell', 'Edit', 'Write', 'NotebookEdit', 'WebFetch', 'WebSearch'])
  assert.equal(s.permissions.defaultMode, 'default')
  assert.deepEqual(s.permissions.additionalDirectories, ['C:\\Users\\sasha\\.claude\\cervello\\progetti\\uno'])
})

test('Windows: il file del token, ovunque stia, non si legge né si modifica', () => {
  const dove = doveWin()
  const tokenFile = 'D:\\Altrove\\autostrada-approva.token'
  const { deny } = impostazioni(risolviProfilo('pizzarouter', dove), dove, { ...hookWin, tokenFile }, [], undefined, true).permissions
  assert.ok(deny.includes('Read(//d/Altrove/autostrada-approva.token)') && deny.includes('Edit(//d/Altrove/autostrada-approva.token)'))
  assert.ok(deny.includes('Bash(*Altrove*autostrada-approva.token*)'))
})

test('Windows: l\'hook delle approvazioni copre ogni strumento con la forma senza shell, e apiKeyHelper usa type con le virgolette', () => {
  const s = impostazioniWin()
  const [regola] = s.hooks.PermissionRequest
  assert.equal(regola.matcher, '*')
  const [hook] = regola.hooks
  assert.equal(hook.command, hookWin.node)
  assert.deepEqual(hook.args.slice(0, 3), [hookWin.script, '--socket', hookWin.socket])
  assert.equal(hook.onFailure, 'block')
  assert.equal(s.apiKeyHelper, 'type "C:\\Users\\sasha\\.config\\opencode\\secrets\\pizzarouter.key"')
  assert.equal('apiKeyHelper' in impostazioniWin('abbonamento'), false)
})

test('Windows: un file della chiave con caratteri che cmd leggerebbe in un altro modo non passa', () => {
  for (const segreti of ['C:\\Users\\sa"sha\\s', 'C:\\Users\\%USERPROFILE%\\s', 'C:\\Users\\a^b\\s', 'C:\\Users\\a&calc\\s', 'C:\\Users\\a|b\\s', 'C:\\Users\\a<b\\s', 'C:\\Users\\a!b\\s', 'C:\\Users\\a:flusso\\s', 'relativo\\s', '\\\\server\\share\\s']) {
    const dove = doveWin({ segreti })
    assert.throws(() => impostazioniWin('pizzarouter', dove), err => err instanceof HttpError && err.status === 409 && /cmd/.test(err.message), segreti)
  }
  assert.doesNotThrow(() => impostazioniWin('pizzarouter', doveWin({ segreti: 'D:\\Dati utente\\chiavi' })))
})

test('Windows: senza il consenso non si genera niente (il messaggio dice cosa fare); con il consenso sì', () => {
  const dove = doveWin()
  assert.throws(
    () => impostazioniWin('pizzarouter', dove, false),
    err => err instanceof HttpError && err.status === 409 && err.message === 'su Windows le corse richiedono la modalità senza sandbox (Corse → impostazioni) oppure WSL2',
  )
  assert.equal(SENZA_SANDBOX_RICHIESTO, 'su Windows le corse richiedono la modalità senza sandbox (Corse → impostazioni) oppure WSL2')
  assert.throws(() => costruisciLancio({ profilo: 'pizzarouter', modello: 'sonnet', maxTurni: 5, maxSpesa: 1, contesto: 'c' }, dove, hookWin, {}), /modalità senza sandbox/)
  const lancio = costruisciLancio({ profilo: 'pizzarouter', modello: 'sonnet', maxTurni: 5, maxSpesa: 1, contesto: 'c', senzaSandbox: true }, dove, hookWin, {})
  assert.equal('sandbox' in JSON.parse(lancio.argv[lancio.argv.indexOf('--settings') + 1]), false)
})

test('Windows: nell\'ambiente passa quello che serve a un programma per partire, e nient\'altro', () => {
  const base = { Path: 'C:\\Windows', PATHEXT: '.EXE', SystemRoot: 'C:\\Windows', TEMP: 'C:\\Temp', USERPROFILE: 'C:\\Users\\sasha', ANTHROPIC_API_KEY: 'x', GITHUB_TOKEN: 'y', CLAUDE_CODE_GIT_BASH_PATH: 'C:\\Git\\bin\\bash.exe' }
  const env = ambiente(risolviProfilo('pizzarouter', doveWin()), base, windows)
  assert.equal(env.PATH, 'C:\\Windows', 'Path si legge anche con un\'altra maiuscola')
  assert.deepEqual([env.PATHEXT, env.SystemRoot, env.TEMP, env.USERPROFILE, env.CLAUDE_CODE_GIT_BASH_PATH], ['.EXE', 'C:\\Windows', 'C:\\Temp', 'C:\\Users\\sasha', 'C:\\Git\\bin\\bash.exe'])
  assert.equal(env.GITHUB_TOKEN, undefined)
  assert.notEqual(env.ANTHROPIC_API_KEY, 'x')
  assert.equal(env.LANG, undefined, 'su Windows non si inventa una lingua POSIX')
})

test('Linux: le impostazioni e il lancio sono identici a prima, anche con il consenso senza sandbox', { skip: SOLO_POSIX }, async () => {
  const istantanea = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'fixtures', 'impostazioni-linux.json'), 'utf8'))
  const dove = { home: '/home/prova', configurazioni: '/home/prova/.config/autostrada/claude', segreti: '/home/prova/.config/opencode/secrets', runtime: '/run/user/1000', nascosti: ['/run/user/1000/a.sock', '/run/user/1000/b.sock'] }
  const hook = { node: '/usr/bin/node', script: '/sito/approva-hook.mjs', socket: '/run/user/1000/approva.sock', run: 'abc123' }
  const copia = { radice: '/home/prova/.local/share/autostrada/worktrees', cartella: '/home/prova/.local/share/autostrada/worktrees/c1/proj' }
  const lettura = ['/home/prova/.claude/cervello/progetti/uno']
  const base = { PATH: '/usr/bin:/bin', HOME: '/home/prova', USER: 'p', LANG: 'it_IT.UTF-8', ANTHROPIC_API_KEY: 'x', CLAUDE_CODE_FOO: '1', SHELL: '/bin/zsh', TMPDIR: '/tmp', USERPROFILE: 'C:\\x', ComSpec: 'cmd' }
  for (const senzaSandbox of [false, true]) {
    const fatto = {}
    for (const profilo of ['abbonamento', 'pizzarouter']) {
      const acc = risolviProfilo(profilo, dove)
      fatto[`${profilo}/semplice`] = impostazioni(acc, dove, hook, [], undefined, senzaSandbox)
      fatto[`${profilo}/lettura+copia`] = impostazioni(acc, dove, { ...hook, tokenFile: '/run/user/1000/t.token' }, lettura, copia, senzaSandbox)
    }
    fatto.lancio = costruisciLancio({ profilo: 'pizzarouter', modello: 'sonnet', maxTurni: 10, maxSpesa: 1, lettura, copia, contesto: 'ctx', senzaSandbox }, dove, hook, base)
    fatto.ambiente = ambiente(risolviProfilo('abbonamento', dove), base)
    assert.deepEqual(JSON.parse(JSON.stringify(fatto)), istantanea, `senzaSandbox=${senzaSandbox}`)
    assert.equal(fatto['pizzarouter/semplice'].sandbox.enabled, true)
    assert.equal('ask' in fatto['pizzarouter/semplice'].permissions, false)
  }
})

// ---------- Il file con il consenso ----------

const cervello = () => fs.mkdtempSync(path.join(os.tmpdir(), 'modalita-'))

test('la modalità: senza file è spenta, il file è privato, con etag, e un file storto vale come spento', { skip: SOLO_POSIX }, async () => {
  const brain = cervello()
  try {
    const prima = await leggiModalita(brain)
    assert.equal(prima.senzaSandbox, false)
    const salvata = await salvaModalita(brain, { senzaSandbox: true }, prima.etag)
    assert.equal(salvata.senzaSandbox, true)
    const file = path.join(brain, 'sistema', 'corse.json')
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { senzaSandbox: true })
    assert.equal(fs.statSync(file).mode & 0o777, 0o600)
    await assert.rejects(salvaModalita(brain, { senzaSandbox: false }, prima.etag), err => err instanceof HttpError && err.status === 409, 'un etag vecchio non passa')
    await assert.rejects(salvaModalita(brain, { senzaSandbox: false }, undefined), err => err instanceof HttpError && err.status === 400)
    await assert.rejects(salvaModalita(brain, { senzaSandbox: 'si' }, salvata.etag), err => err instanceof HttpError && err.status === 400)
    await assert.rejects(salvaModalita(brain, { senzaSandbox: true, altro: 1 }, salvata.etag), err => err instanceof HttpError && err.status === 400)
    for (const storto of ['non json', '{"senzaSandbox":"true"}', '{"senzaSandbox":true,"x":1}', '[]']) {
      fs.writeFileSync(file, storto)
      const letta = await leggiModalita(brain)
      assert.equal(letta.senzaSandbox, false, storto)
      assert.match(letta.avviso ?? '', /sandbox/)
    }
  } finally {
    fs.rmSync(brain, { recursive: true, force: true })
  }
})

test('la rotta di salvataggio: dove il sandbox c\'è rifiuta e non scrive; su Windows salva con etag', async () => {
  const brain = cervello()
  try {
    const { etag } = await leggiModalita(brain)
    await assert.rejects(cambiaModalita(brain, { sandboxDisponibile: true }, { senzaSandbox: true, etag }), err => err instanceof HttpError && err.status === 409 && /sempre obbligatorio/.test(err.message))
    assert.equal(fs.existsSync(path.join(brain, 'sistema', 'corse.json')), false)
    await assert.rejects(cambiaModalita(brain, { sandboxDisponibile: false }, { senzaSandbox: true, etag: 'vecchio' }), err => err instanceof HttpError && err.status === 409)
    assert.equal((await cambiaModalita(brain, { sandboxDisponibile: false }, { senzaSandbox: true, etag })).senzaSandbox, true)
  } finally {
    fs.rmSync(brain, { recursive: true, force: true })
  }
})

// ---------- La corsa ----------

/** Una casa e un cervello finti; `piattaformaFinta` è il sistema che le corse vedono (senza sandbox = come Windows, con i percorsi di Linux). */
function corsa(piattaformaFinta) {
  const radice = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'senzasb-')))
  const casa = path.join(radice, 'casa')
  const brain = path.join(radice, 'cervello')
  const segreti = path.join(casa, '.config', 'opencode', 'secrets')
  const lavoro = path.join(casa, 'progetti', 'uno')
  for (const dir of [segreti, lavoro, path.join(casa, 'run'), path.join(radice, 'claude', 'agents'), path.join(brain, 'sistema'), path.join(brain, 'progetti', 'uno')]) fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(segreti, 'pizzarouter.key'), 'chiave\n', { mode: 0o600 })
  fs.writeFileSync(path.join(brain, 'progetti', 'uno', 'progetto.md'), `---\nname: uno\ncartella: ${lavoro}\n---\n# uno\n`)
  const socket = path.join(casa, 'run', 'a.sock')
  const dove = { home: casa, configurazioni: path.join(casa, '.config', 'autostrada', 'claude'), segreti, runtime: path.join(casa, 'run'), nascosti: [socket], piattaforma: piattaformaFinta }
  const esecuzione = createEsecuzione({
    claude: FALSO,
    dove,
    base: { PATH: process.env.PATH, HOME: casa },
    socket,
    approvals: createApprovals({ ttlMs: 10_000 }),
    brain,
    claudeDir: path.join(radice, 'claude'),
    storico: createStorico({ file: path.join(brain, '.storico', 'corse.jsonl') }),
    onEvent: () => undefined,
    onChange: () => undefined,
  })
  return {
    radice,
    brain,
    esecuzione,
    avvia: body => esecuzione.avvia({ profilo: 'pizzarouter', progetto: 'uno', prompt: JSON.stringify({ passi: [{ risultato: { result: 'ok', num_turns: 1, total_cost_usd: 0.01 } }], dump: path.join(radice, 'dump.json') }), ...body }),
    consenso: valore => fs.writeFileSync(path.join(brain, 'sistema', 'corse.json'), JSON.stringify({ senzaSandbox: valore })),
    pulisci: () => {
      esecuzione.fermaTutte()
      esecuzione.chiudi()
      fs.rmSync(radice, { recursive: true, force: true })
    },
  }
}
const aspetta = async (condizione, ms = 8000) => {
  const limite = Date.now() + ms
  for (;;) {
    const valore = await condizione()
    if (valore) return valore
    assert.ok(Date.now() < limite, 'tempo scaduto')
    await new Promise(resolve => setTimeout(resolve, 15))
  }
}
const senzaSandboxDisponibile = { ...piattaforma, sandboxDisponibile: false }

test('senza sandbox disponibile e senza il consenso la corsa non parte, e il messaggio dice cosa fare', { skip: SOLO_POSIX }, async () => {
  const m = corsa(senzaSandboxDisponibile)
  await m.esecuzione.ascolta()
  try {
    await assert.rejects(m.avvia(), err => err instanceof HttpError && err.status === 409 && err.message === SENZA_SANDBOX_RICHIESTO)
    m.consenso(false)
    await assert.rejects(m.avvia(), err => err instanceof HttpError && err.message === SENZA_SANDBOX_RICHIESTO)
    assert.deepEqual(m.esecuzione.elenco(), [])
  } finally {
    m.pulisci()
  }
})

test('con il consenso la corsa parte senza blocco sandbox, senza sandbox nell\'init, e lo storico lo ricorda', { skip: SOLO_POSIX }, async () => {
  const m = corsa(senzaSandboxDisponibile)
  await m.esecuzione.ascolta()
  try {
    m.consenso(true)
    const { id, sandbox } = await m.avvia()
    assert.equal(sandbox, false)
    const fine = await aspetta(() => m.esecuzione.elenco().find(c => c.id === id && c.stato !== 'in-corso'))
    assert.equal(fine.stato, 'finita', fine.errore)
    const visto = JSON.parse(fs.readFileSync(path.join(m.radice, 'dump.json'), 'utf8'))
    assert.equal('sandbox' in visto.impostazioni, false)
    assert.deepEqual(visto.impostazioni.permissions.ask, ['Bash', 'PowerShell', 'Edit', 'Write', 'NotebookEdit', 'WebFetch', 'WebSearch'])
    assert.ok(visto.impostazioni.permissions.deny.some(r => r.startsWith('Read(') && r.endsWith('/.ssh)')))
  } finally {
    m.pulisci()
  }
})

test('con il sandbox disponibile (Linux) il consenso scritto nel file non conta: il sandbox resta acceso e obbligatorio', { skip: SOLO_POSIX }, async () => {
  const m = corsa(piattaforma)
  await m.esecuzione.ascolta()
  try {
    m.consenso(true)
    const { id, sandbox } = await m.avvia()
    assert.equal(sandbox, true)
    const fine = await aspetta(() => m.esecuzione.elenco().find(c => c.id === id && c.stato !== 'in-corso'))
    assert.equal(fine.stato, 'finita', fine.errore)
    const visto = JSON.parse(fs.readFileSync(path.join(m.radice, 'dump.json'), 'utf8'))
    assert.equal(visto.impostazioni.sandbox.enabled, true)
    assert.equal('ask' in visto.impostazioni.permissions, false)
    const senza = await m.avvia({ prompt: JSON.stringify({ passi: [{ attendi: 60_000 }], init: { sandbox_enabled: false } }) })
    const fallita = await aspetta(() => m.esecuzione.elenco().find(c => c.id === senza.id && c.stato !== 'in-corso'))
    assert.equal(fallita.stato, 'fallita')
    assert.match(fallita.errore, /sandbox/)
  } finally {
    m.pulisci()
  }
})

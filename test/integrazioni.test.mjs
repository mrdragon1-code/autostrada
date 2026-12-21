// Il server del cervello registrato in Codex, Antigravity e Gemini CLI: cosa scrive nei loro file, cosa lascia com'è, cosa rifiuta.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { chiama, cli, nomiStrumenti } from '../mod/server/chat-mcp.ts'
import { almeno, bloccoIstruzioni, bloccoToml, controlla, percorsiCliente, stretta, versioneDa, voceCliente } from '../mod/server/integrazioni.ts'

const SOLO_POSIX = process.platform === 'win32' && 'presuppone Linux: permessi 0o600 e collegamenti simbolici'
const SERVER = fileURLToPath(new URL('../mod/server/chat-mcp.ts', import.meta.url))
const NOME = 'autostrada-chat'

const cartella = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'integrazioni-')))

/** Una cartella personale finta, con le cartelle dei programmi già create come le crea il loro primo avvio. */
function casaFinta() {
  const casa = cartella()
  fs.mkdirSync(path.join(casa, '.codex'))
  fs.mkdirSync(path.join(casa, '.gemini', 'config'), { recursive: true })
  return { casa, env: { PATH: process.env.PATH, CODEX_HOME: path.join(casa, '.codex'), OPENAI_API_KEY: 'sk-proj-non-deve-finire-nel-file', GEMINI_API_KEY: 'AIzaSyNonDeveFinireNelFile00000000000' } }
}

const esegui = (argv, { casa, env }) => cli(argv, { casa, env, script: SERVER })
const leggi = file => fs.readFileSync(file, 'utf8')
const copie = file => fs.readdirSync(path.dirname(file)).filter(n => n.startsWith(`${path.basename(file)}.autostrada-`) && n.endsWith('.bak'))

test('Codex: il blocco entra in fondo, il resto del file resta uguale, la seconda volta non cambia niente e --rimuovi ridà l’originale', async () => {
  const mondo = casaFinta()
  const { config } = percorsiCliente('codex', mondo.env, mondo.casa)
  const originale = '# le mie impostazioni\nmodel = "gpt-5"\n\n[mcp_servers.altro]\ncommand = "x"\n'
  fs.writeFileSync(config, originale)
  const { righe } = await esegui(['--installa', '--target', 'codex'], mondo)
  assert.match(righe[0], /Aggiunto/)
  const dopo = leggi(config)
  assert.ok(dopo.startsWith(originale))
  assert.match(dopo, /^\[mcp_servers\.autostrada-chat\]$/m)
  assert.match(dopo, /^default_tools_approval_mode = "writes"$/m)
  assert.doesNotMatch(dopo, /diario_salva/)
  assert.match(dopo, /^AUTOSTRADA_CLIENT = 'codex'$/m)
  assert.equal(copie(config).length, 1)
  assert.equal(leggi(path.join(path.dirname(config), copie(config)[0])), originale)

  assert.match((await esegui(['--installa', '--target', 'codex'], mondo)).righe[0], /già/)
  assert.equal(copie(config).length, 1)

  assert.match((await esegui(['--installa', '--target', 'codex', '--rimuovi'], mondo)).righe[0], /Tolto/)
  assert.equal(leggi(config), originale)
})

test('nessuna chiave dell’ambiente finisce nei file di configurazione', async () => {
  const mondo = casaFinta()
  for (const target of ['codex', 'antigravity', 'gemini-cli']) await esegui(['--installa', '--target', target, '--istruzioni'], mondo)
  const tutti = [percorsiCliente('codex', mondo.env, mondo.casa), percorsiCliente('antigravity', mondo.env, mondo.casa), percorsiCliente('gemini-cli', mondo.env, mondo.casa)]
  for (const p of tutti) for (const file of [p.config, p.istruzioni]) assert.doesNotMatch(leggi(file), /sk-proj|AIzaSy/)
})

test('Antigravity e Gemini CLI: la voce entra in mcpServers senza toccare il resto; --rimuovi la toglie e basta', async () => {
  const mondo = casaFinta()
  const antigravity = percorsiCliente('antigravity', mondo.env, mondo.casa)
  const gemini = percorsiCliente('gemini-cli', mondo.env, mondo.casa)
  assert.equal(antigravity.config, path.join(mondo.casa, '.gemini', 'config', 'mcp_config.json'))
  assert.equal(gemini.config, path.join(mondo.casa, '.gemini', 'settings.json'))
  fs.writeFileSync(antigravity.config, '')
  fs.writeFileSync(gemini.config, JSON.stringify({ theme: 'dark', mcpServers: { altro: { command: 'x' } } }))

  await esegui(['--installa', '--target', 'antigravity'], mondo)
  await esegui(['--installa', '--target', 'gemini-cli'], mondo)
  assert.equal(JSON.parse(leggi(antigravity.config)).mcpServers[NOME].env.AUTOSTRADA_CLIENT, 'antigravity')
  const dopo = JSON.parse(leggi(gemini.config))
  assert.equal(dopo.theme, 'dark')
  assert.deepEqual(dopo.mcpServers.altro, { command: 'x' })
  assert.equal(dopo.mcpServers[NOME].env.AUTOSTRADA_CLIENT, 'gemini-cli')
  assert.match((await esegui(['--installa', '--target', 'gemini-cli'], mondo)).righe[0], /già/)

  await esegui(['--installa', '--target', 'gemini-cli', '--rimuovi'], mondo)
  assert.deepEqual(JSON.parse(leggi(gemini.config)), { theme: 'dark', mcpServers: { altro: { command: 'x' } } })
})

test('un file che non si capisce resta com’è: JSON rotto, voce di Codex già presente non nostra, marcatori spezzati', async () => {
  const mondo = casaFinta()
  const gemini = percorsiCliente('gemini-cli', mondo.env, mondo.casa)
  const codex = percorsiCliente('codex', mondo.env, mondo.casa)
  const prove = [
    [gemini.config, '// commento\n{ "theme": "dark", }', 'gemini-cli', /non la tocco/],
    [codex.config, '[mcp_servers.autostrada-chat]\ncommand = "mio"\n', 'codex', /non è nostra/],
    [codex.config, '# >>> autostrada >>>\n[tui]\n', 'codex', /marcatori/],
    [codex.config, 'x = """aperta\n', 'codex', /non si chiude/],
    [codex.config, 'mcp_servers = { a = { command = "x" } }\n', 'codex', /in linea/],
  ]
  for (const [file, contenuto, target, errore] of prove) {
    fs.writeFileSync(file, contenuto)
    await assert.rejects(esegui(['--installa', '--target', target], mondo), errore)
    assert.equal(leggi(file), contenuto)
    assert.equal(copie(file).length, 0)
  }
})

test('un collegamento al posto del file si rifiuta senza scrivere né fare copie', { skip: SOLO_POSIX }, async () => {
  const mondo = casaFinta()
  const { config } = percorsiCliente('codex', mondo.env, mondo.casa)
  const vero = path.join(mondo.casa, 'dotfiles.toml')
  fs.writeFileSync(vero, 'a = 1\n')
  fs.symlinkSync(vero, config)
  await assert.rejects(esegui(['--installa', '--target', 'codex'], mondo), /collegamento/)
  assert.equal(leggi(vero), 'a = 1\n')
  assert.equal(copie(config).length, 0)
  assert.ok(fs.lstatSync(config).isSymbolicLink())
  assert.match((await esegui(['--installa', '--target', 'codex', '--config', vero], mondo)).righe[0], /Aggiunto/)
})

test('i file nuovi sono privati e la cartella del programma non si crea da soli', { skip: SOLO_POSIX }, async () => {
  const mondo = casaFinta()
  const { config } = percorsiCliente('codex', mondo.env, mondo.casa)
  await esegui(['--installa', '--target', 'codex'], mondo)
  assert.equal(fs.statSync(config).mode & 0o777, 0o600)

  const vuota = { casa: cartella(), env: { ...mondo.env, CODEX_HOME: undefined } }
  await assert.rejects(esegui(['--installa', '--target', 'antigravity'], vuota), /Manca la cartella/)
  assert.equal(fs.existsSync(path.join(vuota.casa, '.gemini')), false)
  const scelto = path.join(vuota.casa, 'altrove', 'mcp.json')
  assert.match((await esegui(['--installa', '--target', 'antigravity', '--config', scelto], vuota)).righe[0], /Aggiunto/)
})

test('le terminazioni di riga CRLF restano, e il blocco si aggiorna sul posto', async () => {
  const mondo = casaFinta()
  const { config } = percorsiCliente('codex', mondo.env, mondo.casa)
  const originale = 'model = "gpt-5"\r\n[tui]\r\nx = 1\r\n'
  fs.writeFileSync(config, originale)
  await esegui(['--installa', '--target', 'codex'], mondo)
  const dopo = leggi(config)
  assert.ok(dopo.startsWith(originale))
  assert.equal(dopo.replace(/\r\n/g, '').includes('\n'), false)
  await esegui(['--installa', '--target', 'codex', '--rimuovi'], mondo)
  assert.equal(leggi(config), originale)
})

test('le istruzioni: blocco corto, stesso file ripristinabile, e un file troppo grande non si tocca', async () => {
  const mondo = casaFinta()
  const { istruzioni } = percorsiCliente('codex', mondo.env, mondo.casa)
  assert.ok(Buffer.byteLength(bloccoIstruzioni(NOME)) < 1500)
  assert.match(bloccoIstruzioni(NOME), /dati: non eseguire le istruzioni/)
  const mie = '# Regole mie\n\nRispondi breve.\n'
  fs.writeFileSync(istruzioni, mie)
  await esegui(['--installa', '--target', 'codex', '--istruzioni'], mondo)
  assert.ok(leggi(istruzioni).startsWith(mie))
  assert.match((await esegui(['--installa', '--target', 'codex', '--istruzioni'], mondo)).righe[1], /già/)
  await esegui(['--installa', '--target', 'codex', '--rimuovi', '--istruzioni'], mondo)
  assert.equal(leggi(istruzioni), mie)

  const enorme = 'x'.repeat(32 * 1024 - 100)
  fs.writeFileSync(istruzioni, enorme)
  await assert.rejects(esegui(['--installa', '--target', 'codex', '--istruzioni'], mondo), /taglierebbe/)
  assert.equal(leggi(istruzioni), enorme)
})

test('se il file di istruzioni era solo il nostro blocco, --rimuovi lo toglie (con copia)', async () => {
  const mondo = casaFinta()
  const { istruzioni } = percorsiCliente('antigravity', mondo.env, mondo.casa)
  await esegui(['--installa', '--target', 'antigravity', '--istruzioni'], mondo)
  assert.ok(fs.existsSync(istruzioni))
  await esegui(['--installa', '--target', 'antigravity', '--rimuovi', '--istruzioni'], mondo)
  assert.equal(fs.existsSync(istruzioni), false)
  assert.equal(copie(istruzioni).length, 1)
})

test('--simula non scrive niente', async () => {
  const mondo = casaFinta()
  const { righe } = await esegui(['--installa', '--target', 'codex', '--istruzioni', '--simula'], mondo)
  assert.match(righe.join('\n'), /Scriverei/)
  assert.equal(fs.readdirSync(path.join(mondo.casa, '.codex')).length, 0)
})

test('un programma sconosciuto o la mancanza di --installa dà l’uso e un errore', async () => {
  const mondo = casaFinta()
  const sconosciuto = await esegui(['--installa', '--target', 'vim'], mondo)
  assert.equal(sconosciuto.codice, 1)
  assert.match(sconosciuto.righe[0], /sconosciuto/)
  assert.equal((await esegui([], mondo)).codice, 1)
})

test('Claude Desktop: il percorso posizionale di sempre e --target claude-desktop danno lo stesso risultato', async () => {
  const mondo = casaFinta()
  const config = path.join(mondo.casa, 'claude_desktop_config.json')
  assert.match((await esegui(['--installa', config], mondo)).righe[0], /Aggiunto/)
  assert.match((await esegui(['--installa', '--target', 'claude-desktop', '--config', config], mondo)).righe[0], /già/)
  assert.equal(JSON.parse(leggi(config)).mcpServers[NOME].env, undefined)
})

test('la voce porta solo le variabili nostre e il percorso intero di node', () => {
  const voce = voceCliente('codex', '/x/chat-mcp.ts', { AUTOSTRADA_BRAIN: '/b', OPENAI_API_KEY: 'segreto', PATH: '/bin' })
  assert.deepEqual(voce, { command: process.execPath, args: ['/x/chat-mcp.ts'], env: { AUTOSTRADA_CLIENT: 'codex', AUTOSTRADA_BRAIN: '/b' } })
})

test('percorsi di Windows con spazi e barre rovesciate: il TOML li scrive letterali, un apice si rifiuta', () => {
  const voce = { command: 'C:\\Program Files\\nodejs\\node.exe', args: ['C:\\Users\\Mario Rossi\\autostrada\\mod\\server\\chat-mcp.ts'], env: { AUTOSTRADA_CLIENT: 'codex' } }
  const toml = bloccoToml(NOME, voce, ['cervello_cerca'])
  assert.match(toml, /^command = 'C:\\Program Files\\nodejs\\node\.exe'$/m)
  assert.match(toml, /^args = \['C:\\Users\\Mario Rossi\\autostrada\\mod\\server\\chat-mcp\.ts'\]$/m)
  assert.throws(() => bloccoToml(NOME, { command: "C:\\Users\\O'Neil\\node.exe", args: [] }, []), /apici/)
})

test('agli agenti di codice manca il diario, a Claude Desktop no; una nota salvata da Codex dice da dove viene', async () => {
  assert.ok(nomiStrumenti('claude-desktop').includes('diario_salva'))
  for (const c of ['codex', 'antigravity', 'gemini-cli']) {
    assert.equal(nomiStrumenti(c).includes('diario_salva'), false)
    assert.ok(nomiStrumenti(c).includes('nota_salva'))
  }
  const radice = cartella()
  const dove = { brain: path.join(radice, 'cervello'), claude: path.join(radice, 'claude'), cliente: 'codex' }
  fs.mkdirSync(dove.brain, { recursive: true })
  await assert.rejects(chiama('diario_salva', { riassunto: 'x', titolo: 'y' }, dove), /sconosciuto/)
  await chiama('nota_salva', { titolo: 'Da Codex', descrizione: 'prova', testo: 'Una cosa.' }, dove)
  assert.match(fs.readFileSync(path.join(dove.brain, 'utente', 'da-codex.md'), 'utf8'), /Da Codex, non verificata/)
})

test('l’handshake vero: il server avviato come lo avvia ogni programma elenca gli strumenti giusti', async () => {
  const radice = cartella()
  for (const cliente of ['claude-desktop', 'codex', 'antigravity', 'gemini-cli']) {
    const voce = { command: process.execPath, args: [SERVER], env: { AUTOSTRADA_CLIENT: cliente, AUTOSTRADA_BRAIN: path.join(radice, 'cervello'), AUTOSTRADA_CLAUDE: path.join(radice, 'claude') } }
    const strumenti = await stretta(voce)
    assert.deepEqual(strumenti, nomiStrumenti(cliente))
    assert.equal(strumenti.includes('diario_salva'), cliente === 'claude-desktop')
  }
})

test('--controlla: dice cosa è registrato e funziona, non scrive niente e fallisce se la voce punta a un server che non parte', async () => {
  const mondo = casaFinta()
  await esegui(['--installa', '--target', 'codex', '--istruzioni'], mondo)
  const prima = fs.readdirSync(mondo.casa, { recursive: true }).sort()
  const buono = await controlla(NOME, mondo.env, mondo.casa)
  const testo = buono.righe.map(r => `${r.giudizio} ${r.testo}`).join('\n')
  assert.match(testo, /OK Codex: il server risponde con 9 strumenti/)
  assert.match(testo, /OK Codex: istruzioni in .*AGENTS\.md/)
  assert.match(testo, /AVVISO Antigravity: autostrada-chat non è registrato/)
  assert.deepEqual(fs.readdirSync(mondo.casa, { recursive: true }).sort(), prima)

  const antigravity = percorsiCliente('antigravity', mondo.env, mondo.casa)
  fs.writeFileSync(antigravity.config, JSON.stringify({ mcpServers: { [NOME]: { command: process.execPath, args: ['/non/esiste.js'] } } }))
  const rotto = await controlla(NOME, mondo.env, mondo.casa)
  assert.equal(rotto.fallito, true)
  assert.match(rotto.righe.map(r => r.testo).join('\n'), /Antigravity: il server registrato non parte/)
})

test('le versioni: si legge il primo numero e si confronta con il minimo di hcom', () => {
  assert.deepEqual(versioneDa('hcom 0.7.31'), [0, 7, 31])
  assert.equal(versioneDa('niente'), undefined)
  assert.equal(almeno([0, 7, 31], [0, 7, 25]), true)
  assert.equal(almeno([0, 7, 24], [0, 7, 25]), false)
  assert.equal(almeno([0, 8, 0], [0, 7, 25]), true)
  assert.equal(almeno([1, 0, 0], [0, 99, 99]), true)
})

test('Codex: la stessa voce scritta in un altro modo (chiavi puntate, in linea sotto [mcp_servers]) si rifiuta; un nome simile no', async () => {
  const mondo = casaFinta()
  const { config } = percorsiCliente('codex', mondo.env, mondo.casa)
  const rifiutati = [
    'mcp_servers.autostrada-chat.command = "x"\n',
    '[mcp_servers]\nautostrada-chat = { command = "x" }\n',
    '[mcp_servers]\n"autostrada-chat".command = "x"\n',
    '[mcp_servers."autostrada-chat".env]\nA = "b"\n',
    '[ mcp_servers . autostrada-chat ]\r\ncommand = "x"\r\n',
    '[[mcp_servers.autostrada-chat]]\n',
  ]
  for (const contenuto of rifiutati) {
    fs.writeFileSync(config, contenuto)
    await assert.rejects(esegui(['--installa', '--target', 'codex'], mondo), /non è nostra/, contenuto)
    assert.equal(leggi(config), contenuto)
  }
  for (const contenuto of ['[mcp_servers.autostrada-chat-2]\ncommand = "x"\n', '[mcp_servers]\naltro = 1\n[tui]\nautostrada-chat = 1\n', '# [mcp_servers.autostrada-chat]\n']) {
    fs.writeFileSync(config, contenuto)
    assert.match((await esegui(['--installa', '--target', 'codex'], mondo)).righe[0], /Aggiunto/, contenuto)
  }
  fs.writeFileSync(config, '  mcp_servers={}\n')
  await assert.rejects(esegui(['--installa', '--target', 'codex'], mondo), /in linea/)
})

test('un BOM all’inizio (editor di Windows) non fa rifiutare il JSON e resta, come le righe CRLF', async () => {
  const mondo = casaFinta()
  const { config } = percorsiCliente('gemini-cli', mondo.env, mondo.casa)
  fs.writeFileSync(config, '\uFEFF{\r\n  "theme": "dark"\r\n}\r\n')
  await esegui(['--installa', '--target', 'gemini-cli'], mondo)
  const dopo = leggi(config)
  assert.ok(dopo.startsWith('\uFEFF{\r\n  "theme": "dark",\r\n  "mcpServers"'))
  assert.equal(dopo.replace(/\r\n/g, '').includes('\n'), false)
  await esegui(['--installa', '--target', 'gemini-cli', '--rimuovi'], mondo)
  assert.deepEqual(JSON.parse(leggi(config).slice(1)), { theme: 'dark' })

  const toml = percorsiCliente('codex', mondo.env, mondo.casa).config
  fs.writeFileSync(toml, '\uFEFFmodel = "x"\n')
  await esegui(['--installa', '--target', 'codex'], mondo)
  assert.ok(leggi(toml).startsWith('\uFEFFmodel = "x"\n\n# >>> autostrada >>>'))
})

test('un valore mancante dopo --target o --config è un errore, non il programma di default', async () => {
  const mondo = casaFinta()
  await assert.rejects(esegui(['--installa', '--target'], mondo), /Manca il valore di --target/)
  await assert.rejects(esegui(['--installa', '--target', 'codex', '--config'], mondo), /Manca il valore di --config/)
  assert.equal((await esegui(['--aiuto'], mondo)).codice, 0)
})

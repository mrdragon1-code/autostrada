// Test del sito locale: avvia il server vero su un cervello temporaneo e lo interroga come farebbe il browser.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import fss from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline'
import { after, before, test } from 'node:test'

import { updateCardText } from '../mod/server/brain-files.ts'

const SOLO_POSIX = process.platform === 'win32' && 'presuppone Linux: permessi 0o600, FIFO, socket Unix o script #!/bin/sh'

const SERVER = path.join(import.meta.dirname, '..', 'mod', 'server', 'server.mjs')
let root, brain, claude, child, lines, port

const note = (name, body = 'Testo.') => `---\nname: ${name}\ndescription: Prova\n---\n\n${body}\n`

async function write(file, text) {
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, text, 'utf8')
}

const nextLine = () => new Promise(resolve => lines.once('line', line => resolve(JSON.parse(line))))

async function code() {
  child.stdin.write(`${JSON.stringify({ type: 'code' })}\n`)
  return (await nextLine()).code
}

const base = () => `http://127.0.0.1:${port}`

async function login() {
  const res = await fetch(`${base()}/?c=${await code()}`, { redirect: 'manual' })
  assert.equal(res.status, 303)
  return res.headers.get('set-cookie').split(';')[0]
}

const post = (cookie, url, body, origin = base()) =>
  fetch(`${base()}${url}`, { method: 'POST', headers: { cookie, origin, 'content-type': 'application/json' }, body: JSON.stringify(body) })

before(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'autostrada-'))
  brain = path.join(root, 'cervello')
  claude = path.join(root, 'claude')
  await write(path.join(brain, 'sistema', 'prompt.md'), '---\nx: 1\n---\nVecchio prompt\n')
  await write(path.join(brain, 'progetti', 'alfa', 'progetto.md'), '---\ncartella: "C:/alfa"\nslug: "C--alfa"\nstato: attivo\npriorita: media\ntag: []\n---\n# alfa\n')
  await write(path.join(brain, 'progetti', 'alfa', 'memoria', 'db.md'), note('Database'))
  await write(path.join(brain, 'progetti', 'alfa', 'note', 'idea.md'), note('Idea', 'Vedi [[db]].'))
  await write(path.join(claude, 'projects', 'C--alfa', 'memory', 'db.md'), note('Database'))
  await write(path.join(claude, 'projects', 'C--alfa', 'memory', 'MEMORY.md'), '- [Database](db.md) — db\n- [Altro](altro.md) — altro\n')
  await write(path.join(root, 'casa', '.claude', 'skills', 'prova', 'SKILL.md'), '---\nname: prova\ndescription: Una skill di prova.\n---\nIstruzioni.\n')
  child = spawn(process.execPath, [SERVER], { env: { ...process.env, AUTOSTRADA_BRAIN: brain, AUTOSTRADA_CLAUDE: claude, CLAUDE_PLUGIN_DATA: path.join(root, 'dati'), CLAUDE_PID: String(process.pid), APPDATA: path.join(root, 'appdata'), LOCALAPPDATA: path.join(root, 'local'), XDG_CONFIG_HOME: path.join(root, 'xdg'), HOME: path.join(root, 'casa') } })
  lines = readline.createInterface({ input: child.stdout })
  port = (await nextLine()).port
})

after(async () => {
  child.stdin.end()
  await new Promise(resolve => child.once('exit', resolve))
  await fs.rm(root, { recursive: true, force: true })
})

test('senza cookie niente dati, ma il foglio di stile sì', async () => {
  assert.equal((await fetch(`${base()}/api/brain`)).status, 401)
  assert.equal((await fetch(`${base()}/app.js`)).status, 401)
  assert.equal((await fetch(`${base()}/style.css`)).status, 200)
})

test('un Host estraneo viene rifiutato (DNS rebinding)', async () => {
  const http = await import('node:http')
  const status = await new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/', agent: false, headers: { host: `evil.example:${port}` } }, res => {
      res.resume()
      res.on('end', () => resolve(res.statusCode))
    })
    req.on('error', reject)
  })
  assert.equal(status, 421)
})

test('il codice vale una volta sola', async () => {
  const c = await code()
  assert.equal((await fetch(`${base()}/?c=${c}`, { redirect: 'manual' })).status, 303)
  assert.equal((await fetch(`${base()}/?c=${c}`, { redirect: 'manual' })).status, 401)
})

test('con il cookie si leggono progetti, note e prompt; le risposte hanno la CSP', async () => {
  const cookie = await login()
  const res = await fetch(`${base()}/api/brain`, { headers: { cookie } })
  assert.equal(res.status, 200)
  assert.match(res.headers.get('content-security-policy'), /script-src 'self'/)
  const data = await res.json()
  assert.equal(data.projects[0].name, 'alfa')
  assert.equal(data.projects[0].notes.length, 2)
  assert.deepEqual(data.projects[0].notes.find(n => n.kind === 'note').links, ['db'])
  assert.equal(data.prompt.trim(), 'Vecchio prompt')
})

test('una scrittura da un altra origine o senza JSON viene rifiutata', async () => {
  const cookie = await login()
  assert.equal((await post(cookie, '/api/prompt', { text: 'x' }, 'http://evil.example')).status, 403)
  const form = await fetch(`${base()}/api/prompt`, { method: 'POST', headers: { cookie, origin: base(), 'content-type': 'text/plain' }, body: '{"text":"x"}' })
  assert.equal(form.status, 415)
})

test('percorsi fuori dal cervello vengono rifiutati', async () => {
  const cookie = await login()
  for (const bad of ['../claude/projects/C--alfa/memory/db.md', 'progetti/../../x.md', 'C:/Windows/win.ini', 'progetti/alfa/C:x.md', 'progetti/alfa/note/idea.md:x.md', 'progetti/alfa/progetto.txt']) {
    const res = await fetch(`${base()}/api/note?path=${encodeURIComponent(bad)}`, { headers: { cookie } })
    assert.equal(res.status, 400, bad)
  }
})

test('il prompt si salva lasciando il frontmatter', async () => {
  const cookie = await login()
  assert.equal((await post(cookie, '/api/prompt', { text: 'Usa pnpm.\n' })).status, 200)
  assert.equal(await fs.readFile(path.join(brain, 'sistema', 'prompt.md'), 'utf8'), '---\nx: 1\n---\nUsa pnpm.\n')
})

test('la scheda accetta solo valori ammessi', async () => {
  const cookie = await login()
  assert.equal((await post(cookie, '/api/card', { project: 'alfa', stato: 'in pausa', priorita: 'alta', tag: ['web', 'cliente'] })).status, 200)
  const text = await fs.readFile(path.join(brain, 'progetti', 'alfa', 'progetto.md'), 'utf8')
  assert.match(text, /^stato: in pausa$/m)
  assert.match(text, /^tag: \[web, cliente\]$/m)
  assert.equal((await post(cookie, '/api/card', { project: 'alfa', stato: 'rm -rf', priorita: 'alta', tag: [] })).status, 400)
  assert.equal((await post(cookie, '/api/card', { project: 'alfa', stato: 'attivo', priorita: 'alta', tag: ['a\nb'] })).status, 400)
})

test('una nota nuova si crea in note/ e si modifica; le copie della memoria no', async () => {
  const cookie = await login()
  const created = await (await post(cookie, '/api/note/new', { project: 'alfa', title: 'Scelte UI', description: 'colori' })).json()
  assert.equal(created.path, 'progetti/alfa/note/scelte-ui.md')
  const aperta = await (await fetch(`${base()}/api/note?path=${encodeURIComponent(created.path)}`, { headers: { cookie } })).json()
  assert.equal((await post(cookie, '/api/note', { path: created.path, text: '# Nuovo\n', etag: aperta.etag })).status, 200)
  assert.equal((await post(cookie, '/api/note', { path: 'progetti/alfa/memoria/db.md', text: 'x', etag: aperta.etag })).status, 403)
  assert.equal((await post(cookie, '/api/note/new', { project: '../fuori', title: 'x' })).status, 400)
})

test('cancellare una copia della memoria sposta nel cestino anche l originale e pulisce MEMORY.md', async () => {
  const cookie = await login()
  const res = await post(cookie, '/api/delete', { paths: ['progetti/alfa/memoria/db.md'] })
  assert.equal(res.status, 200)
  const { cestino } = await res.json()
  await assert.rejects(fs.access(path.join(brain, 'progetti', 'alfa', 'memoria', 'db.md')))
  await assert.rejects(fs.access(path.join(claude, 'projects', 'C--alfa', 'memory', 'db.md')))
  await fs.access(path.join(brain, ...cestino.split('/'), 'progetti', 'alfa', 'memoria', 'db.md'))
  await fs.access(path.join(brain, ...cestino.split('/'), '_memoria-nativa', 'C--alfa', 'db.md'))
  const index = await fs.readFile(path.join(claude, 'projects', 'C--alfa', 'memory', 'MEMORY.md'), 'utf8')
  assert.doesNotMatch(index, /db\.md/)
  assert.match(index, /altro\.md/)
})

test('schede e file fuori dalle cartelle delle note non si cancellano', async () => {
  const cookie = await login()
  for (const bad of ['progetti/alfa/progetto.md', 'sistema/prompt.md', 'LEGGIMI.md']) {
    assert.equal((await post(cookie, '/api/delete', { paths: [bad] })).status, 400, bad)
  }
})

test('una cancellazione con un percorso sbagliato non sposta niente', async () => {
  const cookie = await login()
  assert.equal((await post(cookie, '/api/delete', { paths: ['progetti/alfa/note/idea.md', 'progetti/alfa/note/manca.md'] })).status, 404)
  await fs.access(path.join(brain, 'progetti', 'alfa', 'note', 'idea.md'))
})

test('una nota nuova non esce dal cervello attraverso un collegamento', async () => {
  const outside = path.join(root, 'fuori')
  await fs.mkdir(outside, { recursive: true })
  await fs.mkdir(path.join(brain, 'progetti', 'beta'), { recursive: true })
  await fs.symlink(outside, path.join(brain, 'progetti', 'beta', 'note'), 'junction')
  const cookie = await login()
  assert.equal((await post(cookie, '/api/note/new', { project: 'beta', title: 'Fuga' })).status, 400)
  assert.deepEqual(await fs.readdir(outside), [])
})

test('la scheda con un frontmatter vuoto riceve i campi al suo posto', () => {
  assert.equal(updateCardText('---\n\n---\n# x\n', { stato: 'idea', priorita: 'alta', tag: [] }), '---\nstato: idea\npriorita: alta\ntag: []\n---\n# x\n')
})

test('l ufficio riceve gli eventi dalla mod, con modello ed effort', async () => {
  const cookie = await login()
  const now = Date.now()
  const events = [
    { kind: 'turn', t: now, agent: 'main' },
    { kind: 'spawn', t: now, agent: 'a1', parent: 'main', type: 'revisore', model: 'claude-opus-5-5', effort: 'high', label: 'Agent Rivedi calc' },
    { kind: 'tool', t: now, agent: 'a1', id: 'x1', label: 'Edit calc.js' },
  ]
  child.stdin.write(`${JSON.stringify({ type: 'office-backlog', events })}\n`)
  child.stdin.write(`${JSON.stringify({ type: 'office', event: { kind: 'nonvalido', agent: 'a9' } })}\n`)
  await new Promise(resolve => setTimeout(resolve, 100))
  const office = await (await fetch(`${base()}/api/office`, { headers: { cookie } })).json()
  const reviewer = office.agents.find(a => a.id === 'a1')
  assert.equal(reviewer.state, 'lavora')
  assert.equal(reviewer.monitor, 'Edit calc.js')
  assert.equal(reviewer.parent, 'main')
  assert.equal(reviewer.effort, 'high')
  assert.equal(office.agents.some(a => a.id === 'a9'), false)
  assert.equal(fss.existsSync(path.join(root, 'dati')), false)
})

test('il catalogo: il server mostra quello della mod e le inoltra solo richieste valide', async () => {
  const cookie = await login()
  assert.equal((await fetch(`${base()}/api/catalog`)).status, 401)
  assert.equal((await (await fetch(`${base()}/api/catalog`, { headers: { cookie } })).json()).ready, false)

  const state = { skills: [{ name: 'docx', origin: 'claude.ai' }], mcp: [], agents: [], running: [], autostart: true }
  child.stdin.write(`${JSON.stringify({ type: 'catalog', ...state, message: 'Salvato.', ok: true })}\n`)
  child.stdin.write(`${JSON.stringify({ type: 'running', running: [{ id: 'a1', model: 'opus' }] })}\n`)
  await new Promise(resolve => setTimeout(resolve, 100))
  const shown = await (await fetch(`${base()}/api/catalog`, { headers: { cookie } })).json()
  assert.equal(shown.ready, true)
  assert.equal(shown.message, 'Salvato.')
  assert.deepEqual(shown.skills, state.skills)
  assert.deepEqual(shown.running, [{ id: 'a1', model: 'opus' }])
  assert.equal(shown.type, undefined)

  const seen = []
  const collect = line => seen.push(JSON.parse(line))
  lines.on('line', collect)
  assert.equal((await post(cookie, '/api/agents', { scope: 'utente', name: '../x', model: 'opus', effort: '' })).status, 400)
  assert.equal((await post(cookie, '/api/agents', { scope: 'utente', name: 'revisore', model: 'opus\nhooks: x', effort: '' })).status, 400)
  assert.equal((await post(cookie, '/api/agents', { scope: 'utente', name: 'revisore', model: 'opus', effort: 'turbo' })).status, 400)
  assert.equal((await post(cookie, '/api/open-folder', { id: 'C:/Windows' })).status, 400)
  assert.equal((await post(cookie, '/api/autostart', { on: 'si' })).status, 400)
  assert.equal((await post(cookie, '/api/open-folder', { id: 'cervello' }, 'http://evil.example')).status, 403)
  await new Promise(resolve => setTimeout(resolve, 50))
  assert.deepEqual(seen, [])
  lines.off('line', collect)

  let told = nextLine()
  assert.equal((await post(cookie, '/api/agents', { scope: 'utente', name: 'revisore', model: 'opus', effort: 'xhigh' })).status, 202)
  assert.deepEqual(await told, { type: 'agent-save', change: { scope: 'utente', name: 'revisore', model: 'opus', effort: 'xhigh' } })
  told = nextLine()
  assert.equal((await post(cookie, '/api/open-folder', { id: 'cervello' })).status, 202)
  assert.deepEqual(await told, { type: 'open-folder', id: 'cervello' })

  child.stdin.write(`${JSON.stringify({ type: 'notice', text: 'Cartella aperta.', ok: true })}\n`)
  await new Promise(resolve => setTimeout(resolve, 100))
  const notice = await (await fetch(`${base()}/api/notice`, { headers: { cookie } })).json()
  assert.equal(notice.text, 'Cartella aperta.')
})

test('la configurazione MCP passa senza segreti', async () => {
  const cookie = await login()
  const home = path.dirname(claude)
  const project = path.join(root, 'progetto')
  await write(path.join(home, '.claude.json'), JSON.stringify({
    oauthAccount: { emailAddress: 'segreto@example.com' },
    mcpServers: {
      locale: { type: 'stdio', command: 'C:\\tools\\node.exe', args: ['--token', 'SEGRETO-ARG'], env: { API_KEY: 'SEGRETO-ENV' } },
      remoto: { type: 'http', url: 'https://mcp.example.com/x?key=SEGRETO-QUERY', headers: { Authorization: 'Bearer SEGRETO-HEADER' } },
      assegnato: { command: 'API_KEY=SEGRETO-CMD node server.js' },
      spazi: { command: '"C:\\Program Files\\tool\\tool.exe" --flag' },
    },
    projects: { [project]: { mcpServers: { suo: { command: 'uvx tool --key SEGRETO-PROJ' } } } },
  }))
  // Claude Desktop installato dallo Store di Windows.
  await write(path.join(root, 'local', 'Claude-Data', 'claude_abc123', 'claude_desktop_config.json'), JSON.stringify({ mcpServers: { scrivania: { command: 'npx', args: ['SEGRETO-DESK-ARG'], env: { K: 'SEGRETO-DESK' } } } }))
  await write(path.join(project, '.mcp.json'), JSON.stringify({ mcpServers: { condiviso: { url: 'https://team.example.com/mcp' } } }))
  const res = await fetch(`${base()}/api/mcp-config`, { headers: { cookie } })
  const text = await res.text()
  assert.equal(text.includes('SEGRETO'), false)
  const { servers } = JSON.parse(text)
  assert.deepEqual(servers.map(s => [s.name, s.type, s.program, s.host]), [
    ['locale', 'stdio', 'node.exe', ''],
    ['remoto', 'http', '', 'mcp.example.com'],
    ['assegnato', 'stdio', '', ''],
    ['spazi', 'stdio', 'tool.exe', ''],
    ['scrivania', 'stdio', 'npx', ''],
    ['suo', 'stdio', 'uvx', ''],
    ['condiviso', 'http', '', 'team.example.com'],
  ])
})

test('chi vede quali skill: la casa del sito, senza scrivere niente', async () => {
  const cookie = await login()
  const res = await fetch(`${base()}/api/skills/vista`, { headers: { cookie } })
  assert.equal(res.status, 200)
  const vista = await res.json()
  assert.deepEqual(vista.skill.map(s => [s.id, s.descrizione, s.da]), [['prova', 'Una skill di prova.', { 'claude-code': 'claude', opencode: 'claude', openclaw: null }]])
  assert.equal(vista.openclaw.comando, `openclaw config set skills.load.extraDirs '["~/.claude/skills"]' --strict-json`)
  assert.equal((await fetch(`${base()}/api/skills/vista`)).status, 401)
})

test('la cronologia mostra i tuoi messaggi e le risposte, senza righe interne', async () => {
  const cookie = await login()
  const t = new Date().toISOString()
  const rows = [
    { type: 'api-request', params: { system: 'SEGRETO-API' } },
    { type: 'user', timestamp: t, cwd: 'C:/alfa', message: { content: 'Sistema il login' } },
    { type: 'assistant', timestamp: t, message: { model: 'claude-opus-5-5', content: [{ type: 'text', text: 'Guardo il codice.' }, { type: 'tool_use', name: 'Read', input: { file_path: 'SEGRETO-INPUT' } }] } },
    { type: 'user', timestamp: t, message: { content: [{ type: 'tool_result', content: 'SEGRETO-RISULTATO' }] } },
    { type: 'assistant', timestamp: t, message: { model: 'claude-opus-5-5', content: [{ type: 'text', text: 'Fatto.' }] } },
    { type: 'user', timestamp: t, isSidechain: true, message: { content: 'SEGRETO-SUBAGENT' } },
    { type: 'ai-title', aiTitle: 'Login sistemato' },
  ]
  await write(path.join(claude, 'projects', 'C--alfa', 'sessione-1.jsonl'), `${rows.map(r => JSON.stringify(r)).join('\n')}\n{rotta`)

  const list = await (await fetch(`${base()}/api/history`, { headers: { cookie } })).json()
  assert.deepEqual(list.sessions.map(s => [s.id, s.title, s.folder, s.prompts]), [['sessione-1', 'Login sistemato', 'alfa', 1]])
  assert.equal(list.days.length, 30)
  assert.equal(list.days.at(-1).prompts, 1)

  const res = await fetch(`${base()}/api/history/session?project=C--alfa&id=sessione-1`, { headers: { cookie } })
  const text = await res.text()
  assert.equal(text.includes('SEGRETO'), false)
  assert.deepEqual(JSON.parse(text).messages.map(m => [m.role, m.text, m.tools]), [
    ['tu', 'Sistema il login', []],
    ['claude', 'Guardo il codice.\n\nFatto.', ['Read']],
  ])

  for (const query of ['project=..&id=x', 'project=C--alfa&id=..%2Fmemory%2Fdb', 'project=C--alfa&id=manca']) {
    assert.ok([400, 404].includes((await fetch(`${base()}/api/history/session?${query}`, { headers: { cookie } })).status), query)
  }
  assert.equal((await fetch(`${base()}/api/history`)).status, 401)
})

test('le skill: il server mostra lo stato della mod e le inoltra solo richieste valide', async () => {
  const cookie = await login()
  assert.equal((await fetch(`${base()}/api/skills`)).status, 401)
  assert.equal((await (await fetch(`${base()}/api/skills`, { headers: { cookie } })).json()).ready, false)

  const state = { settings: { model: 'sonnet', perDay: 5, protectAll: false }, consumo: { calls: 0 }, skills: [], proposals: [], installs: [] }
  child.stdin.write(`${JSON.stringify({ type: 'skills', state, message: 'Correzione salvata.' })}\n`)
  await new Promise(resolve => setTimeout(resolve, 100))
  const shown = await (await fetch(`${base()}/api/skills`, { headers: { cookie } })).json()
  assert.equal(shown.ready, true)
  assert.equal(shown.message, 'Correzione salvata.')
  assert.deepEqual(shown.settings, state.settings)

  // Ogni richiesta non valida si ferma al server: niente arriva alla mod.
  const seen = []
  const collect = line => seen.push(JSON.parse(line))
  lines.on('line', collect)
  assert.equal((await post(cookie, '/api/skills/learn', { skill: '../fuori' })).status, 400)
  assert.equal((await post(cookie, '/api/skills/approve', { id: 'abcdefgh1', hash: 'corto' })).status, 400)
  assert.equal((await post(cookie, '/api/skills/settings', { model: 'haiku', perDay: 5, protectAll: false })).status, 400)
  assert.equal((await post(cookie, '/api/skills/correction', { skill: 'rilascio', text: 'x'.repeat(301) })).status, 400)
  assert.equal((await post(cookie, '/api/skills/learn', {})).status, 400)
  assert.equal((await post(cookie, '/api/skills/__proto__', {})).status, 404)
  assert.equal((await post(cookie, '/api/skills/learn', { skill: 'rilascio' }, 'http://evil.example')).status, 403)
  await new Promise(resolve => setTimeout(resolve, 50))
  assert.deepEqual(seen, [])

  const told = nextLine()
  assert.equal((await post(cookie, '/api/skills/approve', { id: 'abcdefgh1', hash: 'a'.repeat(64) })).status, 202)
  assert.deepEqual(await told, { type: 'skill-approve', id: 'abcdefgh1', hash: 'a'.repeat(64) })
  lines.off('line', collect)
})

const getNote = (cookie, rel) => fetch(`${base()}/api/note?path=${encodeURIComponent(rel)}`, { headers: { cookie }, signal: AbortSignal.timeout(5000) })

test('una nota si salva solo con l impronta letta: se è cambiata altrove il salvataggio si ferma', async () => {
  const cookie = await login()
  const rel = 'progetti/alfa/note/concorrenza.md'
  const full = path.join(brain, ...rel.split('/'))
  await write(full, note('Concorrenza', 'Prima.'))
  const letta = await (await getNote(cookie, rel)).json()
  assert.match(letta.etag, /^[0-9a-f]{16}$/)
  assert.equal((await post(cookie, '/api/note', { path: rel, text: 'mia' })).status, 400, 'senza impronta non si scrive')
  await write(full, note('Concorrenza', 'Cambiata da un agente.'))
  assert.equal((await post(cookie, '/api/note', { path: rel, text: 'mia', etag: letta.etag })).status, 409)
  assert.match(await fs.readFile(full, 'utf8'), /Cambiata da un agente/)
  const nuova = await (await getNote(cookie, rel)).json()
  assert.equal((await post(cookie, '/api/note', { path: rel, text: 'mia', etag: nuova.etag })).status, 200)
  assert.equal(await fs.readFile(full, 'utf8'), 'mia')
  assert.deepEqual((await fs.readdir(path.dirname(full))).filter(n => n.endsWith('.tmp')), [], 'nessun file temporaneo resta')
})

test('due salvataggi con la stessa impronta arrivati insieme: uno solo passa; i permessi del file restano', { skip: SOLO_POSIX }, async () => {
  const cookie = await login()
  const rel = 'progetti/alfa/note/insieme.md'
  const full = path.join(brain, ...rel.split('/'))
  await write(full, note('Insieme', 'Prima.'))
  await fs.chmod(full, 0o664)
  const { etag } = await (await getNote(cookie, rel)).json()
  const esiti = (await Promise.all(['uno', 'due', 'tre', 'quattro'].map(text => post(cookie, '/api/note', { path: rel, text, etag })))).map(r => r.status)
  assert.deepEqual(esiti.sort(), [200, 409, 409, 409])
  assert.equal((await fs.stat(full)).mode & 0o777, 0o664, 'non perde i permessi di gruppo per la umask')
  // Un collegamento al posto della nota non si segue: la scrittura si rifiuta e il bersaglio resta com'è.
  const bersaglio = path.join(brain, 'progetti', 'alfa', 'note', 'idea.md')
  const prima = await fs.readFile(bersaglio, 'utf8')
  const link = path.join(brain, 'progetti', 'alfa', 'note', 'collegata.md')
  await fs.symlink(bersaglio, link)
  try {
    const aperta = await (await getNote(cookie, 'progetti/alfa/note/collegata.md')).json()
    assert.equal((await post(cookie, '/api/note', { path: 'progetti/alfa/note/collegata.md', text: 'Preso!', etag: aperta.etag })).status, 409)
    assert.equal(await fs.readFile(bersaglio, 'utf8'), prima)
  } finally {
    await fs.rm(link, { force: true })
    await fs.rm(full)
  }
})

test('FIFO, file enormi e collegamenti nel cervello non bloccano il sito né fanno scrivere altrove', { skip: SOLO_POSIX }, async () => {
  const cookie = await login()
  const note_ = path.join(brain, 'progetti', 'alfa', 'note')
  execFileSync('mkfifo', [path.join(note_, 'fifo.md')])
  assert.equal((await getNote(cookie, 'progetti/alfa/note/fifo.md')).status, 409, 'una FIFO non si legge')
  await fs.writeFile(path.join(note_, 'enorme.md'), Buffer.alloc(3 * 1024 * 1024, 'a'))
  assert.equal((await getNote(cookie, 'progetti/alfa/note/enorme.md')).status, 413)
  const elenco = await (await fetch(`${base()}/api/brain`, { headers: { cookie }, signal: AbortSignal.timeout(5000) })).json()
  const nomi = elenco.projects.find(p => p.name === 'alfa').notes.map(n => n.path)
  assert.ok(!nomi.includes('progetti/alfa/note/enorme.md') && !nomi.includes('progetti/alfa/note/fifo.md'), 'l elenco salta i file che non si possono leggere')

  // Il prompt di sistema è un collegamento a una nota: la scrittura non lo segue e la nota resta com'è.
  const prompt = path.join(brain, 'sistema', 'prompt.md')
  const idea = path.join(note_, 'idea.md')
  const prima = await fs.readFile(idea, 'utf8')
  await fs.rename(prompt, `${prompt}.originale`)
  await fs.symlink(idea, prompt)
  try {
    assert.equal((await post(cookie, '/api/prompt', { text: 'Preso!\n' })).status, 409)
    assert.equal(await fs.readFile(idea, 'utf8'), prima)
  } finally {
    await fs.rm(prompt, { force: true })
    await fs.rename(`${prompt}.originale`, prompt)
  }
  await fs.rm(path.join(note_, 'fifo.md'))
  await fs.rm(path.join(note_, 'enorme.md'))
})

test('un [[ ripetuto senza chiusura non rallenta la lettura delle note', async () => {
  const cookie = await login()
  await write(path.join(brain, 'progetti', 'alfa', 'note', 'quadratico.md'), note('Quadratico', '[['.repeat(100_000)))
  const inizio = Date.now()
  const res = await fetch(`${base()}/api/brain`, { headers: { cookie }, signal: AbortSignal.timeout(10_000) })
  assert.equal(res.status, 200)
  assert.ok(Date.now() - inizio < 3000, `${Date.now() - inizio} ms`)
  await fs.rm(path.join(brain, 'progetti', 'alfa', 'note', 'quadratico.md'))
})

test('le richieste da un altro sito sono rifiutate; le sessioni sono poche e le più vecchie cedono il posto', async () => {
  const cookie = await login()
  const get = site => fetch(`${base()}/api/brain`, { headers: site === undefined ? { cookie } : { cookie, 'sec-fetch-site': site } })
  assert.equal((await get('cross-site')).status, 403)
  assert.equal((await get('same-site')).status, 403)
  assert.equal((await get('same-origin')).status, 200)
  assert.equal((await get('none')).status, 200)
  assert.equal((await get()).status, 200)

  const primo = await login()
  for (let i = 0; i < 25; i++) await login()
  assert.equal((await fetch(`${base()}/api/brain`, { headers: { cookie: primo } })).status, 401, 'la sessione più vecchia è scaduta')
})

test('le pagine aperte per gli aggiornamenti sono al massimo 50; chiuderne una libera il posto', async () => {
  const cookie = await login()
  const apri = () => fetch(`${base()}/api/events`, { headers: { cookie } })
  const aperte = []
  try {
    for (let i = 0; i < 50; i++) {
      const res = await apri()
      assert.equal(res.status, 200, `pagina ${i + 1}`)
      aperte.push(res)
    }
    const troppe = await apri()
    assert.equal(troppe.status, 503)
    assert.match((await troppe.json()).error, /troppe pagine/)

    await aperte.pop().body.cancel()
    let nuova = await apri()
    for (let i = 0; i < 40 && nuova.status !== 200; i++) {
      await new Promise(resolve => setTimeout(resolve, 50))
      nuova = await apri()
    }
    assert.equal(nuova.status, 200, 'il posto si libera quando la pagina si chiude')
    aperte.push(nuova)
  } finally {
    await Promise.all(aperte.map(res => res.body.cancel()))
  }
})

test('lo storico delle corse: senza cookie no, e senza corse è vuoto', async () => {
  const cookie = await login()
  assert.equal((await fetch(`${base()}/api/storico`)).status, 401)
  const risposta = await fetch(`${base()}/api/storico`, { headers: { cookie } })
  assert.equal(risposta.status, 200)
  const dati = await risposta.json()
  assert.deepEqual(dati.voci, [])
  assert.deepEqual(dati.riepilogo.sempre, { corse: 0, costo: 0, input: 0, output: 0 })
  assert.deepEqual(dati.riepilogo.perProfilo, [])
  assert.equal(dati.errore, '')
})

test('le copie isolate: si elencano da ogni sito, ma tenerle o scartarle si fa solo dal sito avviato da solo', async () => {
  const cookie = await login()
  assert.equal((await fetch(`${base()}/api/copie`)).status, 401)
  const elenco = await fetch(`${base()}/api/copie`, { headers: { cookie } })
  assert.deepEqual(await elenco.json(), { copie: [] })
  for (const azione of ['tieni', 'scarta']) {
    const res = await post(cookie, `/api/copie/${azione}`, { id: '0123456789abcdef' })
    assert.equal(res.status, 503)
    assert.match((await res.json()).error, /sito avviato da solo/)
  }
})

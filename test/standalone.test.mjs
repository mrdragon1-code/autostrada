// Il sito senza Claude Code: parte da solo, dà i link da un socket, mostra gli agenti e li gestisce (anche dove girano).
import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs/promises'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'

import { prenotaSocket } from '../mod/server/esecuzione.ts'

const SOLO_POSIX = process.platform === 'win32' && 'presuppone Linux: permessi 0o600, FIFO, socket Unix o script #!/bin/sh'

const SERVER = path.join(import.meta.dirname, '..', 'mod', 'server', 'server.mjs')
const FALSO_CLAUDE = path.join(import.meta.dirname, 'fixtures', 'falso-claude.mjs')
const ENTRA = path.join(import.meta.dirname, '..', 'mod', 'server', 'entra.mjs')
let root, brain, child, port, socket, env
/** Un opencode finto: tiene aperto il flusso di eventi e ricorda le risposte ricevute. */
let fakeOpencode
const fakeStreams = new Set()
const fakeCalls = []

const base = () => `http://127.0.0.1:${port}`
const freePort = () =>
  new Promise(resolve => {
    const probe = net.createServer().listen(0, '127.0.0.1', () => {
      const { port: found } = probe.address()
      probe.close(() => resolve(found))
    })
  })
const until = async (check, ms = 5000) => {
  for (const start = Date.now(); Date.now() - start < ms; await new Promise(r => setTimeout(r, 50))) {
    const value = await check().catch(() => undefined)
    if (value) return value
  }
  assert.fail('tempo scaduto')
}

async function login() {
  const { stdout } = spawnSync(process.execPath, [ENTRA, '--stampa'], { env, encoding: 'utf8' })
  const res = await fetch(stdout.trim(), { redirect: 'manual' })
  assert.equal(res.status, 303)
  return res.headers.get('set-cookie').split(';')[0]
}

before(async () => {
  if (SOLO_POSIX) return
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'autostrada-'))
  brain = path.join(root, 'cervello')
  const claude = path.join(root, 'claude')
  socket = path.join(root, 's.sock')
  await fs.mkdir(path.join(brain, '.eventi'), { recursive: true })
  await fs.mkdir(path.join(claude, 'agents'), { recursive: true })
  await fs.writeFile(path.join(claude, 'agents', 'revisore.md'), '---\nname: revisore\ndescription: Rivede il codice.\nmodel: sonnet\neffort: high\n---\nSei un revisore.\n')
  await fs.writeFile(path.join(claude, 'agents', 'strano.md'), '---\nname: ../strano\n---\nx\n')
  fakeOpencode = http.createServer((req, res) => {
    let body = ''
    req.on('data', c => (body += c))
    req.on('end', () => {
      if (req.url === '/api/event') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' })
        res.write(': connesso\n\n')
        fakeStreams.add(res)
      } else if (req.url?.startsWith('/api/permission/request')) {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end('{"data":[]}')
      } else {
        fakeCalls.push({ method: req.method, url: req.url, body })
        res.writeHead(204)
        res.end()
      }
    })
  })
  await new Promise(resolve => fakeOpencode.listen(0, '127.0.0.1', resolve))
  port = await freePort()
  await fs.chmod(FALSO_CLAUDE, 0o755)
  await fs.mkdir(path.join(root, 'segreti'))
  await fs.writeFile(path.join(root, 'segreti', 'pizzarouter.key'), 'chiave-di-prova\n', { mode: 0o600 })
  env = { ...process.env, AUTOSTRADA_CLAUDE_BIN: FALSO_CLAUDE, AUTOSTRADA_SECRETS: path.join(root, 'segreti'), AUTOSTRADA_PROFILES: path.join(root, 'profili'), AUTOSTRADA_OPENCODE_URL: `http://127.0.0.1:${fakeOpencode.address().port}`, AUTOSTRADA_OPENCODE_SERVICE: path.join(root, 'nessun-file.json'), AUTOSTRADA_WORKTREES: path.join(root, 'copie'), AUTOSTRADA_STANDALONE: '1', AUTOSTRADA_PORT: String(port), AUTOSTRADA_SOCKET: socket, AUTOSTRADA_BRAIN: brain, AUTOSTRADA_CLAUDE: claude }
  child = spawn(process.execPath, [SERVER], { env, stdio: 'ignore' })
  await until(() => fs.stat(socket))
})

after(async () => {
  if (SOLO_POSIX) return
  for (const s of fakeStreams) s.end()
  fakeOpencode.closeAllConnections()
  fakeOpencode.close()
  child.kill('SIGTERM')
  await new Promise(resolve => child.once('exit', resolve))
  await fs.rm(root, { recursive: true, force: true })
})

test('il socket è privato e dà un link che vale una volta', { skip: SOLO_POSIX }, async () => {
  assert.equal((await fs.stat(socket)).mode & 0o777, 0o600)
  const { stdout } = spawnSync(process.execPath, [ENTRA, '--stampa'], { env, encoding: 'utf8' })
  const url = stdout.trim()
  assert.match(url, new RegExp(`^http://127\\.0\\.0\\.1:${port}/\\?c=`))
  assert.equal((await fetch(url, { redirect: 'manual' })).status, 303)
  assert.equal((await fetch(url, { redirect: 'manual' })).status, 401)
})

test('senza cookie niente dati', { skip: SOLO_POSIX }, async () => {
  assert.equal((await fetch(`${base()}/api/agenti`)).status, 401)
})

const agentsFile = name => path.join(root, 'claude', 'agents', `${name}.md`)

test('gli agenti di Claude con definizione e dove girano; si cambiano e le voci strane no', { skip: SOLO_POSIX }, async () => {
  const cookie = await login()
  const get = async () => (await fetch(`${base()}/api/agenti`, { headers: { cookie } })).json()
  const post = (body, origin = base(), rotta = '') =>
    fetch(`${base()}/api/agenti${rotta}`, { method: 'POST', headers: { cookie, origin, 'content-type': 'application/json' }, body: JSON.stringify(body) })

  const { agents, efforts, backends } = await get()
  assert.deepEqual(agents.map(a => a.name), ['revisore'])
  const { etag, ...agent } = agents[0]
  assert.match(etag, /^[0-9a-f]{16}$/)
  assert.deepEqual(agent, {
    name: 'revisore', file: 'revisore', modificabile: true, description: 'Rivede il codice.', prompt: 'Sei un revisore.', model: 'sonnet', effort: 'high', tools: '', disallowedTools: '',
    maxTurns: null, color: '', altri: [], backend: 'entrambi', modello: '', modelloPizza: '', profilo: '', maxSpesa: null,
  })
  assert.ok(efforts.includes('xhigh') && backends.includes('pizzarouter'))

  assert.equal((await post({ name: 'revisore', backend: 'pizzarouter', modello: 'haiku', profilo: 'pizzarouter', maxSpesa: 0.5 })).status, 200)
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(brain, 'sistema', 'agenti.json'), 'utf8')), { revisore: { backend: 'pizzarouter', modello: 'haiku', profilo: 'pizzarouter', maxSpesa: 0.5 } })

  const saved = await post({ name: 'revisore', etag, effort: 'max', maxTurns: 12, prompt: 'Sei un revisore attento.' })
  assert.equal(saved.status, 200)
  const body = await saved.json()
  assert.equal(body.agent.effort, 'max')
  assert.equal(await fs.readFile(agentsFile('revisore'), 'utf8'), '---\nname: revisore\ndescription: Rivede il codice.\nmodel: sonnet\neffort: max\nmaxTurns: 12\n---\nSei un revisore attento.\n')
  assert.equal((await post({ name: 'revisore', etag, effort: 'low' })).status, 409)
  assert.equal((await post({ name: 'revisore', effort: 'low' })).status, 400)
  assert.equal((await post({ name: 'revisore', etag: body.agent.etag, effort: 'turbo' })).status, 400)

  assert.equal((await post({ name: '../x', backend: 'pizzarouter' })).status, 400)
  assert.equal((await post({ name: 'revisore', backend: 'boh' })).status, 400)
  assert.equal((await post({ name: 'revisore', backend: 'entrambi', modello: 'gpt' })).status, 400)
  assert.equal((await post({ name: 'revisore', backend: 'entrambi' }, 'http://evil.example')).status, 403)
  assert.equal((await post({ name: 'revisore', effort: 'low' }, 'http://evil.example', '/elimina')).status, 403)
  assert.equal((await get()).agents[0].backend, 'pizzarouter')

  // Un file rovinato non si sovrascrive: le altre scelte andrebbero perse.
  const table = path.join(brain, 'sistema', 'agenti.json')
  await fs.writeFile(table, '{rotto')
  assert.equal((await post({ name: 'revisore', backend: 'piano-claude' })).status, 409)
  assert.equal(await fs.readFile(table, 'utf8'), '{rotto')
  assert.equal((await get()).agents[0].backend, 'entrambi')
  await fs.rm(table)
  assert.equal((await post({ name: 'revisore', backend: 'piano-claude' })).status, 200)
})

test('un agente si crea e si elimina (nel cestino) dal sito', { skip: SOLO_POSIX }, async () => {
  const cookie = await login()
  const post = (rotta, body) => fetch(`${base()}/api/agenti${rotta}`, { method: 'POST', headers: { cookie, origin: base(), 'content-type': 'application/json' }, body: JSON.stringify(body) })
  const names = async () => (await (await fetch(`${base()}/api/agenti`, { headers: { cookie } })).json()).agents.map(a => a.name)

  assert.equal((await post('/nuovo', { name: 'Brutto', description: 'x', prompt: 'y' })).status, 400)
  assert.equal((await post('/nuovo', { name: 'revisore', description: 'x', prompt: 'y' })).status, 409)
  const made = await post('/nuovo', { name: 'cuoco', description: 'Cucina: sempre', prompt: 'Sei un cuoco.', effort: 'medium', backend: 'piano-claude' })
  assert.equal(made.status, 200)
  const { agent } = await made.json()
  assert.equal(agent.backend, 'piano-claude')
  assert.equal(await fs.readFile(agentsFile('cuoco'), 'utf8'), '---\nname: cuoco\ndescription: "Cucina: sempre"\neffort: medium\n---\nSei un cuoco.\n')
  assert.deepEqual(await names(), ['cuoco', 'revisore'])

  assert.equal((await post('/elimina', { name: 'cuoco', etag: 'vecchio' })).status, 409)
  const gone = await post('/elimina', { name: 'cuoco', etag: agent.etag })
  assert.equal(gone.status, 200)
  const { cestino } = await gone.json()
  assert.equal(await fs.readFile(path.join(brain, cestino, 'agenti', 'cuoco.md'), 'utf8'), '---\nname: cuoco\ndescription: "Cucina: sempre"\neffort: medium\n---\nSei un cuoco.\n')
  assert.deepEqual(await names(), ['revisore'])
  assert.equal((await post('/elimina', { name: 'cuoco' })).status, 404)
  assert.ok(!('cuoco' in JSON.parse(await fs.readFile(path.join(brain, 'sistema', 'agenti.json'), 'utf8'))))
})

test('più salvataggi insieme non si cancellano a vicenda', { skip: SOLO_POSIX }, async () => {
  const cookie = await login()
  const names = ['uno', 'due', 'tre', 'quattro']
  const replies = await Promise.all(
    names.map(name =>
      fetch(`${base()}/api/agenti/nuovo`, { method: 'POST', headers: { cookie, origin: base(), 'content-type': 'application/json' }, body: JSON.stringify({ name, description: name, prompt: name, backend: 'pizzarouter' }) }),
    ),
  )
  assert.deepEqual(replies.map(r => r.status), [200, 200, 200, 200])
  const table = JSON.parse(await fs.readFile(path.join(brain, 'sistema', 'agenti.json'), 'utf8'))
  for (const name of names) assert.equal(table[name]?.backend, 'pizzarouter')
})

test('le azioni che servono Claude Code dicono perché non partono', { skip: SOLO_POSIX }, async () => {
  const cookie = await login()
  const res = await fetch(`${base()}/api/agents`, { method: 'POST', headers: { cookie, origin: base(), 'content-type': 'application/json' }, body: '{}' })
  assert.equal(res.status, 503)
})

test('una sessione di Claude Code si collega con il ponte: stessa porta, le azioni le arrivano, e quando se ne va tornano 503', { skip: SOLO_POSIX }, async () => {
  const ponte = spawn(process.execPath, [path.join(import.meta.dirname, '..', 'mod', 'server', 'ponte.mjs')], { env, stdio: ['pipe', 'pipe', 'inherit'] })
  const righe = []
  let resto = ''
  ponte.stdout.setEncoding('utf8').on('data', chunk => {
    resto += chunk
    const parti = resto.split('\n')
    resto = parti.pop()
    for (const riga of parti) righe.push(JSON.parse(riga))
  })
  const ready = await until(async () => righe.find(r => r.type === 'ready'))
  assert.equal(ready.port, port)
  assert.equal((await fs.stat(`${socket}.mod`)).mode & 0o777, 0o600, 'il socket delle sessioni è privato')

  // Il codice d'ingresso chiesto dalla sessione vale sul sito acceso da solo.
  ponte.stdin.write(`${JSON.stringify({ type: 'code' })}\n`)
  const { code } = await until(async () => righe.find(r => r.type === 'code'))
  assert.equal((await fetch(`${base()}/?c=${encodeURIComponent(code)}`, { redirect: 'manual' })).status, 303)

  ponte.stdin.write(`${JSON.stringify({ type: 'catalog', skills: [], mcp: [], agents: [], running: [], autostart: false })}\n`)
  const cookie = await login()
  await until(async () => (await (await fetch(`${base()}/api/catalog`, { headers: { cookie } })).json()).ready)
  const post = () => fetch(`${base()}/api/autostart`, { method: 'POST', headers: { cookie, origin: base(), 'content-type': 'application/json' }, body: '{"on":true}' })
  assert.equal((await post()).status, 202)
  assert.deepEqual(await until(async () => righe.find(r => r.type === 'autostart')), { type: 'autostart', on: true })

  const uscito = new Promise(resolve => ponte.on('exit', resolve))
  ponte.stdin.end()
  await uscito
  await until(async () => (await post()).status === 503)
  assert.equal((await (await fetch(`${base()}/api/catalog`, { headers: { cookie } })).json()).ready, false)
})

/** Una sessione di Claude Code finta collegata con il ponte: le righe che riceve e una funzione per scrivere. */
function sessione() {
  const ponte = spawn(process.execPath, [path.join(import.meta.dirname, '..', 'mod', 'server', 'ponte.mjs')], { env, stdio: ['pipe', 'pipe', 'inherit'] })
  const righe = []
  let resto = ''
  ponte.stdout.setEncoding('utf8').on('data', chunk => {
    resto += chunk
    const parti = resto.split('\n')
    resto = parti.pop()
    for (const riga of parti) righe.push(JSON.parse(riga))
  })
  const uscito = new Promise(resolve => ponte.on('exit', resolve))
  return { righe, scrivi: m => ponte.stdin.write(`${JSON.stringify(m)}\n`), chiudi: () => (ponte.stdin.end(), uscito) }
}

test('con due sessioni vale il catalogo della più recente; quando se ne va, il sito lo chiede a quella rimasta', { skip: SOLO_POSIX }, async () => {
  const cookie = await login()
  const catalogo = async () => (await (await fetch(`${base()}/api/catalog`, { headers: { cookie } })).json())
  const a = sessione()
  await until(async () => a.righe.some(r => r.type === 'ready'))
  const b = sessione()
  await until(async () => b.righe.some(r => r.type === 'ready'))
  b.scrivi({ type: 'catalog', skills: [], mcp: [], agents: [{ name: 'da-b' }], running: [], autostart: false })
  await until(async () => (await catalogo()).agents?.[0]?.name === 'da-b')
  // La sessione più vecchia non cambia quello che il sito mostra: le azioni vanno a B.
  a.scrivi({ type: 'catalog', skills: [], mcp: [], agents: [{ name: 'da-a' }], running: [], autostart: false })
  await new Promise(r => setTimeout(r, 200))
  assert.equal((await catalogo()).agents[0].name, 'da-b')

  await b.chiudi()
  assert.deepEqual(
    (await until(async () => (a.righe.filter(r => r.type === 'catalog' || r.type === 'skills').length === 2 ? a.righe : undefined)))
      .filter(r => r.type === 'catalog' || r.type === 'skills')
      .map(r => r.type),
    ['catalog', 'skills'],
  )
  assert.equal((await catalogo()).ready, false)
  a.scrivi({ type: 'catalog', skills: [], mcp: [], agents: [{ name: 'da-a' }], running: [], autostart: false })
  await until(async () => (await catalogo()).agents?.[0]?.name === 'da-a')
  await a.chiudi()
})

test('una richiesta di permesso di una sessione nel terminale compare nel sito e la scelta torna a quella sessione', { skip: SOLO_POSIX }, async () => {
  const cookie = await login()
  const lista = async () => (await (await fetch(`${base()}/api/approvals`, { headers: { cookie } })).json()).approvals
  const decidi = (id, decision) =>
    fetch(`${base()}/api/approvals`, { method: 'POST', headers: { cookie, origin: base(), 'content-type': 'application/json' }, body: JSON.stringify({ id, decision }) })
  const a = sessione()
  await until(async () => a.righe.some(r => r.type === 'ready'))

  a.scrivi({ type: 'permesso', id: 'p1', strumento: 'Bash', etichetta: 'npm test', agente: '' })
  const richiesta = await until(async () => (await lista()).find(r => r.etichetta === 'npm test'))
  assert.equal(richiesta.fonte, 'claude')
  assert.ok(richiesta.scade - richiesta.creata <= 28_000, 'sul sito scade prima che la mod passi la domanda al terminale')
  assert.equal((await decidi(richiesta.id, 'once')).status, 200)
  assert.deepEqual(await until(async () => a.righe.find(r => r.type === 'permesso-esito')), { type: 'permesso-esito', id: 'p1', decision: 'once' })

  // Il terminale ha risposto prima: la richiesta sparisce dal sito senza risposta.
  a.scrivi({ type: 'permesso', id: 'p2', strumento: 'Write', etichetta: '/tmp/x', agente: 'revisore' })
  await until(async () => (await lista()).some(r => r.etichetta === '/tmp/x'))
  a.scrivi({ type: 'permesso-fine', id: 'p2' })
  await until(async () => !(await lista()).some(r => r.etichetta === '/tmp/x'))

  // Un'altra sessione con lo stesso id non toglie la richiesta di questa, e una richiesta che non si legge per intero non si consente.
  const b = sessione()
  await until(async () => b.righe.some(r => r.type === 'ready'))
  a.scrivi({ type: 'permesso', id: 'p4', strumento: 'Bash', etichetta: `echo ${'x'.repeat(2500)}`, agente: '' })
  const lunga = await until(async () => (await lista()).find(r => r.etichetta.startsWith('echo x')))
  assert.equal(lunga.parziale, true)
  b.scrivi({ type: 'permesso-fine', id: 'p4' })
  await b.chiudi()
  await new Promise(r => setTimeout(r, 200))
  assert.ok((await lista()).some(r => r.id === lunga.id))
  assert.equal((await decidi(lunga.id, 'once')).status, 409)
  a.scrivi({ type: 'permesso-fine', id: 'p4' })
  await until(async () => !(await lista()).some(r => r.id === lunga.id))

  // Una sessione che se ne va si porta via le sue richieste.
  a.scrivi({ type: 'permesso', id: 'p3', strumento: 'Bash', etichetta: 'ls', agente: '' })
  await until(async () => (await lista()).some(r => r.etichetta === 'ls'))
  await a.chiudi()
  await until(async () => !(await lista()).some(r => r.etichetta === 'ls'))
  assert.equal(a.righe.filter(r => r.type === 'permesso-esito').length, 1)
})

test('il ponte senza sito acceso da solo dice di no ed esce', { skip: SOLO_POSIX }, () => {
  const { status, stdout } = spawnSync(process.execPath, [path.join(import.meta.dirname, '..', 'mod', 'server', 'ponte.mjs')], {
    env: { ...env, AUTOSTRADA_SOCKET: path.join(root, 'nessuno.sock') },
    encoding: 'utf8',
  })
  assert.equal(status, 1)
  assert.equal(JSON.parse(stdout).type, 'error')
})

test('gli eventi di opencode arrivano nell ufficio, anche quelli scritti dopo', { skip: SOLO_POSIX }, async () => {
  const cookie = await login()
  const file = path.join(brain, '.eventi', 'opencode.jsonl')
  const line = event => `${JSON.stringify(event)}\n`
  await fs.writeFile(file, line({ kind: 'spawn', t: Date.now(), agent: 'oc-1', parent: '', type: 'build', model: 'pizzarouter/claude-sonnet-5-5', label: 'Prova' }))
  const office = async () => (await fetch(`${base()}/api/office`, { headers: { cookie } })).json()
  const first = await until(async () => (await office()).agents.find(a => a.id === 'oc-1'))
  assert.equal(first.model, 'pizzarouter/claude-sonnet-5-5')
  await fs.appendFile(file, line({ kind: 'tool', t: Date.now(), agent: 'oc-1', id: 't1', label: 'shell: ls' }))
  const busy = await until(async () => (await office()).agents.find(a => a.id === 'oc-1' && a.monitor === 'shell: ls'))
  assert.equal(busy.state, 'lavora')
})

test('si congeda una scrivania e si puliscono i finiti, ma non la principale', { skip: SOLO_POSIX }, async () => {
  const cookie = await login()
  const post = (rotta, body = {}) => fetch(`${base()}/api/office/${rotta}`, { method: 'POST', headers: { cookie, origin: base(), 'content-type': 'application/json' }, body: JSON.stringify(body) })
  const ids = async () => (await (await fetch(`${base()}/api/office`, { headers: { cookie } })).json()).agents.map(a => a.id)
  const file = path.join(brain, '.eventi', 'opencode.jsonl')
  const line = event => `${JSON.stringify(event)}\n`
  await fs.appendFile(file, line({ kind: 'spawn', t: Date.now(), agent: 'oc-fine', parent: '', type: 'x', model: 'm', label: 'a' }) + line({ kind: 'report', t: Date.now(), agent: 'oc-fine', type: 'x', status: 'completed', text: '' }))
  await until(async () => (await ids()).includes('oc-fine'))
  assert.equal((await post('dismiss', { id: 'main' })).status, 404)
  assert.equal((await post('dismiss', { id: 'oc-1' })).status, 200)
  assert.equal((await post('dismiss', { id: 'oc-1' })).status, 404)
  assert.equal((await fetch(`${base()}/api/office/clear`, { method: 'POST', headers: { cookie, origin: 'http://evil.example', 'content-type': 'application/json' }, body: '{}' })).status, 403)
  assert.deepEqual(await (await post('clear')).json(), { removed: 1 })
  assert.ok(!(await ids()).includes('oc-fine'))
})

test('ricerca, backlink e controlli rispondono dall indice, e seguono le note che cambiano', { skip: SOLO_POSIX }, async () => {
  const cookie = await login()
  const get = async url => (await fetch(`${base()}${url}`, { headers: { cookie } })).json()
  const notes = path.join(brain, 'progetti', 'p', 'note')
  await fs.mkdir(notes, { recursive: true })
  await fs.writeFile(path.join(notes, 'a.md'), '---\nname: Alfa\ndescription: prima\n---\nParla di zucchero. Vedi [[Beta]].\n')
  await fs.writeFile(path.join(notes, 'b.md'), '---\nname: Beta\ndescription: seconda\n---\nRimanda ad [[Alfa]].\n')
  const hits = await until(async () => {
    const { hits } = await get('/api/search?q=zucch')
    return hits.length > 0 && hits
  })
  assert.equal(hits[0].path, 'progetti/p/note/a.md')
  const { links } = await get('/api/backlinks?path=progetti/p/note/b.md')
  assert.deepEqual(links.map(l => l.path), ['progetti/p/note/a.md'])
  assert.deepEqual((await get('/api/lint')).issues, [])
  const grafo = await get('/api/grafo')
  assert.ok(grafo.nodi.some(n => n.id === 'progetti/p/note/a.md' && n.tipo === 'note'))
  assert.ok(grafo.archi.some(a => a.da === 'progetti/p/note/a.md' && a.a === 'progetti/p/note/b.md' && a.tipo === 'link'))
  const { items } = await get('/api/collegate?path=progetti/p/note/b.md')
  assert.deepEqual(items.map(i => [i.path, i.arco, i.verso]).sort(), [['progetti/p/note/a.md', 'link', 'entra'], ['progetti/p/note/a.md', 'link', 'esce']].sort())
  assert.equal((await fetch(`${base()}/api/collegate?path=sistema/prompt.md`, { headers: { cookie } })).status, 404)
  assert.equal((await fetch(`${base()}/api/grafo`)).status, 401)
  // Il grafo è in cache per qualche secondo, ma una nota nuova nel cervello la svuota: la pagina la vede subito.
  await fs.writeFile(path.join(notes, 'nuova.md'), '---\nname: Nuova\ndescription: d\n---\nRimanda ad [[Alfa]].\n')
  await until(async () => (await get('/api/grafo')).nodi.some(n => n.id === 'progetti/p/note/nuova.md'), 3000)

  await fs.appendFile(path.join(notes, 'a.md'), 'E anche [[Gamma]].\n')
  const broken = await until(async () => {
    const { issues } = await get('/api/lint')
    return issues.find(i => i.kind === 'collegamento-rotto')
  })
  assert.equal(broken.path, 'progetti/p/note/a.md')
  assert.equal((await fetch(`${base()}/api/search?q=zucch`)).status, 401)
})

test('le idee si creano, si valutano e rifiutano i valori fuori misura', { skip: SOLO_POSIX }, async () => {
  const cookie = await login()
  const post = (url, body, origin = base()) =>
    fetch(`${base()}${url}`, { method: 'POST', headers: { cookie, origin, 'content-type': 'application/json' }, body: JSON.stringify(body) })
  const ideas = async () => (await (await fetch(`${base()}/api/ideas`, { headers: { cookie } })).json()).ideas

  const created = await post('/api/ideas/new', { project: 'p', title: 'App per le piante', problema: 'Dimentico di annaffiare' })
  assert.equal(created.status, 200)
  const { path: rel } = await created.json()
  assert.equal((await ideas()).find(i => i.path === rel).stato, 'grezza')
  assert.equal((await post('/api/ideas', { path: rel, stato: 'pronta', valore: 4 })).status, 200)
  const idea = (await ideas()).find(i => i.path === rel)
  assert.deepEqual([idea.stato, idea.valore, idea.sforzo], ['pronta', 4, 3])
  assert.equal((await post('/api/ideas', { path: rel, valore: 9 })).status, 400)
  assert.equal((await post('/api/ideas', { path: 'sistema/prompt.md', stato: 'pronta' })).status, 403)
  assert.equal((await post('/api/ideas', { path: rel, stato: 'fatta' }, 'http://evil.example')).status, 403)
  assert.equal((await ideas()).find(i => i.path === rel).stato, 'pronta')
})

test('le approvazioni di opencode arrivano al sito, si decidono con cookie e Origin giusti e mai con "always"', { skip: SOLO_POSIX }, async () => {
  const cookie = await login()
  const get = async () => (await (await fetch(`${base()}/api/approvals`, { headers: { cookie } })).json()).approvals
  const post = (body, origin = base()) => fetch(`${base()}/api/approvals`, { method: 'POST', headers: { cookie, origin, 'content-type': 'application/json' }, body: JSON.stringify(body) })
  const [stream] = await until(async () => fakeStreams.size > 0 && [...fakeStreams])
  const ask = (id, directory) =>
    stream.write(`data: ${JSON.stringify({ type: 'permission.asked', location: { directory }, data: { id, sessionID: 'ses_1', action: 'bash', resources: ['echo ciao'] } })}\n\n`)

  ask('per_1', '/work')
  const [item] = await until(async () => {
    const list = await get()
    return list.length > 0 && list
  })
  assert.deepEqual([item.fonte, item.strumento, item.etichetta, item.fermabile], ['opencode', 'bash', 'echo ciao', true])
  assert.equal((await fetch(`${base()}/api/approvals`)).status, 401)
  assert.equal((await post({ id: item.id, decision: 'once' }, 'http://evil.example')).status, 403)
  assert.equal((await post({ id: item.id, decision: 'always' })).status, 400)
  assert.equal((await post({ id: '../x', decision: 'once' })).status, 400)
  assert.equal((await post({ id: 'sconosciuta1', decision: 'once' })).status, 404)
  assert.equal((await get()).length, 1)

  assert.equal((await post({ id: item.id, decision: 'once' })).status, 200)
  const call = await until(async () => fakeCalls.find(c => c.url.includes('per_1')))
  assert.equal(call.url, '/api/session/ses_1/permission/per_1/reply?location%5Bdirectory%5D=%2Fwork')
  assert.equal(call.body, '{"decision":"once"}')
  assert.equal((await post({ id: item.id, decision: 'once' })).status, 404)

  ask('per_2', '/work')
  const [second] = await until(async () => {
    const list = await get()
    return list.length > 0 && list
  })
  assert.equal((await post({ id: second.id, decision: 'stop' })).status, 200)
  await until(async () => fakeCalls.find(c => c.url.includes('/interrupt')))
  assert.equal((await get()).length, 0)
})

const scenario = (passi, extra = {}) => JSON.stringify({ passi, ...extra })

test('una corsa di Claude parte dal sito: chiede il permesso nelle approvazioni, compare nell ufficio e si può fermare', { skip: SOLO_POSIX }, async () => {
  const cookie = await login()
  const get = async rotta => (await fetch(`${base()}${rotta}`, { headers: { cookie } })).json()
  const post = (rotta, body, origin = base()) => fetch(`${base()}${rotta}`, { method: 'POST', headers: { cookie, origin, 'content-type': 'application/json' }, body: JSON.stringify(body) })
  const lavoro = path.join(root, 'lavoro')
  await fs.mkdir(path.join(brain, 'progetti', 'uno'), { recursive: true })
  await fs.mkdir(lavoro, { recursive: true })
  await fs.writeFile(path.join(brain, 'progetti', 'uno', 'progetto.md'), `---\nname: uno\ncartella: ${lavoro}\n---\n# uno\n`)

  assert.equal((await fetch(`${base()}/api/runs`)).status, 401)
  assert.equal((await fetch(`${base()}/api/profiles`)).status, 401)
  assert.deepEqual(await get('/api/runs'), { abilitato: true, motivo: '', runs: [], sandboxDisponibile: true })
  const { profili } = await get('/api/profiles')
  assert.equal(profili.find(p => p.profilo === 'pizzarouter').stato, 'pronto')
  assert.ok(!JSON.stringify(profili).includes('chiave-di-prova'))
  assert.equal((await fs.stat(`${socket}.approva`)).mode & 0o777, 0o600, 'il socket delle approvazioni è privato e non è quello dei codici')

  const prompt = scenario([{ strumento: 'Bash', input: { command: 'ls' }, chiedi: true }, { risultato: { result: 'fatto', num_turns: 2, total_cost_usd: 0.01 } }])
  assert.equal((await post('/api/run', { profilo: 'pizzarouter', progetto: 'uno', prompt }, 'http://evil.example')).status, 403)
  assert.equal((await fetch(`${base()}/api/run`, { method: 'POST', headers: { origin: base(), 'content-type': 'application/json' }, body: '{}' })).status, 401)
  assert.equal((await post('/api/run', { profilo: 'pizzarouter', prompt })).status, 400)
  assert.equal((await post('/api/run', { progetto: 'uno', prompt })).status, 400)
  assert.deepEqual((await get('/api/runs')).runs, [])

  const started = await post('/api/run', { profilo: 'pizzarouter', progetto: 'uno', agente: 'revisore', prompt })
  assert.equal(started.status, 200)
  const { run } = await started.json()
  assert.deepEqual([run.stato, run.agente, run.profilo, run.progetto], ['in-corso', 'revisore', 'pizzarouter', 'uno'])

  const [item] = await until(async () => {
    const { approvals } = await get('/api/approvals')
    return approvals.length > 0 && approvals
  })
  assert.deepEqual([item.fonte, item.agente, item.strumento, item.etichetta, item.fermabile], ['claude', 'revisore', 'Bash', 'ls', true])
  assert.equal((await post('/api/approvals', { id: item.id, decision: 'once' })).status, 200)
  const done = await until(async () => (await get('/api/runs')).runs.find(r => r.id === run.id && r.stato === 'finita'))
  assert.deepEqual([done.turni, done.costo, done.risultato], [2, 0.01, 'fatto'])

  const office = await get('/api/office')
  const desk = office.agents.find(a => a.id === `claude:${run.id}`)
  assert.deepEqual([desk.parent, desk.type, desk.state], ['main', 'revisore', 'finito'])
  assert.equal(office.reports[0].text, 'fatto')

  const long = await post('/api/run', { profilo: 'pizzarouter', progetto: 'uno', prompt: scenario([{ attendi: 60_000 }]) })
  const { run: second } = await long.json()
  assert.equal((await post('/api/run/stop', { id: second.id }, 'http://evil.example')).status, 403)
  assert.equal((await post('/api/run/stop', { id: 'non-esiste' })).status, 404)
  assert.equal((await post('/api/run/stop', { id: second.id })).status, 200)
  await until(async () => (await get('/api/runs')).runs.find(r => r.id === second.id && r.stato === 'fermata'))
  assert.equal((await post('/api/run/stop', { id: second.id })).status, 404)
  assert.deepEqual((await get('/api/approvals')).approvals, [])
})

test('lo storico: ogni corsa finita resta nel registro con i suoi consumi e i totali, la pagina viene avvisata e la richiesta non si scrive', { skip: SOLO_POSIX }, async () => {
  const cookie = await login()
  const get = async rotta => (await fetch(`${base()}${rotta}`, { headers: { cookie } })).json()
  const RISERVATO = 'RICHIESTA-RISERVATA-5d2f-NON-VA-NEL-REGISTRO'
  assert.equal((await fetch(`${base()}/api/storico`)).status, 401)

  // Le due corse del test di prima (una finita, una fermata) sono già nel registro.
  const prima = await until(async () => {
    const dati = await get('/api/storico')
    return dati.voci.length === 2 && dati
  })
  assert.deepEqual(prima.voci.map(v => [v.agente, v.esito, v.errore]), [['', 'fermata', 'stopped'], ['revisore', 'finita', '']])
  assert.deepEqual([prima.voci[1].turni, prima.voci[1].costo, prima.voci[1].profilo, prima.voci[1].progetto], [2, 0.01, 'pizzarouter', 'uno'])
  assert.equal(prima.errore, '')

  const flusso = await fetch(`${base()}/api/events`, { headers: { cookie } })
  const letto = (async () => {
    let visto = ''
    for await (const parte of flusso.body) {
      visto += Buffer.from(parte).toString('utf8')
      if (visto.includes('event: storico')) return true
    }
    return false
  })()
  try {
    const risultato = { result: `ecco ${RISERVATO}`, num_turns: 3, total_cost_usd: 0.25, session_id: 'sess-x', stop_reason: 'end_turn', modelUsage: { 'claude-sonnet-5': { inputTokens: 10, outputTokens: 20, cacheReadInputTokens: 300, cacheCreationInputTokens: 40, costUSD: 0.25 } } }
    const avvio = await fetch(`${base()}/api/run`, { method: 'POST', headers: { cookie, origin: base(), 'content-type': 'application/json' }, body: JSON.stringify({ profilo: 'pizzarouter', progetto: 'uno', prompt: scenario([{ risultato }], { nota: RISERVATO }) }) })
    assert.equal(avvio.status, 200)
    assert.equal(await Promise.race([letto, new Promise(resolve => setTimeout(() => resolve('mai arrivato'), 5000))]), true, 'la pagina aperta riceve l avviso')
  } finally {
    await flusso.body.cancel()
  }

  const dopo = await until(async () => {
    const dati = await get('/api/storico')
    return dati.voci.length === 3 && dati
  })
  assert.deepEqual(dopo.voci[0].consumi, { input: 350, output: 20, cacheLetti: 300, cacheScritti: 40 })
  assert.deepEqual([dopo.voci[0].modelloUsato, dopo.voci[0].sessione, dopo.voci[0].costo], ['claude-sonnet-5', 'sess-x', 0.25])
  assert.deepEqual(dopo.riepilogo.sempre, { corse: 3, costo: 0.26, input: 350, output: 20 })
  assert.deepEqual(dopo.riepilogo.oggi, dopo.riepilogo.sempre)
  assert.deepEqual(dopo.riepilogo.perProfilo, [{ profilo: 'pizzarouter', corse: 3, costo: 0.26, input: 350, output: 20 }])

  const file = path.join(brain, '.storico', 'corse.jsonl')
  assert.equal((await fs.stat(file)).mode & 0o777, 0o600)
  assert.equal((await fs.stat(path.dirname(file))).mode & 0o777, 0o700)
  const testo = await fs.readFile(file, 'utf8')
  assert.ok(!testo.includes(RISERVATO), 'né la richiesta né il risultato entrano nel registro')
  assert.ok(!testo.includes(root), 'nessun percorso entra nel registro')
  assert.equal(testo.trim().split('\n').length, 3)
})

test('un secondo sito sullo stesso socket non lo toglie al primo e si ferma', { skip: SOLO_POSIX }, async () => {
  const altra = await freePort()
  const { status, stderr } = spawnSync(process.execPath, [SERVER], { env: { ...env, AUTOSTRADA_PORT: String(altra) }, encoding: 'utf8', timeout: 20_000 })
  assert.equal(status, 1)
  assert.match(stderr, /un altro sito ascolta già su questo socket/)
  const { stdout } = spawnSync(process.execPath, [ENTRA, '--stampa'], { env, encoding: 'utf8' })
  assert.match(stdout.trim(), new RegExp(`^http://127\\.0\\.0\\.1:${port}/\\?c=`), 'il primo sito risponde ancora')
  assert.equal((await fs.stat(socket)).mode & 0o777, 0o600)
})

test('il sito tiene il blocco dei suoi due socket: chi parte insieme a lui non può aprirli', { skip: process.platform !== 'linux' && 'il blocco dei socket è solo per Linux' }, async () => {
  await assert.rejects(() => prenotaSocket(socket), /ascolta già su questo socket/)
  await assert.rejects(() => prenotaSocket(`${socket}.approva`), /ascolta già su questo socket/)
})

test('se sul percorso del socket c è un file qualunque, il sito non parte e non lo cancella', { skip: SOLO_POSIX }, async () => {
  const file = path.join(root, 'non-un-socket.sock')
  await fs.writeFile(file, 'dati miei\n')
  const altra = await freePort()
  const { status, stderr } = spawnSync(process.execPath, [SERVER], { env: { ...env, AUTOSTRADA_PORT: String(altra), AUTOSTRADA_SOCKET: file }, encoding: 'utf8', timeout: 20_000 })
  assert.equal(status, 1)
  assert.match(stderr, /non è un socket/)
  assert.equal(await fs.readFile(file, 'utf8'), 'dati miei\n')
})

test('entra non apre niente se dal socket non arriva la risposta di un sito', { skip: SOLO_POSIX }, async () => {
  const esegui = finto =>
    new Promise(resolve => {
      const figlio = spawn(process.execPath, [ENTRA, '--stampa'], { env: { ...env, AUTOSTRADA_SOCKET: finto } })
      let stdout = ''
      let stderr = ''
      figlio.stdout.on('data', c => (stdout += c))
      figlio.stderr.on('data', c => (stderr += c))
      figlio.on('close', status => resolve({ status, stdout, stderr }))
    })
  for (const [i, risposta] of ['ciao\n', 'x'.repeat(5000), '{"code":1,"port":"no"}\n', '', `${JSON.stringify({ code: 'a'.repeat(2000), port: 4000 })}\n`, '{"code":"a","port":70000}\n'].entries()) {
    const finto = path.join(root, `finto-${i}.sock`)
    const server = net.createServer(conn => conn.end(risposta))
    await new Promise(resolve => server.listen(finto, resolve))
    try {
      const { status, stdout, stderr } = await esegui(finto)
      assert.equal(status, 1, `risposta ${i}`)
      assert.equal(stdout, '', `risposta ${i}: non stampa un link`)
      assert.match(stderr, /non è del sito/, `risposta ${i}`)
    } finally {
      server.close()
    }
  }
})

test('le copie isolate dal sito: la corsa lavora sulla copia, le modifiche si vedono e si tengono o si scartano', { skip: SOLO_POSIX }, async () => {
  const cookie = await login()
  const get = async rotta => (await fetch(`${base()}${rotta}`, { headers: { cookie } })).json()
  const stato = async rotta => (await fetch(`${base()}${rotta}`, { headers: { cookie } })).status
  const apri = (rotta, body, origin = base()) => fetch(`${base()}${rotta}`, { method: 'POST', headers: { cookie, origin, 'content-type': 'application/json' }, body: JSON.stringify(body) })
  const lavoro = path.join(root, 'lavoro-git')
  const senzaGit = path.join(root, 'lavoro-senza-git')
  for (const [nome, cartella] of [['conGit', lavoro], ['senzaGit', senzaGit]]) {
    await fs.mkdir(path.join(brain, 'progetti', nome), { recursive: true })
    await fs.mkdir(cartella, { recursive: true })
    await fs.writeFile(path.join(brain, 'progetti', nome, 'progetto.md'), `---\nname: ${nome}\ncartella: ${cartella}\n---\n# ${nome}\n`)
  }
  await fs.writeFile(path.join(lavoro, 'a.txt'), 'uno\n')
  const git = (...args) => {
    const esito = spawnSync('git', args, { cwd: lavoro, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: lavoro, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'Prova', GIT_AUTHOR_EMAIL: 'prova@esempio.test', GIT_COMMITTER_NAME: 'Prova', GIT_COMMITTER_EMAIL: 'prova@esempio.test' } })
    assert.equal(esito.status, 0, esito.stderr)
    return esito.stdout.trim()
  }
  git('init', '-q', '-b', 'main')
  git('add', '-A')
  git('commit', '-q', '-m', 'base')

  assert.equal((await fetch(`${base()}/api/copie`)).status, 401)
  assert.deepEqual(await get('/api/copie'), { copie: [] })
  const avvio = await apri('/api/run', { profilo: 'pizzarouter', progetto: 'conGit', prompt: scenario([{ file: { 'a.txt': 'due\n', 'nuovo.txt': 'ciao\n' } }, { attendi: 60_000 }]), copiaIsolata: true })
  assert.equal(avvio.status, 200)
  const { run } = await avvio.json()
  assert.match(run.copia, /^[0-9a-f]{16}$/)

  const [copia] = (await get('/api/copie')).copie
  assert.deepEqual([copia.id, copia.progetto, copia.inCorso, copia.completa, copia.ramo], [run.copia, 'conGit', true, true, `autostrada/${run.copia}`])
  assert.deepEqual(Object.keys(copia).sort(), ['attivita', 'base', 'completa', 'creata', 'id', 'inCorso', 'progetto', 'ramo', 'repo'], 'non si dice dove la copia tiene i suoi file')
  const cambi = await until(async () => {
    const letti = await get(`/api/copie/modifiche?id=${copia.id}`)
    return letti.file?.length === 2 && letti
  })
  assert.deepEqual(cambi.file.map(f => [f.path, f.stato]).sort(), [['a.txt', 'modificato'], ['nuovo.txt', 'nuovo']])
  assert.match((await get(`/api/copie/patch?id=${copia.id}&file=nuovo.txt`)).testo, /\+ciao/)
  assert.equal(await stato(`/api/copie/patch?id=${copia.id}&file=nonmodificato.txt`), 404)
  assert.equal(await stato(`/api/copie/patch?id=${copia.id}&file=${encodeURIComponent('../../etc/passwd')}`), 400)
  assert.equal(await stato('/api/copie/modifiche?id=non-esiste'), 404)
  assert.equal(await stato('/api/copie/modifiche'), 404)
  assert.equal(await stato(`/api/copie/patch?id=${copia.id}&file=${encodeURIComponent('a\0b')}`), 400, 'niente NUL nel nome del file')
  assert.equal(await stato(`/api/copie/patch?id=${copia.id}&file=${'a'.repeat(5000)}`), 400, 'un nome di file troppo lungo')
  assert.equal(await stato(`/api/copie/patch?id=${copia.id}`), 400, 'senza il nome del file')
  assert.equal(await stato(`/api/copie/tieni`), 404, 'tenere si fa solo con POST')
  assert.equal((await fetch(`${base()}/api/copie`, { headers: { cookie } })).headers.get('cache-control'), 'no-store')
  for (const azione of ['tieni', 'scarta']) {
    for (const id of [5, null, ['x'], { id: copia.id }, `${copia.id}/../x`, copia.id.toUpperCase()]) assert.equal((await apri(`/api/copie/${azione}`, { id })).status, 404, `${azione} con id ${JSON.stringify(id)}`)
    const storto = await fetch(`${base()}/api/copie/${azione}`, { method: 'POST', headers: { cookie, origin: base(), 'content-type': 'application/json' }, body: '{non json' })
    assert.equal(storto.status, 400)
    const senzaTipo = await fetch(`${base()}/api/copie/${azione}`, { method: 'POST', headers: { cookie, origin: base() }, body: JSON.stringify({ id: copia.id }) })
    assert.equal(senzaTipo.status, 415)
  }

  for (const azione of ['tieni', 'scarta']) {
    const rifiutata = await apri(`/api/copie/${azione}`, { id: copia.id })
    assert.equal(rifiutata.status, 409, `finché la corsa ci lavora non si fa ${azione}`)
    assert.match((await rifiutata.json()).error, /sta ancora lavorando/)
  }
  assert.equal((await apri('/api/copie/tieni', { id: copia.id }, 'http://evil.example')).status, 403)
  assert.equal((await fetch(`${base()}/api/copie/tieni`, { method: 'POST', headers: { origin: base(), 'content-type': 'application/json' }, body: JSON.stringify({ id: copia.id }) })).status, 401)

  assert.equal((await apri('/api/run/stop', { id: run.id })).status, 200)
  await until(async () => (await get('/api/runs')).runs.find(r => r.id === run.id && r.stato === 'fermata'))
  assert.equal((await get('/api/copie')).copie[0].inCorso, false)

  const tenuta = await (await apri('/api/copie/tieni', { id: copia.id })).json()
  assert.deepEqual([tenuta.ramo, tenuta.file], [`autostrada/${run.copia}`, 2])
  assert.equal(git('show', `${tenuta.ramo}:nuovo.txt`), 'ciao')
  assert.equal(git('rev-parse', '--abbrev-ref', 'HEAD'), 'main')
  assert.equal(git('status', '--porcelain'), '', 'il progetto non è stato toccato')
  assert.deepEqual((await get('/api/copie')).copie, [])
  assert.equal((await apri('/api/copie/tieni', { id: copia.id })).status, 404)

  const altra = await (await apri('/api/run', { profilo: 'pizzarouter', progetto: 'conGit', prompt: scenario([{ file: { 'b.txt': 'x\n' } }, { risultato: {} }]), copiaIsolata: true })).json()
  await until(async () => (await get('/api/runs')).runs.find(r => r.id === altra.run.id && r.stato === 'finita'))
  assert.equal((await apri('/api/copie/scarta', { id: altra.run.copia })).status, 200)
  assert.deepEqual((await get('/api/copie')).copie, [])
  assert.equal((await apri('/api/copie/scarta', { id: altra.run.copia })).status, 404)
  assert.equal((await fs.readdir(path.join(root, 'copie'))).length, 0, 'non resta niente sul disco')

  const rifiutata = await apri('/api/run', { profilo: 'pizzarouter', progetto: 'senzaGit', prompt: scenario([{ risultato: {} }]), copiaIsolata: true })
  assert.equal(rifiutata.status, 409)
  assert.match((await rifiutata.json()).error, /git/)
  assert.deepEqual((await get('/api/runs')).runs.filter(r => r.progetto === 'senzaGit'), [])
})

test('una copia a metà (preparazione interrotta) si vede, non si guarda né si tiene, e si scarta', { skip: SOLO_POSIX }, async () => {
  const cookie = await login()
  const get = async rotta => (await fetch(`${base()}${rotta}`, { headers: { cookie } })).json()
  const apri = (rotta, body) => fetch(`${base()}${rotta}`, { method: 'POST', headers: { cookie, origin: base(), 'content-type': 'application/json' }, body: JSON.stringify(body) })
  const id = 'abcdef0123456789'
  const radice = path.join(root, 'copie')
  const scheda = { id, progetto: 'conGit', attivita: 'Preparazione interrotta', repo: path.join(root, 'lavoro-git'), gitDir: path.join(root, 'lavoro-git', '.git'), oggetti: path.join(root, 'lavoro-git', '.git', 'objects'), formato: 'sha1', base: 'a'.repeat(40), prefisso: '', ramo: `autostrada/${id}`, creata: Date.now(), completa: false }
  await fs.mkdir(path.join(radice, id), { recursive: true })
  await fs.writeFile(path.join(radice, `${id}.json`), JSON.stringify(scheda), { mode: 0o600 })

  const [copia] = (await get('/api/copie')).copie
  assert.deepEqual([copia.id, copia.completa, copia.inCorso], [id, false, false])
  for (const rotta of [`/api/copie/modifiche?id=${id}`, `/api/copie/patch?id=${id}&file=a.txt`]) assert.equal((await fetch(`${base()}${rotta}`, { headers: { cookie } })).status, 409, rotta)
  const tenuta = await apri('/api/copie/tieni', { id })
  assert.equal(tenuta.status, 409)
  assert.match((await tenuta.json()).error, /non è ancora pronta/)

  assert.equal((await apri('/api/copie/scarta', { id })).status, 200)
  assert.deepEqual((await get('/api/copie')).copie, [])
  assert.deepEqual(await fs.readdir(radice), [], 'non resta niente sul disco')
})

test('le regole di rilevamento: si leggono, si provano con l\'anteprima senza salvare, si salvano solo con cookie, Origin ed etag giusti', { skip: SOLO_POSIX }, async () => {
  const cookie = await login()
  const intestazioni = (origin = base()) => ({ cookie, origin, 'content-type': 'application/json' })
  const get = async () => (await fetch(`${base()}/api/regole`, { headers: { cookie } })).json()
  const post = (rotta, corpo, origin) => fetch(`${base()}${rotta}`, { method: 'POST', headers: intestazioni(origin), body: JSON.stringify(corpo) })
  const file = path.join(brain, 'sistema', 'regole-errori.json')

  assert.equal((await fetch(`${base()}/api/regole`)).status, 401)
  assert.equal((await fetch(`${base()}/api/regole`, { method: 'POST', body: '{}' })).status, 401)
  const prima = await get()
  assert.deepEqual([prima.personalizzate, prima.regole, prima.predefinite], [false, prima.predefinite, prima.predefinite])
  assert.equal(prima.regole.finestraGiorni, 30)
  assert.deepEqual([prima.limiti.ultime.min, prima.limiti.ultime.max, prima.limiti.ultime.intero], [3, 100, true])

  // L'anteprima risponde con le proposte che uscirebbero (qui nel registro c'è una sola corsa di un agente: nessuna) e non scrive il file.
  const bozza = { ...prima.regole, minCorse: 2, quotaProblemi: 0.5 }
  const anteprima = await post('/api/regole/anteprima', { regole: bozza })
  assert.equal(anteprima.status, 200)
  assert.ok(Array.isArray((await anteprima.json()).proposte))
  assert.equal((await post('/api/regole/anteprima', { regole: { ...bozza, minCorse: 1 } })).status, 400)
  assert.equal((await post('/api/regole/anteprima', { regole: bozza }, 'http://evil.example')).status, 403)
  await assert.rejects(fs.stat(file), { code: 'ENOENT' })

  // Il salvataggio: Origin sbagliata no, valori fuori limite no, senza etag no; poi sì, con file 600.
  assert.equal((await post('/api/regole', { regole: bozza, etag: prima.etag }, 'http://evil.example')).status, 403)
  assert.equal((await post('/api/regole', { regole: { ...bozza, finestraGiorni: 9999 }, etag: prima.etag })).status, 400)
  assert.equal((await post('/api/regole', { regole: bozza })).status, 400)
  await assert.rejects(fs.stat(file), { code: 'ENOENT' })
  const salvate = await post('/api/regole', { regole: bozza, etag: prima.etag })
  assert.equal(salvate.status, 200)
  assert.equal((await fs.stat(file)).mode & 0o777, 0o600)
  const dopo = await get()
  assert.deepEqual([dopo.personalizzate, dopo.regole.minCorse], [true, 2])
  // Un secondo salvataggio con l'etag di prima non cancella il primo.
  const vecchio = await post('/api/regole', { regole: { ...bozza, ultime: 50 }, etag: prima.etag })
  assert.equal(vecchio.status, 409)
  assert.equal((await get()).regole.ultime, prima.regole.ultime)
  // La rotta delle proposte continua a rispondere con le regole salvate.
  const proposte = await fetch(`${base()}/api/proposte`, { headers: { cookie } })
  assert.equal(proposte.status, 200)
  assert.ok(Array.isArray((await proposte.json()).proposte))
  await fs.rm(file)
})

test('la modalità senza sandbox: le rotte sono protette, e dove il sandbox c\'è (Linux) l\'interruttore non si accende e non si scrive niente', { skip: SOLO_POSIX }, async () => {
  const cookie = await login()
  const post = (corpo, origin = base()) => fetch(`${base()}/api/corse/config`, { method: 'POST', headers: { cookie, origin, 'content-type': 'application/json' }, body: JSON.stringify(corpo) })
  const file = path.join(brain, 'sistema', 'corse.json')

  assert.equal((await fetch(`${base()}/api/corse/config`)).status, 401)
  assert.equal((await fetch(`${base()}/api/corse/config`, { method: 'POST', body: '{}' })).status, 401)
  const stato = await (await fetch(`${base()}/api/corse/config`, { headers: { cookie } })).json()
  assert.deepEqual([stato.sandboxDisponibile, stato.senzaSandbox], [process.platform !== 'win32', false])
  assert.equal((await post({ senzaSandbox: true, etag: stato.etag }, 'http://evil.example')).status, 403)
  const rifiutata = await post({ senzaSandbox: true, etag: stato.etag })
  assert.equal(rifiutata.status, process.platform === 'win32' ? 200 : 409)
  if (process.platform !== 'win32') {
    assert.match((await rifiutata.json()).error, /sempre obbligatorio/)
    await assert.rejects(fs.stat(file), { code: 'ENOENT' })
  }
})

test('le correzioni proposte: si leggono, si modificano, si scartano e si ripristinano solo con cookie e Origin giusti; un testo tuo resta anche se il problema sparisce', { skip: SOLO_POSIX }, async () => {
  const cookie = await login()
  const get = async () => (await fetch(`${base()}/api/correzioni`, { headers: { cookie } })).json()
  const post = (corpo, origin = base()) => fetch(`${base()}/api/correzioni`, { method: 'POST', headers: { cookie, origin, 'content-type': 'application/json' }, body: JSON.stringify(corpo) })
  const file = path.join(brain, '.storico', 'correzioni.json')
  // La scheda del revisore com'è all'inizio (i test di prima l'hanno cambiata): ragionamento high, niente turni.
  const schedaPrima = await fs.readFile(agentsFile('revisore'), 'utf8')
  await fs.writeFile(agentsFile('revisore'), '---\nname: revisore\ndescription: Rivede il codice.\nmodel: sonnet\neffort: high\n---\nSei un revisore.\n')

  assert.equal((await fetch(`${base()}/api/correzioni`)).status, 401)
  assert.equal((await fetch(`${base()}/api/correzioni`, { method: 'POST', body: '{}' })).status, 401)
  // Nel registro non c'è abbastanza per una proposta: la coda è vuota e il file non serve.
  assert.deepEqual((await get()).correzioni, [])
  await assert.rejects(fs.stat(file), { code: 'ENOENT' })

  // Una correzione già in coda, con un testo scritto da te: il sito non la tocca anche se la corsa che l'aveva fatta nascere non c'è più.
  const id = 'c0123456789ab'
  const voce = { id, agente: 'revisore', tipo: 'costoso', testo: 'controlla il compito', corse: 4, modificata: true, stato: 'proposta', creata: 1, aggiornata: 2 }
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, JSON.stringify({ versione: 1, voci: [voce] }))
  // Il revisore ha un ragionamento scelto (high): per «costoso» il sito propone di abbassarlo di un gradino.
  const vista = { ...voce, rimedio: { campo: 'effort', da: 'high', a: 'medium' }, annullabile: false }
  assert.deepEqual((await get()).correzioni, [vista])

  assert.equal((await post({ id, azione: 'scarta' }, 'http://evil.example')).status, 403)
  assert.equal((await post({ id: '../x', azione: 'scarta' })).status, 400)
  assert.equal((await post({ id, azione: 'cancella' })).status, 400)
  assert.equal((await post({ azione: 'scarta' })).status, 400)
  assert.equal((await post({ id: 'c000000000000', azione: 'scarta' })).status, 404)
  assert.equal((await post({ id, azione: 'modifica', testo: '' })).status, 400)
  assert.deepEqual((await get()).correzioni, [vista])

  const modificata = await post({ id, azione: 'modifica', testo: 'Prova con sonnet' })
  assert.equal(modificata.status, 200)
  assert.deepEqual([(await modificata.json()).correzione.testo, (await get()).correzioni[0].testo], ['Prova con sonnet', 'Prova con sonnet'])
  assert.equal((await fs.stat(file)).mode & 0o777, 0o600)
  await fs.writeFile(agentsFile('revisore'), schedaPrima)
  // Scartata: la risposta lo dice; senza una proposta che la sostenga, al giro dopo non c'è più (se il problema tornasse, tornerebbe come nuova).
  const scartata = await post({ id, azione: 'scarta' })
  assert.deepEqual([scartata.status, (await scartata.json()).correzione.stato], [200, 'scartata'])
  assert.deepEqual((await get()).correzioni, [])
  assert.equal((await post({ id, azione: 'ripristina' })).status, 404)
  await fs.rm(file)
})

test('applicare una correzione dal sito: si vede cosa cambierebbe, si applica solo con Consenti e valori giusti, si annulla, e la scheda cambia di una riga sola', { skip: SOLO_POSIX }, async () => {
  const cookie = await login()
  const intestazioni = (origin = base()) => ({ cookie, origin, 'content-type': 'application/json' })
  const get = async () => (await fetch(`${base()}/api/correzioni`, { headers: { cookie } })).json()
  const post = (corpo, origin) => fetch(`${base()}/api/correzioni`, { method: 'POST', headers: intestazioni(origin), body: JSON.stringify(corpo) })
  const scheda = agentsFile('revisore')
  const registro = path.join(brain, '.storico', 'corse.jsonl')
  const registroPrima = await fs.readFile(registro, 'utf8').catch(() => '')
  const modoPrima = (await fs.stat(scheda)).mode & 0o777
  const tabella = path.join(brain, 'sistema', 'agenti.json')
  const tabellaPrima = await fs.readFile(tabella, 'utf8').catch(() => null)
  const ripristinoScheda = await fs.readFile(scheda, 'utf8')
  // La scheda del revisore com'è all'inizio (i test di prima l'hanno cambiata): senza turni scelti.
  const schedaPrima = '---\nname: revisore\ndescription: Rivede il codice.\nmodel: sonnet\neffort: high\n---\nSei un revisore.\n'
  await fs.writeFile(scheda, schedaPrima)
  const riga = (n, errore) =>
    JSON.stringify({
      timestamp: new Date(Date.now() - 60_000 - n).toISOString(),
      'gen_ai.operation.name': 'invoke_agent',
      'gen_ai.agent.name': 'revisore',
      'error.type': errore,
      'autostrada.run.id': `prova-${n}`,
      'autostrada.start': new Date(Date.now() - 120_000 - n).toISOString(),
      'autostrada.profile': 'abbonamento',
      'autostrada.project': 'alfa',
      'autostrada.status': errore === '' ? 'finita' : 'fallita',
      'autostrada.isolated_copy': false,
    })
  try {
    // Una correzione per un agente che non ha più il file: non si applica niente (404), e la correzione non cambia.
    const fantasma = { id: 'c0123456789ab', agente: 'fantasma', tipo: 'spesa-finita', testo: 'alza la spesa', corse: 3, modificata: true, stato: 'proposta', creata: 1, aggiornata: 2 }
    await fs.mkdir(path.join(brain, '.storico'), { recursive: true })
    await fs.writeFile(path.join(brain, '.storico', 'correzioni.json'), JSON.stringify({ versione: 1, voci: [fantasma] }))
    assert.equal((await post({ id: fantasma.id, azione: 'applica', campo: 'maxSpesa', da: '', a: '1.5' })).status, 404)
    assert.equal((await post({ id: fantasma.id, azione: 'annulla' })).status, 409)
    assert.equal(await fs.readFile(tabella, 'utf8').catch(() => null), tabellaPrima, 'la tabella degli agenti non cambia')
    await fs.rm(path.join(brain, '.storico', 'correzioni.json'))

    // Tre corse del revisore, due finite per i turni: la proposta "turni finiti" nasce da sola, con la modifica che farebbe (nella scheda non c'è maxTurns: parte dai 30 predefiniti).
    await fs.appendFile(registro, `${[riga(1, 'error_max_turns'), riga(2, 'error_max_turns'), riga(3, '')].join('\n')}\n`)
    const proposta = (await get()).correzioni.find(c => c.agente === 'revisore' && c.tipo === 'turni-finiti')
    assert.ok(proposta, 'la proposta c’è')
    assert.deepEqual(proposta.rimedio, { campo: 'maxTurns', da: '', a: '45' })
    assert.equal(proposta.stato, 'proposta')
    assert.equal(await fs.readFile(scheda, 'utf8'), schedaPrima, 'guardare non cambia niente')

    // Senza cookie, con un'altra Origin, con valori che non sono quelli visti o inventati: niente cambia.
    assert.equal((await fetch(`${base()}/api/correzioni`, { method: 'POST', body: '{}' })).status, 401)
    const visto = { id: proposta.id, azione: 'applica', ...proposta.rimedio }
    assert.equal((await post(visto, 'http://evil.example')).status, 403)
    for (const storto of [{ a: '99' }, { a: '' }, { da: '30' }, { campo: 'tools' }, { campo: 'effort', da: 'high', a: 'low' }, { campo: undefined }, { a: 45 }, { a: '45 ' }, { da: undefined }]) {
      const risposta = await post({ ...visto, ...storto })
      assert.ok([400, 409].includes(risposta.status), `${JSON.stringify(storto)} → ${risposta.status}`)
    }
    assert.equal((await post({ id: proposta.id, azione: 'applica' })).status, 409, 'senza dire cosa si è visto non si applica')
    assert.equal((await post({ id: 'c000000000000', azione: 'applica', ...proposta.rimedio })).status, 404)
    assert.equal(await fs.readFile(scheda, 'utf8'), schedaPrima)

    // Applica: la scheda cambia di una riga, e le altre voci (anche quelle che il sito non conosce) restano.
    const applicata = await post(visto)
    assert.equal(applicata.status, 200)
    assert.deepEqual((await applicata.json()).correzione.applicata.a, '45')
    const dopo = await fs.readFile(scheda, 'utf8')
    assert.match(dopo, /^maxTurns: 45$/m)
    assert.equal(dopo.replace(/^maxTurns: 45\n/m, ''), schedaPrima, 'solo la riga nuova, il resto identico')
    assert.equal((await fs.stat(scheda)).mode & 0o777, modoPrima, 'i permessi del file non cambiano')
    const lista = (await get()).correzioni.find(c => c.id === proposta.id)
    assert.deepEqual([lista.stato, lista.annullabile, lista.rimedio], ['applicata', true, null])
    assert.equal((await post(visto)).status, 409, 'una volta sola')
    assert.equal((await post({ id: proposta.id, azione: 'scarta' })).status, 409)
    assert.equal((await post({ id: proposta.id, azione: 'modifica', testo: 'altro' })).status, 409)
    assert.equal((await fs.readFile(scheda, 'utf8')), dopo)

    // Se la scheda cambia da un'altra parte, annullare non la tocca.
    await fs.writeFile(scheda, dopo.replace('maxTurns: 45', 'maxTurns: 50'))
    assert.equal((await get()).correzioni.find(c => c.id === proposta.id).annullabile, false)
    assert.equal((await post({ id: proposta.id, azione: 'annulla' })).status, 409)
    assert.match(await fs.readFile(scheda, 'utf8'), /^maxTurns: 50$/m)
    await fs.writeFile(scheda, dopo)

    // Annulla: la scheda torna identica a com'era, e la correzione torna una proposta.
    const annullata = await post({ id: proposta.id, azione: 'annulla' })
    assert.equal(annullata.status, 200)
    assert.equal(await fs.readFile(scheda, 'utf8'), schedaPrima)
    assert.deepEqual((await get()).correzioni.find(c => c.id === proposta.id).rimedio, { campo: 'maxTurns', da: '', a: '45' })
    assert.equal((await post({ id: proposta.id, azione: 'annulla' })).status, 409)

    // «Togli dal registro»: non finché si può annullare; quando la scheda è stata cambiata da un'altra parte sì, e la scheda resta com'è.
    await post(visto)
    assert.equal((await post({ id: proposta.id, azione: 'rimuovi' })).status, 409, 'si può ancora annullare')
    assert.equal((await post({ id: proposta.id, azione: 'rimuovi' }, 'http://evil.example')).status, 403)
    assert.equal((await fetch(`${base()}/api/correzioni`, { method: 'POST', body: JSON.stringify({ id: proposta.id, azione: 'rimuovi' }) })).status, 401)
    const applicataDi = await fs.readFile(scheda, 'utf8')
    await fs.writeFile(scheda, applicataDi.replace('maxTurns: 45', 'maxTurns: 50'))
    const tolta = await post({ id: proposta.id, azione: 'rimuovi' })
    assert.deepEqual([tolta.status, (await tolta.json()).correzione.id], [200, proposta.id])
    assert.match(await fs.readFile(scheda, 'utf8'), /^maxTurns: 50$/m, 'la scheda non si tocca')
    assert.equal((await post({ id: proposta.id, azione: 'rimuovi' })).status, 404)
    // Il problema c'è ancora: la proposta torna, nuova e con il rimedio calcolato sulla scheda di adesso.
    const nuova = (await get()).correzioni.find(c => c.agente === 'revisore' && c.tipo === 'turni-finiti')
    assert.deepEqual([nuova.stato, nuova.id !== proposta.id, nuova.rimedio], ['proposta', true, { campo: 'maxTurns', da: '50', a: '75' }])
  } finally {
    await fs.writeFile(scheda, ripristinoScheda)
    await fs.writeFile(registro, registroPrima)
    await fs.rm(path.join(brain, '.storico', 'correzioni.json'), { force: true })
    if (tabellaPrima === null) await fs.rm(tabella, { force: true })
    else await fs.writeFile(tabella, tabellaPrima)
  }
})

test('i controlli di un progetto: si vedono dal package.json, il verificatore si crea solo a richiesta, e gli esiti del suo rapporto vanno nel registro (mai «ok» se il rapporto non torna)', { skip: SOLO_POSIX }, async () => {
  const cookie = await login()
  const get = async rotta => (await fetch(`${base()}${rotta}`, { headers: { cookie } })).json()
  const post = (rotta, corpo, origin = base()) => fetch(`${base()}${rotta}`, { method: 'POST', headers: { cookie, origin, 'content-type': 'application/json' }, body: JSON.stringify(corpo) })
  const lavoroV = path.join(root, 'lavoro-verifiche')
  const agente = agentsFile('verificatore')
  await fs.mkdir(path.join(brain, 'progetti', 'verifiche'), { recursive: true })
  await fs.mkdir(lavoroV, { recursive: true })
  await fs.writeFile(path.join(brain, 'progetti', 'verifiche', 'progetto.md'), `---\nname: verifiche\ncartella: ${lavoroV}\n---\n# verifiche\n`)
  await fs.writeFile(path.join(lavoroV, 'package.json'), JSON.stringify({ scripts: { test: 'node --test', typecheck: 'tsc --noEmit', build: 'rm -rf dist', deploy: 'echo no' } }))

  assert.equal((await fetch(`${base()}/api/controlli?progetto=verifiche`)).status, 401)
  assert.equal((await fetch(`${base()}/api/controlli/verifica`, { method: 'POST', body: '{}' })).status, 401)
  assert.equal((await fetch(`${base()}/api/controlli/agente`, { method: 'POST', body: '{}' })).status, 401)
  assert.equal((await post('/api/controlli/agente', {}, 'http://evil.example')).status, 403)
  assert.equal((await post('/api/controlli/verifica', { progetto: 'verifiche', controlli: ['test'], profilo: 'pizzarouter', copiaIsolata: false }, 'http://evil.example')).status, 403)

  // Solo i tre nomi noti: build e deploy non si propongono; di ogni controllo si vede il comando fisso e lo script.
  const prima = await get('/api/controlli?progetto=verifiche')
  assert.deepEqual(prima.controlli.map(c => [c.nome, c.comando, c.script]), [['test', 'npm test', 'node --test'], ['typecheck', 'npm run typecheck', 'tsc --noEmit']])
  assert.deepEqual([prima.agente, prima.inCorso, prima.esiti, prima.motivo], [false, null, [], ''])
  const senzaCartella = await get('/api/controlli?progetto=non-esiste')
  assert.deepEqual([senzaCartella.controlli, senzaCartella.motivo !== '', senzaCartella.agente], [[], true, false])

  // Senza il verificatore non parte niente; il verificatore si crea solo con la richiesta e poi non si tocca più.
  const corpo = { progetto: 'verifiche', controlli: ['test', 'typecheck'], profilo: 'pizzarouter', copiaIsolata: false }
  assert.equal((await post('/api/controlli/verifica', corpo)).status, 409)
  const creato = await post('/api/controlli/agente', {})
  assert.deepEqual([creato.status, (await creato.json()).creato], [200, true])
  const definizione = await fs.readFile(agente, 'utf8')
  assert.match(definizione, /^tools: Bash, Read, Grep, Glob$/m)
  assert.match(definizione, /^disallowedTools: Edit, Write, NotebookEdit$/m)
  await fs.writeFile(agente, definizione.replace('effort: low', 'effort: medium'))
  assert.equal((await (await post('/api/controlli/agente', {})).json()).creato, false)
  assert.match(await fs.readFile(agente, 'utf8'), /^effort: medium$/m, 'un verificatore già c’è (anche cambiato da te): non si riscrive')
  assert.equal((await get('/api/controlli?progetto=verifiche')).agente, true)

  // Richieste sbagliate: niente parte.
  for (const storto of [{ controlli: [] }, { controlli: ['build'] }, { controlli: ['lint'] }, { controlli: ['test', 'test'] }, { controlli: 'test' }, { progetto: 'non-esiste' }, { copiaIsolata: 'si' }, { profilo: 'inventato' }]) {
    const risposta = await post('/api/controlli/verifica', { ...corpo, ...storto })
    assert.ok([400, 404].includes(risposta.status), `${JSON.stringify(storto)} → ${risposta.status}`)
  }
  assert.deepEqual((await get('/api/controlli?progetto=verifiche')).esiti, [])

  // Un rapporto giusto: gli esiti vanno nel registro, uno per controllo, con il numero di errori e le righe oscurate.
  const rapporto = (oggetto, testo = 'Fatto.') => `${testo}\n\`\`\`json\n${typeof oggetto === 'string' ? oggetto : JSON.stringify(oggetto)}\n\`\`\``
  await fs.writeFile(path.join(lavoroV, 'rapporto-finto.md'), rapporto({ controlli: [{ nome: 'test', esito: 'errori', errori: 2, righe: ['FAIL a.test.mjs', 'chiave sk-ant-api03-' + 'Q7'.repeat(20)] }, { nome: 'typecheck', esito: 'ok', errori: 0, righe: [] }] }))
  const avviata = await post('/api/controlli/verifica', corpo)
  assert.equal(avviata.status, 200)
  const { run } = await avviata.json()
  assert.deepEqual([run.agente, run.progetto, run.copia], ['verificatore', 'verifiche', null])
  const dopo = await until(async () => {
    const dati = await get('/api/controlli?progetto=verifiche')
    return dati.esiti.length === 2 && dati
  })
  assert.deepEqual(dopo.esiti.map(e => [e.controllo, e.esito, e.errori, e.corsa, e.copia]).sort(), [['test', 'errori', 2, run.id, false], ['typecheck', 'ok', 0, run.id, false]])
  assert.deepEqual(dopo.esiti.find(e => e.controllo === 'test').righe, ['FAIL a.test.mjs', 'chiave [REDATTO]'])
  assert.equal(dopo.inCorso, null)
  const registro = path.join(brain, '.storico', 'errori.jsonl')
  assert.equal((await fs.stat(registro)).mode & 0o777, 0o600)
  assert.doesNotMatch(await fs.readFile(registro, 'utf8'), /sk-ant|Q7Q7/)

  // Un rapporto che non torna (ok con errori, controllo mancante): nessun «ok».
  await fs.writeFile(path.join(lavoroV, 'rapporto-finto.md'), rapporto({ controlli: [{ nome: 'test', esito: 'ok', errori: 5, righe: [] }] }))
  const seconda = await (await post('/api/controlli/verifica', corpo)).json()
  const storto = await until(async () => {
    const dati = await get('/api/controlli?progetto=verifiche')
    return dati.esiti.filter(e => e.corsa === seconda.run.id).length === 2 && dati
  })
  assert.deepEqual(storto.esiti.filter(e => e.corsa === seconda.run.id).map(e => [e.controllo, e.esito]).sort(), [['test', 'non-verificato'], ['typecheck', 'non-verificato']])
  // Senza rapporto del tutto (il file non c'è): lo stesso.
  await fs.rm(path.join(lavoroV, 'rapporto-finto.md'))
  const terza = await (await post('/api/controlli/verifica', { ...corpo, controlli: ['test'] })).json()
  const vuoto = await until(async () => {
    const dati = await get('/api/controlli?progetto=verifiche')
    return dati.esiti.filter(e => e.corsa === terza.run.id).length === 1 && dati
  })
  assert.equal(vuoto.esiti.find(e => e.corsa === terza.run.id).esito, 'non-verificato')
  assert.ok(vuoto.esiti.every(e => e.esito !== 'ok' || e.corsa === run.id), 'l’unico «ok» è quello del rapporto giusto')

  // Gli esiti sono del progetto: un altro non li vede. E un package.json che è un collegamento non si legge (non propone controlli).
  const lavoroW = path.join(root, 'lavoro-verifiche-due')
  await fs.mkdir(path.join(brain, 'progetti', 'verifiche-due'), { recursive: true })
  await fs.mkdir(lavoroW, { recursive: true })
  await fs.writeFile(path.join(brain, 'progetti', 'verifiche-due', 'progetto.md'), `---\nname: verifiche-due\ncartella: ${lavoroW}\n---\n# due\n`)
  await fs.writeFile(path.join(lavoroW, 'package.json'), JSON.stringify({ scripts: { lint: 'eslint .' } }))
  const altro = await get('/api/controlli?progetto=verifiche-due')
  assert.deepEqual([altro.controlli.map(c => c.nome), altro.esiti], [['lint'], []])
  await fs.rm(path.join(lavoroW, 'package.json'))
  await fs.symlink(path.join(lavoroV, 'package.json'), path.join(lavoroW, 'package.json'))
  assert.deepEqual((await get('/api/controlli?progetto=verifiche-due')).controlli, [])
})

test('il ciclo di correzione dal sito: parte solo da errori già visti, lavora in una copia isolata, ricontrolla e finisce «risolto» senza toccare il progetto vero', { skip: SOLO_POSIX }, async () => {
  const cookie = await login()
  const get = async rotta => (await fetch(`${base()}${rotta}`, { headers: { cookie } })).json()
  const post = (rotta, corpo, origin = base()) => fetch(`${base()}${rotta}`, { method: 'POST', headers: { cookie, origin, 'content-type': 'application/json' }, body: JSON.stringify(corpo) })
  const rapporto = oggetto => `Fatto.\n\`\`\`json\n${JSON.stringify(oggetto)}\n\`\`\``
  const serie = [rapporto({ controlli: [{ nome: 'test', esito: 'errori', errori: 1, righe: ['FAIL b'] }] }), rapporto({ controlli: [{ nome: 'test', esito: 'ok', errori: 0, righe: [] }] })]
  /** Un progetto che è un repo git con un commit, e la sua scheda nel cervello. */
  const progetto = async (nome, file = {}) => {
    const cartella = path.join(root, `lavoro-${nome}`)
    const git = (...args) => execFileSync('git', ['-c', 'user.name=Prova', '-c', 'user.email=prova@localhost', ...args], { cwd: cartella, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: root, GIT_CONFIG_NOSYSTEM: '1' } })
    await fs.mkdir(cartella, { recursive: true })
    await fs.writeFile(path.join(cartella, 'package.json'), JSON.stringify({ scripts: { test: 'node --test' } }))
    await fs.writeFile(path.join(cartella, 'rapporti-finti.json'), JSON.stringify(serie))
    for (const [nomeFile, testo] of Object.entries(file)) await fs.writeFile(path.join(cartella, nomeFile), testo)
    git('init', '-q', '-b', 'main')
    git('add', '-A')
    git('commit', '-q', '-m', 'inizio')
    await fs.mkdir(path.join(brain, 'progetti', nome), { recursive: true })
    await fs.writeFile(path.join(brain, 'progetti', nome, 'progetto.md'), `---\nname: ${nome}\ncartella: ${cartella}\n---\n# ${nome}\n`)
    return { cartella, git }
  }
  const { cartella: lavoroC, git } = await progetto('ciclo')
  const copieCreate = async () => (await fs.readdir(path.join(root, 'copie')).catch(() => [])).filter(n => /^[0-9a-f]{16}$/.test(n)).length
  const copieAllInizio = await copieCreate()

  assert.equal((await fetch(`${base()}/api/cicli?progetto=ciclo`)).status, 401)
  assert.equal((await fetch(`${base()}/api/cicli`, { method: 'POST', body: '{}' })).status, 401)
  assert.equal((await fetch(`${base()}/api/cicli/ferma`, { method: 'POST', body: '{}' })).status, 401)
  assert.equal((await post('/api/cicli/agente', {}, 'http://evil.example')).status, 403)
  assert.equal((await post('/api/cicli/ferma', {}, 'http://evil.example')).status, 403)
  const corpo = { progetto: 'ciclo', profilo: 'pizzarouter', controlli: ['test'], maxTentativi: 3, maxSpesa: 2 }
  assert.equal((await post('/api/cicli', corpo, 'http://evil.example')).status, 403)

  // Senza agenti non parte; il correttore si crea solo a richiesta, e non si riscrive.
  const prima = await get('/api/cicli?progetto=ciclo')
  assert.deepEqual([prima.correttore, prima.inCorso, prima.storia, prima.limiti.tentativi.max], [false, null, [], 5])
  assert.equal((await post('/api/cicli', corpo)).status, 409, 'senza esiti e senza agenti')
  const riga = (id, esito, errori, nome = 'ciclo') => JSON.stringify({ timestamp: new Date().toISOString(), id, progetto: nome, controllo: 'test', esito, errori, righe: errori > 0 ? ['FAIL a', 'FAIL b'] : [], corsa: 'prima', copia: true })
  await fs.mkdir(path.join(brain, '.storico'), { recursive: true })
  await fs.writeFile(path.join(brain, '.storico', 'errori.jsonl'), `${riga('e0123456789ab', 'errori', 2)}\n${riga('e0123456789ac', 'errori', 2, 'ciclo-sabota')}\n`, { mode: 0o600 })
  const senzaAgenti = await post('/api/cicli', corpo)
  assert.deepEqual([senzaAgenti.status, /correttore e verificatore/.test((await senzaAgenti.json()).error ?? '')], [409, true], 'con gli errori nel registro, ma senza gli agenti')
  const creato = await post('/api/cicli/agente', {})
  assert.deepEqual([creato.status, (await creato.json()).creato], [200, true])
  assert.match(await fs.readFile(agentsFile('correttore'), 'utf8'), /^tools: Read, Grep, Glob, Edit, Write, Bash$/m)
  assert.equal((await (await post('/api/cicli/agente', {})).json()).creato, false)
  await post('/api/controlli/agente', {})
  const pronto = await get('/api/cicli?progetto=ciclo')
  assert.deepEqual([pronto.correttore, pronto.verificatore], [true, true])

  // Richieste sbagliate: niente parte.
  for (const storto of [{ controlli: [] }, { controlli: ['lint'] }, { controlli: ['test', 'test'] }, { maxTentativi: 9 }, { maxSpesa: 99 }, { maxSpesa: '2' }, { profilo: '' }, { profilo: 'inventato' }, { progetto: 'non-esiste' }]) {
    const risposta = await post('/api/cicli', { ...corpo, ...storto })
    assert.ok([400, 404, 409].includes(risposta.status), `${JSON.stringify(storto)} → ${risposta.status}`)
  }
  assert.equal((await post('/api/cicli/ferma', {})).status, 404, 'nessun ciclo in corso')
  assert.deepEqual((await get('/api/cicli?progetto=ciclo')).storia, [])

  const avviato = await post('/api/cicli', corpo)
  assert.equal(avviato.status, 200)
  const { ciclo } = await avviato.json()
  assert.deepEqual([ciclo.stato, ciclo.progetto, ciclo.profilo, ciclo.maxTentativi, ciclo.maxSpesa], ['in-corso', 'ciclo', 'pizzarouter', 3, 2])
  assert.match(ciclo.copia, /^[0-9a-f]{16}$/)
  // Finché il ciclo è in corso la sua copia risulta occupata, anche negli intervalli tra una corsa e l'altra (si guarda la copia prima, poi il ciclo:
  // se il ciclo è ancora in corso dopo, lo era anche prima).
  let controlli = 0
  const finito = await until(async () => {
    const elenco = (await get('/api/copie')).copie
    const dati = await get('/api/cicli?progetto=ciclo')
    if (dati.inCorso !== null) {
      controlli++
      assert.equal(elenco.find(x => x.id === ciclo.copia)?.inCorso, true, 'la copia del ciclo in corso è occupata')
    }
    return dati.storia.length === 1 && dati
  }, 30_000)
  assert.ok(controlli > 0, 'si è visto il ciclo in corso almeno una volta')
  const [c] = finito.storia
  assert.deepEqual([c.stato, c.motivo, c.copia, c.restano, c.tentativi.map(t => [t.n, t.errori, t.nonOk])], ['risolto', '', ciclo.copia, [], [[1, 1, 1], [2, 0, 0]]])
  assert.ok(c.speso > 0 && c.speso < 2)
  assert.equal(finito.inCorso, null)
  assert.equal((await fs.stat(path.join(brain, '.storico', 'cicli.jsonl'))).mode & 0o777, 0o600)

  // Il lavoro del correttore è nella copia; il progetto vero è com'era.
  assert.equal(await fs.readFile(path.join(root, 'copie', ciclo.copia, 'corretto.txt'), 'utf8'), 'toccato dal correttore\n')
  await assert.rejects(fs.stat(path.join(lavoroC, 'corretto.txt')), { code: 'ENOENT' })
  assert.equal(git('status', '--porcelain').trim(), '', 'il progetto vero non è stato toccato')
  assert.equal((await copieCreate()) - copieAllInizio, 1, 'tutto il ciclo in una sola copia')
  // Le due verifiche del ciclo sono nel registro dei controlli, sulla copia.
  const esiti = (await get('/api/controlli?progetto=ciclo')).esiti
  assert.deepEqual(esiti.filter(e => e.corsa !== 'prima').map(e => [e.esito, e.errori, e.copia, e.ciclo]).sort(), [['errori', 1, true, true], ['ok', 0, true, true]])
  assert.equal(esiti.find(e => e.corsa === 'prima').ciclo, false, 'quello di partenza è del progetto')

  // Un correttore che bara cambiando lo script del test in package.json ferma il ciclo: nessuna verifica «ok» su un comando cambiato.
  await progetto('ciclo-sabota', { 'sabota.txt': 'si\n' })
  const sabotato = await post('/api/cicli', { ...corpo, progetto: 'ciclo-sabota' })
  assert.equal(sabotato.status, 200)
  const fermato = await until(async () => {
    const dati = await get('/api/cicli?progetto=ciclo-sabota')
    return dati.storia.length === 1 && dati
  }, 30_000)
  assert.deepEqual([fermato.storia[0].stato, /script di «test» in package\.json è cambiato/.test(fermato.storia[0].motivo), fermato.storia[0].tentativi.length], ['interrotto', true, 1])
  assert.equal((await get('/api/controlli?progetto=ciclo-sabota')).esiti.filter(e => e.corsa !== 'prima').length, 0, 'nessuna verifica è partita')
})

test('il piano dei compiti dal sito: si propone, si salva, parte solo da un clic e lavora in una sola copia isolata senza toccare il progetto vero', { skip: SOLO_POSIX }, async () => {
  const cookie = await login()
  const get = async rotta => (await fetch(`${base()}${rotta}`, { headers: { cookie } })).json()
  const post = (rotta, corpo, origin = base()) => fetch(`${base()}${rotta}`, { method: 'POST', headers: { cookie, origin, 'content-type': 'application/json' }, body: JSON.stringify(corpo) })
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Prova', '-c', 'user.email=prova@localhost', ...args], { cwd: lavoroP, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: root, GIT_CONFIG_NOSYSTEM: '1' } })
  const lavoroP = path.join(root, 'lavoro-piano')
  const schedaP = path.join(brain, 'progetti', 'piano')
  const fileOrchestratore = agentsFile('orchestratore')
  const fileVerificatore = agentsFile('verificatore')
  const fileSalvati = path.join(brain, 'sistema', 'piani-compiti.json')
  const fileRegistro = path.join(brain, '.storico', 'piani.jsonl')
  const verificatoreC = await fs.stat(fileVerificatore).then(() => true, () => false)
  const copieElenco = async () => (await fs.readdir(path.join(root, 'copie')).catch(() => [])).filter(n => /^[0-9a-f]{16}$/.test(n))
  const copieCreate = async () => (await copieElenco()).length
  const fileErrori = path.join(brain, '.storico', 'errori.jsonl')
  const erroriPrima = await fs.readFile(fileErrori, 'utf8').catch(() => null)
  const copiePrima = new Set(await copieElenco())
  const rapporto = oggetto => `Fatto.\n\`\`\`json\n${JSON.stringify(oggetto)}\n\`\`\``
  const compiti = [
    { id: 'rivedi', titolo: 'Rivedi', tipo: 'agente', agente: 'revisore', istruzioni: 'Guarda il codice', contesto: ['progetti/piano/note/uno.md'], maxTurni: 5, maxSpesa: 0.5 },
    { id: 'prova', titolo: 'Prova', tipo: 'verifica', controlli: ['test'], maxSpesa: 0.5 },
  ]
  const bozzaFinta = { versione: 1, obiettivo: 'Rivedere il progetto', maxSpesa: 2, compiti }
  // Le risposte dei finti agenti: la bozza dell'orchestratore (che legge nel progetto vero) e poi, nella copia, il lavoro del revisore e il rapporto del verificatore.
  const rispostaBozza = `Ecco.\n\`\`\`json\n${JSON.stringify(bozzaFinta)}\n\`\`\``
  const serie = ['Ho rivisto.', rapporto({ controlli: [{ nome: 'test', esito: 'ok', errori: 0, righe: [] }] })]
  await fs.mkdir(path.join(schedaP, 'note'), { recursive: true })
  await fs.mkdir(lavoroP, { recursive: true })
  await fs.writeFile(path.join(schedaP, 'progetto.md'), `---\nname: piano\ncartella: ${lavoroP}\n---\n# piano\n`)
  await fs.writeFile(path.join(schedaP, 'note', 'uno.md'), '---\nname: uno\ndescription: Una nota\n---\nCiao\n')
  await fs.writeFile(path.join(lavoroP, 'package.json'), JSON.stringify({ scripts: { test: 'node --test' } }))
  await fs.writeFile(path.join(lavoroP, 'rapporto-finto.md'), rispostaBozza)
  git('init', '-q', '-b', 'main')
  git('add', '-A')
  git('commit', '-q', '-m', 'inizio')
  const copieAllInizio = await copieCreate()

  try {
    // Senza cookie 401, con un Origin estraneo 403: per ogni rotta nuova.
    assert.equal((await fetch(`${base()}/api/piani?progetto=piano`)).status, 401)
    for (const rotta of ['/api/piani', '/api/piani/agente', '/api/piani/proponi', '/api/piani/avvia', '/api/piani/ferma']) {
      assert.equal((await fetch(`${base()}${rotta}`, { method: 'POST', body: '{}' })).status, 401, rotta)
      assert.equal((await post(rotta, {}, 'http://evil.example')).status, 403, rotta)
    }

    const vuoto = await get('/api/piani?progetto=piano')
    assert.deepEqual([vuoto.piano, vuoto.orchestratore, vuoto.inCorso, vuoto.storia, vuoto.limiti.compiti.max], [null, false, null, [], 8])
    assert.ok(vuoto.agenti.some(a => a.name === 'revisore') && !vuoto.agenti.some(a => a.name === 'orchestratore'), 'l’orchestratore non si offre come agente del piano')
    assert.equal((await fetch(`${base()}/api/piani?progetto=non-esiste`, { headers: { cookie } })).status, 404)
    assert.equal((await fetch(`${base()}/api/piani?progetto=${encodeURIComponent('../x')}`, { headers: { cookie } })).status, 400)

    // Senza orchestratore, senza piano salvato o senza nulla in corso non parte niente.
    assert.equal((await post('/api/piani/proponi', { progetto: 'piano', profilo: 'pizzarouter', obiettivo: 'x' })).status, 409)
    assert.equal((await post('/api/piani/avvia', { progetto: 'piano', profilo: 'pizzarouter' })).status, 409)
    assert.equal((await post('/api/piani/ferma', {})).status, 404)
    assert.deepEqual([(await (await post('/api/piani/agente', {})).json()).creato, (await (await post('/api/piani/agente', {})).json()).creato], [true, false])
    assert.match(await fs.readFile(fileOrchestratore, 'utf8'), /^tools: Read, Grep, Glob$/m)
    assert.match(await fs.readFile(fileOrchestratore, 'utf8'), /^disallowedTools: Edit, Write, NotebookEdit, Bash$/m)

    // La bozza: obiettivo con un segreto o vuoto no; altrimenti la propone, senza copia e senza salvare niente.
    assert.equal((await post('/api/piani/proponi', { progetto: 'piano', profilo: 'pizzarouter', obiettivo: '' })).status, 400)
    assert.equal((await post('/api/piani/proponi', { progetto: 'piano', profilo: 'pizzarouter', obiettivo: `usa sk-ant-api03-${'Q7'.repeat(20)}` })).status, 400)
    const proposta = await post('/api/piani/proponi', { progetto: 'piano', profilo: 'pizzarouter', obiettivo: 'Rivedere il progetto' })
    assert.equal(proposta.status, 200)
    assert.deepEqual((await proposta.json()).bozza, { ...bozzaFinta, compiti: compiti.map(c => ({ ...c })) })
    assert.equal((await copieCreate()) - copieAllInizio, 0, 'la bozza non crea copie')
    assert.equal((await get('/api/piani?progetto=piano')).piano, null, 'la bozza non si salva da sola')
    // Da qui le risposte sono quelle dei compiti: il progetto le ha nell'ultimo commit, da cui nasce la copia.
    await fs.writeFile(path.join(lavoroP, 'rapporti-finti.json'), JSON.stringify(serie))
    git('add', '-A')
    git('commit', '-q', '-m', 'risposte')

    // Il salvataggio: con l'etag giusto; piani che non valgono o etag vecchi no.
    await post('/api/controlli/agente', {})
    const { etag } = await get('/api/piani?progetto=piano')
    assert.equal((await post('/api/piani', { progetto: 'piano', piano: bozzaFinta })).status, 400, 'manca l’etag')
    assert.equal((await post('/api/piani', { progetto: 'piano', piano: { ...bozzaFinta, compiti: [] }, etag })).status, 400)
    assert.equal((await post('/api/piani', { progetto: 'piano', piano: { ...bozzaFinta, profilo: 'pizzarouter' }, etag })).status, 400, 'il profilo non sta nel piano')
    assert.equal((await post('/api/piani', { progetto: 'piano', piano: { ...bozzaFinta, compiti: [{ ...compiti[0], contesto: ['progetti/altro/note/x.md'] }] }, etag })).status, 400)
    assert.equal((await post('/api/piani', { progetto: 'piano', piano: bozzaFinta, etag }, 'http://evil.example')).status, 403)
    const salvato = await post('/api/piani', { progetto: 'piano', piano: bozzaFinta, etag })
    assert.equal(salvato.status, 200)
    assert.deepEqual((await salvato.json()).piano, bozzaFinta)
    assert.equal((await fs.stat(fileSalvati)).mode & 0o777, 0o600)
    assert.equal((await post('/api/piani', { progetto: 'piano', piano: bozzaFinta, etag })).status, 409, 'etag vecchio')

    // Non parte con un profilo che manca o un progetto sbagliato.
    for (const storto of [{ profilo: '' }, { progetto: 'non-esiste' }, { progetto: '' }]) {
      const risposta = await post('/api/piani/avvia', { progetto: 'piano', profilo: 'pizzarouter', ...storto })
      assert.ok([400, 404].includes(risposta.status), `${JSON.stringify(storto)} → ${risposta.status}`)
    }

    const avviato = await post('/api/piani/avvia', { progetto: 'piano', profilo: 'pizzarouter' })
    assert.equal(avviato.status, 200)
    const { esecuzione } = await avviato.json()
    assert.deepEqual([esecuzione.stato, esecuzione.progetto, esecuzione.profilo, esecuzione.maxSpesa], ['in-corso', 'piano', 'pizzarouter', 2])
    // Finché il piano è in corso, la sua copia risulta occupata (si guarda la copia prima, poi il piano: se il piano è ancora in corso dopo, lo era anche prima).
    const finito = await until(async () => {
      const elenco = (await get('/api/copie')).copie
      const dati = await get('/api/piani?progetto=piano')
      if (dati.inCorso !== null && dati.inCorso.copia !== '') {
        assert.equal(elenco.find(x => x.id === dati.inCorso.copia)?.inCorso, true, 'la copia del piano in corso è occupata')
      }
      return dati.storia.length === 1 && dati
    }, 30_000)
    const [e] = finito.storia
    assert.deepEqual([e.stato, e.motivo, e.compiti.map(c => [c.id, c.stato])], ['completato', '', [['rivedi', 'fatto'], ['prova', 'fatto']]])
    assert.match(e.copia, /^[0-9a-f]{16}$/)
    assert.equal(finito.inCorso, null)
    assert.equal((await fs.stat(fileRegistro)).mode & 0o777, 0o600)
    const registrato = await fs.readFile(fileRegistro, 'utf8')
    assert.doesNotMatch(registrato, /Guarda il codice|istruzioni|prompt/)
    assert.equal((await copieCreate()) - copieAllInizio, 1, 'tutto il piano in una sola copia')
    assert.equal(git('status', '--porcelain').trim(), '', 'il progetto vero non è stato toccato')
    // La verifica del piano è nel registro dei controlli, sulla copia.
    const esiti = (await get('/api/controlli?progetto=piano')).esiti
    assert.deepEqual(esiti.map(x => [x.esito, x.copia, x.ciclo]), [['ok', true, true]])
    // Dopo la fine un altro piano può partire e un ciclo di correzione di questo progetto non trova ostacoli (qui solo: non ci sono errori da correggere).
    assert.equal((await post('/api/piani/ferma', {})).status, 404)
  } finally {
    await fs.rm(schedaP, { recursive: true, force: true })
    for (const id of await copieElenco()) if (!copiePrima.has(id)) await fs.rm(path.join(root, 'copie', id), { recursive: true, force: true })
    for (const f of [fileOrchestratore, fileSalvati, fileRegistro, `${fileRegistro}.1`]) await fs.rm(f, { force: true })
    if (erroriPrima === null) await fs.rm(fileErrori, { force: true })
    else await fs.writeFile(fileErrori, erroriPrima)
    if (!verificatoreC) await fs.rm(fileVerificatore, { force: true })
  }
})

test('un piano e una verifica dello stesso progetto che partono insieme: parte uno solo', { skip: SOLO_POSIX }, async () => {
  const cookie = await login()
  const get = async rotta => (await fetch(`${base()}${rotta}`, { headers: { cookie } })).json()
  const post = (rotta, corpo) => fetch(`${base()}${rotta}`, { method: 'POST', headers: { cookie, origin: base(), 'content-type': 'application/json' }, body: JSON.stringify(corpo) })
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Prova', '-c', 'user.email=prova@localhost', ...args], { cwd: lavoroG, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: root, GIT_CONFIG_NOSYSTEM: '1' } })
  const lavoroG = path.join(root, 'lavoro-gara')
  const schedaG = path.join(brain, 'progetti', 'gara')
  const fileVerificatore = agentsFile('verificatore')
  const fileSalvati = path.join(brain, 'sistema', 'piani-compiti.json')
  const fileRegistro = path.join(brain, '.storico', 'piani.jsonl')
  const fileErrori = path.join(brain, '.storico', 'errori.jsonl')
  const verificatoreC = await fs.stat(fileVerificatore).then(() => true, () => false)
  const erroriPrima = await fs.readFile(fileErrori, 'utf8').catch(() => null)
  const copieElenco = async () => (await fs.readdir(path.join(root, 'copie')).catch(() => [])).filter(n => /^[0-9a-f]{16}$/.test(n))
  const copiePrima = new Set(await copieElenco())
  const piano = { versione: 1, obiettivo: 'Rivedere', maxSpesa: 1, compiti: [{ id: 'uno', titolo: 'Rivedi', tipo: 'agente', agente: 'revisore', istruzioni: 'Guarda', maxTurni: 5, maxSpesa: 0.5 }] }
  await fs.mkdir(schedaG, { recursive: true })
  await fs.mkdir(lavoroG, { recursive: true })
  await fs.writeFile(path.join(schedaG, 'progetto.md'), `---\nname: gara\ncartella: ${lavoroG}\n---\n# gara\n`)
  await fs.writeFile(path.join(lavoroG, 'package.json'), JSON.stringify({ scripts: { test: 'node --test' } }))
  await fs.writeFile(path.join(lavoroG, 'rapporti-finti.json'), JSON.stringify(['Ho rivisto.']))
  git('init', '-q', '-b', 'main')
  git('add', '-A')
  git('commit', '-q', '-m', 'inizio')

  try {
    await post('/api/controlli/agente', {})
    const { etag } = await get('/api/piani?progetto=gara')
    assert.equal((await post('/api/piani', { progetto: 'gara', piano, etag })).status, 200)
    const esiti = await Promise.all([
      post('/api/controlli/verifica', { progetto: 'gara', controlli: ['test'], profilo: 'pizzarouter', copiaIsolata: true }),
      post('/api/piani/avvia', { progetto: 'gara', profilo: 'pizzarouter' }),
    ])
    assert.deepEqual(esiti.map(r => r.status).sort(), [200, 409], 'uno solo parte, l’altro trova l’ostacolo')
    // Aspetta che quello partito finisca: un piano nella storia, o gli esiti della verifica.
    await until(async () => {
      const dati = await get('/api/piani?progetto=gara')
      const verifica = (await get('/api/controlli?progetto=gara')).esiti
      return dati.inCorso === null && (dati.storia.length === 1 || verifica.length === 1)
    }, 30_000)
  } finally {
    await fs.rm(schedaG, { recursive: true, force: true })
    for (const id of await copieElenco()) if (!copiePrima.has(id)) await fs.rm(path.join(root, 'copie', id), { recursive: true, force: true })
    for (const f of [fileSalvati, fileRegistro, `${fileRegistro}.1`]) await fs.rm(f, { force: true })
    if (erroriPrima === null) await fs.rm(fileErrori, { force: true })
    else await fs.writeFile(fileErrori, erroriPrima)
    if (!verificatoreC) await fs.rm(fileVerificatore, { force: true })
  }
})

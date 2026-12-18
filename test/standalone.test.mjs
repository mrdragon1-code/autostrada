// Il sito senza Claude Code: parte da solo, dà i link da un socket, mostra gli agenti e li gestisce (anche dove girano).
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs/promises'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'

import { prenotaSocket } from '../mod/server/esecuzione.ts'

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
  for (const s of fakeStreams) s.end()
  fakeOpencode.closeAllConnections()
  fakeOpencode.close()
  child.kill('SIGTERM')
  await new Promise(resolve => child.once('exit', resolve))
  await fs.rm(root, { recursive: true, force: true })
})

test('il socket è privato e dà un link che vale una volta', async () => {
  assert.equal((await fs.stat(socket)).mode & 0o777, 0o600)
  const { stdout } = spawnSync(process.execPath, [ENTRA, '--stampa'], { env, encoding: 'utf8' })
  const url = stdout.trim()
  assert.match(url, new RegExp(`^http://127\\.0\\.0\\.1:${port}/\\?c=`))
  assert.equal((await fetch(url, { redirect: 'manual' })).status, 303)
  assert.equal((await fetch(url, { redirect: 'manual' })).status, 401)
})

test('senza cookie niente dati', async () => {
  assert.equal((await fetch(`${base()}/api/agenti`)).status, 401)
})

const agentsFile = name => path.join(root, 'claude', 'agents', `${name}.md`)

test('gli agenti di Claude con definizione e dove girano; si cambiano e le voci strane no', async () => {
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

test('un agente si crea e si elimina (nel cestino) dal sito', async () => {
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

test('più salvataggi insieme non si cancellano a vicenda', async () => {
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

test('le azioni che servono Claude Code dicono perché non partono', async () => {
  const cookie = await login()
  const res = await fetch(`${base()}/api/agents`, { method: 'POST', headers: { cookie, origin: base(), 'content-type': 'application/json' }, body: '{}' })
  assert.equal(res.status, 503)
})

test('una sessione di Claude Code si collega con il ponte: stessa porta, le azioni le arrivano, e quando se ne va tornano 503', async () => {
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

test('con due sessioni vale il catalogo della più recente; quando se ne va, il sito lo chiede a quella rimasta', async () => {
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

test('una richiesta di permesso di una sessione nel terminale compare nel sito e la scelta torna a quella sessione', async () => {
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

test('il ponte senza sito acceso da solo dice di no ed esce', () => {
  const { status, stdout } = spawnSync(process.execPath, [path.join(import.meta.dirname, '..', 'mod', 'server', 'ponte.mjs')], {
    env: { ...env, AUTOSTRADA_SOCKET: path.join(root, 'nessuno.sock') },
    encoding: 'utf8',
  })
  assert.equal(status, 1)
  assert.equal(JSON.parse(stdout).type, 'error')
})

test('gli eventi di opencode arrivano nell ufficio, anche quelli scritti dopo', async () => {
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

test('si congeda una scrivania e si puliscono i finiti, ma non la principale', async () => {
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

test('ricerca, backlink e controlli rispondono dall indice, e seguono le note che cambiano', async () => {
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

test('le idee si creano, si valutano e rifiutano i valori fuori misura', async () => {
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

test('le approvazioni di opencode arrivano al sito, si decidono con cookie e Origin giusti e mai con "always"', async () => {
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

test('una corsa di Claude parte dal sito: chiede il permesso nelle approvazioni, compare nell ufficio e si può fermare', async () => {
  const cookie = await login()
  const get = async rotta => (await fetch(`${base()}${rotta}`, { headers: { cookie } })).json()
  const post = (rotta, body, origin = base()) => fetch(`${base()}${rotta}`, { method: 'POST', headers: { cookie, origin, 'content-type': 'application/json' }, body: JSON.stringify(body) })
  const lavoro = path.join(root, 'lavoro')
  await fs.mkdir(path.join(brain, 'progetti', 'uno'), { recursive: true })
  await fs.mkdir(lavoro, { recursive: true })
  await fs.writeFile(path.join(brain, 'progetti', 'uno', 'progetto.md'), `---\nname: uno\ncartella: ${lavoro}\n---\n# uno\n`)

  assert.equal((await fetch(`${base()}/api/runs`)).status, 401)
  assert.equal((await fetch(`${base()}/api/profiles`)).status, 401)
  assert.deepEqual(await get('/api/runs'), { abilitato: true, motivo: '', runs: [] })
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

test('lo storico: ogni corsa finita resta nel registro con i suoi consumi e i totali, la pagina viene avvisata e la richiesta non si scrive', async () => {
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

test('un secondo sito sullo stesso socket non lo toglie al primo e si ferma', async () => {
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

test('se sul percorso del socket c è un file qualunque, il sito non parte e non lo cancella', async () => {
  const file = path.join(root, 'non-un-socket.sock')
  await fs.writeFile(file, 'dati miei\n')
  const altra = await freePort()
  const { status, stderr } = spawnSync(process.execPath, [SERVER], { env: { ...env, AUTOSTRADA_PORT: String(altra), AUTOSTRADA_SOCKET: file }, encoding: 'utf8', timeout: 20_000 })
  assert.equal(status, 1)
  assert.match(stderr, /non è un socket/)
  assert.equal(await fs.readFile(file, 'utf8'), 'dati miei\n')
})

test('entra non apre niente se dal socket non arriva la risposta di un sito', async () => {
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

test('le copie isolate dal sito: la corsa lavora sulla copia, le modifiche si vedono e si tengono o si scartano', async () => {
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

test('una copia a metà (preparazione interrotta) si vede, non si guarda né si tiene, e si scarta', async () => {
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

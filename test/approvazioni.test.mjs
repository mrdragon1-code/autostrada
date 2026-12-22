// Le richieste di permesso: si decide una volta, allo scadere si rifiuta o si lascia a chi l'ha fatta, mai si consente.
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import { createApprovals } from '../mod/server/approvazioni.ts'
import { OPENCODE_URL, followOpencodePermissions, leggiServizio } from '../mod/server/opencode-permessi.ts'

const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
const until = async (check, ms = 3000) => {
  for (const end = Date.now() + ms; Date.now() < end; await wait(20)) {
    const value = await check()
    if (value) return value
  }
  throw new Error('timeout')
}
const input = (key, answers, extra = {}) => ({ key, fonte: 'claude', agente: 'revisore', strumento: 'Bash', etichetta: 'ls -la', rispondi: d => answers.push(d), ...extra })

test('si decide una volta sola e la risposta arriva a chi aspetta', async () => {
  const answers = []
  const a = createApprovals()
  const id = a.add(input('k1', answers))
  assert.equal(a.list().length, 1)
  assert.equal(a.decide(id, 'once'), true)
  assert.equal(a.decide(id, 'reject'), false)
  await wait(10)
  assert.deepEqual(answers, ['once'])
  assert.equal(a.list().length, 0)
})

test('lo scadere rifiuta; con "lascia" toglie solo la richiesta; tutto in sospeso si rifiuta all uscita', async () => {
  const answers = []
  const changes = []
  const a = createApprovals({ ttlMs: 30, onChange: () => changes.push(1) })
  a.add(input('k1', answers))
  a.add(input('k2', answers, { allaScadenza: 'lascia' }))
  await wait(80)
  assert.deepEqual(answers, ['reject'])
  assert.equal(a.list().length, 0)

  const b = createApprovals({ ttlMs: 60_000 })
  b.add(input('k3', answers))
  b.add(input('k4', answers, { allaScadenza: 'lascia' }))
  b.rejectAll()
  await wait(10)
  assert.deepEqual(answers, ['reject', 'reject'])
})

test('la stessa richiesta non si duplica, il testo è redatto e breve, e le richieste aperte sono limitate', async () => {
  const answers = []
  const a = createApprovals({ ttlMs: 60_000 })
  const id = a.add(input('k1', answers, { etichetta: `curl -H "Authorization: Bearer abcdefghijklmnopqrstuvwxyz0123" ${'x'.repeat(500)}` }))
  assert.equal(a.add(input('k1', answers)), id)
  const [item] = a.list()
  assert.ok(!item.etichetta.includes('abcdefghijklmnop'))
  assert.ok(item.etichetta.length <= 2000)
  assert.ok(!('rispondi' in item) && !('key' in item))
  for (let i = 0; i < 60; i++) a.add(input(`n${i}`, answers))
  assert.equal(a.list().length, 50)
  await wait(10)
  assert.equal(answers.filter(x => x === 'reject').length, 11)
  a.rejectAll()
})

test('quelle senza scadenza hanno un tetto a parte: una fonte piena non toglie posto alle altre', async () => {
  const answers = []
  const a = createApprovals({ ttlMs: 60_000 })
  for (let i = 0; i < 60; i++) a.add(input(`o${i}`, answers, { fonte: 'opencode', allaScadenza: 'mai' }))
  assert.equal(a.list().length, 50)
  assert.ok(a.list().every(x => x.scade === null))
  assert.ok(a.add(input('c1', answers)))
  assert.ok(a.add(input('c2', answers, { allaScadenza: 'lascia' })))
  await wait(10)
  assert.deepEqual(answers, [])
  a.rejectAll()
  await wait(10)
  assert.deepEqual(answers, ['reject'])
})

test('quello che si consente si legge per intero: il testo parziale si può solo rifiutare', async () => {
  const answers = []
  const a = createApprovals({ ttlMs: 60_000 })
  const lunga = a.add(input('lunga', answers, { etichetta: `echo ${'x'.repeat(2500)}` }))
  const segreta = a.add(input('segreta', answers, { etichetta: 'curl -H "Authorization: Bearer abcdefghijklmnopqrstuvwxyz0123" https://x.test' }))
  // Il redattore di segreti taglia fino a fine testo dopo l'intestazione di una chiave: quello che segue non si vedrebbe.
  const nascosta = a.add(input('nascosta', answers, { etichetta: 'echo -----BEGIN PRIVATE KEY----- ; rm -rf ~' }))
  const intera = a.add(input('intera', answers, { etichetta: 'ls -la' }))
  const byId = Object.fromEntries(a.list().map(x => [x.id, x]))
  assert.deepEqual([lunga, segreta, nascosta, intera].map(id => byId[id].parziale), [true, true, true, false])
  assert.equal(byId[lunga].etichetta.length, 2000)
  for (const id of [lunga, segreta, nascosta]) assert.equal(a.decide(id, 'once'), false)
  assert.equal(a.list().length, 4)
  assert.equal(a.decide(lunga, 'reject'), true)
  assert.equal(a.decide(intera, 'once'), true)
  await wait(10)
  assert.deepEqual(answers, ['reject', 'once'])
  a.rejectAll()
})

test('le righe restano, i rientri si riducono e i caratteri invisibili si vedono', () => {
  const a = createApprovals({ ttlMs: 60_000 })
  a.add(input('k', [], { etichetta: 'cd  /tmp\r\n\t rm\u202e -rf\u200b x\u0007' }))
  const [item] = a.list()
  assert.equal(item.etichetta, 'cd /tmp\n rm\ufffd -rf\ufffd x\ufffd')
  assert.equal(item.parziale, false)
  a.rejectAll()
})

test('anche il nome dell agente e dello strumento mostrano i caratteri invisibili e restano su una riga', () => {
  const a = createApprovals({ ttlMs: 60_000 })
  a.add(input('k', [], { agente: 'revi\u202esore\u200b\n2', strumento: 'Ba\u2800sh\u{e0041}' }))
  const [item] = a.list()
  assert.equal(item.agente, 'revi\ufffdsore\ufffd 2')
  assert.equal(item.strumento, 'Ba\ufffdsh\ufffd')
  a.rejectAll()
})

test('anche i caratteri vuoti che non sono spazi si vedono, e una scelta diversa da once o reject non decide', async () => {
  const answers = []
  const a = createApprovals({ ttlMs: 60_000 })
  const id = a.add(input('k', answers, { etichetta: 'rm\u2800-rf\u3164x\u{e0041}' }))
  assert.equal(a.list()[0].etichetta, 'rm\ufffd-rf\ufffdx\ufffd')
  for (const strana of ['always', 'allow', '', undefined, 1]) assert.equal(a.decide(id, strana), false)
  assert.equal(a.list().length, 1)
  assert.ok(a.decide(id, 'reject'))
  await wait(10)
  assert.deepEqual(answers, ['reject'])
})

test('stop ferma l agente e rifiuta; forget toglie senza rispondere; un errore di rete non rompe nulla', async () => {
  const answers = []
  const stopped = []
  const a = createApprovals({ ttlMs: 60_000 })
  const id = a.add(input('k1', answers, { ferma: () => stopped.push(1) }))
  assert.equal(a.list()[0].fermabile, true)
  assert.equal(await a.stop(id), true)
  assert.deepEqual([answers, stopped], [['reject'], [1]])
  assert.equal(await a.stop(id), false)
  const noStop = a.add(input('k2', answers))
  assert.equal(await a.stop(noStop), false)
  a.forget('k2')
  assert.equal(a.list().length, 0)
  const failing = a.add(input('k3', answers, { rispondi: () => Promise.reject(new Error('rete')) }))
  assert.equal(a.decide(failing, 'once'), true)
  await wait(10)
})

test('opencode: le richieste arrivano dal flusso, la risposta va col percorso, la password e la cartella giusti', async () => {
  const calls = []
  const streams = new Set()
  const server = http.createServer((req, res) => {
    calls.push({ method: req.method, url: req.url, auth: req.headers.authorization })
    let body = ''
    req.on('data', c => (body += c))
    req.on('end', () => {
      calls.at(-1).body = body
      if (req.url === '/api/event') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' })
        res.write(': connesso\n\n')
        streams.add(res)
      } else if (req.url?.startsWith('/api/permission/request')) {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ location: { directory: '/work' }, data: [{ id: 'per_old', sessionID: 'ses_1', action: 'bash', resources: ['rm -rf x'] }] }))
      } else {
        res.writeHead(204)
        res.end()
      }
    })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}`
  const approvals = createApprovals({ ttlMs: 60_000 })
  const follow = followOpencodePermissions({ approvals, password: 'segreta', base, retryMs: 20 })
  try {
    const old = await until(() => approvals.list()[0])
    assert.equal(old.strumento, 'bash')
    assert.equal(old.fermabile, true)
    const [stream] = streams
    const event = (type, data, directory = '/work/sub dir') => stream.write(`data: ${JSON.stringify({ id: 'evt', type, location: { directory }, data })}\n\n`)
    event('permission.asked', { id: 'per_new', sessionID: 'ses_2', action: 'edit', resources: ['/work/a.ts'], message: 'Modifica' })
    event('permission.asked', { id: '../evil', sessionID: 'ses_3', action: 'edit', resources: [] })
    const fresh = await until(() => approvals.list().find(a => a.agente === 'ses_2'))
    assert.equal(approvals.list().length, 2)
    assert.ok(fresh.etichetta.includes('/work/a.ts'))
    approvals.decide(fresh.id, 'once')
    const reply = await until(() => calls.find(c => c.method === 'POST' && c.url.includes('per_new')))
    assert.equal(reply.url, '/api/session/ses_2/permission/per_new/reply?location%5Bdirectory%5D=%2Fwork%2Fsub%20dir')
    assert.deepEqual(JSON.parse(reply.body), { decision: 'once' })
    assert.equal(reply.auth, `Basic ${Buffer.from('opencode:segreta').toString('base64')}`)

    event('permission.replied', { sessionID: 'ses_1', requestID: 'per_old', reply: 'once' })
    await until(() => approvals.list().length === 0)
    assert.equal(calls.filter(c => c.method === 'POST').length, 1)

    event('permission.asked', { id: 'per_x', sessionID: 'ses_4', action: 'bash', resources: ['ls'] }, '/work')
    const x = await until(() => approvals.list()[0])
    assert.equal(await approvals.stop(x.id), true)
    const interrupt = await until(() => calls.find(c => c.url.includes('/interrupt')))
    assert.equal(interrupt.url, '/api/session/ses_4/interrupt?location%5Bdirectory%5D=%2Fwork')
    assert.equal(calls.find(c => c.url.includes('per_x'))?.body, '{"decision":"reject"}')
  } finally {
    follow.stop()
    for (const s of streams) s.end()
    server.closeAllConnections()
    server.close()
  }
})

test('opencode: se il servizio non c è si riprova senza far cadere il sito', async () => {
  const approvals = createApprovals()
  const follow = followOpencodePermissions({ approvals, base: 'http://127.0.0.1:9', retryMs: 10 })
  await wait(80)
  follow.stop()
  assert.equal(approvals.list().length, 0)
})

test('opencode: la richiesta resta finché è aperta, e sparisce se il servizio non la conosce più', async () => {
  const aperte = new Map([['per_a', { id: 'per_a', sessionID: 'ses_1', action: 'bash', resources: ['ls'] }]])
  const server = http.createServer((req, res) => {
    const json = (status, body) => {
      res.writeHead(status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(body))
    }
    const una = /^\/api\/session\/ses_1\/permission\/(per_[a-z])$/.exec(req.url)
    if (req.url === '/api/event') res.writeHead(200, { 'Content-Type': 'text/event-stream' }).write(': connesso\n\n')
    else if (una) json(aperte.has(una[1]) ? 200 : 404, { data: aperte.get(una[1]) })
    else if (req.url === '/api/session/active') json(200, { data: { ses_1: { type: 'running' } } })
    else if (req.url === '/api/session/ses_1/permission') json(200, { data: [...aperte.values()] })
    else json(200, { data: [] })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const approvals = createApprovals({ ttlMs: 10 })
  const follow = followOpencodePermissions({ approvals, servizio: () => ({ base: `http://127.0.0.1:${server.address().port}` }), retryMs: 20, controlloMs: 20 })
  try {
    // Trovata dalle sessioni al lavoro, senza eventi, e ancora lì ben oltre la scadenza delle altre fonti.
    await until(() => approvals.list().length === 1)
    await wait(80)
    assert.deepEqual(approvals.list().map(a => [a.etichetta, a.scade]), [['ls', null]])
    aperte.clear()
    await until(() => approvals.list().length === 0)
    // Con il servizio caduto non resta in mostra niente che non si possa decidere.
    aperte.set('per_b', { id: 'per_b', sessionID: 'ses_1', action: 'bash', resources: ['pwd'] })
    await until(() => approvals.list().length === 1)
    server.closeAllConnections()
    server.close()
    await until(() => approvals.list().length === 0)
  } finally {
    follow.stop()
    server.closeAllConnections()
    server.close()
  }
})

test('opencode: indirizzo e password dai file del servizio, e solo verso questo computer', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'oc-'))
  const stato = path.join(dir, 'stato.json')
  const config = path.join(dir, 'config.json')
  await writeFile(config, JSON.stringify({ password: 'vecchia' }))
  await writeFile(stato, JSON.stringify({ url: 'http://127.0.0.1:5555', password: 'nuova' }))
  assert.deepEqual(leggiServizio([stato, config]), { base: 'http://127.0.0.1:5555', password: 'nuova' })
  assert.equal(leggiServizio([stato], 'http://127.0.0.1:1').base, 'http://127.0.0.1:1')
  for (const url of ['http://192.168.1.9:80', 'https://127.0.0.1:1', 'http://127.0.0.1.example.com', 'non un url']) {
    await writeFile(stato, JSON.stringify({ url }))
    assert.deepEqual(leggiServizio([stato, config]), { base: OPENCODE_URL, password: 'vecchia' }, url)
  }
  assert.deepEqual(leggiServizio([path.join(dir, 'manca.json')]), { base: OPENCODE_URL, password: undefined })
  await rm(dir, { recursive: true, force: true })
})

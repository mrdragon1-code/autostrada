// Lo stato dell'ufficio: chi lavora, chi dorme, chi ha finito.
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { SOGLIA_UGUALI } from '../mod/server/loops.ts'
import { IDLE_MS, createOffice } from '../mod/server/office.ts'

test('un agente con uno strumento in corso lavora; finito lo strumento e passato il tempo, dorme', () => {
  const office = createOffice()
  const t = 1_000_000
  office.apply({ kind: 'turn', t, agent: 'main' })
  office.apply({ kind: 'tool', t, agent: 'main', id: '1', label: 'Read README.md' })
  assert.equal(office.snapshot(t + 1000).agents[0].state, 'lavora')
  office.apply({ kind: 'tool-end', t: t + 2000, agent: 'main', id: '1', ok: true })
  assert.equal(office.snapshot(t + 3000).agents[0].state, 'lavora')
  assert.equal(office.snapshot(t + 2000 + IDLE_MS + 1).agents[0].state, 'dorme')
  office.apply({ kind: 'turn-end', t: t + 5000, agent: 'main' })
  const main = office.snapshot(t + 6000).agents[0]
  assert.equal(main.isAsleep, true)
  assert.deepEqual(main.recent.map(r => r.label), ['Read README.md'])
})

test('il report chiude l agente e, per il revisore, finisce tra i report', () => {
  const office = createOffice()
  office.apply({ kind: 'spawn', t: 1, agent: 'r', parent: 'main', type: 'revisore', model: 'opus', label: 'x' })
  office.apply({ kind: 'report', t: 2, agent: 'r', type: 'revisore', status: 'completed', text: 'VERDETTO: OK' })
  office.apply({ kind: 'spawn', t: 1, agent: 'p', parent: 'main', type: 'pianificatore', model: 'sonnet', label: 'y' })
  office.apply({ kind: 'report', t: 3, agent: 'p', type: 'pianificatore', status: 'failed', text: 'no' })
  const snap = office.snapshot(10)
  assert.equal(snap.agents.find(a => a.id === 'r').state, 'finito')
  assert.equal(snap.agents.find(a => a.id === 'p').state, 'errore')
  assert.equal(snap.reports.length, 1)
  assert.equal(snap.reports[0].text, 'VERDETTO: OK')
})

test('l attività conta le azioni per minuto negli ultimi 15 minuti', () => {
  const office = createOffice()
  const now = 60_000 * 1000 + 30_000
  for (let i = 0; i < 3; i++) office.apply({ kind: 'tool', t: now - 10, agent: 'main', id: String(i), label: 'x' })
  office.apply({ kind: 'tool', t: now - 60_000 * 5, agent: 'main', id: 'old', label: 'x' })
  const activity = office.snapshot(now).agents[0].activity
  assert.equal(activity.length, 15)
  assert.equal(activity.at(-1), 3)
  assert.equal(activity.at(-6), 1)
})

test('si congeda una scrivania, mai la principale, e chi dipendeva da lei passa sotto la principale', () => {
  const office = createOffice()
  office.apply({ kind: 'spawn', t: 1, agent: 'a', parent: 'main', type: 'revisore', model: 'sonnet', label: 'x' })
  office.apply({ kind: 'spawn', t: 2, agent: 'b', parent: 'a', type: 'ricercatore', model: 'haiku', label: 'y' })
  assert.equal(office.dismiss('main'), false)
  assert.equal(office.dismiss('non-c-e'), false)
  assert.equal(office.dismiss('a'), true)
  const snap = office.snapshot(10)
  assert.deepEqual(snap.agents.map(a => a.id), ['main', 'b'])
  assert.equal(snap.agents.find(a => a.id === 'b').parent, 'main')
})

test('pulisci finiti toglie chi ha finito, è fallito o è stato fermato e lascia chi lavora', () => {
  const office = createOffice()
  for (const [id, status] of [['ok', 'completed'], ['ko', 'failed'], ['stop', 'stopped']]) {
    office.apply({ kind: 'spawn', t: 1, agent: id, parent: 'main', type: 'x', model: 'm', label: id })
    office.apply({ kind: 'report', t: 2, agent: id, type: 'x', status, text: '' })
  }
  office.apply({ kind: 'spawn', t: 1, agent: 'vivo', parent: 'main', type: 'x', model: 'm', label: 'vivo' })
  office.apply({ kind: 'tool', t: 3, agent: 'vivo', id: '1', label: 'Read' })
  assert.equal(office.clearFinished(), 3)
  assert.deepEqual(office.snapshot(4).agents.map(a => a.id), ['main', 'vivo'])
  assert.equal(office.clearFinished(), 0)
})

test('gli eventi non sono verificati: troppe scrivanie o troppi strumenti non fanno crescere la memoria', () => {
  const office = createOffice()
  const adesso = Date.now()
  office.apply({ kind: 'turn', t: adesso - 1000, agent: 'main' })
  for (let i = 0; i < 500; i++) office.apply({ kind: 'tool', t: adesso + i, agent: `finto-${i}`, id: 'x', label: 'Read' })
  const agenti = office.snapshot(adesso + 600).agents
  assert.ok(agenti.length <= 61, `${agenti.length} scrivanie`)
  assert.ok(agenti.some(a => a.id === 'main'), 'la principale resta')
  assert.ok(agenti.some(a => a.id === 'finto-499'), 'l ultima arrivata c è')
  assert.ok(!agenti.some(a => a.id === 'finto-0'), 'la più vecchia ha ceduto il posto')

  for (let i = 0; i < 5000; i++) office.apply({ kind: 'tool', t: adesso + 700 + i, agent: 'finto-499', id: `t${i}`, label: `Read ${i}` })
  const pieno = office.snapshot(adesso + 6000).agents.find(a => a.id === 'finto-499')
  assert.equal(pieno.monitor, 'Read 4999', 'si ricorda lo strumento più recente')
  for (let i = 0; i < 49; i++) office.apply({ kind: 'tool-end', t: adesso + 6000 + i, agent: 'finto-499', id: `t${4999 - i}`, ok: true })
  assert.equal(office.snapshot(adesso + 7000).agents.find(a => a.id === 'finto-499').state, 'lavora', 'ne resta uno solo, il più vecchio tra i 50 ricordati')
  office.apply({ kind: 'tool-end', t: adesso + 6100, agent: 'finto-499', id: 't4950', ok: true })
  assert.notEqual(office.snapshot(adesso + 7000).agents.find(a => a.id === 'finto-499').monitor, 'Read 4999')
})

test('chi cede il posto lascia i figli sotto la principale', () => {
  const office = createOffice()
  const adesso = Date.now()
  office.apply({ kind: 'spawn', t: adesso, agent: 'padre', parent: 'main', type: 'x', model: 'm', label: 'p' })
  office.apply({ kind: 'spawn', t: adesso + 1, agent: 'figlio', parent: 'padre', type: 'x', model: 'm', label: 'f' })
  for (let i = 0; i < 80; i++) office.apply({ kind: 'spawn', t: adesso + 10 + i, agent: `n-${i}`, parent: 'main', type: 'x', model: 'm', label: 'n' })
  office.apply({ kind: 'tool', t: adesso + 500, agent: 'figlio', id: '1', label: 'Read' })
  const snap = office.snapshot(adesso + 600).agents
  const ids = new Set(snap.map(a => a.id))
  for (const a of snap) assert.ok(a.parent === null || ids.has(a.parent), `${a.id} ha un genitore che non c è: ${a.parent}`)
})

test('eventi ostili: un istante nel futuro non tiene sveglia una scrivania per sempre', () => {
  const office = createOffice()
  const adesso = Date.now()
  office.apply({ kind: 'turn', t: 1e300, agent: 'finto' })
  assert.equal(office.snapshot(adesso + 2 * IDLE_MS + 60_000).agents.find(a => a.id === 'finto').state, 'dorme')
})

test('eventi ostili: istanti in ordine inverso non fanno crescere la memoria dei minuti', () => {
  const office = createOffice()
  const adesso = Date.now()
  for (let i = 0; i < 5000; i++) office.apply({ kind: 'tool', t: adesso - i * 60_000, agent: 'x', id: String(i), label: 'x' })
  const attivita = office.snapshot(adesso).agents.find(a => a.id === 'x').activity
  assert.equal(attivita.length, 15)
  assert.ok(attivita.reduce((a, b) => a + b, 0) <= 15)
})

test('un genitore che chiude un cerchio, o è sé stesso, ripiega sulla principale', () => {
  const office = createOffice()
  office.apply({ kind: 'spawn', t: 1, agent: 'a', parent: 'a', type: 'x', model: '', label: '' })
  office.apply({ kind: 'spawn', t: 1, agent: 'b', parent: 'a', type: 'x', model: '', label: '' })
  office.apply({ kind: 'spawn', t: 1, agent: 'c', parent: 'b', type: 'x', model: '', label: '' })
  office.apply({ kind: 'spawn', t: 2, agent: 'a', parent: 'c', type: 'x', model: '', label: '' })
  const parent = id => office.snapshot(3).agents.find(a => a.id === id).parent
  assert.deepEqual([parent('a'), parent('b'), parent('c')], ['main', 'a', 'b'])
})

test('una spawn con tante scrivanie non sfratta la scrivania che sta nascendo né la principale', () => {
  const office = createOffice()
  const adesso = Date.now()
  office.apply({ kind: 'turn', t: adesso, agent: 'main' })
  for (let i = 0; i < 59; i++) office.apply({ kind: 'turn', t: adesso + i, agent: `n-${i}` })
  // t molto vecchio: sarebbe la candidata allo sfratto per prima.
  office.apply({ kind: 'spawn', t: -5, agent: 'nuovo', parent: 'padre-nuovo', type: 'x', model: '', label: '' })
  const ids = office.snapshot().agents.map(a => a.id)
  assert.ok(ids.includes('nuovo') && ids.includes('main'))
  assert.ok(ids.length <= 61)
})

test('chi ripete lo stesso passo è segnalato, e l avviso passa quando cambia strada o finisce', () => {
  const office = createOffice()
  const t = 1_000_000
  const passo = (agent, label, i) => office.apply({ kind: 'tool', t: t + i, agent, id: `p${i}`, label })
  for (let i = 0; i < SOGLIA_UGUALI - 1; i++) passo('main', 'Read a.ts', i)
  assert.equal(office.snapshot(t + 100).agents[0].loop, null)
  passo('main', 'Read a.ts', SOGLIA_UGUALI)
  assert.deepEqual(office.snapshot(t + 100).agents[0].loop, { passi: ['Read a.ts'], volte: SOGLIA_UGUALI })
  passo('main', 'Edit a.ts', SOGLIA_UGUALI + 1)
  assert.equal(office.snapshot(t + 100).agents[0].loop, null)
  for (let i = 0; i < SOGLIA_UGUALI; i++) passo('main', 'Grep x', 100 + i)
  assert.notEqual(office.snapshot(t + 200).agents[0].loop, null)
  office.apply({ kind: 'report', t: t + 300, agent: 'main', status: 'completed' })
  assert.equal(office.snapshot(t + 400).agents[0].loop, null)
})

test('un passo senza etichetta non fa ciclo, e ogni scrivania ricorda i suoi passi', () => {
  const office = createOffice()
  const t = 1_000_000
  for (let i = 0; i < SOGLIA_UGUALI * 2; i++) office.apply({ kind: 'tool', t: t + i, agent: 'main', id: `v${i}`, label: '' })
  assert.equal(office.snapshot(t + 100).agents[0].loop, null)
  office.apply({ kind: 'spawn', t, agent: 'sub', parent: 'main', type: 'revisore' })
  for (let i = 0; i < SOGLIA_UGUALI; i++) {
    office.apply({ kind: 'tool', t: t + i, agent: 'main', id: `m${i}`, label: i % 2 === 0 ? 'A' : 'B' })
    office.apply({ kind: 'tool', t: t + i, agent: 'sub', id: `s${i}`, label: 'Read b.ts' })
  }
  const [main, sub] = office.snapshot(t + 100).agents
  assert.equal(main.loop, null)
  assert.deepEqual(sub.loop?.passi, ['Read b.ts'])
})

test('l origine della scrivania si legge dal prefisso del suo id', () => {
  const office = createOffice()
  const t = 1_000_000
  for (const agent of ['main', 'oc-1a2b3c4d', 'cw-99887766']) office.apply({ kind: 'turn', t, agent })
  assert.deepEqual(office.snapshot(t).agents.map(a => [a.id, a.origin]), [['main', 'claude'], ['oc-1a2b3c4d', 'opencode'], ['cw-99887766', 'openclaw']])
})

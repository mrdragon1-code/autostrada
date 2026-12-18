import { afterAll, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { creaTraduttore, etichetta, fileEventi, prenotaScrittore, scriviEvento } from './eventi.ts'

const brain = mkdtempSync(join(tmpdir(), 'autostrada-'))
afterAll(() => rmSync(brain, { recursive: true, force: true }))

test('le etichette sono brevi e senza segreti né contenuti', () => {
  expect(etichetta('read', { filePath: '/home/x/segreto/file.ts' })).toBe('read: file.ts')
  expect(etichetta('shell', { command: 'curl -H "Authorization: Bearer sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789"' })).not.toContain('abcdefghijklmnop')
  expect(etichetta('shell', { command: 'x'.repeat(500) }).length).toBeLessThanOrEqual(80)
  expect(etichetta('websearch', undefined)).toBe('websearch')
})

test('scrive una riga JSON per evento', () => {
  scriviEvento(brain, { kind: 'turn', t: 1, agent: 'oc-1' })
  scriviEvento(brain, { kind: 'turn-end', t: 2, agent: 'oc-1' })
  expect(readFileSync(fileEventi(brain), 'utf8').trim().split('\n').map(l => JSON.parse(l).kind)).toEqual(['turn', 'turn-end'])
})

test('una sessione senza session.created prende nome e modello al primo passo, una volta sola', () => {
  const traduci = creaTraduttore()
  const step = { type: 'session.step.started', data: { sessionID: 's1', agent: 'revisore', model: { providerID: 'p', id: 'm' } } }
  expect(traduci(step)).toMatchObject([{ kind: 'spawn', type: 'revisore', model: 'p/m', parent: '' }])
  expect(traduci(step)).toEqual([])
})

test('il titolo di un subagent non porta segreti', () => {
  const [event] = creaTraduttore()({ type: 'session.created', data: { sessionID: 's2', title: 'password=SuperSegreto123' } })
  expect(JSON.stringify(event)).not.toContain('SuperSegreto123')
})

test('con più istanze vive scrive solo la più anziana; se se ne va tocca alla successiva', () => {
  const a = prenotaScrittore(brain)
  const b = prenotaScrittore(brain)
  const c = prenotaScrittore(brain)
  expect([a.tocca(), b.tocca(), c.tocca()]).toEqual([true, false, false])
  b.rilascia()
  expect([a.tocca(), c.tocca()]).toEqual([true, false])
  a.rilascia()
  a.rilascia()
  expect([a.tocca(), c.tocca()]).toEqual([false, true])
  c.rilascia()
  const nuova = prenotaScrittore(brain)
  expect(nuova.tocca()).toBe(true)
  nuova.rilascia()
})

test('cervelli diversi hanno ciascuno il proprio scrittore', () => {
  const a = prenotaScrittore(brain)
  const b = prenotaScrittore(join(brain, 'altro'))
  expect([a.tocca(), b.tocca()]).toEqual([true, true])
  a.rilascia()
  b.rilascia()
})

// La voce del sito: cosa dice quando glielo chiedi e quali avvisi dà, senza simboli e senza ripetersi.
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { avvisi, riassunto } from '../web/src/voce.ts'

const ORA = 10_000_000
const agente = (campi = {}) => ({
  id: 'a1',
  parent: 'main',
  type: 'revisore',
  model: 'sonnet',
  effort: '',
  task: '',
  state: 'dorme',
  isAsleep: true,
  monitor: '',
  recent: [],
  activity: [],
  origin: 'claude',
  loop: null,
  ...campi,
})
const corsa = (campi = {}) => ({
  id: 'c1',
  agente: '',
  profilo: 'abbonamento',
  modello: 'sonnet',
  effort: '',
  progetto: 'autostrada',
  prompt: 'x',
  stato: 'in-corso',
  inizio: ORA - 1000,
  fine: null,
  turni: null,
  costo: null,
  attivita: '',
  risultato: '',
  errore: '',
  copia: null,
  ...campi,
})
const permesso = { id: 'p1', fonte: 'opencode', agente: 'build', strumento: 'bash', etichetta: 'bash: rm -rf dist', parziale: false, creata: ORA, scade: ORA + 1, fermabile: true }

test('a riposo lo dice chiaramente', () => {
  assert.equal(riassunto({ agents: [], reports: [] }, [], [], ORA), 'In questo momento nessun agente sta lavorando.')
})

test('dice chi lavora e su cosa, cosa ha fatto di recente e cosa aspetta, senza simboli', () => {
  const office = {
    agents: [
      agente({ state: 'lavora', monitor: 'bash: `npm test`', recent: [{ label: 'edit: notes.ts', ok: true, t: ORA - 60_000 }, { label: 'read: vecchio.ts', ok: true, t: ORA - 3_600_000 }] }),
    ],
    reports: [],
  }
  const testo = riassunto(office, [corsa({ attivita: 'Bash: ls' }), corsa({ id: 'c2', stato: 'fallita', fine: ORA - 5000 })], [permesso], ORA)
  assert.match(testo, /revisore sta lavorando: npm test\./)
  assert.match(testo, /Corsa in autostrada: ls\./)
  assert.match(testo, /1 azione, 1 riuscita\. Le ultime: notes\.ts\./)
  assert.match(testo, /Corsa in autostrada fallita\./)
  assert.match(testo, /1 richiesta aspetta una tua decisione\./)
  assert.doesNotMatch(testo, /`|vecchio/)
})

test('gli avvisi: permessi, giri in tondo, errori e corse fallite, ognuno con la sua chiave', () => {
  const office = { agents: [agente({ loop: { passi: ['a'], volte: 6 } }), agente({ id: 'a2', type: 'build', state: 'errore' })], reports: [] }
  const lista = avvisi(office, [corsa({ stato: 'fallita', errore: 'limite di spesa' }), corsa({ id: 'c2' })], [permesso])
  assert.deepEqual(
    lista.map(a => a.chiave),
    ['approva:p1', 'tondo:a1', 'errore:a2', 'fallita:c1'],
  )
  assert.equal(lista[0].testo, 'build chiede il permesso: rm -rf dist.')
  assert.equal(lista[1].testo, 'revisore gira in tondo: ripete gli stessi passi 6 volte.')
  assert.equal(lista[3].testo, 'La corsa in autostrada è fallita: limite di spesa.')
  assert.deepEqual(avvisi(undefined, [], []), [])
})

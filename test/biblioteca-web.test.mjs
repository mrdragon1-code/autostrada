// La pagina Biblioteca: i filtri su scaffali e note.
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { dettaglio, filtraRighe, filtraScaffali, inFila } from '../web/src/biblioteca.ts'

const scaffale = (id, nome, extra = {}) => ({ id, nome, parole: [], tag: [], cartelle: [], totale: 5, figli: [], ...extra })
const albero = [
  scaffale('cucina', 'Cucina', { parole: ['pomodoro', 'farina'], tag: ['ricette'], cartelle: ['Mangiare'], totale: 40 }),
  scaffale('viaggi', 'Viaggi', {
    parole: ['treno'],
    totale: 80,
    figli: [scaffale('italia', 'Italia', { parole: ['stazione', 'biglietto'], totale: 30 }), scaffale('estero', 'Estero', { parole: ['passaporto'], totale: 50 })],
  }),
]

test('filtraScaffali: senza testo tutti; con parole, quelli che le hanno tutte nel nome, nelle parole, nei tag o nelle cartelle', () => {
  assert.deepEqual(filtraScaffali(albero, '  ').map(s => s.id), ['cucina', 'viaggi'])
  assert.deepEqual(filtraScaffali(albero, 'POMODORO').map(s => s.id), ['cucina'])
  assert.deepEqual(filtraScaffali(albero, 'pomodoro farina').map(s => s.id), ['cucina'])
  assert.deepEqual(filtraScaffali(albero, 'pomodoro treno').map(s => s.id), [])
  assert.deepEqual(filtraScaffali(albero, '#ricette').map(s => s.id), ['cucina'])
  assert.deepEqual(filtraScaffali(albero, 'mangiare').map(s => s.id), ['cucina'])
})

test('filtraScaffali: chi ha un figlio che corrisponde resta, solo con quel figlio; chi corrisponde tiene tutti i figli', () => {
  const trovati = filtraScaffali(albero, 'passaporto')
  assert.deepEqual(trovati.map(s => [s.id, s.figli.map(f => f.id)]), [['viaggi', ['estero']]])
  assert.deepEqual(filtraScaffali(albero, 'viaggi')[0].figli.map(f => f.id), ['italia', 'estero'])
  // L'albero originale non cambia.
  assert.equal(albero[1].figli.length, 2)
})

test('inFila: gli scaffali in fila con il rientro', () => {
  assert.deepEqual(inFila(albero).map(({ scaffale: s, livello }) => [s.id, livello]), [['cucina', 0], ['viaggi', 0], ['italia', 1], ['estero', 1]])
})

test('filtraRighe: titolo, descrizione o percorso, tutte le parole', () => {
  const righe = [
    { rel: 'Cucina/pasta.md', titolo: 'Pasta al pomodoro', descrizione: 'ricetta veloce', uri: '' },
    { rel: 'Viaggi/treni.md', titolo: 'Orari', descrizione: 'treni e stazioni', uri: '' },
  ]
  assert.equal(filtraRighe(righe, '').length, 2)
  assert.deepEqual(filtraRighe(righe, 'pomodoro').map(r => r.rel), ['Cucina/pasta.md'])
  assert.deepEqual(filtraRighe(righe, 'viaggi/ stazioni').map(r => r.rel), ['Viaggi/treni.md'])
  assert.deepEqual(filtraRighe(righe, 'pomodoro stazioni'), [])
})

test('dettaglio: il numero di note e le prime quattro parole', () => {
  assert.equal(dettaglio(scaffale('x', 'X', { totale: 1 })), '1 nota')
  assert.equal(dettaglio(scaffale('x', 'X', { totale: 7, parole: ['a', 'b', 'c', 'd', 'e'] })), '7 note · a, b, c, d')
})

// Il grafo lato sito: gruppi accesi o spenti, vista locale a uno o due salti, frasi che spiegano gli archi.
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { descriviArco, descriviCollegata, GRUPPI, TUTTI_I_GRUPPI, uriObsidian, vista } from '../web/src/grafo.ts'

const nodo = (id, tipo = 'note') => ({ id, label: id.toUpperCase(), tipo, path: tipo === 'sessione' ? undefined : id })
const arco = (da, a, tipo, peso = 1, prova = '') => ({ da, a, tipo, peso, prova })
const dati = {
  nodi: [nodo('a'), nodo('b'), nodo('c'), nodo('d'), nodo('s', 'sessione'), nodo('p', 'progetto'), nodo('lontana')],
  archi: [arco('a', 'b', 'link'), arco('b', 'c', 'menzione', 0.6, 'C'), arco('c', 'd', 'file', 0.5, 'x.ts'), arco('s', 'a', 'sessione', 0.8, 'scritta'), arco('a', 'p', 'membro', 0.3)],
  sessioniComplete: true,
}
const ids = v => v.nodi.map(n => n.id).sort()

test('senza centro si vedono tutti i nodi; le sessioni solo se hanno un arco acceso', () => {
  assert.deepEqual(ids(vista(dati, TUTTI_I_GRUPPI)), ['a', 'b', 'c', 'd', 'lontana', 'p', 's'])
  const senzaSessioni = vista(dati, new Set(['link', 'menzione', 'file']))
  assert.deepEqual(ids(senzaSessioni), ['a', 'b', 'c', 'd', 'lontana', 'p'])
  assert.deepEqual(senzaSessioni.archi.map(a => a.tipo), ['link', 'menzione', 'file'])
  assert.deepEqual(vista(dati, new Set()).archi, [])
})

test('vista locale: uno o due salti dal centro, solo con gli archi accesi', () => {
  assert.deepEqual(ids(vista(dati, TUTTI_I_GRUPPI, 'a', 1)), ['a', 'b', 'p', 's'])
  assert.deepEqual(ids(vista(dati, TUTTI_I_GRUPPI, 'a', 2)), ['a', 'b', 'c', 'p', 's'])
  assert.deepEqual(ids(vista(dati, new Set(['link', 'menzione', 'file']), 'a', 3)), ['a', 'b', 'c', 'd'])
  assert.deepEqual(vista(dati, new Set(['link']), 'a', 2).archi.map(a => `${a.da}${a.a}`), ['ab'])
  assert.deepEqual(ids(vista(dati, TUTTI_I_GRUPPI, 'lontana', 2)), ['lontana'])
  assert.deepEqual(ids(vista(dati, TUTTI_I_GRUPPI, 'non-c-e', 1)), ['a', 'b', 'c', 'd', 'lontana', 'p', 's'])
})

test('ogni tipo di arco appartiene a un gruppo e ha una frase', () => {
  const tipi = ['link', 'menzione', 'file', 'simile', 'membro', 'sessione', 'origine', 'progetto']
  assert.deepEqual(GRUPPI.flatMap(g => g.tipi).sort(), [...tipi].sort())
  assert.equal(descriviArco(arco('A', 'B', 'link'), 'Alfa', 'Beta'), '«Alfa» cita «Beta»')
  assert.equal(descriviArco(arco('A', 'B', 'menzione', 0.6, 'Beta'), 'Alfa', 'Beta'), '«Alfa» nomina il titolo di «Beta»')
  assert.equal(descriviArco(arco('A', 'B', 'file', 0.4, 'x.ts'), 'Alfa', 'Beta'), '«Alfa» e «Beta» citano lo stesso file: x.ts')
  assert.equal(descriviArco(arco('A', 'B', 'simile', 0.31), 'Alfa', 'Beta'), '«Alfa» e «Beta» parlano di argomenti simili (31%)')
  assert.equal(descriviArco(arco('S', 'B', 'sessione', 0.5, 'letta'), 'Lavoro', 'Beta'), 'La sessione «Lavoro» ha letto «Beta»')
  assert.equal(descriviArco(arco('B', 'S', 'origine'), 'Beta', 'Lavoro'), '«Beta» è nata nella sessione «Lavoro»')
})

test('le collegate dicono il legame visto dalla nota', () => {
  const c = (arco, verso, prova = '', peso = 1) => ({ id: 'x', titolo: 'X', tipo: 'note', arco, verso, prova, peso })
  assert.equal(descriviCollegata(c('link', 'entra')), 'la cita')
  assert.equal(descriviCollegata(c('link', 'esce')), 'è citata da questa nota')
  assert.equal(descriviCollegata(c('menzione', 'entra')), 'nomina questa nota')
  assert.equal(descriviCollegata(c('file', 'esce', 'x.ts')), 'cita lo stesso file: x.ts')
  assert.equal(descriviCollegata(c('sessione', 'entra', 'scritta')), 'ha scritto questa nota')
  assert.equal(descriviCollegata(c('origine', 'esce')), 'questa nota è nata qui')
})

test('le note di Obsidian senza un arco acceso non si mostrano; con il filtro del progetto o del vault acceso sì', () => {
  const con = {
    nodi: [nodo('v', 'vault'), nodo('o1', 'obsidian'), nodo('o2', 'obsidian'), nodo('n')],
    archi: [arco('o1', 'v', 'membro', 0.3), arco('o2', 'v', 'membro', 0.3), arco('o1', 'o2', 'link')],
    sessioniComplete: true,
  }
  assert.deepEqual(ids(vista(con, TUTTI_I_GRUPPI)), ['n', 'o1', 'o2', 'v'])
  assert.deepEqual(ids(vista(con, new Set(['link']))), ['n', 'o1', 'o2', 'v'])
  assert.deepEqual(ids(vista(con, new Set(['sessione']))), ['n', 'v'])
})

test('solo gli indirizzi di Obsidian fatti come li fa il server diventano collegamenti', () => {
  assert.equal(uriObsidian('obsidian://open?path=%2Fhome%2Fx%2FVault%2FIdee%20autostrada.md'), 'obsidian://open?path=%2Fhome%2Fx%2FVault%2FIdee%20autostrada.md')
  assert.equal(uriObsidian('obsidian://open?vault=Vault'), 'obsidian://open?vault=Vault')
  for (const no of [undefined, '', 'javascript:alert(1)', 'https://esempio.it', 'obsidian://open?path=/home/x', 'obsidian://new?vault=x', 'obsidian://open?path=a b', 'obsidian://open?path=%2Fx&x=1', 'obsidian://open?path=', ' obsidian://open?vault=V']) {
    assert.equal(uriObsidian(no), undefined, String(no))
  }
})

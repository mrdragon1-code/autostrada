import { expect, test } from 'claude-code/testing'

import { collegamenti, collegate, creaGrafo, creaRisolutore, MAX_COLLEGATE, relativo } from './grafo'
import { toNote } from './notes'
import { chiaveCoppia, rinforza } from './uso-note'

const BRAIN = '/c/cervello'
const nota = (rel: string, testo: string, project = 'alfa', kind: 'memoria' | 'nota' | 'utente' = 'nota') => toNote(`${BRAIN}/${rel}`, project, kind, testo)

test('i collegamenti: titolo, alias e incorporamenti sì, il codice no', () => {
  const testo = ['Vedi [[Redis#Cache|la cache]] e ![[Schema]] e [[Redis]].', '`[[in-linea]]`', '```', '[[nel-blocco]]', '```', '~~~', '[[tilde]]', '~~~', '[[ cartella/Nota.md ]]', '[[ ]]'].join('\n')
  expect(collegamenti(testo)).toEqual(['Redis', 'Schema', 'Redis', 'cartella/Nota.md'])
  expect(collegamenti('[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[')).toEqual([])
})

test('il risolutore: percorso, coda del percorso, nome del file, titolo; maiuscole e .md non contano', () => {
  const risolvi = creaRisolutore([
    { id: 'progetti/alfa/note/cache-redis.md', title: 'Cache Redis' },
    { id: 'progetti/beta/note/cache-redis.md', title: 'Cache Redis' },
    { id: 'progetti/alfa/progetto.md', title: 'alfa' },
    { id: 'utente/preferenze.md', title: 'Come lavoro' },
  ])
  expect(risolvi('progetti/alfa/progetto', 'utente/preferenze.md')).toBe('progetti/alfa/progetto.md')
  expect(risolvi('alfa/note/Cache-Redis.md', 'utente/preferenze.md')).toBe('progetti/alfa/note/cache-redis.md')
  expect(risolvi('cache-redis', 'progetti/beta/note/x.md')).toBe('progetti/beta/note/cache-redis.md')
  expect(risolvi('cache-redis', 'progetti/alfa/note/x.md')).toBe('progetti/alfa/note/cache-redis.md')
  expect(risolvi('Come lavoro', 'progetti/alfa/note/x.md')).toBe('utente/preferenze.md')
  expect(risolvi('progetto', 'progetti/alfa/note/x.md')).toBe('progetti/alfa/progetto.md')
  expect(risolvi('non-esiste', 'utente/preferenze.md')).toBeUndefined()
  expect(risolvi('   ', 'utente/preferenze.md')).toBeUndefined()
})

test('il grafo: uscenti ed entranti, senza collegamenti rotti né a se stessa', () => {
  const grafo = creaGrafo([
    { id: 'a.md', title: 'A', project: '', links: ['B', 'A', 'Fantasma'] },
    { id: 'b.md', title: 'B', project: '', links: ['C'] },
    { id: 'c.md', title: 'C', project: '', links: [] },
  ])
  expect(grafo.uscenti('a.md')).toEqual(['b.md'])
  expect(grafo.entranti('b.md')).toEqual(['a.md'])
  expect(grafo.entranti('c.md')).toEqual(['b.md'])
  expect(grafo.uscenti('c.md')).toEqual([])
})

test('relativo toglie la cartella del cervello', () => {
  expect(relativo('/c/cervello/', '/c/cervello/utente/x.md')).toBe('utente/x.md')
  expect(relativo('/c/cervello', '/altrove/x.md')).toBe('/altrove/x.md')
})

const MB2 = 2_000_000
const FENCE = '`'.repeat(3)
const OSTILI: [string, string][] = [
  ['[[ ripetuti', '[['.repeat(MB2 / 2)],
  ['[[a ripetuti senza chiusura', '[[a '.repeat(MB2 / 4)],
  ['un solo [[ lunghissimo', `[[${'a'.repeat(MB2)}`],
  ['# ripetuti dentro un collegamento', `[[a#${'b#'.repeat(MB2 / 2)}`],
  ['alias lunghissimo', `[[a|${'b'.repeat(MB2)}`],
  ['recinti di tipo diverso alternati', `${FENCE}\n~~~\n`.repeat(MB2 / 8)],
  ['recinti con la lingua', `${FENCE}js\ncodice [[x]]\n`.repeat(MB2 / 16)],
  ['un recinto mai chiuso', `${FENCE}\n${'riga [[a]]\n'.repeat(MB2 / 11)}`],
  ['un apice senza coppia', `\`${'a'.repeat(MB2)}`],
  ['un apice per riga', '`a\n'.repeat(MB2 / 3)],
  ['tanti collegamenti', '[[a]] [[b]] '.repeat(MB2 / 12)],
]
for (const [nome, testo] of OSTILI) {
  test(`un testo da 2 MB resta veloce: ${nome}`, () => {
    const inizio = performance.now()
    collegamenti(testo)
    expect(performance.now() - inizio).toBeLessThan(1500)
  })
}

const CERVELLO = [
  nota('progetti/alfa/note/redis.md', '---\nname: Cache Redis\n---\nUsa [[Scadenze]] e [[Ricerca]].'),
  nota('progetti/alfa/note/scadenze.md', '---\nname: Scadenze\n---\nPer [[Cache Redis]].'),
  nota('progetti/alfa/note/ricerca.md', '---\nname: Ricerca\n---\nTesto'),
  nota('progetti/alfa/note/idea.md', '---\nname: Una idea\ntype: idea\n---\nCita [[Cache Redis]].'),
  nota('progetti/alfa/note/vecchia.md', '---\nname: Vecchia\nstatus: superseded\n---\nCita [[Cache Redis]].'),
  nota('progetti/beta/note/altro.md', '---\nname: Altro progetto\n---\nCita [[Cache Redis]].'),
]
const REDIS = `${BRAIN}/progetti/alfa/note/redis.md`

test('le collegate: puntatori con il motivo; idee e note ritirate restano fuori', () => {
  const trovate = collegate(CERVELLO, BRAIN, [REDIS])
  expect(trovate?.paths).toEqual([`${BRAIN}/progetti/alfa/note/scadenze.md`, `${BRAIN}/progetti/beta/note/altro.md`, `${BRAIN}/progetti/alfa/note/ricerca.md`])
  expect(trovate?.text).toContain('- Scadenze (/c/cervello/progetti/alfa/note/scadenze.md): si citano a vicenda con «Cache Redis»')
  expect(trovate?.text).toContain('- Ricerca (/c/cervello/progetti/alfa/note/ricerca.md): «Cache Redis» la cita')
  expect(trovate?.text).toContain('- Altro progetto (/c/cervello/progetti/beta/note/altro.md): cita «Cache Redis»')
  expect(trovate?.text).not.toContain('idea')
  expect(trovate?.text).not.toContain('Vecchia')
})

const GIORNO = 86_400_000
const T0 = Date.UTC(2026, 11, 1)
const rel = (path: string) => relativo(BRAIN, path)

test('il rinforzo: una nota aperta dopo un puntatore sale tra i puntatori, e dopo qualche mese torna al suo posto', () => {
  const scadenze = `${BRAIN}/progetti/alfa/note/scadenze.md`
  const ricerca = `${BRAIN}/progetti/alfa/note/ricerca.md`
  // Senza rinforzo «Scadenze» (si citano a vicenda) viene prima di «Ricerca».
  expect(collegate(CERVELLO, BRAIN, [REDIS], new Set(), {}, T0)?.paths.slice(0, 2)).toEqual([scadenze, `${BRAIN}/progetti/beta/note/altro.md`])
  let rinforzi = {}
  for (let i = 0; i < 4; i++) rinforzi = rinforza(rinforzi, rel(REDIS), rel(ricerca), T0)
  const dopo = collegate(CERVELLO, BRAIN, [REDIS], new Set(), rinforzi, T0)
  expect(dopo?.paths[0]).toBe(ricerca)
  // Il rinforzo si indebolisce da solo: dopo dieci mesi è dimenticato e l'ordine è quello di prima.
  const dopoMesi = collegate(CERVELLO, BRAIN, [REDIS], new Set(), rinforzi, T0 + 300 * GIORNO)
  expect(dopoMesi?.paths).toEqual(collegate(CERVELLO, BRAIN, [REDIS], new Set(), {}, T0)?.paths)
  // Sempre lo stesso risultato, e il rinforzo non cambia gli oggetti che gli si danno.
  expect(collegate(CERVELLO, BRAIN, [REDIS], new Set(), rinforzi, T0)).toEqual(dopo)
})

test('il rinforzo crea un legame anche dove non c\'era: due note dello stesso progetto che servono insieme si indicano, con il motivo', () => {
  const mondo = [
    nota('progetti/alfa/note/redis.md', '---\nname: Cache Redis\n---\nUsa solo la cache.'),
    nota('progetti/alfa/note/deploy.md', '---\nname: Rilascio in produzione\n---\nTutt\'altro argomento.'),
    nota('progetti/beta/note/altro.md', '---\nname: Altro progetto\n---\nUn\'altra cosa ancora.', 'beta'),
  ]
  const redis = `${BRAIN}/progetti/alfa/note/redis.md`
  const deploy = `${BRAIN}/progetti/alfa/note/deploy.md`
  const altro = `${BRAIN}/progetti/beta/note/altro.md`
  expect(collegate(mondo, BRAIN, [redis], new Set(), {}, T0)).toBe(undefined)
  const rinforzi = rinforza(rinforza({}, rel(redis), rel(deploy), T0), rel(redis), rel(altro), T0)
  const trovate = collegate(mondo, BRAIN, [redis], new Set(), rinforzi, T0)
  expect(trovate?.text).toContain('- Rilascio in produzione (/c/cervello/progetti/alfa/note/deploy.md): di solito si apre dopo «Cache Redis»')
  // Un altro progetto non entra per questo: serve un [[link]] scritto.
  expect(trovate?.paths).toEqual([deploy])
  // Un rinforzo verso una nota che non c'è più non rompe niente.
  expect(collegate(mondo, BRAIN, [redis], new Set(), rinforza({}, rel(redis), 'progetti/alfa/note/sparita.md', T0), T0)).toBe(undefined)
})

test('il rinforzo non fa entrare idee, note ritirate né i semi stessi', () => {
  const idea = `${BRAIN}/progetti/alfa/note/idea.md`
  const vecchia = `${BRAIN}/progetti/alfa/note/vecchia.md`
  const ricerca = `${BRAIN}/progetti/alfa/note/ricerca.md`
  let rinforzi = {}
  for (const altra of [idea, vecchia, ricerca]) for (let i = 0; i < 4; i++) rinforzi = rinforza(rinforzi, rel(REDIS), rel(altra), T0)
  const paths = collegate(CERVELLO, BRAIN, [REDIS], new Set(), rinforzi, T0)?.paths ?? []
  expect(paths).not.toContain(idea)
  expect(paths).not.toContain(vecchia)
  expect(paths).not.toContain(REDIS)
  expect(paths).toContain(ricerca)
})

test('il rinforzo non tocca i link scritti: un legame citato resta un puntatore con o senza rinforzi, anche a distanza di anni', () => {
  const senza = collegate(CERVELLO, BRAIN, [REDIS], new Set(), {}, T0)
  const rinforzi = rinforza({}, rel(REDIS), rel(`${BRAIN}/progetti/alfa/note/ricerca.md`), T0)
  for (const ora of [T0, T0 + 365 * GIORNO, T0 + 3650 * GIORNO]) {
    const con = collegate(CERVELLO, BRAIN, [REDIS], new Set(), rinforzi, ora)
    expect(con?.paths).toContain(`${BRAIN}/progetti/alfa/note/scadenze.md`)
    expect(con?.paths).toContain(`${BRAIN}/progetti/alfa/note/ricerca.md`)
    expect(senza?.text).toContain('Scadenze')
  }
  expect(chiaveCoppia('a', 'b')).toBe('a\nb')
})

test('le collegate non ripetono i semi né quelle già indicate, e senza semi non c\'è nulla', () => {
  const scadenze = `${BRAIN}/progetti/alfa/note/scadenze.md`
  expect(collegate(CERVELLO, BRAIN, [REDIS, scadenze])?.paths).not.toContain(scadenze)
  expect(collegate(CERVELLO, BRAIN, [REDIS], new Set([scadenze, `${BRAIN}/progetti/beta/note/altro.md`]))?.paths).toEqual([`${BRAIN}/progetti/alfa/note/ricerca.md`])
  expect(collegate(CERVELLO, BRAIN, [])).toBeUndefined()
  expect(collegate(CERVELLO, BRAIN, [`${BRAIN}/progetti/alfa/note/ricerca.md`, `${BRAIN}/progetti/alfa/note/scadenze.md`, REDIS, `${BRAIN}/progetti/beta/note/altro.md`])).toBeUndefined()
})

test('una nota che sta in troppi collegamenti è un indice, non un puntatore; i puntatori hanno un tetto', () => {
  const satelliti = Array.from({ length: 20 }, (_, i) => nota(`progetti/alfa/note/s${i}.md`, `---\nname: Satellite ${i}\n---\nVedi [[Indice]] e [[Seme]].`))
  const seme = nota('progetti/alfa/note/seme.md', '---\nname: Seme\n---\nTesto')
  const indice = nota('progetti/alfa/note/indice.md', `---\nname: Indice\n---\n${satelliti.map((_, i) => `[[Satellite ${i}]]`).join(' ')} [[Seme]]`)
  const trovate = collegate([seme, indice, ...satelliti], BRAIN, [seme.path])
  expect(trovate?.paths).not.toContain(indice.path)
  expect(trovate?.paths.length).toBe(MAX_COLLEGATE)
  expect(trovate?.text.length).toBeLessThanOrEqual(600)
})

test('una nota senza collegamenti non ne ha, e toNote ne tiene uno per destinatario', () => {
  expect(nota('utente/x.md', 'niente', '', 'utente').links).toEqual([])
  expect(nota('utente/y.md', 'Vedi [[A]] e [[A|di nuovo]] e [[B]]', '', 'utente').links).toEqual(['A', 'B'])
})

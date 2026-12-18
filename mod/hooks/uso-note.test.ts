import { expect, test } from 'claude-code/testing'

import { relevant, toNote } from './notes'
import { BONUS_MAX, BONUS_PER_APERTURA, bonusRinforzo, chiaveCoppia, contaAperta, contaDate, fileLetto, leggiRinforzi, leggiUso, MEZZA_VITA_MS, MIN_DATE, noteDiCoppia, pocoUsate, rinforza, valoreAl } from './uso-note'

test('i conteggi: date e aperte, mai più aperture che iniezioni, e solo note che esistono', () => {
  let uso = contaDate({ '/vecchia.md': { date: 3, aperte: 1 } }, ['/a.md', '/b.md'], new Set(['/a.md', '/b.md']))
  expect(uso).toEqual({ '/a.md': { date: 1, aperte: 0 }, '/b.md': { date: 1, aperte: 0 } })
  uso = contaAperta(contaAperta(uso, '/a.md'), '/a.md')
  expect(uso['/a.md']).toEqual({ date: 1, aperte: 1 })
  expect(contaAperta(uso, '/mai-data.md')).toBe(uso)
})

test('il registro salvato si legge scartando le voci sbagliate', () => {
  expect(leggiUso({ '/a.md': { date: 4, aperte: 9 }, '/b.md': { date: -1, aperte: 0 }, '/c.md': 'x' })).toEqual({ '/a.md': { date: 4, aperte: 4 } })
  expect(leggiUso(null)).toEqual({})
  expect(leggiUso([1])).toEqual({})
})

test('poco usata: data abbastanza volte e aperta quasi mai', () => {
  expect([...pocoUsate({ '/a.md': { date: MIN_DATE, aperte: 0 }, '/b.md': { date: MIN_DATE - 1, aperte: 0 }, '/c.md': { date: 10, aperte: 3 } })]).toEqual(['/a.md'])
})

test('una nota poco usata entra solo con due parole in comune con titolo o descrizione', () => {
  const note = toNote('/c/redis.md', 'alfa', 'nota', '---\nname: Cache redis\ndescription: configurazione\n---\nx')
  const poco = new Set(['/c/redis.md'])
  expect(relevant([note], 'alfa', 'redis lento', undefined, poco)).toBe(undefined)
  expect(relevant([note], 'alfa', 'cache redis lenta', undefined, poco)?.paths).toEqual(['/c/redis.md'])
  expect(relevant([note], 'alfa', 'redis lento')?.paths).toEqual(['/c/redis.md'])
})

test('il file letto da uno strumento, con le barre in avanti', () => {
  expect(fileLetto({ file_path: 'C:\\c\\a.md' })).toBe('C:/c/a.md')
  expect(fileLetto({ path: '/c/b.md' })).toBe('/c/b.md')
  expect(fileLetto({ command: 'ls' })).toBe(undefined)
})

const GIORNO = 86_400_000
/** Uguali a meno degli arrotondamenti (`toBeCloseTo` non c'è). */
const quasi = (a: number, b: number) => Math.abs(a - b) < 1e-9
const T0 = Date.UTC(2026, 11, 1)

test('rinforzo: ogni apertura vale uno, la coppia è la stessa nei due versi, e dimezza ogni 30 giorni', () => {
  expect(chiaveCoppia('b.md', 'a.md')).toBe(chiaveCoppia('a.md', 'b.md'))
  expect(noteDiCoppia(chiaveCoppia('b.md', 'a.md'))).toEqual(['a.md', 'b.md'])
  expect(noteDiCoppia('senza-a-capo')).toBe(undefined)
  expect(noteDiCoppia('b.md\na.md')).toBe(undefined)
  let r = rinforza({}, 'a.md', 'b.md', T0)
  expect(valoreAl(r[chiaveCoppia('a.md', 'b.md')]!, T0)).toBe(1)
  expect(MEZZA_VITA_MS).toBe(30 * GIORNO)
  expect(quasi(valoreAl(r[chiaveCoppia('a.md', 'b.md')]!, T0 + 30 * GIORNO), 0.5)).toBe(true)
  expect(quasi(valoreAl(r[chiaveCoppia('a.md', 'b.md')]!, T0 + 60 * GIORNO), 0.25)).toBe(true)
  // Un orologio indietro non fa crescere il rinforzo.
  expect(valoreAl(r[chiaveCoppia('a.md', 'b.md')]!, T0 - 5 * GIORNO)).toBe(1)
  // Una seconda apertura dopo 30 giorni somma al valore già dimezzato.
  r = rinforza(r, 'b.md', 'a.md', T0 + 30 * GIORNO)
  expect(quasi(valoreAl(r[chiaveCoppia('a.md', 'b.md')]!, T0 + 30 * GIORNO), 1.5)).toBe(true)
  expect(Object.keys(r).length).toBe(1)
})

test('rinforzo: il bonus cresce con le aperture fino al massimo e si spegne col tempo; una coppia mai usata non ha niente', () => {
  let r = rinforza({}, 'a.md', 'b.md', T0)
  expect(quasi(bonusRinforzo(r, 'a.md', 'b.md', T0), BONUS_PER_APERTURA)).toBe(true)
  expect(quasi(bonusRinforzo(r, 'b.md', 'a.md', T0), BONUS_PER_APERTURA)).toBe(true)
  expect(bonusRinforzo(r, 'a.md', 'c.md', T0)).toBe(0)
  for (let i = 0; i < 50; i++) r = rinforza(r, 'a.md', 'b.md', T0)
  expect(bonusRinforzo(r, 'a.md', 'b.md', T0)).toBe(BONUS_MAX)
  // Il valore non cresce all'infinito: dopo sei aperture resta fermo, e dopo qualche mese è dimenticato (bonus zero).
  expect(valoreAl(r[chiaveCoppia('a.md', 'b.md')]!, T0)).toBe(6)
  expect(bonusRinforzo(r, 'a.md', 'b.md', T0 + 300 * GIORNO)).toBe(0)
})

test('rinforzo: i legami spenti escono dal registro, quelli che restano sono al più mille e i più forti', () => {
  let r = rinforza({}, 'vecchia.md', 'altra.md', T0)
  r = rinforza(r, 'nuova.md', 'altra.md', T0 + 200 * GIORNO)
  expect(Object.keys(r)).toEqual([chiaveCoppia('nuova.md', 'altra.md')])
  let molti = {}
  for (let i = 0; i < 1100; i++) molti = rinforza(molti, `n${i}.md`, 'centro.md', T0 + i)
  expect(Object.keys(molti).length).toBe(1000)
  expect(Object.keys(molti)).toContain(chiaveCoppia('n1099.md', 'centro.md'))
  expect(Object.keys(molti)).not.toContain(chiaveCoppia('n0.md', 'centro.md'))
  // Una nota non si rinforza con se stessa e i percorsi vuoti non contano.
  expect(rinforza({}, 'a.md', 'a.md', T0)).toEqual({})
  expect(rinforza({}, '', 'a.md', T0)).toEqual({})
})

test('rinforzo: il registro salvato si legge scartando le voci sbagliate', () => {
  const buona = chiaveCoppia('a.md', 'b.md')
  const adesso = Date.now()
  const letto = leggiRinforzi({
    [buona]: { valore: 99, ms: adesso },
    'senza-coppia': { valore: 1, ms: adesso },
    [chiaveCoppia('c.md', 'd.md')]: { valore: -1, ms: adesso },
    [chiaveCoppia('e.md', 'f.md')]: { valore: Number.NaN, ms: adesso },
    [chiaveCoppia('g.md', 'h.md')]: { valore: 1, ms: -5 },
    [chiaveCoppia('i.md', 'l.md')]: 'x',
    [chiaveCoppia('m'.repeat(400), 'n'.repeat(400))]: { valore: 1, ms: adesso },
  })
  expect(Object.keys(letto)).toEqual([buona])
  expect(letto[buona]!.valore).toBe(6)
  // Un'apertura nel futuro non resta per sempre: vale adesso, e poi dimezza come le altre.
  const futura = leggiRinforzi({ [buona]: { valore: 1, ms: 1e300 } })[buona]!
  expect(futura.ms).toBeLessThanOrEqual(Date.now())
  expect(quasi(valoreAl(futura, futura.ms + 30 * GIORNO), 0.5)).toBe(true)
  expect(leggiRinforzi(JSON.parse('{"__proto__": {"valore": 1, "ms": 1}}'))).toEqual({})
  expect(leggiRinforzi(null)).toEqual({})
  expect(leggiRinforzi([1])).toEqual({})
  expect(leggiRinforzi('x')).toEqual({})
  expect(({} as Record<string, unknown>).valore).toBe(undefined)
})

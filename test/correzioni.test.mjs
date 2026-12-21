// La coda delle correzioni proposte: niente doppioni, un testo tuo non si riscrive, quello che hai scartato non torna, e un file rovinato non rompe.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'

import { HttpError } from '../mod/server/brain-files.ts'
import { MAX_TESTO_CORREZIONE, creaCorrezioni } from '../mod/server/correzioni.ts'

const SOLO_POSIX = process.platform === 'win32' && 'presuppone Linux: permessi 0o600, FIFO, socket Unix o script #!/bin/sh'

const SEGRETO = 'sk-ant-api03-' + 'Q7'.repeat(20)
const temporanee = []
after(() => {
  for (const cartella of temporanee) fs.rmSync(cartella, { recursive: true, force: true })
})
const nuova = () => {
  const radice = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'correzioni-')))
  temporanee.push(radice)
  const file = path.join(radice, '.storico', 'correzioni.json')
  return { radice, file, c: creaCorrezioni({ file }) }
}
const modo = f => fs.statSync(f).mode & 0o777
const prop = (agente, tipo, extra = {}) => ({ agente, tipo, testo: `${agente}: ${tipo}`, corse: 5, ...extra })
const eHttp = stato => err => err instanceof HttpError && err.status === stato
const T0 = 1_000_000

test('le proposte entrano una volta sola, con file 600 in una cartella 700, e rifarlo non cambia niente', { skip: SOLO_POSIX }, async () => {
  const { radice, file, c } = nuova()
  assert.deepEqual(await c.sincronizza([], T0 - 1), [])
  assert.ok(!fs.existsSync(path.dirname(file)), 'senza proposte leggere non crea niente')
  const proposte = [prop('revisore', 'turni-finiti'), prop('revisore', 'costoso'), prop('pianificatore', 'turni-finiti')]
  const prima = await c.sincronizza(proposte, T0)
  assert.deepEqual(prima.map(v => [v.agente, v.tipo, v.stato, v.modificata, v.corse, v.creata]), proposte.map(p => [p.agente, p.tipo, 'proposta', false, 5, T0]))
  assert.equal(new Set(prima.map(v => v.id)).size, 3)
  assert.ok(prima.every(v => /^c[0-9a-f]{12}$/.test(v.id)))
  assert.equal(modo(file), 0o600)
  assert.equal(modo(path.dirname(file)), 0o700)
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['correzioni.json'])
  const testo = fs.readFileSync(file, 'utf8')
  const mtime = fs.statSync(file).mtimeMs
  await new Promise(r => setTimeout(r, 20))
  // Più giri con le stesse proposte: stessi id, stesso file, niente riscritto.
  for (let i = 0; i < 3; i++) assert.deepEqual(await c.sincronizza(proposte, T0 + 1000 * (i + 1)), prima)
  assert.equal(fs.readFileSync(file, 'utf8'), testo)
  assert.equal(fs.statSync(file).mtimeMs, mtime)
  // Un'altra istanza sullo stesso file vede le stesse correzioni.
  assert.deepEqual(await creaCorrezioni({ file }).sincronizza(proposte, T0 + 9), prima)
  assert.ok(fs.existsSync(radice))
})

test('proposte arrivate insieme non si duplicano né si perdono', async () => {
  const { c, file } = nuova()
  const a = [prop('a', 'costoso'), prop('b', 'costoso')]
  const b = [prop('b', 'costoso'), prop('c', 'costoso')]
  const risultati = await Promise.all([...Array.from({ length: 15 }, () => c.sincronizza(a, T0)), ...Array.from({ length: 15 }, () => c.sincronizza(b, T0))])
  // Ognuna vede il file com'era al suo turno: in coda restano le proposte dell'ultima, più quelle che hai toccato (nessuna).
  assert.deepEqual(risultati.at(-1).map(v => v.agente), ['b', 'c'])
  const salvate = JSON.parse(fs.readFileSync(file, 'utf8')).voci
  assert.equal(new Set(salvate.map(v => `${v.agente}:${v.tipo}`)).size, salvate.length)
})

test('il testo si oscura e si pulisce, sempre una riga e al più 600 caratteri', async () => {
  const { c, file } = nuova()
  const [v] = await c.sincronizza([prop('revisore', 'fallisce-spesso', { testo: `errore ${SEGRETO}\n\nsu due righe\u0000 e con\ttab ${'x'.repeat(2000)}` })], T0)
  assert.doesNotMatch(v.testo, /sk-ant|Q7Q7|[\n\t\u0000]/)
  assert.ok(v.testo.length <= MAX_TESTO_CORREZIONE)
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /sk-ant|Q7Q7/)
  const m = await c.modifica(v.id, `meglio ${SEGRETO}\r\n${'y'.repeat(2000)}`, T0 + 1)
  assert.doesNotMatch(m.testo, /sk-ant|Q7Q7|[\r\n]/)
  assert.ok(m.testo.length <= MAX_TESTO_CORREZIONE)
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /sk-ant|Q7Q7/)
  // Un agente con un segreto nel nome, o lunghissimo, non entra (la lettura lo scarterebbe e ne uscirebbe uno nuovo a ogni giro).
  const dopo = await c.sincronizza([prop(SEGRETO, 'costoso'), prop('z'.repeat(500), 'costoso'), prop('', 'costoso')], T0 + 2)
  assert.deepEqual(dopo.map(x => x.agente), ['revisore'], 'resta solo quella che avevi modificato tu')
})

test('un testo tagliato a 600 caratteri proprio dopo uno spazio resta valido: non finisce con lo spazio e non si perde alla lettura dopo', async () => {
  const { c } = nuova()
  const [v] = await c.sincronizza([prop('revisore', 'costoso')], T0)
  const m = await c.modifica(v.id, `${'x'.repeat(599)} ${'y '.repeat(50)}`, T0 + 1)
  assert.equal(m.testo, 'x'.repeat(599), 'il taglio cade sullo spazio, che si toglie')
  const dopo = await c.sincronizza([prop('revisore', 'costoso')], T0 + 2)
  assert.deepEqual(dopo.map(x => [x.id, x.testo, x.modificata]), [[v.id, m.testo, true]])
})

test('un carattere di controllo tra «Bearer» e il token non fa passare il segreto; un testo tagliato che prende la forma di un segreto non sparisce alla lettura dopo', async () => {
  const { c, file } = nuova()
  const [v] = await c.sincronizza([prop('revisore', 'costoso', { testo: `errore Bearer\u0001${'Z9'.repeat(10)} fine` })], T0)
  assert.doesNotMatch(v.testo, /Z9Z9/)
  // Anche un segreto con dentro un carattere di controllo: fatto spazio, i due pezzi sarebbero troppo corti per sembrare un segreto.
  const m = await c.modifica(v.id, `meglio chiave\u0000${SEGRETO} password=abcdef\u0001ghijk https://u:pw9\u0001zz@h.example`, T0 + 1)
  assert.doesNotMatch(m.testo, /sk-ant|Q7Q7|abcdef|ghijk|pw9|zz@/)
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /Z9Z9|sk-ant|Q7Q7/)
  // Il taglio a 600 caratteri lascia in coda «AKIA» più 16 caratteri: oscurato di nuovo la riga cambierebbe, ma è quella che abbiamo scritto noi.
  const lunga = await c.modifica(v.id, `${'x'.repeat(MAX_TESTO_CORREZIONE - 21)} AKIA${'B'.repeat(17)}`, T0 + 2)
  assert.match(lunga.testo, /AKIAB{16}$/)
  const dopo = await c.sincronizza([prop('revisore', 'costoso')], T0 + 3)
  assert.deepEqual(dopo.map(x => [x.id, x.testo, x.modificata]), [[v.id, lunga.testo, true]])
})

test('quello che non hai toccato segue i numeri nuovi, quello che hai scritto no; sparisce ciò che non serve più, tranne il tuo testo', async () => {
  const { c } = nuova()
  const [a, b, d] = await c.sincronizza([prop('a', 'costoso'), prop('b', 'costoso'), prop('d', 'costoso')], T0)
  await c.modifica(b.id, 'il mio testo', T0 + 5)
  await c.scarta(d.id, T0 + 6)
  // Nuovi numeri: a si aggiorna, b (tuo) no, d (scartata) resta com'è.
  const dopo = await c.sincronizza([prop('a', 'costoso', { testo: 'testo nuovo', corse: 9 }), prop('b', 'costoso', { testo: 'testo nuovo', corse: 9 }), prop('d', 'costoso')], T0 + 10)
  const per = Object.fromEntries(dopo.map(v => [v.agente, v]))
  assert.deepEqual([per.a.testo, per.a.corse, per.a.aggiornata, per.a.id], ['testo nuovo', 9, T0 + 10, a.id])
  assert.deepEqual([per.b.testo, per.b.corse, per.b.modificata, per.b.id], ['il mio testo', 5, true, b.id])
  assert.deepEqual([per.d.stato, per.d.id], ['scartata', d.id])
  // Una scartata non torna come nuova finché il problema c'è.
  assert.equal((await c.sincronizza([prop('d', 'costoso')], T0 + 20)).filter(v => v.agente === 'd').length, 1)
  // Il problema non c'è più: spariscono quelle che non hai toccato e quella scartata; resta il tuo testo.
  const fine = await c.sincronizza([], T0 + 30)
  assert.deepEqual(fine.map(v => [v.agente, v.testo]), [['b', 'il mio testo']])
  // Se il problema torna, la scartata di prima si ripropone come nuova (con un altro id).
  const torna = await c.sincronizza([prop('d', 'costoso')], T0 + 40)
  assert.deepEqual(torna.filter(v => v.agente === 'd').map(v => [v.stato, v.id !== d.id]), [['proposta', true]])
})

test('modifica, scarta, ripristina: id e stati controllati, e ogni cosa si fa una volta sola', { skip: SOLO_POSIX }, async () => {
  const { c, file } = nuova()
  const [v, w] = await c.sincronizza([prop('a', 'costoso'), prop('b', 'costoso')], T0)
  for (const id of [undefined, null, 5, '', 'x', '../x', 'c123', `c${'0'.repeat(13)}`, {}, ['c000000000000']]) {
    await assert.rejects(c.scarta(id, T0), eHttp(400), String(id))
    await assert.rejects(c.modifica(id, 'x', T0), eHttp(400), String(id))
    await assert.rejects(c.ripristina(id, T0), eHttp(400), String(id))
  }
  await assert.rejects(c.scarta('c000000000000', T0), eHttp(404))
  // Il testo: serve, non vuoto, e una scartata prima si ripristina.
  for (const testo of [undefined, null, 5, '', '   ', '\n\t', {}]) await assert.rejects(c.modifica(v.id, testo, T0), eHttp(400), String(testo))
  const m = await c.modifica(v.id, '  il mio\n testo  ', T0 + 1)
  assert.deepEqual([m.testo, m.modificata, m.aggiornata, m.stato], ['il mio testo', true, T0 + 1, 'proposta'])
  assert.equal((await c.modifica(v.id, 'il mio testo', T0 + 2)).aggiornata, T0 + 1, 'stesso testo: niente cambia')
  const s = await c.scarta(v.id, T0 + 3)
  assert.deepEqual([s.stato, s.aggiornata, s.testo], ['scartata', T0 + 3, 'il mio testo'])
  const mtime = fs.statSync(file).mtimeMs
  await new Promise(r => setTimeout(r, 20))
  assert.equal((await c.scarta(v.id, T0 + 4)).aggiornata, T0 + 3, 'scartare due volte è come una')
  assert.equal(fs.statSync(file).mtimeMs, mtime, 'e non riscrive il file')
  await assert.rejects(c.modifica(v.id, 'altro', T0 + 5), eHttp(409))
  const r = await c.ripristina(v.id, T0 + 6)
  assert.deepEqual([r.stato, r.aggiornata, r.testo, r.modificata], ['proposta', T0 + 6, 'il mio testo', true])
  assert.equal((await c.ripristina(v.id, T0 + 7)).aggiornata, T0 + 6)
  // L'altra non si è toccata, e il file ha tutto.
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).voci.map(x => [x.id, x.stato, x.modificata]), [[v.id, 'proposta', true], [w.id, 'proposta', false]])
  assert.equal(modo(file), 0o600)
})

test('due modifiche arrivate insieme restano tutte e due', async () => {
  const { c } = nuova()
  const voci = await c.sincronizza(['a', 'b', 'c', 'd'].map(n => prop(n, 'costoso')), T0)
  await Promise.all(voci.map((v, i) => (i % 2 === 0 ? c.modifica(v.id, `testo ${v.agente}`, T0 + 1) : c.scarta(v.id, T0 + 1))))
  const dopo = await c.sincronizza(['a', 'b', 'c', 'd'].map(n => prop(n, 'costoso')), T0 + 2)
  assert.deepEqual(dopo.map(v => [v.agente, v.stato, v.testo]), [['a', 'proposta', 'testo a'], ['b', 'scartata', 'b: costoso'], ['c', 'proposta', 'testo c'], ['d', 'scartata', 'd: costoso']])
})

test('un file rovinato o con voci strane non rompe: ciò che non vale si scarta, e dopo il file torna in regola', async () => {
  const buona = { id: 'c0123456789ab', agente: 'a', tipo: 'costoso', testo: 'ok', corse: 3, modificata: true, stato: 'proposta', creata: 1, aggiornata: 2 }
  const casi = {
    'non è JSON': '{non json',
    vuoto: '',
    'è un array': '[]',
    'versione diversa': JSON.stringify({ versione: 2, voci: [buona] }),
    'voci non è un array': JSON.stringify({ versione: 1, voci: {} }),
  }
  for (const [nome, testo] of Object.entries(casi)) {
    const { c, file } = nuova()
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, testo)
    assert.deepEqual(await c.sincronizza([prop('x', 'costoso')], T0), (await c.sincronizza([prop('x', 'costoso')], T0 + 1)), nome)
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).versione, 1, nome)
  }
  // Voci sbagliate una per una: restano solo le buone (di testo tuo, perché non c'è la proposta che le sostenga); un secondo agente+tipo o un id ripetuto sono doppioni.
  const cattive = [
    null, 'x', 7, [], {}, { ...buona, id: 'x' }, { ...buona, id: '../../etc' }, { ...buona, agente: '' }, { ...buona, agente: 'z'.repeat(101) }, { ...buona, agente: 'a\nb' },
    { ...buona, tipo: 'altro' }, { ...buona, tipo: 'constructor' }, { ...buona, testo: '' }, { ...buona, testo: 'due\nrighe' }, { ...buona, testo: 'x'.repeat(601) }, { ...buona, testo: 5 },
    { ...buona, stato: 'approvata' }, { ...buona, stato: '__proto__' }, { ...buona, corse: -1 }, { ...buona, corse: Number.NaN }, { ...buona, corse: '3' }, { ...buona, modificata: 'si' },
    { ...buona, creata: 'ieri' }, { ...buona, aggiornata: null }, buona, { ...buona, id: 'c0123456789ac', agente: 'a' }, { ...buona, id: 'c0123456789ad', agente: 'b' }, { ...buona, id: buona.id, agente: 'c' },
  ]
  const { c, file } = nuova()
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify({ versione: 1, voci: cattive }))
  const lette = await c.sincronizza([], T0)
  assert.deepEqual(lette, [buona, { ...buona, id: 'c0123456789ad', agente: 'b' }])
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).voci.length, 2)
  // Troppe voci: ne restano al massimo duecento, le più nuove.
  const tante = Array.from({ length: 300 }, (_, i) => prop(`agente-${String(i).padStart(3, '0')}`, 'costoso'))
  const { c: grande } = nuova()
  const dopo = await grande.sincronizza(tante, T0)
  assert.equal(dopo.length, 200)
  assert.equal(dopo.at(-1).agente, 'agente-299')
})

test('se il file è un collegamento non si segue né si scrive, e una cartella nemmeno', async () => {
  const { radice, file, c } = nuova()
  const fuori = path.join(radice, 'fuori.json')
  const dentro = JSON.stringify({ versione: 1, voci: [{ id: 'c0123456789ab', agente: 'a', tipo: 'costoso', testo: 'da fuori', corse: 3, modificata: true, stato: 'proposta', creata: 1, aggiornata: 2 }] })
  fs.writeFileSync(fuori, dentro)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.symlinkSync(fuori, file)
  await assert.rejects(c.sincronizza([prop('x', 'costoso')], T0), eHttp(409))
  await assert.rejects(c.scarta('c0123456789ab', T0), eHttp(404), 'il collegamento non si legge: non c\'è niente da scartare')
  assert.equal(fs.readFileSync(fuori, 'utf8'), dentro)
  fs.unlinkSync(file)
  fs.mkdirSync(file)
  await assert.rejects(c.sincronizza([prop('x', 'costoso')], T0))
  assert.ok(fs.statSync(file).isDirectory())
})

// ---------- Applicare e annullare ----------

const RIMEDIO = { campo: 'maxTurns', da: '30', a: '45' }
/** Un finto «cambia la scheda»: tiene il valore, controlla l'atteso come fa il sito e annota le chiamate. */
const finta = (valore = '30') => {
  const stato = { valore, chiamate: [] }
  const cambia = async (atteso, nuovo) => {
    stato.chiamate.push([atteso, nuovo])
    if (stato.valore !== atteso) throw new HttpError(409, 'la scheda è cambiata')
    stato.valore = nuovo
  }
  return { stato, cambia }
}
const applicata = (c, id, ora, f) => c.applica(id, ora, async () => (await f.cambia(RIMEDIO.da, RIMEDIO.a), RIMEDIO), (_v, r) => f.cambia(r.a, r.da))
const annullata = (c, id, ora, f) => c.annulla(id, ora, ({ applicata: a }) => f.cambia(a.a, a.da), ({ applicata: a }) => f.cambia(a.da, a.a))

test('applicare cambia la scheda e segna la correzione; annullare rimette tutto com’era e la correzione torna una proposta', { skip: SOLO_POSIX }, async () => {
  const { c, file } = nuova()
  const [v, altra] = await c.sincronizza([prop('revisore', 'turni-finiti'), prop('pianificatore', 'turni-finiti')], T0)
  const f = finta()
  const fatta = await applicata(c, v.id, T0 + 1, f)
  assert.deepEqual([fatta.stato, fatta.aggiornata, fatta.applicata, f.stato.valore], ['applicata', T0 + 1, { ...RIMEDIO, quando: T0 + 1 }, '45'])
  assert.equal(modo(file), 0o600)
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).voci.map(x => [x.id, x.stato]), [[v.id, 'applicata'], [altra.id, 'proposta']])
  // Una volta sola: la seconda non cambia niente.
  await assert.rejects(applicata(c, v.id, T0 + 2, f), eHttp(409))
  assert.deepEqual([f.stato.valore, f.stato.chiamate.length], ['45', 1])
  const indietro = await annullata(c, v.id, T0 + 3, f)
  assert.deepEqual([indietro.stato, indietro.aggiornata, 'applicata' in indietro, f.stato.valore, indietro.testo, indietro.id], ['proposta', T0 + 3, false, '30', v.testo, v.id])
  assert.ok(!('applicata' in JSON.parse(fs.readFileSync(file, 'utf8')).voci[0]))
  await assert.rejects(annullata(c, v.id, T0 + 4, f), eHttp(409), 'annullare due volte no')
  assert.equal(f.stato.valore, '30')
  // Dopo l'annullamento si può applicare di nuovo.
  assert.equal((await applicata(c, v.id, T0 + 5, f)).stato, 'applicata')
})

test('se la scheda non è quella che si era vista non si applica niente e la correzione resta com’è', async () => {
  const { c, file } = nuova()
  const [v] = await c.sincronizza([prop('revisore', 'turni-finiti')], T0)
  const f = finta('31')
  await assert.rejects(applicata(c, v.id, T0 + 1, f), eHttp(409))
  assert.deepEqual([f.stato.valore, (await c.sincronizza([prop('revisore', 'turni-finiti')], T0 + 2))[0].stato], ['31', 'proposta'])
  assert.ok(!fs.readFileSync(file, 'utf8').includes('applicata'))
  // E se la scheda cambia dopo l'applicazione, annullare non la tocca.
  f.stato.valore = '30'
  await applicata(c, v.id, T0 + 3, f)
  f.stato.valore = '99'
  await assert.rejects(annullata(c, v.id, T0 + 4, f), eHttp(409))
  assert.deepEqual([f.stato.valore, (await c.sincronizza([prop('revisore', 'turni-finiti')], T0 + 5))[0].stato], ['99', 'applicata'])
})

test('se la correzione non si riesce a salvare, la scheda torna com’era; se nemmeno quello riesce, lo dice', { skip: SOLO_POSIX }, async () => {
  const { c, file, radice } = nuova()
  const [v] = await c.sincronizza([prop('revisore', 'turni-finiti')], T0)
  const f = finta()
  // Il file diventa un collegamento: la scrittura rifiuta (e anche la lettura, quindi la correzione risulta sparita: 404 prima di toccare la scheda).
  const fuori = path.join(radice, 'fuori.json')
  fs.writeFileSync(fuori, fs.readFileSync(file, 'utf8'))
  fs.rmSync(file)
  fs.symlinkSync(fuori, file)
  await assert.rejects(applicata(c, v.id, T0 + 1, f), eHttp(404))
  assert.deepEqual([f.stato.valore, f.stato.chiamate.length], ['30', 0])
  fs.unlinkSync(file)
  fs.writeFileSync(file, fs.readFileSync(fuori, 'utf8'))
  // Il salvataggio fallisce dopo che la scheda è cambiata: si rimette com'era e l'errore è quello vero.
  fs.chmodSync(path.dirname(file), 0o500)
  try {
    if (process.getuid?.() === 0) return
    await assert.rejects(applicata(c, v.id, T0 + 2, f), err => !(err instanceof HttpError))
    assert.deepEqual(f.stato.chiamate, [['30', '45'], ['45', '30']])
    assert.equal(f.stato.valore, '30')
    // Se la scheda non si riesce a rimettere, l'errore lo dice (e non finge che sia andata bene).
    const guasta = { ...f, cambia: async (atteso, nuovo) => (nuovo === '30' ? Promise.reject(new Error('disco')) : f.cambia(atteso, nuovo)) }
    await assert.rejects(applicata(c, v.id, T0 + 3, guasta), err => err instanceof HttpError && err.status === 500 && /controllala/.test(err.message))
  } finally {
    fs.chmodSync(path.dirname(file), 0o700)
  }
})

test('una correzione applicata non si modifica, non si scarta, non si ripristina e non sparisce quando il problema passa; una scartata non si applica', async () => {
  const { c } = nuova()
  const [a, b] = await c.sincronizza([prop('a', 'turni-finiti'), prop('b', 'turni-finiti')], T0)
  const f = finta()
  await applicata(c, a.id, T0 + 1, f)
  for (const fa of [() => c.modifica(a.id, 'altro', T0 + 2), () => c.scarta(a.id, T0 + 2), () => c.ripristina(a.id, T0 + 2)]) {
    await assert.rejects(fa(), err => eHttp(409)(err) && /annulla/.test(err.message))
  }
  await c.scarta(b.id, T0 + 3)
  await assert.rejects(applicata(c, b.id, T0 + 4, finta()), eHttp(409))
  // Con il problema ancora lì non torna come proposta nuova; senza, la applicata resta (per poterla annullare) e la scartata no.
  assert.deepEqual((await c.sincronizza([prop('a', 'turni-finiti'), prop('b', 'turni-finiti')], T0 + 5)).map(x => [x.agente, x.stato]), [['a', 'applicata'], ['b', 'scartata']])
  const fine = await c.sincronizza([], T0 + 6)
  assert.deepEqual(fine.map(x => [x.agente, x.stato, x.applicata?.a]), [['a', 'applicata', '45']])
  // Annullarla dopo che il problema è passato: torna una proposta (modificata dal tuo testo, se c'era) e sparisce al giro dopo.
  await annullata(c, a.id, T0 + 7, f)
  assert.deepEqual((await c.sincronizza([], T0 + 8)), [])
})

test('le modifiche fatte si leggono dal file solo se sono ben formate: voce ammessa, valori validi, e solo per le applicate', async () => {
  const base = { id: 'c0123456789ab', agente: 'a', tipo: 'turni-finiti', testo: 'ok', corse: 3, modificata: false, stato: 'applicata', creata: 1, aggiornata: 2 }
  const giusta = { campo: 'maxTurns', da: '30', a: '45', quando: 5 }
  const lettura = async (voce, proposte = []) => {
    const { c, file } = nuova()
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, JSON.stringify({ versione: 1, voci: [voce] }))
    return c.sincronizza(proposte, T0)
  }
  assert.deepEqual((await lettura({ ...base, applicata: giusta }))[0].applicata, giusta)
  assert.deepEqual((await lettura({ ...base, applicata: { ...giusta, da: '' } }))[0].applicata, { ...giusta, da: '' })
  const cattive = [
    undefined, null, 'x', [], {},
    { ...giusta, campo: 'tools' }, { ...giusta, campo: 'backend' }, { ...giusta, campo: 'profilo' }, { ...giusta, campo: '__proto__' }, { ...giusta, campo: 'constructor' }, { ...giusta, campo: 5 },
    // Con valori che per una voce ammessa andrebbero bene: è il nome della voce a non essere ammesso.
    ...['tools', 'disallowedTools', 'model', 'backend', 'profilo', 'modello', '__proto__', 'constructor'].map(campo => ({ campo, da: '1', a: '2', quando: 5 })),
    { ...giusta, a: '' }, { ...giusta, a: '30' }, { ...giusta, a: '101' }, { ...giusta, a: '4.5' }, { ...giusta, da: '0' }, { ...giusta, a: 45 }, { ...giusta, da: null },
    { ...giusta, campo: 'maxSpesa', da: '1', a: '21' }, { ...giusta, campo: 'maxSpesa', da: '1', a: '1.555' }, { ...giusta, campo: 'effort', da: 'high', a: 'ultra' },
    { ...giusta, quando: 'ieri' }, { ...giusta, quando: -1 }, { ...giusta, quando: Number.NaN },
  ]
  for (const applicata of cattive) assert.deepEqual(await lettura({ ...base, applicata }), [], JSON.stringify(applicata))
  // Un registro su una correzione che non è applicata non vale, e un'applicata ci vuole del registro.
  // (Con la proposta ancora lì, così una voce che resta si vedrebbe.)
  const ancora = [prop('a', 'turni-finiti')]
  for (const stato of ['proposta', 'scartata']) {
    const lette = await lettura({ ...base, stato, modificata: true, applicata: giusta }, ancora)
    assert.ok(lette.every(v => v.id !== base.id && v.applicata === undefined), stato)
  }
  assert.deepEqual(await lettura({ ...base, stato: 'proposta', modificata: true }).then(v => v.map(x => x.stato)), ['proposta'], 'senza il registro una proposta vale (qui con il tuo testo, che resta anche senza il problema)')
})

test('«Togli dal registro»: solo per una applicata che non si può più annullare, senza toccare la scheda; poi la chiave è libera e, se il problema c’è ancora, ne esce una nuova', async () => {
  const { c, file } = nuova()
  const [a, b] = await c.sincronizza([prop('a', 'turni-finiti'), prop('b', 'turni-finiti')], T0)
  const f = finta()
  await applicata(c, a.id, T0 + 1, f)
  const chiamate = []
  const annullabile = valore => async v => (chiamate.push(v.id), valore)
  // Si può ancora annullare: no. Non è applicata (proposta o scartata): no. Id strano o sconosciuto: 400 e 404.
  await assert.rejects(c.rimuovi(a.id, annullabile(true)), err => eHttp(409)(err) && /annulla/.test(err.message))
  await assert.rejects(c.rimuovi(b.id, annullabile(false)), eHttp(409))
  await c.scarta(b.id, T0 + 2)
  await assert.rejects(c.rimuovi(b.id, annullabile(false)), eHttp(409))
  await assert.rejects(c.rimuovi('x', annullabile(false)), eHttp(400))
  await assert.rejects(c.rimuovi('c000000000000', annullabile(false)), eHttp(404))
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).voci.map(x => [x.id, x.stato]), [[a.id, 'applicata'], [b.id, 'scartata']])
  assert.deepEqual(chiamate, [a.id], 'il controllo si chiede solo per una applicata')
  // Il controllo che fallisce non toglie niente.
  await assert.rejects(c.rimuovi(a.id, async () => { throw new Error('scheda illeggibile') }))
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).voci.length, 2)
  // Non si può più annullare: si toglie, la scheda resta com'è e la voce è quella tolta.
  const f2 = { ...f.stato }
  const tolta = await c.rimuovi(a.id, annullabile(false))
  assert.deepEqual([tolta.id, tolta.stato, tolta.applicata?.a, f.stato.valore, f.stato.chiamate.length], [a.id, 'applicata', '45', f2.valore, f2.chiamate.length])
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).voci.map(x => x.id), [b.id])
  await assert.rejects(c.rimuovi(a.id, annullabile(false)), eHttp(404), 'togliere due volte no')
  // Con il problema ancora lì ne esce una nuova (altro id); senza, niente.
  const nuove = await c.sincronizza([prop('a', 'turni-finiti'), prop('b', 'turni-finiti')], T0 + 3)
  assert.deepEqual(nuove.map(x => [x.agente, x.stato, x.id !== a.id]), [['b', 'scartata', true], ['a', 'proposta', true]])
})

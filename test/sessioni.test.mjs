// L'indice delle sessioni di Claude Code: solo metadati (id, date, titolo oscurato, note e file toccati), mai testo di chat o input degli strumenti;
// si legge a pezzi e solo il nuovo; una chat cancellata sparisce; le sessioni si collegano alle note che hanno scritto, letto o da cui nascono.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import { scanBrain } from '../mod/server/brain-files.ts'
import { archiSessioni, indicizzaSessioni, nodoSessione, sessioniDiNota } from '../mod/server/sessioni.ts'

const SOLO_POSIX = process.platform === 'win32' && 'presuppone Linux: permessi 0o600, FIFO, socket Unix o script #!/bin/sh'

const SEGRETO = 'sk-ant-api03-' + 'Q7'.repeat(20)
const ID1 = '11111111-aaaa-4bbb-8ccc-222222222222'
const ID2 = '33333333-aaaa-4bbb-8ccc-444444444444'
const SLUG = '-home-x-uno'

function mondo() {
  const radice = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sessioni-')))
  const brain = path.join(radice, 'cervello')
  const claude = path.join(radice, 'claude')
  const scrivi = (base, rel, testo) => {
    const file = path.join(base, rel)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, testo)
    return file
  }
  scrivi(brain, 'progetti/uno/progetto.md', `---\ncartella: "/home/x/uno"\nslug: "${SLUG}"\nstato: attivo\n---\n# uno\n`)
  scrivi(brain, 'progetti/uno/note/accesso.md', `---\nname: Accesso\ndescription: come ci si collega\nmetadata:\n  originSessionId: ${ID1}\n---\nIl tunnel passa da bastione.\n`)
  scrivi(brain, 'progetti/uno/note/build.md', '---\nname: Build\ndescription: come si compila\n---\nSi usa gradle.\n')
  scrivi(brain, 'sistema/prompt.md', 'prompt')
  fs.mkdirSync(path.join(claude, 'projects', SLUG), { recursive: true })
  return { radice, brain, claude, scrivi }
}

const file = (m, id) => path.join(m.claude, 'projects', SLUG, `${id}.jsonl`)
const righe = rs => rs.map(r => (typeof r === 'string' ? r : JSON.stringify(r))).join('\n') + '\n'
const tu = (testo, extra = {}) => ({ type: 'user', timestamp: '2026-12-15T10:00:00Z', cwd: '/home/x/uno', message: { content: testo }, ...extra })
const usa = (nome, input, timestamp = '2026-12-15T10:05:00Z') => ({
  type: 'assistant',
  timestamp,
  cwd: '/home/x/uno',
  message: { model: 'claude-sonnet-5-5', content: [{ type: 'text', text: 'MARCATORE-RISPOSTA' }, { type: 'tool_use', name: nome, input }] },
})

function sessioneBase(m) {
  fs.writeFileSync(
    file(m, ID1),
    righe([
      tu(`sistemiamo l'accesso, la chiave è ${SEGRETO}`),
      usa('Read', { file_path: path.join(m.brain, 'progetti/uno/note/build.md') }),
      usa('Edit', { file_path: path.join(m.brain, 'progetti/uno/note/accesso.md'), old_string: 'MARCATORE-INPUT', new_string: 'altro' }),
      usa('Edit', { file_path: '/home/x/uno/src/a.ts', old_string: 'MARCATORE-INPUT', new_string: 'x' }),
      usa('Read', { file_path: '/home/x/uno/src/solo-letto.ts' }),
      usa('Write', { file_path: '/home/altro/fuori.ts', content: 'x' }),
      usa('Edit', { file_path: path.join(m.brain, 'sistema/prompt.md'), old_string: 'a', new_string: 'b' }),
      { type: 'user', timestamp: '2026-12-15T10:06:00Z', message: { content: [{ type: 'tool_result', content: 'MARCATORE-RISULTATO' }] } },
      { ...usa('Edit', { file_path: '/home/x/uno/src/laterale.ts' }), isSidechain: true },
      'questa riga non è JSON {"type":"assistant" "tool_use"',
    ]),
  )
}

test('l\'indice ha id, titolo oscurato, date e le note e i file toccati; nient\'altro', { skip: SOLO_POSIX }, async () => {
  const m = mondo()
  sessioneBase(m)
  const { sessioni, completo } = await indicizzaSessioni(m.claude, m.brain)
  assert.equal(completo, true)
  assert.equal(sessioni.length, 1)
  const [s] = sessioni
  assert.equal(s.id, ID1)
  assert.equal(s.slug, SLUG)
  assert.equal(s.cartella, 'uno')
  assert.doesNotMatch(s.titolo, /sk-ant/)
  assert.match(s.titolo, /sistemiamo l'accesso/)
  assert.deepEqual(s.scritte, ['progetti/uno/note/accesso.md'])
  assert.deepEqual(s.lette, ['progetti/uno/note/build.md'])
  assert.deepEqual(s.file, ['src/a.ts'])
  assert.equal(s.inizioMs, Date.parse('2026-12-15T10:00:00Z'))
  assert.equal(s.fineMs, Date.parse('2026-12-15T10:05:00Z'))
  const salvato = path.join(m.brain, 'sistema', 'sessioni.json')
  const testo = fs.readFileSync(salvato, 'utf8')
  for (const vietato of ['MARCATORE', 'sk-ant', 'tool_result', 'solo-letto', 'laterale', 'fuori.ts', 'prompt.md']) assert.doesNotMatch(testo, new RegExp(vietato), vietato)
  assert.equal(fs.statSync(salvato).mode & 0o777, 0o600)
})

test('la seconda volta si legge solo il nuovo; una riga a metà aspetta di essere finita', async () => {
  const m = mondo()
  sessioneBase(m)
  await indicizzaSessioni(m.claude, m.brain)
  const dopo = JSON.stringify(usa('Edit', { file_path: path.join(m.brain, 'progetti/uno/note/build.md'), old_string: 'a', new_string: 'b' }, '2026-12-15T11:00:00Z'))
  fs.appendFileSync(file(m, ID1), dopo.slice(0, 40))
  let { sessioni } = await indicizzaSessioni(m.claude, m.brain)
  assert.deepEqual(sessioni[0].scritte, ['progetti/uno/note/accesso.md'])
  fs.appendFileSync(file(m, ID1), `${dopo.slice(40)}\n`)
  ;({ sessioni } = await indicizzaSessioni(m.claude, m.brain))
  assert.deepEqual(sessioni[0].scritte, ['progetti/uno/note/accesso.md', 'progetti/uno/note/build.md'])
  assert.equal(sessioni[0].fineMs, Date.parse('2026-12-15T11:00:00Z'))
  assert.deepEqual(sessioni[0].lette, ['progetti/uno/note/build.md'])
})

test('un file riscritto più corto riparte da capo; una chat cancellata sparisce dall\'indice e dal file', async () => {
  const m = mondo()
  sessioneBase(m)
  await indicizzaSessioni(m.claude, m.brain)
  fs.writeFileSync(file(m, ID1), righe([tu('nuova storia'), usa('Read', { file_path: path.join(m.brain, 'progetti/uno/note/build.md') })]))
  let { sessioni } = await indicizzaSessioni(m.claude, m.brain)
  assert.equal(sessioni[0].titolo, 'nuova storia')
  assert.deepEqual(sessioni[0].scritte, [])
  fs.rmSync(file(m, ID1))
  ;({ sessioni } = await indicizzaSessioni(m.claude, m.brain))
  assert.deepEqual(sessioni, [])
  assert.doesNotMatch(fs.readFileSync(path.join(m.brain, 'sistema', 'sessioni.json'), 'utf8'), /nuova storia/)
})

test('con un budget piccolo si prosegue alla chiamata dopo, e un indice rotto si rifà', async () => {
  const m = mondo()
  sessioneBase(m)
  fs.writeFileSync(file(m, ID2), righe([tu('seconda sessione')]))
  fs.utimesSync(file(m, ID1), new Date(Date.now() - 60_000), new Date(Date.now() - 60_000))
  const primo = await indicizzaSessioni(m.claude, m.brain, { budget: 1 })
  assert.equal(primo.completo, false)
  assert.deepEqual(primo.sessioni.map(s => s.id), [ID2])
  const secondo = await indicizzaSessioni(m.claude, m.brain, { budget: 1 })
  assert.equal(secondo.completo, true)
  assert.equal(secondo.sessioni.length, 2)
  fs.writeFileSync(path.join(m.brain, 'sistema', 'sessioni.json'), '{ rotto')
  assert.equal((await indicizzaSessioni(m.claude, m.brain)).sessioni.length, 2)
})

test('senza il cervello l\'indice resta in memoria e non crea cartelle; i collegamenti e i nomi strani si ignorano', async () => {
  const m = mondo()
  sessioneBase(m)
  const fuori = path.join(m.radice, 'fuori.jsonl')
  fs.writeFileSync(fuori, righe([tu('da non leggere')]))
  fs.symlinkSync(fuori, file(m, 'collegamento'))
  fs.mkdirSync(path.join(m.claude, 'projects', '.nascosta'), { recursive: true })
  fs.writeFileSync(path.join(m.claude, 'projects', '.nascosta', `${ID2}.jsonl`), righe([tu('nascosta')]))
  const altro = path.join(m.radice, 'altro-cervello')
  const { sessioni } = await indicizzaSessioni(m.claude, altro)
  assert.deepEqual(sessioni.map(s => s.id), [ID1])
  assert.equal(fs.existsSync(altro), false)
})

test('gli archi: scritta 0,8, letta 0,5, la nota nasce dalla sessione, la sessione sta nel suo progetto', async () => {
  const m = mondo()
  sessioneBase(m)
  const { sessioni } = await indicizzaSessioni(m.claude, m.brain)
  const scan = await scanBrain(m.brain)
  const archi = archiSessioni(sessioni, scan)
  const cerca = (a, tipo) => archi.find(x => x.a === a && x.tipo === tipo)
  assert.equal(cerca('progetti/uno/note/accesso.md', 'sessione')?.peso, 0.8)
  assert.equal(cerca('progetti/uno/note/build.md', 'sessione')?.peso, 0.5)
  assert.equal(cerca('progetti/uno/progetto.md', 'progetto')?.da, nodoSessione(ID1))
  const origine = archi.find(x => x.tipo === 'origine')
  assert.deepEqual({ da: origine?.da, a: origine?.a, peso: origine?.peso }, { da: 'progetti/uno/note/accesso.md', a: nodoSessione(ID1), peso: 1 })
  assert.equal(archi.some(x => x.a === 'sistema/prompt.md'), false)
  const nota = scan.projects[0].notes.find(n => n.path.endsWith('accesso.md'))
  assert.equal(nota.origine, ID1)
  assert.deepEqual(sessioniDiNota(sessioni, 'progetti/uno/note/accesso.md', nota.origine).map(x => x.come), ['origine'])
  assert.deepEqual(sessioniDiNota(sessioni, 'progetti/uno/note/build.md', '').map(x => x.come), ['letta'])
  assert.deepEqual(sessioniDiNota(sessioni, 'utente/altro.md', ''), [])
})

test('id come constructor e __proto__ sono nomi qualunque; un indice ostile o rotto si ricostruisce senza inquinare nulla', async () => {
  const m = mondo()
  for (const id of ['constructor', '__proto__', 'toString']) fs.writeFileSync(file(m, id), righe([tu(`sessione ${id}`)]))
  const { sessioni } = await indicizzaSessioni(m.claude, m.brain)
  assert.deepEqual(sessioni.map(s => s.id).sort(), ['__proto__', 'constructor', 'toString'])
  assert.equal(Object.getPrototypeOf(JSON.parse(fs.readFileSync(path.join(m.brain, 'sistema', 'sessioni.json'), 'utf8')).sessioni), Object.prototype)
  const ostile = {
    versione: 1,
    file: { [`${SLUG}/${ID1}`]: { size: 'molto', mtimeMs: -5, ino: null, offset: 1e12 }, 'senza barra': {}, '../fuori/x': {} },
    sessioni: { [ID1]: { id: ID1, slug: SLUG, titolo: 7, lette: 'no', scritte: [1, 'progetti/uno/note/a.md', { x: 1 }], file: null, inizioMs: 'ieri' }, altra: null, ['__proto__']: { polluted: true }, falso: { id: 'altro', slug: SLUG } },
  }
  fs.writeFileSync(path.join(m.brain, 'sistema', 'sessioni.json'), JSON.stringify(ostile))
  sessioneBase(m)
  const dopo = await indicizzaSessioni(m.claude, m.brain)
  assert.equal({}.polluted, undefined)
  const s = dopo.sessioni.find(x => x.id === ID1)
  assert.deepEqual([s.lette, s.scritte, s.file], [['progetti/uno/note/build.md'], ['progetti/uno/note/accesso.md'], ['src/a.ts']])
  assert.equal(dopo.sessioni.some(x => x.id === 'falso' || x.id === 'altra'), false)
})

test('un indice che è un collegamento non si legge e non si scrive', async () => {
  const m = mondo()
  sessioneBase(m)
  const reale = fs.statSync(file(m, ID1))
  // Un indice «aggiornato» che dice un'altra cosa: se si leggesse, il titolo resterebbe questo.
  const esca = path.join(m.radice, 'esca.json')
  const chiave = `${SLUG}/${ID1}`
  const sessione = { id: ID1, slug: SLUG, titolo: 'DALL-ESCA', inizioMs: 1, fineMs: 2, lette: [], scritte: [], file: [] }
  fs.writeFileSync(esca, JSON.stringify({ versione: 1, file: { [chiave]: { size: reale.size, mtimeMs: reale.mtimeMs, ino: reale.ino, offset: reale.size, fine: true } }, sessioni: { [ID1]: sessione } }))
  const prima = fs.readFileSync(esca, 'utf8')
  fs.symlinkSync(esca, path.join(m.brain, 'sistema', 'sessioni.json'))
  const { sessioni } = await indicizzaSessioni(m.claude, m.brain)
  assert.match(sessioni[0].titolo, /sistemiamo l'accesso/)
  assert.equal(fs.readFileSync(esca, 'utf8'), prima)
})

test('una richiesta enorme con tanti tag aperti non blocca il titolo; una riga a metà a fine file non tiene sveglio l\'indice', async () => {
  const m = mondo()
  const enorme = '<a '.repeat(1_500_000)
  fs.writeFileSync(file(m, ID1), righe([tu(enorme)]) + JSON.stringify(usa('Edit', { file_path: '/home/x/uno/a.ts' })).slice(0, 30))
  const inizio = performance.now()
  const primo = await indicizzaSessioni(m.claude, m.brain)
  assert.ok(performance.now() - inizio < 3000, 'titolo lento')
  assert.ok(primo.sessioni[0].titolo.length <= 140)
  assert.equal(primo.completo, true)
  // Niente di nuovo da leggere: anche senza budget l'indice è completo.
  assert.equal((await indicizzaSessioni(m.claude, m.brain, { budget: 0 })).completo, true)
})

test('un titolo tagliato non porta le chiusure aggiunte per oscurare, e un file sostituito con la stessa dimensione si rilegge', async () => {
  const m = mondo()
  fs.writeFileSync(file(m, ID1), righe([tu(`${SEGRETO}${'Q7'.repeat(200)} fine`)]))
  const { sessioni } = await indicizzaSessioni(m.claude, m.brain)
  assert.doesNotMatch(sessioni[0].titolo, /sk-ant/)
  assert.doesNotMatch(sessioni[0].titolo, /["'@]$/)
  const testoA = righe([tu('prima storia, abbastanza lunga')])
  const testoB = righe([tu('altra storia, abbastanza lunga')])
  assert.equal(testoA.length, testoB.length)
  fs.writeFileSync(file(m, ID1), testoA)
  await indicizzaSessioni(m.claude, m.brain)
  const vecchio = fs.statSync(file(m, ID1))
  fs.rmSync(file(m, ID1))
  fs.writeFileSync(file(m, ID1), testoB)
  fs.utimesSync(file(m, ID1), vecchio.atime, vecchio.mtime)
  assert.equal((await indicizzaSessioni(m.claude, m.brain)).sessioni[0].titolo, 'altra storia, abbastanza lunga')
})

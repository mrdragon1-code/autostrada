// L'indice del cervello: ricerca, backlink, controlli, e ricostruzione da zero.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'

import { openIndice } from '../mod/server/indice.ts'

let brain
let indice

const write = async (rel, text) => {
  const full = path.join(brain, ...rel.split('/'))
  await fs.mkdir(path.dirname(full), { recursive: true })
  await fs.writeFile(full, text, 'utf8')
}
const note = (name, description, body, extra = '') => `---\nname: ${name}\ndescription: ${description}\n${extra}---\n${body}\n`

before(async () => {
  brain = await fs.mkdtemp(path.join(os.tmpdir(), 'indice-'))
  await write('progetti/alfa/progetto.md', '---\nstato: attivo\n---\n')
  await write('progetti/alfa/note/citta.md', note('Città di Roma', 'Appunti sulla città', 'Il Colosseo è a Roma. Vedi [[Decisione db]] e [[Non esiste]].'))
  await write('progetti/alfa/note/decisione-db.md', note('Decisione db', 'Scelta del database', 'Usiamo SQLite. Torna a [[Città di Roma]].'))
  await write('progetti/alfa/note/sola.md', note('Sola', '', 'Nessun collegamento.', 'status: active\nupdated: 2020-01-01\n'))
  await write('utente/preferenze.md', note('Preferenze', 'Come lavoro', 'Risposte brevi.'))
  indice = await openIndice(brain)
})

after(async () => {
  indice.close()
  await fs.rm(brain, { recursive: true, force: true })
})

test('la ricerca ignora maiuscole e accenti e dà il pezzo di testo', async () => {
  const hits = await indice.search('citta')
  assert.equal(hits[0].path, 'progetti/alfa/note/citta.md')
  const body = await indice.search('colosseo')
  assert.match(body[0].snippet, /\[Colosseo\]/)
  assert.deepEqual(await indice.search('"" OR *'), [])
  assert.deepEqual(await indice.search('   '), [])
})

test('i backlink si risolvono per titolo o per nome del file', async () => {
  const back = await indice.backlinks('progetti/alfa/note/decisione-db.md')
  assert.deepEqual(back.map(b => b.path), ['progetti/alfa/note/citta.md'])
  const reverse = await indice.backlinks('progetti/alfa/note/citta.md')
  assert.deepEqual(reverse.map(b => b.path), ['progetti/alfa/note/decisione-db.md'])
})

test('il controllo trova collegamenti rotti, orfane, note senza descrizione e vecchie', async () => {
  const issues = await indice.lint()
  const has = (kind, rel) => issues.some(i => i.kind === kind && i.path === rel)
  assert.ok(has('collegamento-rotto', 'progetti/alfa/note/citta.md'))
  assert.ok(has('orfana', 'progetti/alfa/note/sola.md'))
  assert.ok(has('senza-descrizione', 'progetti/alfa/note/sola.md'))
  assert.ok(has('vecchia', 'progetti/alfa/note/sola.md'))
  assert.ok(!has('orfana', 'progetti/alfa/note/citta.md'))
})

test('una nota nuova o cancellata si vede dopo touch, e un collegamento rotto si ripara', async () => {
  await write('progetti/alfa/note/non-esiste.md', note('Non esiste', 'Ora esiste', 'Creata dopo.'))
  await fs.rm(path.join(brain, 'progetti/alfa/note/sola.md'))
  indice.touch()
  const issues = await indice.lint()
  assert.ok(!issues.some(i => i.kind === 'collegamento-rotto'))
  assert.ok(!issues.some(i => i.path.endsWith('sola.md')))
  assert.equal((await indice.search('creata'))[0].path, 'progetti/alfa/note/non-esiste.md')
  assert.deepEqual(await indice.search('nessun collegamento'), [])
})

test('cancellando l indice si ricostruisce uguale', async () => {
  const before = await indice.lint()
  indice.close()
  await fs.rm(path.join(brain, '.indice'), { recursive: true })
  indice = await openIndice(brain)
  assert.deepEqual(await indice.lint(), before)
  assert.equal((await indice.search('sqlite')).length, 1)
})

test('un collegamento al posto dell indice o dei suoi file si toglie: il database a cui punta non si tocca', async () => {
  const altro = await fs.mkdtemp(path.join(os.tmpdir(), 'indice-altro-'))
  const vittima = path.join(altro, 'vittima.db')
  await fs.writeFile(vittima, 'non sono un database')
  const stanza = await fs.mkdtemp(path.join(os.tmpdir(), 'indice-stanza-'))
  try {
    await fs.mkdir(path.join(stanza, 'progetti', 'alfa', 'note'), { recursive: true })
    await fs.writeFile(path.join(stanza, 'progetti', 'alfa', 'note', 'a.md'), note('A', 'Una nota', 'Testo.'))
    await fs.mkdir(path.join(stanza, '.indice'))
    await fs.symlink(vittima, path.join(stanza, '.indice', 'indice.db'))
    const una = await openIndice(stanza)
    assert.equal((await una.search('testo')).length, 1)
    una.close()
    assert.equal(await fs.readFile(vittima, 'utf8'), 'non sono un database')
    assert.ok((await fs.lstat(path.join(stanza, '.indice', 'indice.db'))).isFile())

    await fs.rm(path.join(stanza, '.indice'), { recursive: true })
    await fs.symlink(altro, path.join(stanza, '.indice'))
    const due = await openIndice(stanza)
    assert.equal((await due.search('testo')).length, 1)
    due.close()
    assert.deepEqual(await fs.readdir(altro), ['vittima.db'], 'nella cartella a cui puntava il collegamento non è stato scritto niente')
    assert.ok((await fs.lstat(path.join(stanza, '.indice'))).isDirectory())
  } finally {
    await fs.rm(stanza, { recursive: true, force: true })
    await fs.rm(altro, { recursive: true, force: true })
  }
})

test('il controllo propone di unire le note doppie e di collegare quelle nominate nel testo', async () => {
  await write('progetti/alfa/note/redis-cache.md', note('Cache con Redis', 'Configurazione della cache Redis', 'Usa Redis.'))
  await write('progetti/alfa/note/redis-cache-2.md', note('Cache Redis', 'Configurazione cache Redis per le sessioni', 'Ancora Redis.'))
  await write('progetti/alfa/note/deploy.md', note('Deploy', 'Come si pubblica', 'Prima di pubblicare leggi la Decisione db e la cache con redis.'))
  indice.touch()
  const issues = await indice.lint()
  const doppi = issues.filter(i => i.kind === 'doppione')
  assert.deepEqual(doppi.map(i => i.path), ['progetti/alfa/note/redis-cache.md'])
  assert.match(doppi[0].detail, /«Cache Redis»/)
  const mancanti = issues.filter(i => i.kind === 'collegamento-mancante' && i.path === 'progetti/alfa/note/deploy.md')
  assert.deepEqual(mancanti.map(i => i.detail).sort(), ['nomina «Cache con Redis» senza collegarla: [[redis-cache]]', 'nomina «Decisione db» senza collegarla: [[decisione-db]]'])
  // Una nota già collegata non si propone di nuovo.
  assert.ok(!issues.some(i => i.kind === 'collegamento-mancante' && i.path === 'progetti/alfa/note/citta.md'))
  for (const rel of ['redis-cache', 'redis-cache-2', 'deploy']) await fs.rm(path.join(brain, 'progetti', 'alfa', 'note', `${rel}.md`))
  indice.touch()
})

test('i collegamenti con percorso, alla scheda e alla MEMORY si risolvono come in Obsidian; quelli nel codice non contano', async () => {
  const mio = await fs.mkdtemp(path.join(os.tmpdir(), 'indice-percorsi-'))
  const scrivi = async (rel, text) => {
    const full = path.join(mio, ...rel.split('/'))
    await fs.mkdir(path.dirname(full), { recursive: true })
    await fs.writeFile(full, text, 'utf8')
  }
  try {
    await scrivi('progetti/alfa/progetto.md', '---\nstato: attivo\n---\n')
    await scrivi('progetti/alfa/memoria/MEMORY.md', '- indice\n')
    await scrivi('progetti/alfa/note/a.md', note('Nota A', 'Prima', 'Vai a [[progetti/alfa/note/b|la B]], a [[alfa/note/b.md]], a [[progetti/alfa/progetto]] e a [[progetti/alfa/memoria/MEMORY]].\n`[[nel-codice]]`\n```\n[[anche-qui]]\n```'))
    await scrivi('progetti/alfa/note/b.md', note('Nota B', 'Seconda', 'Fine.'))
    const dentro = await openIndice(mio)
    try {
      assert.deepEqual((await dentro.backlinks('progetti/alfa/note/b.md')).map(b => b.path), ['progetti/alfa/note/a.md'])
      const rotti = (await dentro.lint()).filter(i => i.kind === 'collegamento-rotto')
      assert.deepEqual(rotti, [])
    } finally {
      dentro.close()
    }
  } finally {
    await fs.rm(mio, { recursive: true, force: true })
  }
})

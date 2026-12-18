// Le idee: note con type: idea, valutate con campi controllati, che non rovinano il resto del file.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'

import { setFields } from '../mod/server/brain-files.ts'
import { createIdea, listIdeas, updateIdea } from '../mod/server/idee.ts'

let brain

before(async () => {
  brain = await fs.mkdtemp(path.join(os.tmpdir(), 'idee-'))
  await fs.mkdir(path.join(brain, 'progetti', 'p', 'note'), { recursive: true })
  await fs.mkdir(path.join(brain, 'utente'), { recursive: true })
  await fs.writeFile(path.join(brain, 'progetti', 'p', 'note', 'normale.md'), '---\nname: Normale\ndescription: non è una idea\ntype: fact\n---\nTesto.\n')
})

after(() => fs.rm(brain, { recursive: true, force: true }))

test('setFields cambia o aggiunge righe e non interpreta i simboli del testo', () => {
  const text = '---\nname: x\nstato: grezza\n---\nCorpo $& e $1\n'
  assert.equal(setFields(text, { stato: '"costa $& e $1"', nuovo: '1' }), '---\nname: x\nstato: "costa $& e $1"\nnuovo: 1\n---\nCorpo $& e $1\n')
  assert.equal(setFields('Solo corpo\n', { a: '1' }), '---\na: 1\n---\nSolo corpo\n')
})

test('una idea nuova parte grezza, con valori neutri, e si vede nell elenco', async () => {
  const rel = await createIdea(brain, { project: 'p', title: 'Sito per "ricette"', problema: 'Le ricette sono sparse' })
  assert.equal(rel, 'progetti/p/note/sito-per-ricette.md')
  const [idea, ...rest] = await listIdeas(brain)
  assert.equal(rest.length, 0)
  assert.deepEqual(
    { ...idea, rivista: '' },
    { path: rel, title: 'Sito per "ricette"', project: 'p', stato: 'grezza', problema: 'Le ricette sono sparse', valore: 3, sforzo: 3, rischio: 3, confidenza: 0.5, dipendeDa: [], prossimoPasso: '', rivista: '' },
  )
  assert.match(idea.rivista, /^\d{4}-\d{2}-\d{2}$/)
})

test('la modifica cambia solo i campi dati, con virgolette e virgole nel testo', async () => {
  const rel = 'progetti/p/note/sito-per-ricette.md'
  await updateIdea(brain, rel, { stato: 'valutazione', valore: 5, sforzo: 2, confidenza: 0.8, prossimoPasso: 'Provare "il prototipo", poi $& decidere', dipendeDa: ['Normale', 'Altra nota'] })
  const [idea] = await listIdeas(brain)
  assert.equal(idea.stato, 'valutazione')
  assert.equal(idea.valore, 5)
  assert.equal(idea.sforzo, 2)
  assert.equal(idea.rischio, 3)
  assert.equal(idea.confidenza, 0.8)
  assert.equal(idea.prossimoPasso, 'Provare "il prototipo", poi $& decidere')
  assert.deepEqual(idea.dipendeDa, ['Normale', 'Altra nota'])
  assert.match(await fs.readFile(path.join(brain, rel), 'utf8'), /^---\nname: "Sito per \\"ricette\\""\n/)
})

test('valori fuori misura, note che non sono idee e percorsi strani si rifiutano', async () => {
  const rel = 'progetti/p/note/sito-per-ricette.md'
  const before = await fs.readFile(path.join(brain, rel), 'utf8')
  for (const patch of [{ stato: 'boh' }, { valore: 6 }, { valore: '3' }, { sforzo: 2.5 }, { confidenza: 0.9 }, { problema: 'a\nb' }, { problema: 'x'.repeat(201) }, { dipendeDa: ['a,b'] }, { dipendeDa: 'a' }]) {
    await assert.rejects(updateIdea(brain, rel, patch), { status: 400 })
  }
  await assert.rejects(updateIdea(brain, 'progetti/p/note/normale.md', { stato: 'pronta' }), { status: 400 })
  await assert.rejects(updateIdea(brain, 'sistema/prompt.md', { stato: 'pronta' }), { status: 403 })
  await assert.rejects(updateIdea(brain, '../fuori.md', { stato: 'pronta' }), { status: 403 })
  assert.equal(await fs.readFile(path.join(brain, rel), 'utf8'), before)
})

// Le skill dal sito: si creano, si leggono, si salvano con l'etag e si cestinano, solo in ~/.claude/skills e ~/.agents/skills,
// mai attraverso collegamenti né fuori dalle due radici.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'

import { MAX_SKILL, copiaSkill, creaSkill, eliminaSkill, leggiOriginale, leggiSkill, salvaSkill } from '../mod/server/skills-file.ts'

let casa
let brain
let skills
beforeEach(async () => {
  casa = await fs.mkdtemp(path.join(os.tmpdir(), 'skills-file-'))
  brain = path.join(casa, '.claude', 'cervello')
  skills = path.join(casa, '.claude', 'skills')
  await fs.mkdir(brain, { recursive: true })
  await fs.mkdir(skills, { recursive: true })
})
afterEach(() => fs.rm(casa, { recursive: true, force: true }))

const testo = (nome, descrizione = 'Usala per provare', corpo = 'istruzioni') => `---\nname: ${nome}\ndescription: ${descrizione}\n---\n\n${corpo}\n`
const status = code => err => err.status === code

test('crea, legge, salva con etag giusto e rifiuta quello vecchio', async () => {
  const creata = await creaSkill(casa, { root: 'claude', name: 'prova', description: 'Usala  per\nprovare' })
  assert.match(creata.text, /^---\nname: prova\ndescription: "Usala per provare"\n---/)
  const letta = await leggiSkill(casa, { root: 'claude', name: 'prova' })
  assert.equal(letta.etag, creata.etag)

  const { etag } = await salvaSkill(casa, { root: 'claude', name: 'prova', text: testo('prova', 'Nuova', 'passi'), etag: letta.etag })
  assert.equal(await fs.readFile(path.join(skills, 'prova', 'SKILL.md'), 'utf8'), testo('prova', 'Nuova', 'passi'))
  assert.notEqual(etag, letta.etag)
  await assert.rejects(salvaSkill(casa, { root: 'claude', name: 'prova', text: testo('prova'), etag: letta.etag }), status(409))
  await assert.rejects(creaSkill(casa, { root: 'claude', name: 'prova', description: 'x' }), status(409))
})

test('un testo senza frontmatter giusto non si salva', async () => {
  const { etag } = await creaSkill(casa, { root: 'claude', name: 'prova', description: 'x' })
  await assert.rejects(salvaSkill(casa, { root: 'claude', name: 'prova', text: 'solo testo', etag }), status(400))
  await assert.rejects(salvaSkill(casa, { root: 'claude', name: 'prova', text: '---\ndescription: x\n---\n', etag }), status(400))
  await assert.rejects(salvaSkill(casa, { root: 'claude', name: 'prova', text: testo('prova', ''), etag }), status(400))
  // Il limite è in byte, come per la lettura: un testo accentato che lo supera non si salva (poi non si riaprirebbe).
  await assert.rejects(salvaSkill(casa, { root: 'claude', name: 'prova', text: testo('prova', 'x', 'è'.repeat(MAX_SKILL / 2 + 1)), etag }), status(400))
})

test('nomi e radici non validi si rifiutano', async () => {
  for (const name of ['../x', 'A', '', 'a/b', '.nascosta', undefined]) {
    await assert.rejects(creaSkill(casa, { root: 'claude', name, description: 'x' }), status(400), String(name))
  }
  await assert.rejects(creaSkill(casa, { root: 'claude', name: 'synced', description: 'x' }), status(403))
  for (const root of ['opencode', 'openclaw', 'claude-ai', '../claude', undefined]) {
    await assert.rejects(creaSkill(casa, { root, name: 'x', description: 'x' }), status(403), String(root))
  }
  await assert.rejects(creaSkill(casa, { root: 'agents', name: 'x', description: 'x' }), status(404))
})

test('i collegamenti non si seguono: né la cartella, né SKILL.md, né la radice', async () => {
  const fuori = path.join(casa, 'fuori')
  await fs.mkdir(fuori)
  await fs.writeFile(path.join(fuori, 'SKILL.md'), testo('link'))
  await fs.symlink(fuori, path.join(skills, 'link'))
  await assert.rejects(leggiSkill(casa, { root: 'claude', name: 'link' }), status(409))

  await fs.mkdir(path.join(skills, 'file-link'))
  await fs.symlink(path.join(fuori, 'SKILL.md'), path.join(skills, 'file-link', 'SKILL.md'))
  await assert.rejects(salvaSkill(casa, { root: 'claude', name: 'file-link', text: testo('file-link'), etag: 'x' }), status(409))

  await fs.mkdir(path.join(casa, '.agents'))
  await fs.symlink(fuori, path.join(casa, '.agents', 'skills'))
  await assert.rejects(creaSkill(casa, { root: 'agents', name: 'nuova', description: 'x' }), status(409))
  assert.deepEqual((await fs.readdir(fuori)).sort(), ['SKILL.md'])
})

test('eliminare chiede il nome e l\'etag, e mette la cartella nel cestino', async () => {
  const { etag } = await creaSkill(casa, { root: 'claude', name: 'prova', description: 'x' })
  await fs.writeFile(path.join(skills, 'prova', 'script.sh'), 'echo')
  await assert.rejects(eliminaSkill(casa, brain, { root: 'claude', name: 'prova', etag }), status(400))
  await assert.rejects(eliminaSkill(casa, brain, { root: 'claude', name: 'prova', etag: 'vecchio', confirm: 'prova' }), status(409))
  const { cestino } = await eliminaSkill(casa, brain, { root: 'claude', name: 'prova', etag, confirm: 'prova' })
  assert.match(cestino, /^\.cestino\//)
  await assert.rejects(fs.stat(path.join(skills, 'prova')))
  assert.deepEqual((await fs.readdir(path.join(brain, cestino, 'skill', 'claude', 'prova'))).sort(), ['SKILL.md', 'script.sh'])
})

test('~/.agents/skills funziona quando esiste', async () => {
  await fs.mkdir(path.join(casa, '.agents', 'skills'), { recursive: true })
  const { etag } = await creaSkill(casa, { root: 'agents', name: 'condivisa', description: 'x' })
  assert.equal((await leggiSkill(casa, { root: 'agents', name: 'condivisa' })).etag, etag)
})

test('una skill di altri si legge e si copia tra le tue, senza collegamenti; solo se è conosciuta', async () => {
  const sorgente = path.join(casa, '.claude', 'skills', 'synced', 'abc', 'pdf')
  await fs.mkdir(path.join(sorgente, 'scripts'), { recursive: true })
  await fs.writeFile(path.join(sorgente, 'SKILL.md'), testo('pdf'))
  await fs.writeFile(path.join(sorgente, 'scripts', 'a.py'), 'print(1)')
  await fs.symlink('/etc/passwd', path.join(sorgente, 'segreto'))
  const file = path.join(sorgente, 'SKILL.md')
  const ammessi = new Set([file])

  assert.equal((await leggiOriginale(file, ammessi)).text, testo('pdf'))
  await assert.rejects(leggiOriginale('/etc/passwd', ammessi), status(404))
  await assert.rejects(leggiOriginale(path.join(casa, 'altro', 'SKILL.md'), ammessi), status(404))

  assert.deepEqual(await copiaSkill(casa, { path: file }, ammessi), { root: 'claude', name: 'pdf' })
  assert.deepEqual((await fs.readdir(path.join(skills, 'pdf'))).sort(), ['SKILL.md', 'scripts'])
  assert.equal(await fs.readFile(path.join(skills, 'pdf', 'scripts', 'a.py'), 'utf8'), 'print(1)')
  await assert.rejects(copiaSkill(casa, { path: file }, ammessi), status(409))
  assert.equal((await leggiSkill(casa, { root: 'claude', name: 'pdf' })).text, testo('pdf'))
})

test('la copia: cartella collegata copiata dal vero posto, sottocartelle collegate saltate, troppi file rifiutati senza resti', async () => {
  const vera = path.join(casa, 'altrove', 'vera')
  await fs.mkdir(path.join(vera, 'dentro'), { recursive: true })
  await fs.writeFile(path.join(vera, 'SKILL.md'), testo('collegata'))
  await fs.writeFile(path.join(vera, 'dentro', 'b.txt'), 'b')
  await fs.symlink(path.join(casa, '.claude'), path.join(vera, 'fuori'))
  const plugin = path.join(casa, 'plugin', 'skills')
  await fs.mkdir(plugin, { recursive: true })
  await fs.symlink(vera, path.join(plugin, 'collegata'))
  const file = path.join(plugin, 'collegata', 'SKILL.md')
  assert.deepEqual(await copiaSkill(casa, { path: file }, new Set([file])), { root: 'claude', name: 'collegata' })
  assert.equal((await fs.lstat(path.join(skills, 'collegata'))).isDirectory(), true)
  assert.deepEqual((await fs.readdir(path.join(skills, 'collegata'))).sort(), ['SKILL.md', 'dentro'])

  const grande = path.join(casa, 'plugin', 'grande')
  await fs.mkdir(grande)
  await fs.writeFile(path.join(grande, 'SKILL.md'), testo('grande'))
  for (let i = 0; i < 200; i += 1) await fs.writeFile(path.join(grande, `f${i}`), '')
  const grosso = path.join(grande, 'SKILL.md')
  await assert.rejects(copiaSkill(casa, { path: grosso }, new Set([grosso])), status(413))
  await assert.rejects(fs.lstat(path.join(skills, 'grande')), { code: 'ENOENT' })

  const senza = path.join(casa, 'plugin', 'senza', 'SKILL.md')
  await fs.mkdir(path.dirname(senza))
  await assert.rejects(copiaSkill(casa, { path: senza }, new Set([senza])), status(409))
  await assert.rejects(fs.lstat(path.join(skills, 'senza')), { code: 'ENOENT' })
})

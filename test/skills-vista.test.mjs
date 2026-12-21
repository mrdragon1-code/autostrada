// Chi vede quali skill: le cartelle di Claude Code, opencode e OpenClaw, i doppioni e il comando per OpenClaw.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'

import { vistaSkill } from '../mod/server/skills-vista.ts'

let casa

const skill = async (cartella, nome, descrizione = `Fa ${nome}.`, extra = '') => {
  const dir = path.join(casa, cartella)
  await fs.mkdir(dir, { recursive: true })
  await fs.writeFile(path.join(dir, 'SKILL.md'), `---\nname: ${nome}\ndescription: ${descrizione}\n${extra}---\nIstruzioni.\n`)
}
const config = async json => {
  await fs.mkdir(path.join(casa, '.openclaw'), { recursive: true })
  await fs.writeFile(path.join(casa, '.openclaw', 'openclaw.json'), typeof json === 'string' ? json : JSON.stringify(json))
}
const per = (vista, id) => vista.skill.find(s => s.id === id)

beforeEach(async () => {
  casa = await fs.mkdtemp(path.join(os.tmpdir(), 'skills-vista-'))
})
afterEach(() => fs.rm(casa, { recursive: true, force: true }))

test('senza cartelle non c è niente, e nessun errore', async () => {
  const vista = await vistaSkill(casa)
  assert.deepEqual(vista.skill, [])
  assert.ok(vista.radici.every(r => !r.esiste && r.skill === 0))
  assert.equal(vista.openclaw.config, 'assente')
  assert.equal(vista.openclaw.comando, undefined)
  assert.equal(vista.troncata, false)
})

test('chi legge quale cartella: Claude Code solo ~/.claude, opencode anche ~/.agents, OpenClaw ~/.agents e le sue', async () => {
  await skill('.claude/skills/personale', 'Personale')
  await skill('.claude/skills/synced/uuid-1/pdf', 'pdf', 'Legge i PDF')
  await skill('.agents/skills/condivisa', 'Condivisa')
  await skill('.config/opencode/skills/solo-oc', 'Solo opencode')
  await skill('.openclaw/skills/solo-claw', 'Solo OpenClaw')
  const vista = await vistaSkill(casa)
  assert.deepEqual(per(vista, 'personale').da, { 'claude-code': 'claude', opencode: 'claude', openclaw: null })
  assert.deepEqual(per(vista, 'pdf').da, { 'claude-code': 'claude-ai', opencode: 'claude-ai', openclaw: null })
  assert.deepEqual(per(vista, 'condivisa').da, { 'claude-code': null, opencode: 'agents', openclaw: 'agents' })
  assert.deepEqual(per(vista, 'solo-oc').da, { 'claude-code': null, opencode: 'opencode', openclaw: null })
  assert.deepEqual(per(vista, 'solo-claw').da, { 'claude-code': null, opencode: null, openclaw: 'openclaw' })
  assert.equal(per(vista, 'pdf').descrizione, 'Legge i PDF')
  assert.equal(per(vista, 'pdf').posti[0].percorso.replaceAll('\\', '/'), '~/.claude/skills/synced/uuid-1/pdf')
  const conteggi = Object.fromEntries(vista.radici.map(r => [r.id, r.skill]))
  assert.deepEqual(conteggi, { claude: 1, 'claude-ai': 1, agents: 1, opencode: 1, openclaw: 1 })
})

test('una skill in una cartella di raggruppamento la vede opencode ma non Claude Code; una cartella senza SKILL.md non è una skill', async () => {
  await skill('.claude/skills/gruppo/annidata', 'Annidata')
  await fs.mkdir(path.join(casa, '.claude', 'skills', 'vuota'), { recursive: true })
  await fs.writeFile(path.join(casa, '.claude', 'skills', 'vuota', 'README.md'), 'niente')
  const vista = await vistaSkill(casa)
  assert.deepEqual(vista.skill.map(s => s.id), ['annidata'])
  assert.deepEqual(per(vista, 'annidata').da, { 'claude-code': null, opencode: 'claude', openclaw: null })
})

test('cartelle nascoste, node_modules e oltre sei livelli si saltano; dentro una skill non si cerca altro', async () => {
  await skill('.claude/skills/.trash/vecchia', 'Vecchia')
  await skill('.claude/skills/node_modules/pacchetto', 'Pacchetto')
  await skill('.claude/skills/a/b/c/d/e/f/troppo-giu', 'Giu')
  await skill('.claude/skills/a/b/c/d/e/ok', 'Ok')
  await skill('.claude/skills/madre', 'Madre')
  await skill('.claude/skills/madre/figlia', 'Figlia')
  const vista = await vistaSkill(casa)
  assert.deepEqual(vista.skill.map(s => s.id), ['madre', 'ok'])
})

test('un nome doppio: per ogni strumento vince la cartella che ha più peso', async () => {
  await skill('.claude/skills/revisione', 'Revisione', 'Versione di Claude')
  await skill('.agents/skills/revisione', 'Revisione', 'Versione condivisa')
  await skill('.config/opencode/skills/revisione', 'Revisione', 'Versione di opencode')
  const vista = await vistaSkill(casa)
  const s = per(vista, 'revisione')
  assert.equal(s.posti.length, 3)
  assert.deepEqual(s.da, { 'claude-code': 'claude', opencode: 'opencode', openclaw: 'agents' })
})

test('una skill che è un collegamento si segue e si segnala; uno rotto o ciclico non rompe niente', async () => {
  await skill('altrove/vera', 'Vera')
  await fs.mkdir(path.join(casa, '.claude', 'skills'), { recursive: true })
  await fs.symlink(path.join(casa, 'altrove', 'vera'), path.join(casa, '.claude', 'skills', 'vera'))
  await fs.symlink(path.join(casa, 'non-esiste'), path.join(casa, '.claude', 'skills', 'rotto'))
  await fs.symlink(path.join(casa, '.claude', 'skills'), path.join(casa, '.claude', 'skills', 'ciclo'))
  const vista = await vistaSkill(casa)
  assert.deepEqual(vista.skill.map(s => s.id), ['vera'])
  assert.equal(per(vista, 'vera').posti[0].collegamento, true)
  assert.equal(per(vista, 'vera').da['claude-code'], 'claude')
})

test('una SKILL.md enorme o senza intestazione si elenca lo stesso; la descrizione è breve e i segreti sono redatti', async () => {
  const dir = path.join(casa, '.claude', 'skills', 'enorme')
  await fs.mkdir(dir, { recursive: true })
  await fs.writeFile(path.join(dir, 'SKILL.md'), `---\nname: Enorme\ndescription: x\n---\n${'a'.repeat(200_000)}`)
  await fs.mkdir(path.join(casa, '.claude', 'skills', 'nuda'), { recursive: true })
  await fs.writeFile(path.join(casa, '.claude', 'skills', 'nuda', 'SKILL.md'), 'Solo testo, niente intestazione.\n')
  await skill('.claude/skills/lunga', 'Lunga', `${'parola '.repeat(200)}`)
  await skill('.claude/skills/segreta', 'Segreta', 'usa la chiave sk-ant-api03-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789 per entrare')
  const vista = await vistaSkill(casa)
  assert.deepEqual(vista.skill.map(s => s.id), ['enorme', 'lunga', 'nuda', 'segreta'])
  assert.equal(per(vista, 'enorme').descrizione, '')
  assert.equal(per(vista, 'enorme').nome, 'enorme')
  assert.equal(per(vista, 'nuda').nome, 'nuda')
  assert.ok(per(vista, 'lunga').descrizione.length <= 240)
  assert.ok(!per(vista, 'segreta').descrizione.includes('AbCdEfGh'))
})

test('senza extraDirs OpenClaw non legge ~/.claude/skills e il comando le aggiunge senza togliere le altre', async () => {
  await skill('.claude/skills/personale', 'Personale')
  let vista = await vistaSkill(casa)
  assert.equal(vista.openclaw.comando, `openclaw config set skills.load.extraDirs '["~/.claude/skills"]' --strict-json`)

  await config({ skills: { load: { extraDirs: ['~/altre'] } }, agents: { entries: {} } })
  vista = await vistaSkill(casa)
  assert.equal(vista.openclaw.config, 'letta')
  assert.deepEqual(vista.openclaw.extraDirs, ['~/altre'])
  assert.equal(vista.openclaw.comando, `openclaw config set skills.load.extraDirs '["~/altre","~/.claude/skills"]' --strict-json`)
  assert.equal(vista.radici.find(r => r.id === 'extra-0').vedono.join(), 'openclaw')
})

test('anche se ci sono solo le skill sincronizzate da claude.ai il comando per OpenClaw si propone', async () => {
  await skill('.claude/skills/synced/uuid-1/pdf', 'pdf')
  assert.equal((await vistaSkill(casa)).openclaw.comando, `openclaw config set skills.load.extraDirs '["~/.claude/skills"]' --strict-json`)
})

test('con ~/.claude/skills tra le extraDirs OpenClaw le vede, comprese quelle sincronizzate, e il comando sparisce', async () => {
  await skill('.claude/skills/personale', 'Personale')
  await skill('.claude/skills/synced/uuid-1/pdf', 'pdf')
  await config({ skills: { load: { extraDirs: ['~/.claude/skills'] } } })
  const vista = await vistaSkill(casa)
  assert.equal(per(vista, 'personale').da.openclaw, 'claude')
  assert.equal(per(vista, 'pdf').da.openclaw, 'claude-ai')
  assert.equal(vista.openclaw.comando, undefined)
  assert.ok(!vista.radici.some(r => r.id.startsWith('extra-')))
})

test('una configurazione che non si legge non si segue: niente comando che potrebbe cancellare le voci che ci sono', async () => {
  await skill('.claude/skills/personale', 'Personale')
  await config('{ skills: { load: { extraDirs: [ "~/altre" ], }, }, // json5\n}')
  const vista = await vistaSkill(casa)
  assert.equal(vista.openclaw.config, 'illeggibile')
  assert.equal(vista.openclaw.comando, undefined)

  await config({ skills: { load: { extraDirs: "~/una-stringa" } } })
  assert.deepEqual((await vistaSkill(casa)).openclaw.extraDirs, [])

  await config({ skills: { load: { extraDirs: ["~/l'apice"] } } })
  assert.equal((await vistaSkill(casa)).openclaw.comando, undefined)
})

test('un tetto alle skill: l elenco si ferma e lo dice', async () => {
  for (let i = 0; i < 520; i++) await skill(`.claude/skills/s${String(i).padStart(3, '0')}`, `S${i}`)
  const vista = await vistaSkill(casa)
  assert.equal(vista.skill.length, 500)
  assert.equal(vista.troncata, true)
})

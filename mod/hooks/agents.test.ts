import { expect, test } from 'claude-code/testing'

import { parseChange, setField } from './agents'
import { CLAUDE, ROOT, engine, openCatalog, transcript } from './test-support'

const FILE = `${CLAUDE}/agents/revisore.md`
const SESSION = { [`${CLAUDE}/projects/-lavoro-alfa/s1.jsonl`]: transcript(ROOT) }
interface Catalog {
  agents: { name: string; scope: string; model: string; effort: string }[]
}
const save = (change: Record<string, string>) => ({ type: 'agent-save', change })

test('setField sostituisce, aggiunge e toglie una riga, e lascia gli a-capo del file', () => {
  const crlf = '---\r\nname: r\r\nmodel: sonnet\r\n---\r\nTesto: con due punti.\r\n'
  expect(setField(crlf, 'model', 'opus')).toBe('---\r\nname: r\r\nmodel: opus\r\n---\r\nTesto: con due punti.\r\n')
  expect(setField(crlf, 'effort', 'high')).toBe('---\r\nname: r\r\nmodel: sonnet\r\neffort: high\r\n---\r\nTesto: con due punti.\r\n')
  expect(setField(crlf, 'model', '')).toBe('---\r\nname: r\r\n---\r\nTesto: con due punti.\r\n')
  expect(setField('Senza frontmatter.\n', 'model', 'opus')).toBe(undefined)
  // Una riga che inizia con la stessa parola non è la chiave.
  expect(setField('---\nmodels: x\n---\n', 'model', 'opus')).toBe('---\nmodels: x\nmodel: opus\n---\n')
})

test('dal sito passano solo nomi e valori ammessi', () => {
  expect(parseChange({ scope: 'utente', name: 'revisore', model: 'opus', effort: 'xhigh' })).toEqual({ scope: 'utente', name: 'revisore', model: 'opus', effort: 'xhigh' })
  expect(parseChange({ scope: 'utente', name: 'revisore', model: 'claude-opus-5-5', effort: '' })?.model).toBe('claude-opus-5-5')
  expect(parseChange({ scope: 'utente', name: '../x', model: 'opus', effort: '' })).toBe(undefined)
  expect(parseChange({ scope: 'altrove', name: 'revisore', model: 'opus', effort: '' })).toBe(undefined)
  expect(parseChange({ scope: 'utente', name: 'revisore', model: 'opus\nhooks: x', effort: '' })).toBe(undefined)
  expect(parseChange({ scope: 'utente', name: 'revisore', model: 'opus', effort: 'turbo' })).toBe(undefined)
})

test('i subagent si leggono dalle due cartelle; dal sito si salvano modello ed effort', async ($, on) => {
  const fake = engine(on, {
    ...SESSION,
    [FILE]: '---\nname: revisore\ndescription: Rivede\nmodel: sonnet\neffort: high\ncolor: red\n---\nRivedi.\n',
    [`${ROOT}/.claude/agents/locale.md`]: '---\nname: locale\nmodel: haiku\n---\n',
  })
  const { site, catalog } = await openCatalog($, on)
  expect((catalog as unknown as Catalog).agents.map(a => [a.name, a.scope, a.model, a.effort])).toEqual([
    ['locale', 'progetto', 'haiku', ''],
    ['revisore', 'utente', 'sonnet', 'high'],
  ])

  const saved = await site.ask(save({ scope: 'utente', name: 'revisore', model: 'opus', effort: '' }), 'catalog')
  expect(saved.ok).toBe(true)
  expect(fake.files[FILE]).toBe('---\nname: revisore\ndescription: Rivede\nmodel: opus\ncolor: red\n---\nRivedi.\n')

  // Il file si salva col suo nome, anche se il frontmatter dice altro.
  fake.files[`${CLAUDE}/agents/capo.md`] = '---\nname: Capo Revisore\nmodel: sonnet\n---\n'
  const renamed = (await site.ask({ type: 'catalog' }, 'catalog')) as unknown as { agents: { name: string; file: string }[] }
  expect(renamed.agents.find(a => a.file === 'capo')?.name).toBe('Capo Revisore')
  expect((await site.ask(save({ scope: 'utente', name: 'capo', model: 'opus', effort: '' }), 'catalog')).ok).toBe(true)
  expect(fake.files[`${CLAUDE}/agents/capo.md`]).toBe('---\nname: Capo Revisore\nmodel: opus\n---\n')

  const missing = await site.ask(save({ scope: 'utente', name: 'nessuno', model: 'opus', effort: '' }), 'catalog')
  expect(missing.ok).toBe(false)
  const invalid = await site.ask(save({ scope: 'utente', name: '../fuori', model: 'opus', effort: '' }), 'catalog')
  expect(invalid.ok).toBe(false)
})

test('se il file cambia fra lettura e scrittura, non si sovrascrive', async ($, on) => {
  // Qualcuno scrive il file subito dopo che la mod l'ha letto per salvarlo.
  let isSaving = false
  const fake = engine(on, { ...SESSION, [FILE]: '---\nname: revisore\nmodel: sonnet\n---\n' }, {
    afterRead: path => {
      if (!isSaving || path !== FILE) return
      fake.files[FILE] = '---\nname: revisore\nmodel: haiku\n---\n'
      fake.mtimes[FILE] = (fake.mtimes[FILE] ?? 0) + 100
    },
  })
  const { site } = await openCatalog($, on)
  isSaving = true
  const saved = await site.ask(save({ scope: 'utente', name: 'revisore', model: 'opus', effort: '' }), 'catalog')
  expect(saved.ok).toBe(false)
  expect(fake.files[FILE]).toBe('---\nname: revisore\nmodel: haiku\n---\n')
})

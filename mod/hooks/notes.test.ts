import { expect, test } from 'claude-code/testing'

import { MAX_BLOCK_CHARS, parseFrontmatter, relevant, toNote } from './notes'

test('il frontmatter legge anche metadata.type', () => {
  const { fields, body } = parseFrontmatter('---\nname: "Nota"\ndescription: Una riga\nmetadata:\n  type: feedback\n---\n\nTesto\n')
  expect(fields.name).toBe('Nota')
  expect(fields['metadata.type']).toBe('feedback')
  expect(body.trim()).toBe('Testo')
})

test('un valore scritto dal sito (stringa JSON) si legge senza le barre degli escape', () => {
  const { fields } = parseFrontmatter('---\nname: "Dice \\"ciao\\" a tutti"\ndescription: \'Una \\ nota\'\n---\n')
  expect(fields.name).toBe('Dice "ciao" a tutti')
  expect(fields.description).toBe('Una \\ nota')
})

test('senza frontmatter il titolo viene dal primo titolo Markdown', () => {
  const note = toNote('/c/x/idea.md', 'alfa', 'nota', '# La mia idea\n\nCorpo')
  expect(note.title).toBe('La mia idea')
  expect(note.type).toBe('nota')
})

test('il blocco rispetta il tetto anche con molte note pertinenti', () => {
  const notes = Array.from({ length: 40 }, (_, i) =>
    toNote(`/c/n${i}.md`, 'alfa', 'nota', `---\nname: Cache ${i}\ndescription: cache redis\n---\n${'redis cache '.repeat(60)}`),
  )
  const pick = relevant(notes, 'alfa', 'Come uso la cache redis?')
  expect(pick).toBeDefined()
  expect(pick?.text.length ?? 0).toBeLessThanOrEqual(MAX_BLOCK_CHARS)
})

test('una sola parola nel corpo non basta', () => {
  const note = toNote('/c/n.md', 'alfa', 'nota', '---\nname: Varie\n---\nSi parla anche di kubernetes una volta.')
  expect(relevant([note], 'alfa', 'kubernetes')).toBe(undefined)
})

test('nome del progetto senza distinzione di maiuscole', () => {
  const note = toNote('/c/n.md', 'System32', 'nota', '---\nname: Docker compose\n---\nDocker')
  expect(relevant([note], 'system32', 'docker compose')?.paths).toEqual(['/c/n.md'])
})

test('parole in comune solo nel corpo non bastano più', () => {
  const note = toNote('/c/n.md', 'alfa', 'nota', '---\nname: Noctalia\ndescription: barre e plugin\n---\nrichieste password regole lavoro verifica')
  expect(relevant([note], 'alfa', 'regole di lavoro: verifica le richieste di password')).toBe(undefined)
})

test('un feedback di un altro progetto entra solo se titolo e descrizione hanno due parole in comune', () => {
  const debole = toNote('/c/a.md', 'rammap', 'memoria', '---\nname: Regole pulisci standby\ndescription: regole di lavoro\nmetadata:\n  type: feedback\n---\nx')
  const forte = toNote('/c/b.md', 'system32', 'memoria', '---\nname: Rispondere in italiano\ndescription: scrivere sempre in italiano\nmetadata:\n  type: feedback\n---\nx')
  expect(relevant([debole], 'alfa', 'quali regole seguo oggi?')).toBe(undefined)
  expect(relevant([forte], 'alfa', 'rispondere in italiano anche ai resoconti')?.paths).toEqual(['/c/b.md'])
})

test('idee e note ritirate restano fuori finché non si nominano', () => {
  const idea = toNote('/c/idea.md', 'alfa', 'nota', '---\nname: Tutore Python\ndescription: esercizi python guidati\ntype: idea\n---\nx')
  const vecchia = toNote('/c/v.md', 'alfa', 'nota', '---\nname: Cache redis\ndescription: cache redis vecchia\nstatus: superseded\n---\nx')
  expect(relevant([idea, vecchia], 'alfa', 'esercizi python e redis')).toBe(undefined)
  expect(relevant([idea, vecchia], 'alfa', 'riprendiamo il tutore python')?.paths).toEqual(['/c/idea.md'])
})

test('una nota nominata esclude le altre, anche di un altro progetto', () => {
  const nominata = toNote('/c/stremio-setup.md', 'sasha', 'nota', '---\nname: Stremio\ndescription: server streaming\n---\nx')
  const vicina = toNote('/c/s.md', 'alfa', 'nota', '---\nname: Server streaming\ndescription: server streaming locale\n---\nx')
  expect(relevant([nominata, vicina], 'alfa', 'controlla stremio setup e lo streaming del server')?.paths).toEqual(['/c/stremio-setup.md'])
})

test('al massimo tre note', () => {
  const notes = Array.from({ length: 6 }, (_, i) => toNote(`/c/n${i}.md`, 'alfa', 'nota', `---\nname: Redis ${i}\ndescription: cache\n---\nx`))
  expect(relevant(notes, 'alfa', 'redis')?.paths.length).toBe(3)
})

test('un nome di una parola sola non basta a escludere le altre note', () => {
  const sandbox = toNote('/c/sandbox.md', 'alfa', 'nota', '---\nname: Sandbox\ndescription: regole del sandbox\n---\nx')
  const rete = toNote('/c/rete.md', 'alfa', 'nota', '---\nname: Rete spenta\ndescription: sandbox senza rete\n---\nx')
  expect(relevant([sandbox, rete], 'alfa', 'perché il sandbox blocca la rete?')?.paths.sort()).toEqual(['/c/rete.md', '/c/sandbox.md'])
})

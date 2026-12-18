import { afterAll, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { projectSlug } from '../../mod/hooks/paths.ts'
import { apriCervello } from './cervello.ts'

const root = mkdtempSync(join(tmpdir(), 'autostrada-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

test('crea la scheda, dà la sezione di sistema e le note pertinenti una volta sola', async () => {
  const brain = join(root, 'cervello')
  const cwd = join(root, 'lavoro', 'alfa')
  mkdirSync(join(brain, 'sistema'), { recursive: true })
  writeFileSync(join(brain, 'sistema', 'prompt.md'), '---\n---\nRispondi in italiano.\n')
  mkdirSync(join(brain, 'progetti', 'alfa', 'note'), { recursive: true })
  writeFileSync(join(brain, 'progetti', 'alfa', 'progetto.md'), `---\ncartella: "${cwd}"\nslug: "${projectSlug(cwd)}"\n---\n# alfa\n`)
  writeFileSync(join(brain, 'progetti', 'alfa', 'note', 'deploy.md'), '---\nname: Deploy produzione\ndescription: Come si pubblica il servizio\n---\nIl deploy produzione usa lo script rilascio.sh con la chiave del server.\n')

  const c = await apriCervello(cwd, brain)
  expect(c.project.name).toBe('alfa')
  expect(c.sezione).toContain('Rispondi in italiano.')
  expect(readFileSync(join(brain, 'progetti', 'alfa', 'progetto.md'), 'utf8')).toMatch(/ultima_attivita: \d{4}-\d\d-\d\d/)

  const first = await c.pertinenti('s1', 'come faccio il deploy produzione del servizio?')
  expect(first).toContain('Deploy produzione')
  expect(await c.pertinenti('s1', 'come faccio il deploy produzione del servizio?')).toBeUndefined()
  expect(await c.pertinenti('s2', 'come faccio il deploy produzione del servizio?')).toContain('Deploy produzione')
})

test('la sezione di sistema cita l indice della biblioteca solo se il sito l ha scritto', async () => {
  const cwd = join(root, 'lavoro', 'gamma')
  const senza = join(root, 'cervello-senza-biblioteca')
  mkdirSync(senza, { recursive: true })
  expect((await apriCervello(cwd, senza)).sezione).not.toContain('INDICE.md')
  const con = join(root, 'cervello-con-biblioteca')
  mkdirSync(join(con, 'sistema', 'biblioteca'), { recursive: true })
  writeFileSync(join(con, 'sistema', 'biblioteca', 'INDICE.md'), '# Biblioteca\n')
  const sezione = (await apriCervello(cwd, con)).sezione
  expect(sezione).toContain(join(con, 'sistema', 'biblioteca', 'INDICE.md'))
})

test('dà anche i puntatori alle note collegate, una volta sola per sessione', async () => {
  const brain = join(root, 'cervello-grafo')
  const cwd = join(root, 'lavoro', 'beta')
  mkdirSync(join(brain, 'progetti', 'beta', 'note'), { recursive: true })
  writeFileSync(join(brain, 'progetti', 'beta', 'progetto.md'), `---\ncartella: "${cwd}"\nslug: "${projectSlug(cwd)}"\n---\n# beta\n`)
  writeFileSync(join(brain, 'progetti', 'beta', 'note', 'deploy.md'), '---\nname: Deploy produzione\ndescription: Come si pubblica il servizio\n---\nUsa lo script rilascio.sh.\n')
  writeFileSync(join(brain, 'progetti', 'beta', 'note', 'chiavi.md'), '---\nname: Chiavi del server\ndescription: Dove stanno\n---\nPer il [[Deploy produzione]] servono.\n')

  const c = await apriCervello(cwd, brain)
  const primo = await c.pertinenti('s1', 'come faccio il deploy produzione del servizio?')
  expect(primo).toContain('Deploy produzione')
  expect(primo).toContain('Collegate a queste')
  expect(primo).toMatch(/- Chiavi del server \(.*chiavi\.md\): cita «Deploy produzione»/)
  expect(await c.pertinenti('s1', 'altro deploy produzione del servizio?')).toBeUndefined()
  c.dimentica('s1')
  expect(await c.pertinenti('s1', 'come faccio il deploy produzione del servizio?')).toContain('Chiavi del server')
})

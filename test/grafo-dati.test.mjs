// I dati del grafo: nodi e archi con tipo, peso e prova; i dedotti non attraversano i progetti; le sessioni entrano solo se toccano le note.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import { scanBrain } from '../mod/server/brain-files.ts'
import { collegateA, creaCacheBreve, datiGrafo } from '../mod/server/grafo-dati.ts'

const ID = '11111111-aaaa-4bbb-8ccc-222222222222'
const SLUG = '-home-x-uno'

function mondo() {
  const radice = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'grafo-dati-')))
  const brain = path.join(radice, 'cervello')
  const claude = path.join(radice, 'claude')
  const scrivi = (rel, testo, base = brain) => {
    const file = path.join(base, rel)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, testo)
    return file
  }
  const nota = (name, corpo, extra = '') => `---\nname: ${name}\ndescription: d\n${extra}---\n${corpo}\n`
  scrivi('progetti/uno/progetto.md', `---\nslug: "${SLUG}"\nstato: attivo\n---\n# uno\n`)
  scrivi('progetti/due/progetto.md', '---\nstato: attivo\n---\n# due\n')
  scrivi('progetti/uno/note/cache.md', nota('Cache Redis', 'Si usa mod/hooks/grafo.ts per la cache.', `metadata:\n  originSessionId: ${ID}\n`))
  scrivi('progetti/uno/note/scritta.md', nota('Rilascio', 'Vedi [[Cache Redis]]. Si pubblica dopo la cache redis.'))
  scrivi('progetti/uno/note/nomina.md', nota('Altra nota', 'Parla della Cache Redis senza link.'))
  scrivi('progetti/uno/note/file.md', nota('Stesso file', 'Anche qui mod/hooks/grafo.ts.'))
  scrivi('progetti/uno/piani/piano.md', nota('Il piano', 'Parte da [[Cache Redis]] e cita mod/hooks/grafo.ts.'))
  scrivi('progetti/due/note/altro.md', nota('Di un altro progetto', 'Cita la Cache Redis e mod/hooks/grafo.ts, ma sta altrove.'))
  scrivi('progetti/uno/note/titolo-memory.md', nota('MEMORY', 'Una nota che per caso si intitola come l\'indice della memoria.'))
  scrivi('progetti/uno/note/rimanda.md', nota('Rimanda all\'indice', 'Vedi [[MEMORY]].'))
  scrivi('utente/preferenze.md', nota('Preferenze', 'Rimanda a [[progetti/due/note/altro]].'))
  scrivi('sistema/prompt.md', 'prompt')
  const sessione = [
    { type: 'user', timestamp: '2026-12-15T10:00:00Z', cwd: '/home/x/uno', message: { content: 'lavoriamo sulla cache' } },
    { type: 'assistant', timestamp: '2026-12-15T10:05:00Z', cwd: '/home/x/uno', message: { content: [{ type: 'tool_use', name: 'Edit', input: { file_path: path.join(brain, 'progetti/uno/note/scritta.md') } }] } },
  ]
  scrivi(`projects/${SLUG}/${ID}.jsonl`, sessione.map(r => JSON.stringify(r)).join('\n') + '\n', claude)
  scrivi(`projects/${SLUG}/99999999-aaaa-4bbb-8ccc-000000000000.jsonl`, JSON.stringify({ type: 'user', timestamp: '2026-12-15T10:00:00Z', cwd: '/home/x/uno', message: { content: 'senza note' } }) + '\n', claude)
  scrivi('progetti/uno/memoria/MEMORY.md', '# indice\n')
  const soloIndice = [
    { type: 'user', timestamp: '2026-12-15T11:00:00Z', cwd: '/home/x/uno', message: { content: 'rileggi l\'indice' } },
    { type: 'assistant', timestamp: '2026-12-15T11:01:00Z', cwd: '/home/x/uno', message: { content: [{ type: 'tool_use', name: 'Read', input: { file_path: path.join(brain, 'progetti/uno/memoria/MEMORY.md') } }] } },
  ]
  scrivi(`projects/${SLUG}/88888888-aaaa-4bbb-8ccc-000000000000.jsonl`, soloIndice.map(r => JSON.stringify(r)).join('\n') + '\n', claude)
  return { brain, claude }
}

const arco = (dati, da, a, tipo) => dati.archi.find(x => x.da === da && x.a === a && x.tipo === tipo)

test('nodi: progetti, note e piani; le sessioni solo se toccano note; archi di ogni tipo con peso e prova', async () => {
  const { brain, claude } = mondo()
  const dati = await datiGrafo(brain, claude, await scanBrain(brain))
  const tipi = Object.fromEntries(dati.nodi.map(n => [n.id, n.tipo]))
  assert.equal(tipi['progetti/uno/progetto.md'], 'progetto')
  assert.equal(tipi['progetti/uno/piani/piano.md'], 'piani')
  assert.equal(tipi['utente/preferenze.md'], 'utente')
  assert.equal(tipi[`sessione:${ID}`], 'sessione')
  assert.equal(dati.nodi.some(n => n.id.includes('99999999')), false)
  assert.equal(dati.nodi.some(n => n.id.includes('88888888')), false)
  assert.equal(dati.nodi.some(n => n.id.startsWith('sistema/')), false)
  assert.equal(dati.sessioniComplete, true)

  assert.equal(arco(dati, 'progetti/uno/note/scritta.md', 'progetti/uno/note/cache.md', 'link')?.peso, 1)
  assert.equal(arco(dati, 'progetti/uno/note/nomina.md', 'progetti/uno/note/cache.md', 'menzione')?.prova, 'Cache Redis')
  assert.equal(arco(dati, 'progetti/uno/note/nomina.md', 'progetti/uno/note/cache.md', 'menzione')?.peso, 0.6)
  assert.match(arco(dati, 'progetti/uno/note/file.md', 'progetti/uno/note/cache.md', 'file')?.prova ?? arco(dati, 'progetti/uno/note/cache.md', 'progetti/uno/note/file.md', 'file')?.prova ?? '', /grafo\.ts/)
  assert.equal(arco(dati, 'progetti/uno/note/cache.md', 'progetti/uno/progetto.md', 'membro')?.peso, 0.3)
  assert.equal(arco(dati, 'progetti/uno/piani/piano.md', 'progetti/uno/note/cache.md', 'link')?.peso, 1)
  assert.equal(arco(dati, 'utente/preferenze.md', 'progetti/due/note/altro.md', 'link')?.peso, 1)
  assert.equal(arco(dati, 'progetti/uno/note/scritta.md', `sessione:${ID}`, 'sessione'), undefined)
  assert.equal(arco(dati, `sessione:${ID}`, 'progetti/uno/note/scritta.md', 'sessione')?.peso, 0.8)
  assert.equal(arco(dati, 'progetti/uno/note/cache.md', `sessione:${ID}`, 'origine')?.peso, 1)
  assert.equal(arco(dati, `sessione:${ID}`, 'progetti/uno/progetto.md', 'progetto')?.peso, 0.6)
})

test('dove c\'è un link scritto i dedotti non si ripetono; i dedotti non passano da un progetto all\'altro; i piani solo con i link', async () => {
  const { brain, claude } = mondo()
  const dati = await datiGrafo(brain, claude, await scanBrain(brain))
  const inferiti = dati.archi.filter(a => ['menzione', 'file', 'simile'].includes(a.tipo))
  const coppie = dati.archi.filter(a => a.tipo === 'link').map(a => [a.da, a.a].sort().join('|'))
  for (const a of inferiti) assert.equal(coppie.includes([a.da, a.a].sort().join('|')), false, `${a.da} ${a.a} ${a.tipo}`)
  assert.equal(inferiti.some(a => a.da.includes('due/') || a.a.includes('due/')), false)
  assert.equal(inferiti.some(a => a.da.includes('piani/') || a.a.includes('piani/')), false)
  assert.equal(dati.archi.every(a => dati.nodi.some(n => n.id === a.da) && dati.nodi.some(n => n.id === a.a)), true)
})

test('un link a MEMORY va all\'indice della memoria (che non è un nodo), non a una nota che si intitola così', async () => {
  const { brain, claude } = mondo()
  const dati = await datiGrafo(brain, claude, await scanBrain(brain))
  assert.ok(dati.nodi.some(n => n.id === 'progetti/uno/note/titolo-memory.md'))
  assert.equal(dati.archi.some(a => a.da === 'progetti/uno/note/rimanda.md' && a.tipo === 'link'), false)
})

test('collegateA: dal legame più forte, con il verso, senza il progetto di appartenenza', async () => {
  const { brain, claude } = mondo()
  const dati = await datiGrafo(brain, claude, await scanBrain(brain))
  const voci = collegateA(dati, 'progetti/uno/note/cache.md')
  assert.deepEqual(voci.slice(0, 2).map(v => [v.arco, v.verso]), [['link', 'entra'], ['link', 'entra']])
  assert.ok(voci.some(v => v.arco === 'origine' && v.sessione?.id === ID && v.verso === 'esce'))
  assert.ok(voci.some(v => v.arco === 'menzione' && v.path === 'progetti/uno/note/nomina.md' && v.verso === 'entra'))
  assert.equal(voci.some(v => v.arco === 'membro' || v.id === 'progetti/uno/progetto.md'), false)
  assert.equal(collegateA(dati, 'progetti/uno/note/cache.md', 2).length, 2)
  assert.deepEqual(collegateA(dati, 'non/esiste.md'), [])
})

test('senza sessioni né cartella claude il grafo c\'è lo stesso', async () => {
  const { brain } = mondo()
  const dati = await datiGrafo(brain, path.join(brain, '..', 'non-esiste'), await scanBrain(brain))
  assert.ok(dati.nodi.length > 5)
  assert.equal(dati.nodi.some(n => n.tipo === 'sessione'), false)
})

test('Obsidian: i vault dichiarati entrano con le loro note; i link vanno dal cervello al vault solo dove nel cervello non portano a niente', async () => {
  const { brain, claude } = mondo()
  const casa = path.dirname(brain)
  const nelVault = (rel, testo) => {
    const file = path.join(casa, 'Documenti/Vault', rel)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, testo)
  }
  fs.mkdirSync(path.join(casa, 'Documenti/Vault/.obsidian'), { recursive: true })
  nelVault('Idee autostrada.md', '# Idee autostrada\nVedi [[Piano di lavoro]] e [[Cache Redis]]. Usa mod/hooks/grafo.ts per la cache.\n')
  nelVault('Piano di lavoro.md', '# Piano di lavoro\nDa fare.\n')
  nelVault('Isolata.md', '# Isolata\nAnche qui mod/hooks/grafo.ts.\n')
  nelVault('Cache Redis.md', '# Cache Redis\nHa lo stesso titolo di una nota del cervello.\n')
  fs.mkdirSync(path.join(brain, 'sistema'), { recursive: true })
  fs.writeFileSync(path.join(brain, 'sistema', 'obsidian.json'), JSON.stringify({ vault: ['~/Documenti/Vault'] }))
  fs.writeFileSync(path.join(brain, 'progetti/uno/note/vedi-vault.md'), '---\nname: Vedi il vault\ndescription: d\n---\nSi parte da [[Idee autostrada]] e da [[Cache Redis]], poi [[Non esiste]].\n')

  const dati = await datiGrafo(brain, claude, await scanBrain(brain), casa)
  const nodo = id => dati.nodi.find(n => n.id === id)
  assert.equal(nodo('obsidian/Vault')?.tipo, 'vault')
  assert.match(nodo('obsidian/Vault')?.obsidian ?? '', /^obsidian:\/\/open\?vault=Vault$/)
  assert.equal(nodo('obsidian/Vault/Idee autostrada.md')?.tipo, 'obsidian')
  assert.equal(nodo('obsidian/Vault/Idee autostrada.md')?.label, 'Idee autostrada')
  assert.equal(nodo('obsidian/Vault/Idee autostrada.md')?.obsidian, `obsidian://open?path=${encodeURIComponent(path.join(casa, 'Documenti/Vault/Idee autostrada.md'))}`)
  assert.equal(nodo('obsidian/Vault/Idee autostrada.md')?.path, undefined)

  assert.equal(arco(dati, 'obsidian/Vault/Isolata.md', 'obsidian/Vault', 'membro')?.peso, 0.3)
  assert.ok(arco(dati, 'obsidian/Vault/Idee autostrada.md', 'obsidian/Vault/Piano di lavoro.md', 'link'))
  // Dentro il vault i link si risolvono nel vault; «Cache Redis» è anche una nota del vault, e lì vince quella.
  assert.ok(arco(dati, 'obsidian/Vault/Idee autostrada.md', 'obsidian/Vault/Cache Redis.md', 'link'))
  // Dal cervello al vault, ma solo per ciò che nel cervello non si trova: «Cache Redis» resta alla nota del cervello.
  assert.ok(arco(dati, 'progetti/uno/note/vedi-vault.md', 'obsidian/Vault/Idee autostrada.md', 'link'))
  assert.ok(arco(dati, 'progetti/uno/note/vedi-vault.md', 'progetti/uno/note/cache.md', 'link'))
  assert.equal(arco(dati, 'progetti/uno/note/vedi-vault.md', 'obsidian/Vault/Cache Redis.md', 'link'), undefined)
  // Mai dal vault al cervello, e le deduzioni non passano da un lato all'altro: lo stesso file citato da note del cervello e del vault non le lega.
  assert.equal(dati.archi.some(a => a.da.startsWith('obsidian/') && !a.a.startsWith('obsidian/')), false)
  assert.equal(dati.archi.some(a => a.tipo !== 'link' && a.tipo !== 'membro' && a.da.startsWith('obsidian/') !== a.a.startsWith('obsidian/')), false)
  // Tra le note del vault le deduzioni ci sono, dove non c'è un link.
  assert.ok(arco(dati, 'obsidian/Vault/Idee autostrada.md', 'obsidian/Vault/Isolata.md', 'file') ?? arco(dati, 'obsidian/Vault/Isolata.md', 'obsidian/Vault/Idee autostrada.md', 'file'))

  const vicine = collegateA(dati, 'progetti/uno/note/vedi-vault.md')
  assert.equal(vicine.find(c => c.id === 'obsidian/Vault/Idee autostrada.md')?.obsidian, nodo('obsidian/Vault/Idee autostrada.md')?.obsidian)
  assert.equal(collegateA(dati, 'obsidian/Vault/Isolata.md').some(c => c.arco === 'membro'), false)

  // Senza la dichiarazione il vault non c'è.
  fs.rmSync(path.join(brain, 'sistema', 'obsidian.json'))
  const senza = await datiGrafo(brain, claude, await scanBrain(brain), casa)
  assert.equal(senza.nodi.some(n => n.tipo === 'vault' || n.tipo === 'obsidian'), false)
  assert.equal(senza.archi.some(a => a.da.startsWith('obsidian/') || a.a.startsWith('obsidian/')), false)
})

test('la cache del grafo: un solo calcolo finché vale, uno nuovo dopo il tempo o dopo svuota(), gli errori non restano', async () => {
  let ora = 1000
  let calcoli = 0
  let guasto = false
  const cache = creaCacheBreve(async () => {
    calcoli++
    if (guasto) throw new Error('rotto')
    return { nodi: [], archi: [], sessioniComplete: true, n: calcoli }
  }, 5000, () => ora)
  const [a, b] = await Promise.all([cache.leggi(), cache.leggi()])
  assert.equal(calcoli, 1)
  assert.equal(a, b)
  ora += 4999
  assert.equal((await cache.leggi()).n, 1)
  ora += 1
  assert.equal((await cache.leggi()).n, 2)
  cache.svuota()
  assert.equal((await cache.leggi()).n, 3)
  // Un calcolo in corso quando si svuota non copre quello dopo.
  const sblocchi = []
  const lento = creaCacheBreve(() => new Promise(ok => sblocchi.push(() => ok({ nodi: [], archi: [], sessioniComplete: true, n: `calcolo ${sblocchi.length}` }))), 5000, () => ora)
  const inCorso = lento.leggi()
  lento.svuota()
  const nuovo = lento.leggi()
  assert.notEqual(inCorso, nuovo)
  assert.equal(sblocchi.length, 2)
  for (const sblocca of sblocchi) sblocca()
  assert.equal((await inCorso).n, 'calcolo 2')
  assert.equal((await nuovo).n, 'calcolo 2')
  // Finito il vecchio calcolo, la cache tiene quello nuovo (e non lo rifà).
  assert.equal(await lento.leggi(), await nuovo)
  assert.equal(sblocchi.length, 2)
  // Un errore non resta in cache: la richiesta dopo ritenta.
  guasto = true
  cache.svuota()
  await assert.rejects(cache.leggi(), /rotto/)
  guasto = false
  assert.equal((await cache.leggi()).n, 5)
})

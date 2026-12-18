import { expect, test } from 'claude-code/testing'

import { condivisi, confronta, deduci, menzioni, MIN_TITOLO, simboli, viciniSimili, type Voce } from './archi'
import { collegate } from './grafo'
import { toNote, type NoteKind } from './notes'

const BRAIN = '/c/cervello'
const voce = (rel: string, testo: string, project = 'alfa', kind: NoteKind = 'nota'): Voce => ({ id: rel, note: toNote(`${BRAIN}/${rel}`, project, kind, testo) })
const nota = (nome: string, corpo: string) => `---\nname: ${nome}\n---\n${corpo}`
const di = (archi: ReturnType<typeof deduci>, tipo: string) => archi.filter(a => a.tipo === tipo).map(a => `${a.da} -> ${a.a}`)

test('menzione: chi nomina per intero il titolo di un\'altra nota, fuori dal codice e solo se è lungo abbastanza', () => {
  const voci = [
    voce('progetti/alfa/note/redis.md', nota('Cache Redis', 'Come funziona.')),
    voce('progetti/alfa/note/a.md', nota('Rilascio', 'Prima si controlla la cache redis, poi si pubblica.')),
    voce('progetti/alfa/note/b.md', nota('Altro', 'Solo `Cache Redis` nel codice.\n```\nCache Redis\n```')),
    voce('progetti/alfa/note/corto.md', nota('Redis', 'Piccola.')),
    voce('progetti/alfa/note/c.md', nota('Parla del corto', 'Qui si dice Redis e basta.')),
    voce('progetti/beta/note/d.md', nota('Di un altro progetto', 'Anche qui la Cache Redis.'), 'beta'),
    voce('utente/e.md', nota('Dell\'utente', 'Mi serve la Cache Redis.'), '', 'utente'),
  ]
  expect(MIN_TITOLO).toBe(8)
  expect(di(deduci(voci), 'menzione')).toEqual(['progetti/alfa/note/a.md -> progetti/alfa/note/redis.md', 'utente/e.md -> progetti/alfa/note/redis.md'])
  const arco = deduci(voci).find(a => a.tipo === 'menzione')
  expect(arco?.peso).toBe(0.6)
  expect(arco?.prova).toBe('Cache Redis')
})

test('simboli: percorsi, nomi di file e codice in linea fatto come un identificatore', () => {
  const trovati = simboli('Vedi mod/hooks/notes.ts e rilascio.sh, poi `creaGrafo()` e `npm test` e `a` e `camelCase` e `un_nome`. Finisce con mod/hooks/grafo.ts.')
  expect([...trovati].sort()).toEqual(['camelcase', 'creagrafo', 'mod/hooks/grafo.ts', 'mod/hooks/notes.ts', 'rilascio.sh', 'un_nome'])
  expect(simboli('Niente di tutto questo.').size).toBe(0)
})

test('file: due note dello stesso progetto che citano lo stesso file rado; un simbolo in troppe note non conta', () => {
  const voci = [
    voce('progetti/alfa/note/a.md', nota('Uno', 'Si cambia mod/hooks/grafo.ts e anche `creaGrafo()`.')),
    voce('progetti/alfa/note/b.md', nota('Due', 'Il file mod/hooks/grafo.ts è il cuore.')),
    voce('progetti/beta/note/c.md', nota('Tre', 'Pure qui mod/hooks/grafo.ts, ma è un altro progetto.'), 'beta'),
    ...[1, 2, 3, 4, 5].map(i => voce(`progetti/alfa/note/x${i}.md`, nota(`Comune ${i}`, 'Tutti citano config.json.'))),
  ]
  const archi = deduci(voci).filter(a => a.tipo === 'file')
  expect(archi.map(a => `${a.da} -> ${a.a}`)).toEqual(['progetti/alfa/note/a.md -> progetti/alfa/note/b.md'])
  expect(archi[0]?.prova).toBe('mod/hooks/grafo.ts')
  expect(archi[0]?.peso).toBe((0.5 * 2) / 3)
})

test('file: un file in più di dodici note non conta (con molte note), e ogni nota si lega al più a sei altre, le più forti', () => {
  const riempitivi = Array.from({ length: 130 }, (_, i) => voce(`progetti/alfa/note/r${String(i).padStart(3, '0')}.md`, nota(`Riempitivo ${i}`, `Parla di cose diverse numero ${i}.`)))
  const citano = (quante: number) => Array.from({ length: quante }, (_, i) => voce(`progetti/alfa/note/c${String(i).padStart(2, '0')}.md`, nota(`Cita ${i}`, 'Si tocca mod/comune.ts.')))
  expect(di(deduci([...riempitivi, ...citano(12)]), 'file').length).toBeGreaterThan(0)
  expect(di(deduci([...riempitivi, ...citano(13)]), 'file')).toEqual([])
  const a = voce('progetti/alfa/note/a.md', nota('Centrale', [1, 2, 3, 4, 5, 6, 7, 8].map(k => `mod/f${k}.ts`).join(' ')))
  const b = [1, 2, 3, 4, 5, 6, 7, 8].map(k => voce(`progetti/alfa/note/b${k}.md`, nota(`Altra ${k}`, `Solo mod/f${k}.ts.`)))
  const archi = deduci([a, ...b]).filter(x => x.tipo === 'file')
  expect(archi.map(x => `${x.da} -> ${x.a}`)).toEqual([1, 2, 3, 4, 5, 6].map(k => `progetti/alfa/note/a.md -> progetti/alfa/note/b${k}.md`))
})

test('file: col tetto per nota vincono gli archi più forti, cioè i file citati da meno note', () => {
  const a = voce('progetti/alfa/note/a.md', nota('Centrale', [1, 2, 3, 4, 5, 6, 7, 8].map(k => `mod/f${k}.ts`).join(' ')))
  // f1 e f2 sono citati anche da Zeta: da tre note, pesano meno di f3...f8, che hanno solo due note.
  const z = voce('progetti/alfa/note/z.md', nota('Zeta', 'Anche mod/f1.ts e mod/f2.ts.'))
  const b = [1, 2, 3, 4, 5, 6, 7, 8].map(k => voce(`progetti/alfa/note/b${k}.md`, nota(`Altra ${k}`, `Solo mod/f${k}.ts.`)))
  const diA = deduci([a, z, ...b]).filter(x => x.tipo === 'file' && (x.da === a.id || x.a === a.id))
  expect(diA.map(x => (x.da === a.id ? x.a : x.da)).sort()).toEqual([3, 4, 5, 6, 7, 8].map(k => `progetti/alfa/note/b${k}.md`))
})

test('simile: le note che parlano degli stessi argomenti rari, se si scelgono a vicenda', () => {
  const voci = [
    voce('progetti/alfa/note/a.md', nota('Replica lenta', 'postgresql transazioni replica lenta')),
    voce('progetti/alfa/note/b.md', nota('Replica veloce', 'postgresql transazioni replica veloce')),
    voce('progetti/alfa/note/c.md', nota('Giardino', 'fiori acqua giardino')),
    voce('progetti/alfa/note/d.md', nota('Cucina', 'pasta sugo cucina')),
    voce('progetti/beta/note/e.md', nota('Altro progetto', 'postgresql transazioni replica altrove'), 'beta'),
  ]
  const archi = deduci(voci).filter(a => a.tipo === 'simile')
  expect(archi.map(a => `${a.da} -> ${a.a}`)).toEqual(['progetti/alfa/note/a.md -> progetti/alfa/note/b.md'])
  expect(archi[0]?.peso).toBeLessThanOrEqual(0.4)
  expect(archi[0]?.peso).toBeGreaterThan(0.2)
})

test('simile: un termine presente in tutte le note non distingue niente e non dà pesi NaN', () => {
  const voci = ['Prima', 'Seconda', 'Terza'].map((titolo, i) => voce(`progetti/alfa/note/${i}.md`, nota(titolo, 'postgresql transazioni replica')))
  expect(di(deduci(voci), 'simile')).toEqual([])
})

test('sempre lo stesso risultato, e con poche note non c\'è nulla da dedurre', () => {
  const voci = [voce('a.md', nota('Prima nota', 'x')), voce('b.md', nota('Seconda nota', 'y'))]
  expect(deduci(voci)).toEqual([])
  const molte = [
    voce('progetti/alfa/note/a.md', nota('Replica lenta', 'postgresql transazioni replica lenta mod/hooks/grafo.ts')),
    voce('progetti/alfa/note/b.md', nota('Replica veloce', 'postgresql transazioni replica veloce mod/hooks/grafo.ts')),
    voce('progetti/alfa/note/c.md', nota('Giardino', 'fiori acqua giardino')),
  ]
  expect(JSON.stringify(deduci(molte))).toBe(JSON.stringify(deduci([...molte])))
})

test('le collegate: una nota senza link scritti arriva per menzione, per file e per argomento, con il motivo', () => {
  const note = [
    voce('progetti/alfa/note/seme.md', nota('Replica lenta', 'postgresql transazioni replica lenta, vedi mod/hooks/grafo.ts')).note,
    voce('progetti/alfa/note/nomina.md', nota('Chi la nomina', 'Rimanda alla Replica lenta senza link.')).note,
    voce('progetti/alfa/note/file.md', nota('Stesso file', 'Anche qui mod/hooks/grafo.ts.')).note,
    voce('progetti/alfa/note/simile.md', nota('Replica veloce', 'postgresql transazioni replica veloce')).note,
    voce('progetti/alfa/note/lontana.md', nota('Giardino', 'fiori acqua giardino')).note,
    voce('progetti/beta/note/altro.md', nota('Altro progetto', 'Cita la Replica lenta, ma sta altrove.'), 'beta').note,
  ]
  const trovate = collegate(note, BRAIN, [`${BRAIN}/progetti/alfa/note/seme.md`])
  expect(trovate?.text).toContain('- Chi la nomina (/c/cervello/progetti/alfa/note/nomina.md): parla di «Replica lenta»')
  expect(trovate?.text).toContain('- Stesso file (/c/cervello/progetti/alfa/note/file.md): cita lo stesso file: mod/hooks/grafo.ts')
  expect(trovate?.text).toContain('- Replica veloce (/c/cervello/progetti/alfa/note/simile.md): argomenti simili a «Replica lenta»')
  expect(trovate?.text).not.toContain('Giardino')
  expect(trovate?.text).not.toContain('Altro progetto')
})

test('una nota dell\'utente non fa da ponte: un altro progetto compare solo con un link scritto', () => {
  const semeCon = (corpo: string) => voce('progetti/alfa/note/seme.md', nota('Seme alfa', corpo)).note
  const resto = [
    voce('utente/uno.md', nota('Ponte uno', 'Rimanda a [[Nota beta]].'), '', 'utente').note,
    voce('utente/due.md', nota('Ponte due', 'Rimanda a [[Nota beta]].'), '', 'utente').note,
    voce('progetti/beta/note/beta.md', nota('Nota beta', 'Sta in beta.'), 'beta').note,
  ]
  const semi = [`${BRAIN}/progetti/alfa/note/seme.md`]
  const ponte = collegate([semeCon('Vedi [[Ponte uno]] e [[Ponte due]].'), ...resto], BRAIN, semi)?.text
  expect(ponte).toContain('Ponte uno')
  expect(ponte).toContain('Ponte due')
  expect(ponte).not.toContain('Nota beta')
  expect(collegate([semeCon('Vedi [[Ponte uno]], [[Ponte due]] e [[Nota beta]].'), ...resto], BRAIN, semi)?.text).toContain('Nota beta')
})

test('tre note con le stesse parole non danno archi simili (nessun NaN)', () => {
  const voci = ['a', 'b', 'c'].map(x => voce(`progetti/alfa/note/${x}.md`, nota(`Nota ${x}`, 'uguale uguale testo identico')))
  expect(di(deduci(voci), 'simile')).toEqual([])
})

test('viciniSimili: oltre il tetto di deduci, i più simili anche non reciproci, e un tetto sulle coppie', () => {
  // 1600 note: 6 gruppi da 4 che condividono tre parole proprie, il resto sono riempitivi senza parole in comune.
  const voci: Voce[] = []
  for (let g = 0; g < 6; g++) for (let i = 0; i < 4; i++) voci.push(voce(`progetti/alfa/note/g${g}-${i}.md`, nota(`Gruppo ${g}-${i}`, `${g}qxa ${g}qxb ${g}qxc`)))
  for (let i = 0; i < 1576; i++) voci.push(voce(`progetti/alfa/note/r${i}.md`, nota(`Riempitivo ${i}`, `${i}zzu ${i}zzv`)))
  expect(deduci(voci).filter(a => a.tipo === 'simile')).toEqual([])
  const archi = viciniSimili(voci, 5)
  expect(archi.length).toBe(36)
  expect(archi.every(a => a.tipo === 'simile' && a.peso === 0.4 && a.da.slice(0, 22) === a.a.slice(0, 22) && a.da < a.a)).toBe(true)
  // Con pochi termini condivisi, i vicini più simili contano anche se la somiglianza non è reciproca.
  const catena = [
    voce('progetti/alfa/note/a.md', nota('Uno', 'aaaa bbbb cccc')),
    voce('progetti/alfa/note/b.md', nota('Due', 'aaaa bbbb cccc dddd eeee')),
    voce('progetti/alfa/note/c.md', nota('Tre', 'cccc dddd eeee ffff gggg')),
    voce('progetti/alfa/note/x.md', nota('Estranea', 'nulla in comune qui')),
  ]
  const una = viciniSimili(catena, 1).map(a => `${a.da}->${a.a}`)
  expect(una.length).toBeGreaterThan(0)
  expect(una.length).toBeLessThanOrEqual(2)
  // Un arco ha sempre `da` prima di `a`, anche quando il nodo con l'indice più alto compare per primo nel conto (qui il 5 prima del 3).
  const intrecciate = [
    voce('progetti/alfa/note/n0.md', nota('Zero', 'zzzz0 zzzz1')),
    voce('progetti/alfa/note/n1.md', nota('Uno', 'tuaa tubb')),
    voce('progetti/alfa/note/n2.md', nota('Due', 'zzzz2 zzzz3')),
    voce('progetti/alfa/note/n3.md', nota('Tre', 'tvaa tvbb')),
    voce('progetti/alfa/note/n4.md', nota('Quattro', 'zzzz4 zzzz5')),
    voce('progetti/alfa/note/n5.md', nota('Cinque', 'tuaa tubb tvaa tvbb')),
  ]
  expect(viciniSimili(intrecciate, 5).map(a => `${a.da.slice(-5)}>${a.a.slice(-5)}`).sort()).toEqual(['n1.md>n5.md', 'n3.md>n5.md'])
  expect(viciniSimili(voci, 5)).toEqual(archi)
  expect(viciniSimili(voci.slice(0, 2), 5)).toEqual([])
})

test('viciniSimili: in un vault grande una parola di quaranta note conta (in deduci, con più di trenta, no)', () => {
  // 1600 note: 40 parlano dello stesso argomento con tre parole proprie, in 40 note su 1600 (il 2,5%: sotto il 5%); le altre sono riempitivi.
  const voci: Voce[] = []
  for (let i = 0; i < 40; i++) voci.push(voce(`progetti/alfa/note/arg${i}.md`, nota(`Argomento ${i}`, `qxaa qxbb qxcc extra${i}uno extra${i}due`)))
  for (let i = 0; i < 1560; i++) voci.push(voce(`progetti/alfa/note/r${i}.md`, nota(`Riempitivo ${i}`, `${i}zzu ${i}zzv`)))
  const archi = viciniSimili(voci, 3)
  expect(archi.length).toBeGreaterThanOrEqual(60)
  expect(archi.length).toBeLessThanOrEqual(120)
  expect(archi.every(a => a.da.includes('/arg') && a.a.includes('/arg') && a.peso > 0 && a.peso <= 0.4)).toBe(true)
  // Una parola in più del 5% delle note (qui 100 su 1600) non distingue più niente.
  const troppe: Voce[] = voci.slice(40).map((v, i) => (i < 100 ? voce(v.id, nota(`Riempitivo ${i}`, `${i}zzu ${i}zzv qxaa qxbb qxcc`)) : v))
  expect(viciniSimili(troppe, 3)).toEqual([])
})

test('l ordine dei pareggi è per unità di codice, non per lingua del sistema: Zeta prima di alfa', () => {
  // `localeCompare` metterebbe alfa prima di Beta e Zeta; per unità di codice le maiuscole vengono prima.
  expect(['Zeta', 'alfa', 'Beta', 'é', 'e'].sort(confronta)).toEqual(['Beta', 'Zeta', 'alfa', 'e', 'é'])
  expect(['Zeta', 'alfa', 'Beta'].sort((a, b) => a.localeCompare(b))).not.toEqual(['Beta', 'Zeta', 'alfa'])
  const coppie = (archi: ReturnType<typeof deduci>, tipo: string) => archi.filter(a => a.tipo === tipo).map(a => `${a.da.replace('progetti/alfa/note/', '')}>${a.a.replace('progetti/alfa/note/', '')}`).sort()
  // Simili: cinque note identiche, ognuna tiene tre vicini a parità di somiglianza; vince l'id più basso per unità di codice.
  const uguali = (nome: string) => voce(`progetti/alfa/note/${nome}.md`, nota(nome, 'qwerty asdfgh zxcvbn poiuyt lkjhgf mnbvcx'))
  const gemelle = ['Zeta', 'alfa', 'Beta', 'Gamma', 'delta'].map(uguali)
  for (let i = 0; i < 45; i++) gemelle.push(voce(`progetti/alfa/note/r${i}.md`, nota(`Riempitivo ${i}`, `${i}zzu ${i}zzv ${i}zzw`)))
  expect(coppie(deduci(gemelle), 'simile')).toEqual(['Beta.md>Gamma.md', 'Zeta.md>Beta.md', 'Zeta.md>Gamma.md', 'Zeta.md>alfa.md', 'alfa.md>Beta.md', 'alfa.md>Gamma.md'])
  // File: una nota che ne cita otto, ognuno in un'altra nota sola, tiene sei archi; i due esclusi si scelgono per id.
  const nomi = ['Zeta', 'alfa', 'Beta', 'delta', 'Eco', 'fox', 'Gamma', 'hotel']
  const stella = [voce('progetti/alfa/note/A.md', nota('Centro', nomi.map(n => `\`${n}.ts\``).join(' ')))]
  for (const n of nomi) stella.push(voce(`progetti/alfa/note/b-${n}.md`, nota(`Nota ${n}`, `Usa \`${n}.ts\` qui`)))
  for (let i = 0; i < 12; i++) stella.push(voce(`progetti/alfa/note/r${i}.md`, nota(`Riempitivo ${i}`, `${i}zzu ${i}zzv ${i}zzw`)))
  expect(coppie(deduci(stella), 'file')).toEqual(['A.md>b-Beta.md', 'A.md>b-Eco.md', 'A.md>b-Gamma.md', 'A.md>b-Zeta.md', 'A.md>b-alfa.md', 'A.md>b-delta.md'])
  // Due note che condividono due file alla pari: la prova è il primo per unità di codice (`-` prima di `_`; per `localeCompare` il contrario).
  const due = [voce('progetti/alfa/note/x.md', nota('Ics', 'Vedi `a_b.ts` e `a-b.ts`')), voce('progetti/alfa/note/y.md', nota('Ipsilon', 'Vedi `a_b.ts` e `a-b.ts`'))]
  for (let i = 0; i < 6; i++) due.push(voce(`progetti/alfa/note/r${i}.md`, nota(`Riempitivo ${i}`, `${i}zzu ${i}zzv ${i}zzw`)))
  const file = deduci(due).filter(a => a.tipo === 'file')
  expect(file.length).toBe(1)
  expect(file[0]!.prova).toContain('a-b.ts')
})

test('menzioni e condivisi si possono chiedere da soli e sono gli stessi archi di deduci', () => {
  const voci = [
    voce('progetti/alfa/note/redis.md', nota('Cache Redis', 'Si cambia mod/hooks/grafo.ts.')),
    voce('progetti/alfa/note/a.md', nota('Rilascio', 'Prima la cache redis, poi mod/hooks/grafo.ts.')),
    voce('progetti/alfa/note/b.md', nota('Altro', 'Niente.')),
  ]
  expect(menzioni(voci)).toEqual(deduci(voci).filter(a => a.tipo === 'menzione'))
  expect(condivisi(voci)).toEqual(deduci(voci).filter(a => a.tipo === 'file'))
  expect(menzioni(voci).length).toBe(1)
  expect(condivisi(voci).length).toBe(1)
})

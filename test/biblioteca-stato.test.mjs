// La biblioteca che ricorda: gli scaffali che restano quasi gli stessi tengono lo stesso id, le note già note restano dove sono, e uno stato
// manomesso o di un altro vault non rompe niente. I test pesanti (2000 note) stanno qui perché il runner dei plugin è lento.
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { chiaveNota, costruisciBiblioteca, validaStato } from '../mod/hooks/biblioteca.ts'
import { toNote } from '../mod/hooks/notes.ts'
import { copiaIn, foglie, misura, prng, vaultSintetico } from './fixtures/biblioteca-sintetico.mjs'

const RUMOROSO = { sovrapposizione: 0.3, paroleCorpo: 60, comuni: 0.3, linkPerNota: 1, conTag: 0.15 }
const ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const FISSO = /^(?:Note|Altre note|Altri scaffali)(?: \d+)?$/

const tutti = b => {
  const out = []
  const visita = lista => lista.forEach(s => (out.push(s), visita(s.figli)))
  visita(b.scaffali)
  return out
}
const noteSotto = s => (s.figli.length === 0 ? s.note : s.figli.flatMap(noteSotto))
const nuovaNota = (nome, testo) => ({ id: `obsidian/Sintetico/${nome}.md`, rel: `${nome}.md`, note: toNote(`obsidian/Sintetico/${nome}.md`, 'obsidian:Sintetico', 'nota', testo), tags: [] })

/** Un albero in regola: ogni nota in uno scaffale solo, id validi e unici, padri senza note e con il totale dei figli, foglie di 5-75 note (salvo quelle dal nome fisso). */
function controlla(b, voci) {
  const foglieDi = foglie(b.scaffali)
  const viste = foglieDi.flatMap(s => s.note)
  assert.equal(viste.length, voci.length)
  assert.equal(new Set(viste).size, voci.length)
  const tuttiGli = tutti(b)
  const ids = tuttiGli.map(s => s.id)
  assert.equal(new Set(ids).size, ids.length, 'id doppi')
  for (const s of tuttiGli) {
    assert.match(s.id, ID)
    if (s.figli.length > 0) {
      assert.deepEqual(s.note, [])
      assert.equal(s.totale, s.figli.reduce((n, f) => n + f.totale, 0))
    } else {
      assert.equal(s.totale, s.note.length)
      if (!FISSO.test(s.nome)) assert.ok(s.totale >= 5 && s.totale <= 75, `${s.nome} ha ${s.totale} note`)
    }
  }
  assert.deepEqual(b.stato.nodi.map(n => n.id), [...ids].sort())
  assert.equal(validaStato(b.stato) !== undefined, true)
}

/** Delle foglie `b`, quante somigliano (intersezione su unione) a una di `a` per almeno `soglia`, e di queste quante hanno lo stesso id. */
function stabilita(a, b, soglia) {
  const vecchie = foglie(a.scaffali)
  let simili = 0
  let stessoId = 0
  const nuove = foglie(b.scaffali)
  for (const s of nuove) {
    const insieme = new Set(s.note)
    let migliore
    let punti = 0
    for (const t of vecchie) {
      const comuni = t.note.filter(x => insieme.has(x)).length
      const j = comuni / (t.note.length + s.note.length - comuni)
      if (j > punti) [punti, migliore] = [j, t]
    }
    if (punti >= soglia) {
      simili++
      if (migliore.id === s.id) stessoId++
    }
  }
  return { totale: nuove.length, simili, stessoId }
}

test('chiaveNota: 14 cifre esadecimali, sempre la stessa, diversa per percorsi diversi', () => {
  assert.match(chiaveNota('a.md'), /^[0-9a-f]{14}$/)
  assert.equal(chiaveNota('Cucina/pasta.md'), chiaveNota('Cucina/pasta.md'))
  // La sigla non cambia mai da una versione all'altra: se cambia, tutti gli stati salvati diventano inutili.
  assert.equal(chiaveNota('a.md'), '11c77eca22fa15')
  assert.equal(chiaveNota('Cucina/pasta.md'), '0ea9df3dabbe56')
  const viste = new Set(Array.from({ length: 20_000 }, (_, i) => chiaveNota(`Cartella ${i % 97}/Nota ${i}.md`)))
  assert.equal(viste.size, 20_000)
  assert.notEqual(chiaveNota('A.md'), chiaveNota('a.md'))
  assert.match(chiaveNota(''), /^[0-9a-f]{14}$/)
})

test('validaStato: scarta ciò che non vale e non lancia mai, anche con uno stato rovinato a caso', () => {
  const voci = vaultSintetico({ ...RUMOROSO, argomenti: 12, perArgomento: 25 })
  const buono = costruisciBiblioteca(voci).stato
  assert.deepEqual(validaStato(JSON.parse(JSON.stringify(buono))), buono)
  for (const sbagliato of [undefined, null, 0, 'x', [], {}, { v: 2, nodi: [] }, { v: 1 }, { v: 1, nodi: 'x' }, { v: 1, nodi: [] }, { v: 1, nodi: [null, 3, 'x', []] }]) assert.equal(validaStato(sbagliato), undefined)
  const chiave = chiaveNota('a.md')
  const nodo = extra => ({ id: 'ok', n: [chiave], ...extra })
  const dopo = nodi => validaStato({ v: 1, nodi, cumulata: 0, base: 0 })?.nodi.map(n => n.id)
  assert.deepEqual(dopo([nodo({}), { ...nodo({}), id: 'ok2' }, nodo({ n: ['xyz'] }), { ...nodo({}), id: 'Maiuscola' }, { ...nodo({}), id: '../x' }, { ...nodo({}), id: 'a_b' }, { ...nodo({}), id: '-x' }, { ...nodo({}), id: 'x'.repeat(49) }]), ['ok', 'ok2'])
  assert.deepEqual(dopo([{ ...nodo({}), id: 'sk-ant-api03-abcdefghij1234567890' }, { ...nodo({}), id: 'constructor' }]), ['constructor'])
  assert.deepEqual(dopo([nodo({}), nodo({ n: [chiaveNota('b.md')] }), { ...nodo({}), id: 'altro' }]), ['ok', 'altro'])
  assert.deepEqual(dopo([nodo({ n: [] }), nodo({ n: 'x' }), nodo({ n: [1, null, 'XYZ', 'ABCDEF0123456A'] })]), undefined)
  // Sotto-scaffali: solo gli id che ci sono, senza ripetizioni e senza se stesso; il nome fisso solo se è uno dei nostri.
  const figli = validaStato({ v: 1, nodi: [nodo({ f: ['b', 'b', 'ok', 'fantasma', 3] }), { id: 'b', n: [chiave], x: 'Altre note 2' }, { id: 'c', n: [chiave], x: '<script>' }] })
  assert.deepEqual(figli.nodi.map(n => [n.id, n.f, n.x]), [['ok', ['b'], undefined], ['b', undefined, 'Altre note 2'], ['c', undefined, undefined]])
  // Contatori: interi tra 0 e un milione.
  for (const [cumulata, atteso] of [[NaN, 0], [-5, 0], [Infinity, 0], ['7', 0], [12.9, 12], [1e12, 1_000_000], [null, 0]]) assert.equal(validaStato({ v: 1, nodi: [nodo({})], cumulata, base: cumulata })?.cumulata, atteso)
  // Tetti: 600 nodi, 4000 sigle per nodo.
  const molti = Array.from({ length: 700 }, (_, i) => ({ id: `n${i}`, n: [chiaveNota(`${i}.md`)] }))
  assert.equal(validaStato({ v: 1, nodi: molti })?.nodi.length, 600)
  const lungo = validaStato({ v: 1, nodi: [{ id: 'g', n: Array.from({ length: 9000 }, (_, i) => chiaveNota(`${i}.md`)) }] })
  assert.equal(lungo?.nodi[0].n.length, 4000)
  // Rovinato a caso: mai un'eccezione, e quello che resta vale; la biblioteca costruita sopra è sempre in regola.
  const casuale = prng(5)
  const junk = [null, undefined, 0, -1, 1e999, NaN, 'x', '', '../../etc', 'Z'.repeat(80), ['a'], [], {}, { id: 'x' }, true, 'sk-ant-api03-' + 'q7'.repeat(20), 'constructor', '__proto__', 'abcdef01234567']
  const percorsi = (o, prefisso = []) => (o !== null && typeof o === 'object' ? Object.keys(o).flatMap(k => [[...prefisso, k], ...percorsi(o[k], [...prefisso, k])]) : [])
  for (let giro = 0; giro < 200; giro++) {
    const copia = JSON.parse(JSON.stringify(buono))
    for (let k = 0; k < 1 + Math.floor(casuale() * 4); k++) {
      const via = percorsi(copia)
      const scelto = via[Math.floor(casuale() * via.length)]
      if (scelto === undefined) break
      let dove = copia
      for (const parte of scelto.slice(0, -1)) dove = dove[parte]
      dove[scelto.at(-1)] = junk[Math.floor(casuale() * junk.length)]
    }
    const v = validaStato(copia)
    if (v !== undefined) {
      assert.equal(v.v, 1)
      const ids = v.nodi.map(n => n.id)
      assert.equal(new Set(ids).size, ids.length)
      for (const n of v.nodi) {
        assert.match(n.id, ID)
        assert.ok(n.n.length > 0 && n.n.every(c => /^[0-9a-f]{14}$/.test(c)))
        assert.ok((n.f ?? []).every(f => ids.includes(f) && f !== n.id))
        if (n.x !== undefined) assert.match(n.x, FISSO)
      }
      assert.ok(Number.isInteger(v.cumulata) && v.cumulata >= 0 && Number.isInteger(v.base) && v.base >= 0)
    }
    controlla(costruisciBiblioteca(voci, copia), voci)
  }
})

test('2000 note, ±0,5% e ±1%: con lo stato ogni scaffale nuovo somiglia a uno vecchio e ne ha l\'id; senza, no; rifatto con gli stessi dati dà lo stesso risultato', () => {
  const voci = vaultSintetico(RUMOROSO)
  const base = costruisciBiblioteca(voci)
  assert.ok(JSON.stringify(base.stato).length < 100_000)
  controlla(base, voci)
  // Con gli stessi dati, lo stato dà esattamente lo stesso albero e lo stesso stato.
  assert.deepEqual(costruisciBiblioteca(voci, base.stato), base)
  assert.deepEqual(costruisciBiblioteca(voci, JSON.parse(JSON.stringify(base.stato))), base)
  const senzaUno = voci.filter((_, i) => i % 100 !== 3)
  const unoInMeno = costruisciBiblioteca(senzaUno)
  for (const [nome, nuove, vecchia] of [
    ['−0,5%', voci.filter((_, i) => i % 200 !== 3), base],
    ['−1%', senzaUno, base],
    ['+1%', voci, unoInMeno],
  ]) {
    const con = costruisciBiblioteca(nuove, vecchia.stato)
    controlla(con, nuove)
    const mezzi = stabilita(vecchia, con, 0.5)
    const quasi = stabilita(vecchia, con, 0.8)
    assert.ok(mezzi.simili >= 0.98 * mezzi.totale, `${nome}: ${mezzi.simili}/${mezzi.totale} somigliano per metà`)
    assert.ok(quasi.simili >= 0.98 * quasi.totale, `${nome}: ${quasi.simili}/${quasi.totale} quasi uguali`)
    assert.ok(mezzi.stessoId >= 0.98 * mezzi.simili, `${nome}: id conservato in ${mezzi.stessoId}/${mezzi.simili}`)
    // Senza stato il risultato è quello di sempre, e cambia molto: è quello che lo stato evita.
    const senza = costruisciBiblioteca(nuove)
    assert.deepEqual(costruisciBiblioteca(nuove, undefined), senza)
    assert.ok(stabilita(vecchia, senza, 0.8).simili < 0.8 * senza.scaffali.length + 0.8 * foglie(senza.scaffali).length, `${nome} senza stato`)
  }
})

test('tante piccole aggiunte: restano dove sono finché non sono troppe, poi si rifà tutto una volta sola e gli id si abbinano; la qualità non cala', () => {
  const tutte = vaultSintetico({ ...RUMOROSO, argomenti: 20, perArgomento: 40 })
  const iniziali = tutte.filter((_, i) => i % 4 !== 0).slice(0, 600)
  const arrivi = tutte.filter(v => !iniziali.includes(v))
  let voci = [...iniziali]
  let prima = costruisciBiblioteca(voci)
  assert.equal(prima.stato.cumulata, 0)
  assert.equal(prima.stato.base, 600)
  const rifatti = []
  for (let passo = 1; passo <= 7; passo++) {
    voci = [...voci, ...arrivi.slice((passo - 1) * 25, passo * 25)]
    const ora = costruisciBiblioteca(voci, prima.stato)
    controlla(ora, voci)
    const pieno = costruisciBiblioteca(voci)
    if (ora.stato.cumulata === 0) {
      rifatti.push(passo)
      assert.equal(ora.stato.base, voci.length)
      // Dopo un rifacimento gli id si abbinano: ogni coppia di scaffali (anche padri) con più di metà delle note in comune ha lo stesso id.
      const di = b => tutti(b).map(s => ({ id: s.id, note: new Set(noteSotto(s)) }))
      for (const n of di(ora)) for (const v of di(prima)) {
        const comuni = [...n.note].filter(x => v.note.has(x)).length
        if (comuni / (n.note.size + v.note.size - comuni) > 0.5) assert.equal(n.id, v.id, `passo ${passo}: ${n.id} / ${v.id}`)
      }
    } else {
      assert.equal(ora.stato.cumulata, 25 * passo)
      assert.equal(ora.stato.base, 600)
      // Nessuna nota già nota cambia scaffale e nessuno scaffale cambia id.
      const dove = b => new Map(foglie(b.scaffali).flatMap(s => s.note.map(id => [id, s.id])))
      const prima_ = dove(prima)
      const ora_ = dove(ora)
      for (const [id, scaffale] of prima_) if (ora_.has(id)) assert.equal(ora_.get(id), scaffale, `${id} è passata da ${scaffale}`)
      assert.deepEqual(foglie(ora.scaffali).map(s => s.id).sort(), foglie(prima.scaffali).map(s => s.id).sort())
      const incr = misura(ora, voci)
      const intero = misura(pieno, voci)
      assert.ok(incr.nmi >= 0.95 * intero.nmi && incr.purezza >= 0.95 * intero.purezza, `passo ${passo}: ${incr.nmi.toFixed(3)} contro ${intero.nmi.toFixed(3)}`)
    }
    // Con gli stessi dati lo stato dà lo stesso albero, anche subito dopo un rifacimento.
    assert.deepEqual(costruisciBiblioteca(voci, ora.stato), ora)
    prima = ora
  }
  assert.deepEqual(rifatti, [7])
})

test('una deriva grande rifà tutto da capo, ma uno stato che non c\'entra, rovinato o fatto a giri non rompe e non dà id strani', () => {
  const a = vaultSintetico({ ...RUMOROSO, argomenti: 15, perArgomento: 30, seme: 3 })
  const sa = costruisciBiblioteca(a).stato
  const b = vaultSintetico({ ...RUMOROSO, argomenti: 15, perArgomento: 30, seme: 4 }).map(v => copiaIn(v, 'altro'))
  // Un altro vault (nessuna nota in comune): come se lo stato non ci fosse.
  assert.deepEqual(costruisciBiblioteca(b, sa), costruisciBiblioteca(b))
  // Metà delle note nuove: si rifà tutto.
  const meta = costruisciBiblioteca([...a.slice(0, 225), ...b.slice(0, 225)], sa)
  assert.equal(meta.stato.cumulata, 0)
  assert.equal(meta.stato.base, 450)
  controlla(meta, [...a.slice(0, 225), ...b.slice(0, 225)])
  // Non un albero: due scaffali che si indicano a vicenda, o uno con due padri. L'abbinamento degli id resta, la struttura si ignora.
  const [n0, n1, n2] = sa.nodi
  const giro = { ...sa, nodi: sa.nodi.map(n => (n.id === n0.id ? { ...n, f: [n1.id] } : n.id === n1.id ? { ...n, f: [n0.id] } : n)) }
  const duePadri = { ...sa, nodi: sa.nodi.map(n => (n.id === n0.id || n.id === n1.id ? { ...n, f: [n2.id] } : n)) }
  const senzaFigli = { ...sa, nodi: sa.nodi.map(n => ({ ...n, f: [] })) }
  // Otto scaffali uno dentro l'altro: l'ultimo ha le note di tutti, ma è troppo in fondo.
  const catena = sa.nodi.slice(0, 8)
  const profondo = {
    ...sa,
    nodi: sa.nodi.map(n => {
      const k = catena.findIndex(c => c.id === n.id)
      return k < 0 ? n : k < 7 ? { ...n, f: [catena[k + 1].id] } : { ...n, n: [...new Set(catena.flatMap(c => c.n))].sort() }
    }),
  }
  for (const strano of [giro, duePadri, profondo, senzaFigli]) {
    const piccolo = a.slice(0, 440)
    const ricostruito = costruisciBiblioteca(piccolo, strano)
    controlla(ricostruito, piccolo)
    // Un giro o due padri per lo stesso figlio non descrivono un albero: si rifà tutto (senza figli sono scaffali piatti, e si va avanti).
    if (strano !== senzaFigli) assert.equal(ricostruito.stato.cumulata, 0)
  }
})

test('note nuove: senza legami finiscono tra «Altre note» (sempre lo stesso id), con legami nello scaffale giusto; uno scaffale che si svuota si unisce, uno enorme si divide', () => {
  const o = { ...RUMOROSO, argomenti: 20, perArgomento: 40 }
  const voci = vaultSintetico(o)
  const base = costruisciBiblioteca(voci)
  const dove = (b, id) => foglie(b.scaffali).find(s => s.note.includes(id))
  // Senza legami: Altre note, e la volta dopo lo stesso scaffale con lo stesso id.
  const vuota = nuovaNota('Vuota', '# Vuota\n')
  const uno = costruisciBiblioteca([...voci, vuota], base.stato)
  controlla(uno, [...voci, vuota])
  const altre = dove(uno, vuota.id)
  assert.equal(altre.nome, 'Altre note')
  assert.equal(altre.id, 'altre-note')
  const isolata = nuovaNota('Isolata', '# Isolata\nparoleunicheqq altrequi')
  const due = costruisciBiblioteca([...voci, vuota, isolata], uno.stato)
  assert.deepEqual([dove(due, vuota.id).id, dove(due, isolata.id).id], ['altre-note', 'altre-note'])
  assert.equal(due.stato.cumulata, 2)
  // Con un legame scritto: nello scaffale della nota nominata.
  const legata = nuovaNota('Legata', '# Legata\n[[Nota 5]] [[Nota 6]] [[Nota 7]]')
  const tre = costruisciBiblioteca([...voci, legata], base.stato)
  assert.equal(dove(tre, legata.id).id, dove(base, voci[5].id).id)
  // Uno scaffale a cui restano tre note: si unisce a un altro, gli altri scaffali non cambiano id.
  const piccola = foglie(base.scaffali).sort((a, b) => a.totale - b.totale)[0]
  const via = new Set(piccola.note.slice(0, piccola.totale - 3))
  const rimaste = voci.filter(v => !via.has(v.id))
  const meno = costruisciBiblioteca(rimaste, base.stato)
  controlla(meno, rimaste)
  assert.ok(!foglie(meno.scaffali).some(s => s.id === piccola.id))
  assert.deepEqual(foglie(meno.scaffali).map(s => s.id).filter(id => id !== piccola.id), foglie(meno.scaffali).map(s => s.id))
  assert.ok(foglie(base.scaffali).filter(s => s.id !== piccola.id).every(s => foglie(meno.scaffali).some(t => t.id === s.id)))
  // Note in più, copie di quelle del più grande, fino a 80: lo scaffale supera 75 e si divide; resta il padre, con il suo id (a più del doppio, l'id si perderebbe).
  const grande = foglie(base.scaffali).sort((a, b) => b.totale - a.totale)[0]
  const dellaGrande = voci.filter(v => grande.note.includes(v.id))
  const copie = [...dellaGrande.map(v => copiaIn(v, 'bis1')), ...dellaGrande.map(v => copiaIn(v, 'bis2'))].slice(0, 80 - grande.totale)
  assert.ok(grande.totale + copie.length > 75)
  const piu = [...voci, ...copie]
  const diviso = costruisciBiblioteca(piu, base.stato)
  controlla(diviso, piu)
  const padre = tutti(diviso).find(s => s.id === grande.id)
  assert.ok(padre !== undefined && padre.figli.length >= 2 && padre.note.length === 0)
})

// Le note del vault più piccolo possibile: nove, quindi un solo scaffale «Note», e uno stato fatto a mano per provare l'abbinamento degli id.
const nove = Array.from({ length: 9 }, (_, i) => nuovaNota(`n${i}`, `# Nota ${i}\ncontenuto numero ${i}`))
const sigle = nove.map(v => chiaveNota(v.rel))
const estranee = n => Array.from({ length: n }, (_, i) => chiaveNota(`fuori/${i}.md`))
const conStato = (...nodi) => ({ v: 1, nodi: nodi.map(([id, n]) => ({ id, n: [...n] })), cumulata: 0, base: 9 })

test('abbinamento degli id: da metà delle note in comune (intersezione su unione) in su, il più simile vince, a parità l\'id più basso', () => {
  const idDi = stato => costruisciBiblioteca(nove, stato).scaffali[0].id
  assert.equal(idDi(undefined), 'note')
  // 9 note nuove contro uno scaffale vecchio di 9 sigle: con 5 in comune 5/13, con 6 esattamente 6/12, con 7 7/11.
  assert.equal(idDi(conStato(['vecchio', [...sigle.slice(0, 5), ...estranee(4)]])), 'note')
  assert.equal(idDi(conStato(['vecchio', [...sigle.slice(0, 6), ...estranee(3)]])), 'vecchio')
  assert.equal(idDi(conStato(['vecchio', [...sigle.slice(0, 7), ...estranee(2)]])), 'vecchio')
  // Tra due vecchi vince il più simile (8/9 contro 9/16), anche se l'id viene dopo.
  assert.equal(idDi(conStato(['padre', [...sigle, ...estranee(7)]], ['figlio', sigle.slice(0, 8)])), 'figlio')
  assert.equal(idDi(conStato(['padre', [...sigle, ...estranee(7)]], ['zeta', sigle.slice(0, 8)])), 'zeta')
  // A parità, l'id più basso per unità di codice (maiuscole prima, ma gli id sono minuscoli).
  assert.equal(idDi(conStato(['zeta', sigle.slice(0, 6)], ['alfa', sigle.slice(3, 9)])), 'alfa')
  assert.equal(idDi(conStato(['alfa', sigle.slice(0, 6)], ['zeta', sigle.slice(3, 9)])), 'alfa')
  // Un id già preso da un altro scaffale non si ripete: ereditato per primo, gli altri prendono un numero.
  const doppio = costruisciBiblioteca(nove, conStato(['note', estranee(9)]))
  assert.equal(doppio.scaffali[0].id, 'note')
})

test('uno stato con più di 40 scaffali in cima non resta com\'è: si rifà tutto e gli scaffali si riuniscono in sezioni', () => {
  const voci = vaultSintetico({ ...RUMOROSO, argomenti: 45, perArgomento: 6, conTag: 0, sovrapposizione: 0, comuni: 0.05, linkPerNota: 2, seme: 11 })
  const per = new Map()
  for (const v of voci) per.set(v.argomento, [...(per.get(v.argomento) ?? []), chiaveNota(v.rel)])
  const piatto = { v: 1, nodi: [...per].map(([a, n]) => ({ id: `t${String(a).padStart(2, '0')}`, n })), cumulata: 3, base: voci.length }
  const ora = costruisciBiblioteca(voci, piatto)
  controlla(ora, voci)
  assert.equal(ora.stato.cumulata, 0)
  assert.ok(ora.scaffali.length <= 40, `${ora.scaffali.length} scaffali in cima`)
})

test('note con gli stessi legami verso due scaffali: va in quello con l\'id più basso; l\'id e il nome fisso di «Altre note» si ricordano nello stato', () => {
  const voci = vaultSintetico({ ...RUMOROSO, argomenti: 12, perArgomento: 25, conTag: 0, sovrapposizione: 0, comuni: 0.05, linkAltri: 0, seme: 21 })
  const base = costruisciBiblioteca(voci)
  const dove = (b, id) => foglie(b.scaffali).find(s => s.note.includes(id))
  const primo = voci.find(v => v.argomento === 0)
  // Titoli corti (meno di 8 lettere): niente menzione, solo il collegamento scritto, uguale per entrambi.
  const secondo = voci.find(v => v.argomento === 3)
  const a = dove(base, primo.id)
  const b = dove(base, secondo.id)
  assert.notEqual(a.id, b.id)
  const ponte = nuovaNota('Ponte', `# Ponte\n[[${primo.note.title}]] [[${secondo.note.title}]]`)
  const con = costruisciBiblioteca([...voci, ponte], base.stato)
  assert.equal(dove(con, ponte.id).id, [a.id, b.id].sort()[0])
  const vuota = nuovaNota('Vuota', '# Vuota\n')
  const altre = costruisciBiblioteca([...voci, vuota], base.stato)
  const nodo = altre.stato.nodi.find(n => n.id === 'altre-note')
  assert.deepEqual([nodo.x, nodo.n.length], ['Altre note', 1])
})

test('uno scaffale piccolo senza legami che finisce in «Altre note» dentro una sezione: il totale della sezione e il suo stato contano anche lui', () => {
  const voci = vaultSintetico({ ...RUMOROSO, argomenti: 4, perArgomento: 20, conTag: 0, sovrapposizione: 0, comuni: 0.05, linkAltri: 0 })
  const isolate = Array.from({ length: 7 }, (_, i) => nuovaNota(`Zz${i}`, `# Zz${i}\n`))
  const sigleDi = lista => lista.map(v => chiaveNota(v.rel))
  const di = a => sigleDi(voci.filter(v => v.argomento === a))
  const stato = {
    v: 1,
    nodi: [
      { id: 'sezione', n: [...di(0), ...sigleDi(isolate.slice(0, 5))], f: ['t0', 'altre-note'] },
      { id: 't0', n: di(0) },
      { id: 'altre-note', n: sigleDi(isolate.slice(0, 5)), x: 'Altre note' },
      ...[1, 2, 3].map(a => ({ id: `t${a}`, n: di(a) })),
      { id: 'piccola', n: sigleDi(isolate.slice(5)) },
    ],
    cumulata: 0,
    base: voci.length + isolate.length,
  }
  const tutte = [...voci, ...isolate]
  const b = costruisciBiblioteca(tutte, stato)
  controlla(b, tutte)
  const sezione = tutti(b).find(s => s.id === 'sezione')
  assert.equal(sezione?.totale, 27)
  assert.equal(b.stato.nodi.find(n => n.id === 'sezione').n.length, 27)
  assert.deepEqual(costruisciBiblioteca(tutte, b.stato), b)
})

test('una base gonfiata a mano nello stato non rimanda per sempre il rifacimento', () => {
  const voci = vaultSintetico({ ...RUMOROSO, argomenti: 12, perArgomento: 25 })
  const prima = costruisciBiblioteca(voci.slice(0, 200))
  const ora = costruisciBiblioteca(voci, { ...prima.stato, base: 1_000_000 })
  controlla(ora, voci)
  assert.deepEqual([ora.stato.cumulata, ora.stato.base], [0, voci.length])
})

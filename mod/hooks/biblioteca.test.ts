import { expect, test } from 'claude-code/testing'

import { costruisciBiblioteca, estraiTag, MAX_SCAFFALE, MIN_SCAFFALE, type Biblioteca, type NotaBiblioteca, type Scaffale } from './biblioteca'
import { toNote } from './notes'

test('tag: nel frontmatter in tutti i modi e nel testo, fuori dal codice e dagli ancoraggi', () => {
  expect(estraiTag('---\ntags: [Cucina, ricette]\n---\nTesto')).toEqual(['cucina', 'ricette'])
  expect(estraiTag('---\ntags: cucina, #ricette\n---\n')).toEqual(['cucina', 'ricette'])
  expect(estraiTag('---\ntitle: x\ntags:\n  - Cucina\n  - "idee/pasta"\nstato: ok\n---\nTesto')).toEqual(['cucina', 'idee/pasta'])
  expect(estraiTag('---\ntag: solo\n---\n')).toEqual(['solo'])
  expect(estraiTag('Oggi #cucina e #idee/pasta-fresca. Poi di nuovo #Cucina.')).toEqual(['cucina', 'idee/pasta-fresca'])
  // Titoli, ancoraggi, URL, numeri, codice e colori in un blocco non sono tag.
  expect(estraiTag('# Titolo\n## Sotto\nVai a [[Nota#sezione]] e a https://x.it/a#frag. Anno #2026.\n`#inline`\n```\n#nelcodice\n```\n~~~\n#tilde\n~~~')).toEqual([])
  // L'elenco del frontmatter finisce con la chiave dopo; i `#` del frontmatter non contano come corpo.
  expect(estraiTag('---\ntags:\n  - a1\nsubtitle: x\n  - fuori\n---\n')).toEqual(['a1'])
})

test('tag: troppo corti o lunghi, al massimo venti, e un testo enorme resta veloce', () => {
  expect(estraiTag('#a #bb #' + 'x'.repeat(41) + ' #ok')).toEqual(['bb', 'ok'])
  expect(estraiTag(Array.from({ length: 50 }, (_, i) => `#tag${i}`).join(' ')).length).toBe(20)
  const inizio = performance.now()
  estraiTag('#a '.repeat(500_000))
  estraiTag('#' + 'a'.repeat(1_000_000))
  estraiTag('---\ntags:\n' + '  - x\n'.repeat(200_000) + '---\n')
  // Circa 0,1 s in node e 1,5 s nel runner dei plugin, che è più lento: 6 s non si raggiungono mai per caso, un costo quadratico li supera di molto.
  expect(performance.now() - inizio).toBeLessThan(6000)
})

// ── Un vault sintetico con argomenti noti: parole proprie di ogni argomento (anche prese da altri), parole comuni, link, tag in parte, cartelle per anno che non c'entrano ──

function casuale(seme: number): () => number {
  let s = seme >>> 0
  return () => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = s
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
const lettere = (n: number) => String.fromCharCode(97 + (Math.floor(n / 26) % 26)) + String.fromCharCode(97 + (n % 26))
const parolaArgomento = (a: number, k: number) => `q${lettere(a)}${lettere(k)}x`

interface Sintetico extends NotaBiblioteca {
  argomento: number
}
interface Opzioni {
  argomenti?: number
  perArgomento?: number
  paroleCorpo?: number
  comuni?: number
  sovrapposizione?: number
  varie?: boolean
  linkPerNota?: number
  linkAltri?: number
  conTag?: number
  partner?: number
  mescolato?: boolean
}

function vaultSintetico(o: Opzioni = {}): Sintetico[] {
  const { argomenti = 40, perArgomento = 50, paroleCorpo = 60, comuni = 0.3, sovrapposizione = 0.3, varie = false, linkPerNota = 1, linkAltri = 0.1, conTag = 0.15, partner = 0 } = o
  const caso = casuale(7)
  const scegli = (n: number) => Math.floor(caso() * n)
  const dimensioni = Array.from({ length: argomenti }, () => (varie ? 8 + Math.floor(caso() * caso() * 110) : perArgomento))
  const totale = dimensioni.reduce((somma, d) => somma + d, 0)
  const argomentoDi: number[] = []
  const inizio: number[] = []
  dimensioni.forEach((d, a) => {
    inizio.push(argomentoDi.length)
    for (let k = 0; k < d; k++) argomentoDi.push(a)
  })
  const voci: Sintetico[] = []
  for (let idx = 0; idx < totale; idx++) {
    const a = argomentoDi[idx]!
    const corpo: string[] = []
    for (let p = 0; p < paroleCorpo; p++) {
      if (caso() < comuni) corpo.push(`w${lettere(scegli(200))}${lettere(scegli(200) * 7 + 3)}z`)
      else corpo.push(parolaArgomento(caso() < sovrapposizione ? scegli(argomenti) : a, Math.floor(caso() * caso() * 60)))
    }
    const link: string[] = []
    for (let l = 0; l < linkPerNota; l++) {
      const altro = caso() < linkAltri ? scegli(totale) : inizio[a]! + scegli(dimensioni[a]!)
      if (altro !== idx) link.push(`[[Nota ${altro}]]`)
    }
    if (partner > 0 && caso() < partner && (a ^ 1) < argomenti) link.push(`[[Nota ${inizio[a ^ 1]! + scegli(dimensioni[a ^ 1]!)}]]`)
    const tag = caso() < conTag ? `tema-${lettere(caso() < 0.05 ? scegli(argomenti) : a)}` : undefined
    const rel = `${2018 + ((idx * 7 + scegli(3)) % 8)}/Nota ${idx}.md`
    const testo = `${tag === undefined ? '' : `---\ntags: [${tag}]\n---\n`}# Nota ${idx}\n${corpo.join(' ')}\n${link.join(' ')}\n`
    voci.push({ id: `obsidian/Sintetico/${rel}`, rel, note: toNote(`obsidian/Sintetico/${rel}`, 'obsidian:Sintetico', 'nota', testo), tags: tag === undefined ? [] : [tag], argomento: a })
  }
  if (o.mescolato === true) {
    const m = casuale(8)
    for (let i = voci.length - 1; i > 0; i--) {
      const j = Math.floor(m() * (i + 1))
      ;[voci[i], voci[j]] = [voci[j]!, voci[i]!]
    }
  }
  return voci
}

const foglie = (scaffali: readonly Scaffale[]): Scaffale[] => scaffali.flatMap(s => (s.figli.length === 0 ? [s] : foglie(s.figli)))
const tutti = (scaffali: readonly Scaffale[]): Scaffale[] => scaffali.flatMap(s => [s, ...tutti(s.figli)])

/** Purezza (quanto un gruppo è di un solo argomento) e NMI (quanto i gruppi coincidono con gli argomenti) delle foglie. */
function misura(biblioteca: Biblioteca, voci: readonly Sintetico[]) {
  const argomento = new Map(voci.map(v => [v.id, v.argomento]))
  const N = voci.length
  const gruppi = foglie(biblioteca.scaffali).map(s => s.note.map(id => argomento.get(id)!))
  const perArgomento = new Map<number, number>()
  for (const a of argomento.values()) perArgomento.set(a, (perArgomento.get(a) ?? 0) + 1)
  let pura = 0
  let hArgomenti = 0
  let hGruppi = 0
  let informazione = 0
  for (const n of perArgomento.values()) hArgomenti -= (n / N) * Math.log(n / N)
  for (const g of gruppi) {
    const conta = new Map<number, number>()
    for (const a of g) conta.set(a, (conta.get(a) ?? 0) + 1)
    pura += Math.max(...conta.values())
    hGruppi -= (g.length / N) * Math.log(g.length / N)
    for (const [a, n] of conta) informazione += (n / N) * Math.log(n / N / ((g.length / N) * (perArgomento.get(a)! / N)))
  }
  return { purezza: pura / N, nmi: informazione / ((hArgomenti + hGruppi) / 2) }
}

const tempo = <T,>(f: () => T): [T, number] => {
  const inizio = performance.now()
  const r = f()
  return [r, performance.now() - inizio]
}

const nota = (rel: string, testo: string): NotaBiblioteca => ({ id: `obsidian/T/${rel}`, rel, note: toNote(`obsidian/T/${rel}`, 'obsidian:T', 'nota', testo), tags: estraiTag(testo) })

test('biblioteca: vuota, poche note in un solo scaffale, e chi non ha legami in «Altre note»', () => {
  expect(costruisciBiblioteca([])).toEqual({ scaffali: [], note: 0, stato: { v: 1, nodi: [], cumulata: 0, base: 0 } })
  const poche = Array.from({ length: 6 }, (_, i) => nota(`x${i}.md`, `# Uno ${i}\nTesto ${i}`))
  const una = costruisciBiblioteca(poche)
  expect(una.scaffali.map(s => [s.id, s.nome, s.note.length])).toEqual([['note', 'Note', 6]])
  // Due gruppi che si citano a catena e due note senza niente in comune con nessuno.
  const catena = (cartella: string, quante: number, parole: string) =>
    Array.from({ length: quante }, (_, i) => nota(`${cartella}/n${i}.md`, `# ${parole} ${cartella}${i}\n${parole} ${parole} resto${i} [[${parole} ${cartella}${(i + 1) % quante}]]`))
  const voci = [...catena('A', 6, 'pomodoro'), ...catena('B', 6, 'treno'), nota('solo1.md', '# Isolata uno\nzzzzuno yyyyuno'), nota('solo2.md', '# Isolata due\nzzzzdue yyyydue')]
  const b = costruisciBiblioteca(voci)
  expect(b.note).toBe(14)
  const altre = b.scaffali.filter(s => s.nome === 'Altre note')
  expect(altre.length).toBe(1)
  expect(altre[0]!.note).toEqual(['obsidian/T/solo1.md', 'obsidian/T/solo2.md'])
  expect(b.scaffali.filter(s => s.nome !== 'Altre note').map(s => s.note.length).sort()).toEqual([6, 6])
})

test('biblioteca: il nome è il tag che hanno quasi tutte, o la cartella, o le parole; mai una cartella fatta di numeri', () => {
  const gruppo = (cartella: string, parole: string, tag: boolean) =>
    Array.from({ length: 8 }, (_, i) =>
      nota(`${cartella}/n${i}.md`, `${tag && i < 5 ? '---\ntags: [pasta]\n---\n' : ''}# ${parole} ${cartella}${i}\n${parole} ${parole} ${parole} resto${i} [[${parole} ${cartella}${(i + 1) % 8}]] [[${parole} ${cartella}${(i + 3) % 8}]]`),
    )
  const b = costruisciBiblioteca([...gruppo('Cucina', 'pomodoro', true), ...gruppo('Viaggi', 'stazione', false), ...gruppo('2026', 'giardino', false)])
  expect(b.scaffali.map(s => s.nome).sort()).toEqual(['#pasta', 'Viaggi', 'giardino'])
  expect(b.scaffali.map(s => s.id).sort()).toEqual(['giardino', 'pasta', 'viaggi'])
  expect(b.scaffali.find(s => s.nome === '#pasta')?.tag).toEqual(['pasta'])
  expect(b.scaffali.find(s => s.nome === 'Viaggi')?.cartelle).toEqual(['Viaggi'])
  expect(b.scaffali.find(s => s.nome === 'giardino')?.parole[0]).toBe('giardino')
})

test('biblioteca: una cartella con una chiave nel nome non la porta nell\'id dello scaffale (che finisce nei nomi dei file)', () => {
  const cartella = 'sk-ant-api03-' + 'Q7'.repeat(20)
  const b = costruisciBiblioteca(Array.from({ length: 12 }, (_, i) => nota(`${cartella}/n${i}.md`, `# Voce pomodoro ${i}\npomodoro basilico [[Voce pomodoro ${(i + 1) % 12}]]`)))
  expect(b.scaffali.length).toBeGreaterThan(0)
  expect(tutti(b.scaffali).map(s => s.id).join(' ')).not.toMatch(/q7q7|api03/)
})

test('biblioteca: 1000 note, 20 argomenti con parole in comune: i gruppi coincidono con gli argomenti, sono di 5-75 note e uguali in qualunque ordine', () => {
  // Mille note e non duemila: nel lettore dei test dei plugin ogni test ha 5 secondi. Le duemila note sono provate nei test con node (`test/biblioteca-stato.test.mjs`).
  const voci = vaultSintetico({ argomenti: 20 })
  const [b, ms] = tempo(() => costruisciBiblioteca(voci))
  // Il tempo vero si misura nei test del server (con node): qui il lettore dei test è molto più lento.
  expect(ms).toBeLessThan(6000)
  const { purezza, nmi } = misura(b, voci)
  console.log(`biblioteca 1000 note: ${Math.round(ms)} ms, ${foglie(b.scaffali).length} scaffali, purezza ${purezza.toFixed(3)}, NMI ${nmi.toFixed(3)}`)
  expect(purezza).toBeGreaterThan(0.82)
  expect(nmi).toBeGreaterThan(0.78)
  // Ogni nota in un solo scaffale, e gli scaffali tra 5 e 75 note.
  const viste = foglie(b.scaffali).flatMap(s => s.note)
  expect(viste.length).toBe(1000)
  expect(new Set(viste).size).toBe(1000)
  for (const s of foglie(b.scaffali)) {
    expect(s.note.length).toBeGreaterThanOrEqual(MIN_SCAFFALE)
    expect(s.note.length).toBeLessThanOrEqual(75)
    expect(s.totale).toBe(s.note.length)
  }
  for (const s of tutti(b.scaffali)) if (s.figli.length > 0) expect(s.totale).toBe(s.figli.reduce((somma, f) => somma + f.totale, 0))
  const ids = tutti(b.scaffali).map(s => s.id)
  expect(new Set(ids).size).toBe(ids.length)
  // L'ordine in cui arrivano le note non conta.
  expect(costruisciBiblioteca(vaultSintetico({ argomenti: 20, mescolato: true }))).toEqual(b)
  // I nomi dicono l'argomento: le prime parole di quasi ogni scaffale sono di quello che vi domina.
  const argomento = new Map(voci.map(v => [v.id, v.argomento]))
  let giusti = 0
  const scaffali = foglie(b.scaffali)
  for (const s of scaffali) {
    const conta = new Map<number, number>()
    for (const id of s.note) conta.set(argomento.get(id)!, (conta.get(argomento.get(id)!) ?? 0) + 1)
    const dominante = [...conta].sort((x, y) => y[1] - x[1])[0]![0]
    if (s.parole.slice(0, 3).filter(p => p.startsWith(`q${lettere(dominante)}`)).length >= 2) giusti++
  }
  expect(giusti / scaffali.length).toBeGreaterThan(0.9)
})

test('biblioteca: argomenti di dimensioni diverse (8-120 note): grandi divisi in sotto-scaffali, piccoli uniti', () => {
  const voci = vaultSintetico({ varie: true, paroleCorpo: 60 })
  const b = costruisciBiblioteca(voci)
  const { purezza, nmi } = misura(b, voci)
  console.log(`biblioteca, argomenti da 8 a 120 note: purezza ${purezza.toFixed(3)}, NMI ${nmi.toFixed(3)}`)
  expect(purezza).toBeGreaterThan(0.72)
  expect(nmi).toBeGreaterThan(0.7)
  for (const s of foglie(b.scaffali)) {
    expect(s.note.length).toBeGreaterThanOrEqual(MIN_SCAFFALE)
    expect(s.note.length).toBeLessThanOrEqual(MAX_SCAFFALE + 15)
  }
  // Uno scaffale che ne contiene altri non ha note sue, e ogni id è unico in tutta la biblioteca.
  const padre = tutti(b.scaffali).find(s => s.figli.length > 0)!
  expect(padre.note).toEqual([])
  expect(padre.figli.length).toBeGreaterThanOrEqual(2)
  expect(new Set(tutti(b.scaffali).map(s => s.id)).size).toBe(tutti(b.scaffali).length)
})

test('biblioteca: con lo stato di prima, tolte poche note quasi ogni scaffale è lo stesso e tiene lo stesso id', () => {
  // Un solo scenario e mille note, perché nel runner dei plugin ogni test ha 5 secondi; i casi a 2000 note (±0,5%, ±1%, +1%, −5%) stanno in `test/biblioteca-stato.test.mjs`.
  const voci = vaultSintetico({ argomenti: 20 })
  const base = costruisciBiblioteca(voci)
  const prima = foglie(base.scaffali)
  const dopo = foglie(costruisciBiblioteca(voci.filter((_, i) => i % 100 !== 3), base.stato).scaffali)
  // Gli scaffali ritrovati sono quelli che condividono almeno l'80% delle note; di questi si guarda se hanno anche lo stesso id.
  let ritrovati = 0
  let stessoId = 0
  for (const nuovo of dopo) {
    const note = new Set(nuovo.note)
    const migliore = prima
      .map(vecchio => {
        const comuni = vecchio.note.filter(id => note.has(id)).length
        return { vecchio, somiglianza: comuni / (vecchio.note.length + nuovo.note.length - comuni) }
      })
      .sort((a, b) => b.somiglianza - a.somiglianza)[0]!
    if (migliore.somiglianza < 0.8) continue
    ritrovati++
    if (migliore.vecchio.id === nuovo.id) stessoId++
  }
  console.log(`biblioteca: tolte ${voci.length / 100} note: ${ritrovati} scaffali su ${dopo.length} quasi uguali, ${stessoId} con lo stesso id`)
  // Le note già note restano dov'erano: gli scaffali sono quelli di prima e gli id non cambiano (senza lo stato, con dati rumorosi, la divisione cambia parecchio).
  expect(ritrovati / dopo.length).toBeGreaterThan(0.95)
  expect(stessoId).toBe(ritrovati)
})

test('biblioteca: tanti scaffali senza legami si riuniscono in blocchi di non più di 40; due argomenti legati diventano una sezione', () => {
  const separati = costruisciBiblioteca(vaultSintetico({ argomenti: 100, perArgomento: 20, sovrapposizione: 0, linkAltri: 0 }))
  expect(separati.scaffali.length).toBeLessThanOrEqual(5)
  for (const s of separati.scaffali) expect(s.figli.length).toBeLessThanOrEqual(40)
  expect(foglie(separati.scaffali).length).toBeGreaterThan(90)
  expect(foglie(separati.scaffali).flatMap(s => s.note).length).toBe(2000)
  const legati = vaultSintetico({ argomenti: 80, perArgomento: 25, sovrapposizione: 0, linkAltri: 0, partner: 0.02 })
  const b = costruisciBiblioteca(legati)
  const sezioni = b.scaffali.filter(s => s.figli.length === 2 && !s.nome.startsWith('Altri scaffali'))
  expect(sezioni.length).toBeGreaterThan(5)
  expect(foglie(b.scaffali).flatMap(s => s.note).length).toBe(2000)
})

test('biblioteca: un nome che torna due volte tra fratelli prende un numero; accenti e simboli non finiscono nell\'id', () => {
  const gruppo = (cartella: string, k: number) =>
    Array.from({ length: 6 }, (_, i) => nota(`${cartella}/n${i}.md`, `---\ntags: [Caffè-e-più]\n---\n# Voce ${k} ${i}\nparole${k}${i} ancora${k} [[Voce ${k} ${(i + 1) % 6}]] [[Voce ${k} ${(i + 2) % 6}]]`))
  const b = costruisciBiblioteca([...gruppo('uno', 1), ...gruppo('due', 2)])
  expect(b.scaffali.map(s => s.id).sort()).toEqual(['caffe-e-piu', 'caffe-e-piu-2'])
  expect(b.scaffali.map(s => s.nome).sort()).toEqual(['#caffè-e-più', '#caffè-e-più 2'])
})

test('biblioteca: i soli link scritti bastano a fare uno scaffale; i soli tag anche', () => {
  // Parole tutte diverse tra una nota e l'altra e titoli corti (una menzione vale da otto lettere in su): solo i link le uniscono.
  const link = (gruppo: string) =>
    Array.from({ length: 6 }, (_, i) => nota(`${gruppo}${i}.md`, `# ${gruppo}${i}\nparola${gruppo}${i}uno parola${gruppo}${i}due [[${gruppo}${(i + 1) % 6}]]`))
  const colleghi = costruisciBiblioteca([...link('a'), ...link('b')])
  expect(colleghi.scaffali.map(s => s.note.length)).toEqual([6, 6])
  expect(colleghi.scaffali.map(s => s.note.every(id => id.slice(10, 11) === s.note[0]!.slice(10, 11)))).toEqual([true, true])
  // Niente link e niente parole in comune: solo il tag in comune.
  const tag = (nome: string) => Array.from({ length: 6 }, (_, i) => nota(`${nome}${i}.md`, `---\ntags: [${nome}]\n---\n# Titolo ${nome}${i}\nparola${nome}${i}uno parola${nome}${i}due`))
  const etichettate = costruisciBiblioteca([...tag('alfa'), ...tag('beta')])
  expect(etichettate.scaffali.map(s => s.nome).sort()).toEqual(['#alfa', '#beta'])
  // Gli stessi dodici senza tag restano fuori da ogni scaffale.
  const senza = costruisciBiblioteca([...tag('alfa'), ...tag('beta')].map((v, i) => nota(v.rel, `# Titolo ${i}\nparola${i}uno parola${i}due`)))
  expect(senza.scaffali.map(s => s.nome)).toEqual(['Altre note'])
})

test('biblioteca: «Altre note» a blocchi della stessa dimensione, non 60, 60 e 10', () => {
  const isolate = Array.from({ length: 130 }, (_, i) => nota(`i${String(i).padStart(3, '0')}.md`, `# Isolata ${i}\nparola${i}uno parola${i}due parola${i}tre`))
  const b = costruisciBiblioteca(isolate)
  expect(b.scaffali.map(s => s.nome).sort()).toEqual(['Altre note 1', 'Altre note 2', 'Altre note 3'])
  expect(b.scaffali.map(s => s.note.length).sort()).toEqual([42, 44, 44])
  expect(b.scaffali.flatMap(s => s.note).length).toBe(130)
})

test('biblioteca: due parole quasi alla pari non scambiano il posto per una nota in più o in meno', () => {
  // «aardvark» è in tutte e 20 le note del gruppo, «zebras» in 19 e in nessun'altra: grezzo, zebras vince di poco; a gradini sono alla pari e va per ordine alfabetico.
  const gruppo = Array.from({ length: 20 }, (_, i) =>
    nota(`g/n${i}.md`, `aardvark ${i < 19 ? 'zebras' : ''} [[g/n${(i + 1) % 20}]] [[g/n${(i + 3) % 20}]]`),
  )
  const altro = Array.from({ length: 20 }, (_, i) => nota(`h/n${i}.md`, `librerie scaffale [[h/n${(i + 1) % 20}]] [[h/n${(i + 3) % 20}]]`))
  const b = costruisciBiblioteca([...gruppo, ...altro])
  const scaffale = b.scaffali.find(s => s.note.some(id => id.includes('/g/')))!
  expect(scaffale.parole.slice(0, 2)).toEqual(['aardvark', 'zebras'])
})

test('biblioteca: un blocco di 150 note tutte legate con tutte non resta un solo scaffale', () => {
  const nome = (i: number) => `c/n${String(i).padStart(3, '0')}`
  const blocco = Array.from({ length: 150 }, (_, i) => nota(`${nome(i)}.md`, Array.from({ length: 150 }, (_, j) => (j === i ? '' : `[[${nome(j)}]]`)).join(' ')))
  const b = costruisciBiblioteca(blocco)
  expect(foglie(b.scaffali).flatMap(s => s.note).length).toBe(150)
  for (const s of foglie(b.scaffali)) expect(s.note.length).toBeLessThanOrEqual(75)
})

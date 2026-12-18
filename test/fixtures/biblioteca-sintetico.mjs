// Un vault sintetico per provare la biblioteca: argomenti con vocabolario proprio, parole comuni, link, tag in parte, cartelle per anno (fuorvianti); `misura` dà purezza e NMI contro gli argomenti noti.
import { estraiTag } from '../../mod/hooks/biblioteca.ts'
import { toNote } from '../../mod/hooks/notes.ts'

export function prng(seme) {
  let s = seme >>> 0
  return () => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = s
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
const lettere = n => String.fromCharCode(97 + Math.floor(n / 26) % 26) + String.fromCharCode(97 + (n % 26))
const parolaArgomento = (a, k) => `q${lettere(a)}${lettere(k)}x`
const parolaComune = k => `w${lettere(k)}${lettere(k * 7 + 3)}z`

export function vaultSintetico({ argomenti = 40, perArgomento = 50, paroleCorpo = 120, comuni = 0.15, linkAltri = 0.1, conTag = 0.3, tagSbagliati = 0.05, seme = 7, ordine = 'normale', sovrapposizione = 0, varie = false, linkPerNota = 2, areaDi = 0, partner = 0 } = {}) {
  const casuale = prng(seme)
  const scegli = n => Math.floor(casuale() * n)
  const dimensioni = Array.from({ length: argomenti }, () => (varie ? 8 + Math.floor(casuale() * casuale() * 110) : perArgomento))
  const totale = dimensioni.reduce((s, d) => s + d, 0)
  const argomentoDi = []
  const inizio = []
  const voci = []
  dimensioni.forEach((d, a) => { inizio.push(argomentoDi.length); for (let k = 0; k < d; k++) argomentoDi.push(a) })
  for (let idx = 0; idx < totale; idx++) {
    const a = argomentoDi[idx]
    const corpo = []
    for (let p = 0; p < paroleCorpo; p++) {
      if (casuale() < comuni) corpo.push(`w${lettere(scegli(200))}${lettere(scegli(200) * 7 + 3)}z`)
      else corpo.push(parolaArgomento(casuale() < sovrapposizione ? (areaDi > 0 ? Math.floor(a / areaDi) * areaDi + scegli(areaDi) : scegli(argomenti)) : a, Math.floor(casuale() * casuale() * 60)))
    }
    const link = []
    for (let l = 0; l < linkPerNota; l++) {
      const altro = casuale() < linkAltri ? scegli(totale) : inizio[a] + scegli(dimensioni[a])
      if (altro !== idx) link.push(`[[Nota ${altro}]]`)
    }
    if (partner > 0 && casuale() < partner) { const b = a ^ 1; if (b < argomenti) link.push(`[[Nota ${inizio[b] + scegli(dimensioni[b])}]]`) }
    const tags = []
    if (casuale() < conTag) tags.push(`tema-${lettere(casuale() < tagSbagliati ? scegli(argomenti) : a)}`)
    const anno = 2018 + (idx * 7 + scegli(3)) % 8
    const rel = `${anno}/Nota ${idx}.md`
    const testo = `---\ntags: [${tags.join(', ')}]\n---\n# Nota ${idx}\n${corpo.join(' ')}\n${link.join(' ')}\n`
    voci.push({ id: `obsidian/Sintetico/${rel}`, rel, note: toNote(`obsidian/Sintetico/${rel}`, 'obsidian:Sintetico', 'nota', testo), tags: estraiTag(testo), argomento: a, testo })
  }
  if (ordine === 'mescolato') {
    const m = prng(seme + 1)
    for (let i = voci.length - 1; i > 0; i--) {
      const j = Math.floor(m() * (i + 1))
      ;[voci[i], voci[j]] = [voci[j], voci[i]]
    }
  }
  return voci
}

export function foglie(scaffali) {
  const out = []
  const giro = s => (s.figli.length === 0 ? out.push(s) : s.figli.forEach(giro))
  scaffali.forEach(giro)
  return out
}

/** Purezza e NMI delle foglie contro gli argomenti noti. */
export function misura(biblioteca, voci) {
  const argomento = new Map(voci.map(v => [v.id, v.argomento]))
  const N = voci.length
  const gruppi = foglie(biblioteca.scaffali).map(s => s.note.map(id => argomento.get(id)))
  let pura = 0
  for (const g of gruppi) {
    const c = new Map()
    for (const a of g) c.set(a, (c.get(a) ?? 0) + 1)
    pura += Math.max(...c.values())
  }
  const per = new Map()
  for (const a of argomento.values()) per.set(a, (per.get(a) ?? 0) + 1)
  let hC = 0, hK = 0, info = 0
  for (const n of per.values()) hC -= (n / N) * Math.log(n / N)
  for (const g of gruppi) {
    hK -= (g.length / N) * Math.log(g.length / N)
    const c = new Map()
    for (const a of g) c.set(a, (c.get(a) ?? 0) + 1)
    for (const [a, n] of c) info += (n / N) * Math.log((n / N) / ((g.length / N) * (per.get(a) / N)))
  }
  return { purezza: pura / N, nmi: info / ((hC + hK) / 2), scaffali: gruppi.length, piccolo: Math.min(...gruppi.map(g => g.length)), grande: Math.max(...gruppi.map(g => g.length)) }
}

/** Una nota del vault con un altro percorso (stesso testo): per aggiungere note di un argomento già noto. */
export function copiaIn(v, cartella) {
  const rel = `${cartella}/${v.rel}`
  const id = `obsidian/Sintetico/${rel}`
  return { id, rel, note: toNote(id, 'obsidian:Sintetico', 'nota', v.testo), tags: v.tags, argomento: v.argomento, testo: v.testo }
}

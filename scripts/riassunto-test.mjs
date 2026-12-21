// Legge l'output di `node --test` e lo mostra come annotazioni di GitHub Actions: leggibili senza accesso ai log.
import { appendFileSync, readFileSync } from 'node:fs'

const testo = readFileSync(process.argv[2], 'utf8')
const conteggio = riga => testo.match(new RegExp(`^ℹ ${riga} (\\d+)`, 'm'))?.[1] ?? '?'
const falliti = [...new Set(testo.split('\n').filter(r => /^\s*✖/.test(r)).map(r => r.trim()))]
const dettagli = testo.split('\n').filter(r => /^\s*(error:|code:|expected:|actual:|message:|Error)/i.test(r)).slice(0, 40).map(r => r.trim())
const escapa = s => s.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')

console.log(`test ${conteggio('tests')}, passati ${conteggio('pass')}, falliti ${conteggio('fail')}, saltati ${conteggio('skipped')}`)
if (falliti.length > 0) {
  const dettaglio = testo.includes('✖ failing tests:') ? testo.slice(testo.indexOf('✖ failing tests:')) : ''
  const messaggio = [...falliti.slice(0, 60), '', ...dettagli, '', dettaglio].join('\n').slice(0, 60000)
  console.log(`::error title=Test falliti::${escapa(messaggio)}`)
}

const inizio = testo.indexOf('✖ failing tests:')
if (inizio >= 0 && process.env.GITHUB_STEP_SUMMARY) {
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## Test falliti\n\n\`\`\`\n${testo.slice(inizio, inizio + 900_000)}\n\`\`\`\n`)
}

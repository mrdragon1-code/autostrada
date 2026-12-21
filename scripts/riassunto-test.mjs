// Legge l'output di `node --test` e lo mostra come annotazioni di GitHub Actions: leggibili senza accesso ai log.
// Uso: node riassunto-test.mjs FILE [DA] [QUANTI]. GitHub mostra al massimo 10 annotazioni per passo: il flusso ne lancia più d'uno.
import { readFileSync } from 'node:fs'

const [, , file, da = '0', quanti = '10'] = process.argv
const testo = readFileSync(file, 'utf8')
const conteggio = riga => testo.match(new RegExp(`^ℹ ${riga} (\\d+)`, 'm'))?.[1] ?? '?'
const escapa = s => s.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')

const inizio = testo.indexOf('✖ failing tests:')
const blocchi = inizio < 0 ? [] : testo.slice(inizio).split(/\n(?=test at )/).slice(1)
if (Number(da) === 0) console.log(`test ${conteggio('tests')}, passati ${conteggio('pass')}, falliti ${conteggio('fail')}, saltati ${conteggio('skipped')}, blocchi falliti ${blocchi.length}`)
blocchi.slice(Number(da), Number(da) + Number(quanti)).forEach((blocco, i) => {
  const righe = blocco.split('\n').filter(r => !/^\s+at /.test(r) && r.trim() !== '')
  const messaggio = righe.slice(0, 9).join('\n').slice(0, 900)
  console.log(`::error title=Fallito ${Number(da) + i + 1}/${blocchi.length}::${escapa(messaggio)}`)
})

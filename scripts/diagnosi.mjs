import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
const d = mkdtempSync(path.join(tmpdir(), 'deep-'))
const costruisci = `
  const fs = require('node:fs')
  process.chdir(process.argv[1])
  for (let i = 0; i < 6000; i++) { fs.mkdirSync('xxxxxxxxxx'); fs.writeFileSync('file.txt', 'x'); process.chdir('xxxxxxxxxx') }
  for (let i = 6000; i > 0; i--) { process.chdir('..'); if (i === 5000) fs.chmodSync('xxxxxxxxxx', 0); if (i === 3000) fs.chmodSync('xxxxxxxxxx', 0o500); if (i === 100) fs.chmodSync('xxxxxxxxxx', 0o100) }
`
execFileSync(process.execPath, ['-e', costruisci, d])
const out = []
for (const [f, a] of [['chmod', ['-R', 'u+rwX', '--', d]], ['rm', ['-rf', '--', d]]]) {
  const r = spawnSync(f, a, { encoding: 'utf8', env: { PATH: '/usr/local/bin:/usr/bin:/bin' } })
  out.push(`${f}: status=${r.status} signal=${r.signal} err=${r.error?.message} stderr=${(r.stderr ?? '').slice(0, 300)} (len ${(r.stderr ?? '').length})`)
}
out.push(`node ${process.version} ${process.platform}`, spawnSync('chmod', ['--version'], { encoding: 'utf8' }).stdout.split('\n')[0])
console.log(`::error title=Diagnosi::${out.join('\n').replace(/%/g, '%25').replace(/\n/g, '%0A')}`)

import { expect, test } from 'claude-code/testing'

import { REDACTED, redact } from './redact'

// Segreti finti: nessuno deve sopravvivere.
const SECRETS = [
  'sk-ant-api03-abcdefghijklmnopqrstuvwxyz012345',
  'sk-proj-abcdefghijklmnopqrstuvwxyz0123',
  'sk_live_abcdefghijklmnop1234',
  'ghp_abcdefghijklmnopqrstuvwxyz0123456789',
  'github_pat_11ABCDEFG0123456789_abcdefghijklmnopqrstuv',
  'xoxb-123456789012-abcdefghijkl',
  'AKIAIOSFODNN7EXAMPLE',
  'AIzaSyA-abcdefghijklmnopqrstuvwxyz01234',
  'glpat-abcdefghijklmnopqrst',
  'npm_abcdefghijklmnopqrstuvwxyz0123456789',
  'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U',
]

test('le chiavi con un prefisso noto spariscono', () => {
  for (const secret of SECRETS) {
    const out = redact(`chiave: ${secret} fine`)
    expect(out).not.toContain(secret)
    expect(out).toContain(REDACTED)
  }
})

test('assegnazioni, Bearer, URL con credenziali e chiavi private', () => {
  const text = [
    'password = hunter2hunter2',
    '"api_key": "abc123def456ghi"',
    'DB_TOKEN=zzzzzzzzzzzz',
    'Authorization: Bearer abcdefghijklmnopqrstuv',
    'postgres://admin:SuperSegreta99@db.example.com/app',
    '-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA\n-----END RSA PRIVATE KEY-----',
  ].join('\n')

  const out = redact(text)

  for (const leaked of ['hunter2hunter2', 'abc123def456ghi', 'zzzzzzzzzzzz', 'abcdefghijklmnopqrstuv', 'SuperSegreta99', 'MIIEowIBAAKCAQEA']) {
    expect(out).not.toContain(leaked)
  }
  expect(out).toContain('postgres://admin:[REDATTO]@db.example.com/app')
  expect(out).toContain('Bearer [REDATTO]')
})

test('valori tra virgolette con spazi, PGP, URL con @ nella password e chiavi AWS temporanee', () => {
  const text = [
    'password: "correct horse battery staple"',
    "passphrase = 'una frase lunga'",
    '-----BEGIN PGP PRIVATE KEY BLOCK-----\nVersion: GnuPG\n\nlQOYBGXyz\n-----END PGP PRIVATE KEY BLOCK-----',
    '-----BEGIN PGP PRIVATE KEY BLOCK-----\n\nlQOYBTronco\n',
    '-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjE troncata\n',
    'postgres://u:p@ss@db.example.com/app',
    'ASIAIOSFODNN7EXAMPLE',
    'Authorization: Basic dXRlbnRlOnBhc3N3b3Jk',
  ].join('\n')

  const out = redact(text)

  for (const leaked of ['horse', 'una frase', 'lQOYBGXyz', 'lQOYBTronco', 'b3BlbnNzaC1rZXktdjE', 'ss@db', 'ASIAIOSFODNN7EXAMPLE', 'dXRlbnRlOnBhc3N3b3Jk']) {
    expect(out).not.toContain(leaked)
  }
  expect(out).toContain('password: "[REDATTO]"')
  expect(out).toContain('postgres://u:[REDATTO]@db.example.com/app')
})

test('il testo normale resta com è', () => {
  const text = 'Il token di design usa 8px. La password va chiesta all utente. Una basic configuration e un basic understanding. Vedi https://example.com/docs.'
  expect(redact(text)).toBe(text)
})

test('nomi lunghi e prefissi: la parola chiave si riconosce ovunque nel nome, anche dopo un trattino o un punto', () => {
  const text = [
    'MY_APP.client_secret=abcdefghijkl',
    'x-api-key: 123456789012',
    'db.password_old="vecchia segreta"',
    'una_prefisso_molto_lungo_senza_altro_che_riempie_il_nome_ma_non_il_limite_secret=zzzzzzzzzz',
    '--url=https://admin:Segreta99@host/db',
  ].join('\n')

  const out = redact(text)

  for (const leaked of ['abcdefghijkl', '123456789012', 'vecchia segreta', 'zzzzzzzzzz', 'Segreta99']) {
    expect(out).not.toContain(leaked)
  }
  expect(out).toContain('MY_APP.client_secret=[REDATTO]')
})

test('un testo ostile e lungo si ripulisce in un attimo (nessun costo quadratico)', () => {
  const ostili = [
    'a.'.repeat(100_000),
    'a-b '.repeat(50_000),
    'password'.repeat(25_000),
    'token.'.repeat(30_000),
    'a.a'.repeat(60_000) + '://',
    'Basic '.repeat(50_000),
    'token="'.repeat(30_000),
    '-----BEGIN PRIVATE KEY-----' + '\nk: v'.repeat(50_000),
    // Molti BEGIN senza END, separati da righe vuote: ognuno non deve cercare l'END fino in fondo.
    '-----BEGIN PRIVATE KEY-----\n\n'.repeat(60_000),
  ]
  const inizio = Date.now()
  for (const testo of ostili) redact(testo)
  expect(Date.now() - inizio).toBeLessThan(2000)
})

test('più chiavi private nello stesso testo: ognuna sparisce, il testo in mezzo resta', () => {
  const text = [
    'prima',
    '-----BEGIN RSA PRIVATE KEY-----\nAAAA\n-----END RSA PRIVATE KEY-----',
    'in mezzo',
    '-----BEGIN OPENSSH PRIVATE KEY-----\nCCCC\n-----END OPENSSH PRIVATE KEY-----',
    'fine',
    '-----BEGIN PGP PRIVATE KEY BLOCK-----\n\nBBBB\n\ndopo la troncata',
  ].join('\n')
  expect(redact(text)).toBe('prima\n[REDATTO]\nin mezzo\n[REDATTO]\nfine\n[REDATTO]\n\ndopo la troncata')
})

# Installa autostrada su Windows (plugin di Claude Code, cervello, Chat di Claude Desktop). Si puo' rilanciare.
# Non c'e' il sito sempre acceso: parte da /cervello in Claude Code. Corse, copie isolate e Approvazioni
# richiedono il sandbox di Claude Code e systemd, quindi vanno usate da WSL2 con install.sh.
#
# Uso:  powershell -ExecutionPolicy Bypass -File .\install.ps1 [-ConChat] [-Disinstalla]
param(
  [switch]$ConChat,
  [switch]$Disinstalla,
  [switch]$Aiuto
)
$ErrorActionPreference = 'Stop'

function Dire($testo) { Write-Host $testo -ForegroundColor Cyan }
function Manca($cosa, $come) { Write-Host "Manca $cosa. $come" -ForegroundColor Red; exit 1 }

if ($Aiuto) {
  @'
Uso: .\install.ps1 [opzioni]

  -ConChat      registra anche il server MCP per la Chat di Claude Desktop (con copia di sicurezza della configurazione)
  -Disinstalla  toglie il plugin; il cervello (le tue note) non si tocca mai
  -Aiuto        questo testo
'@ | Write-Host
  exit 0
}

$qui = Split-Path -Parent $MyInvocation.MyCommand.Path
$home_ = [Environment]::GetFolderPath('UserProfile')
$cervello = if ($env:AUTOSTRADA_BRAIN) { $env:AUTOSTRADA_BRAIN } else { Join-Path $home_ '.claude\cervello' }

if (-not (Get-Command claude -ErrorAction SilentlyContinue)) {
  Manca 'Claude Code (comando claude)' 'Installalo da https://claude.com/claude-code e rilancia.'
}

if ($Disinstalla) {
  Dire "Disinstallo autostrada (il cervello in $cervello resta)"
  & claude plugin uninstall autostrada@autostrada 2>&1 | Select-Object -Last 1
  & claude plugin marketplace remove autostrada 2>&1 | Select-Object -Last 1
  Write-Host 'Fatto. La voce autostrada-chat di Claude Desktop, se c''e'', si toglie a mano da mcpServers.'
  exit 0
}

if (-not (Get-Command node -ErrorAction SilentlyContinue)) { Manca 'node' 'Serve Node 24 o piu'' recente (https://nodejs.org).' }
$maggiore = [int](& node -p "process.versions.node.split('.')[0]")
if ($maggiore -lt 24) { Manca 'Node 24 o piu'' recente' "Hai la $(& node --version): il sito legge file .ts e usa node:sqlite." }
if (-not (Get-Command git -ErrorAction SilentlyContinue)) { Manca 'git' 'Serve per aggiornare autostrada (https://git-scm.com).' }

Dire '1/3 Sito'
if (-not (Test-Path (Join-Path $qui 'mod\server\ui\app.js'))) {
  if (-not (Get-Command npm -ErrorAction SilentlyContinue)) { Manca 'npm' 'L''interfaccia non e'' compilata e serve npm per farlo.' }
  Push-Location $qui
  try { & npm ci; & npm run build } finally { Pop-Location }
}
Write-Host 'Interfaccia pronta.'

Dire "2/3 Cervello in $cervello"
foreach ($d in 'sistema', 'utente', 'progetti') { New-Item -ItemType Directory -Force -Path (Join-Path $cervello $d) | Out-Null }
Write-Host 'Cartella pronta. Le note e il resto li crea il plugin al primo avvio; non viene copiato niente da qui.'

Dire '3/3 Plugin per Claude Code'
& claude plugin marketplace add $qui 2>&1 | Select-Object -Last 1
& claude plugin install autostrada@autostrada 2>&1 | Select-Object -Last 1

if ($ConChat) {
  Dire 'Chat di Claude Desktop'
  & node (Join-Path $qui 'mod\server\chat-mcp.ts') --installa
  Write-Host 'Chiudi del tutto Claude Desktop e riaprilo.'
}

@"

Fatto. Prossimi passi:
  - In Claude Code:  /cervello   (apre il sito, che vive quanto la sessione)
  - Corse, copie isolate, Approvazioni e sito sempre acceso: servono Linux o WSL2 (usa ./install.sh dentro WSL).
  - Per togliere:    .\install.ps1 -Disinstalla
"@ | Write-Host

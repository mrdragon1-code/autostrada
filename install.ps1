# Installa autostrada su Windows per l'utente corrente: sito, cervello, plugin di Claude Code, comando autostrada-sito
# e avvio del sito al login. Si puo' rilanciare: ogni passo controlla prima cosa c'e' gia' (e riavvia il sito).
# Non tocca opencode.json, claude_desktop_config.json ne' file di altri programmi, a meno che lo chiedi con un'opzione.
# Mai scritture in HKLM o nella variabile PATH di sistema; nessun segreto viene scritto.
#
# Uso:  powershell -ExecutionPolicy Bypass -File .\install.ps1 [opzioni]   (vedi -Aiuto)
param(
  [switch]$SenzaAvvio,
  [switch]$ConChat,
  [switch]$ConCodex,
  [switch]$ConAntigravity,
  [switch]$ConGeminiCli,
  [switch]$Controlla,
  [switch]$AggiungiAlPath,
  [switch]$Ferma,
  [switch]$Disinstalla,
  [switch]$Aiuto
)
$ErrorActionPreference = 'Stop'

$Porta = 47400

function Dire($testo) { Write-Host $testo -ForegroundColor Cyan }
function Avvisa($testo) { Write-Host $testo -ForegroundColor Yellow }
function Manca($cosa, $come) { Write-Host "Manca $cosa. $come" -ForegroundColor Red; exit 1 }

if ($Aiuto) {
  @'
Uso: .\install.ps1 [opzioni]

  -SenzaAvvio       non avvia il sito al login ne' ora; il sito parte da /cervello in Claude Code
  -AggiungiAlPath   aggiunge %USERPROFILE%\.local\bin al PATH dell'utente (mai a quello di sistema)
  -ConChat          registra anche il server MCP per la Chat di Claude Desktop (con copia di sicurezza della configurazione)
  -ConCodex         registra il cervello anche in OpenAI Codex (config.toml e AGENTS.md in %USERPROFILE%\.codex, con copia di sicurezza)
  -ConAntigravity   registra il cervello anche in Google Antigravity (%USERPROFILE%\.gemini\config\mcp_config.json e GEMINI.md)
  -ConGeminiCli     registra il cervello anche in Gemini CLI (%USERPROFILE%\.gemini\settings.json e GEMINI.md)
  -Controlla        verifica Codex, Antigravity, Gemini CLI e hcom (sola lettura) ed esce; non installa niente
  -Ferma            ferma il sito acceso da solo (porta 47400) ed esce; rilanciando l'installer riparte
  -Disinstalla      toglie avvio al login, comando autostrada-sito, sito acceso e plugin; il cervello (le tue note) non si tocca mai
  -Aiuto            questo testo

Le corse del sito non hanno cartelle da elencare su Windows (non c'e' il sandbox): vedi docs\INSTALLAZIONE.md.
'@ | Write-Host
  exit 0
}

if ([Environment]::OSVersion.Platform -ne 'Win32NT') { Manca 'Windows' 'Questo installer e'' per Windows; su Linux usa ./install.sh.' }

$qui = $PSScriptRoot
$home_ = [Environment]::GetFolderPath('UserProfile')
$cervello = if ($env:AUTOSTRADA_BRAIN) { $env:AUTOSTRADA_BRAIN } else { Join-Path $home_ '.claude\cervello' }
$bin = Join-Path $home_ '.local\bin'
$comando = Join-Path $bin 'autostrada-sito.cmd'
$cartellaAvvio = [Environment]::GetFolderPath('Startup')
$voceAvvio = Join-Path $cartellaAvvio 'autostrada-sito.vbs'
$server = Join-Path $qui 'mod\server\server.mjs'
$entra = Join-Path $qui 'mod\server\entra.mjs'
$sistema32 = Join-Path $env:SystemRoot 'System32'

# Un programma nativo: l'uscita come righe di testo e il codice di uscita. In Windows PowerShell 5.1 con
# $ErrorActionPreference = 'Stop' una riga su stderr (2>&1) diventa un errore che ferma lo script: qui no.
function Esegui([string]$programma, [string[]]$argomenti) {
  $prima = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try {
    $righe = & $programma @argomenti 2>&1 | ForEach-Object { "$_" }
    $codice = $LASTEXITCODE
  } finally {
    $ErrorActionPreference = $prima
  }
  return [pscustomobject]@{ Codice = $codice; Uscita = @($righe) }
}

function UltimaRiga($esito) { if ($esito.Uscita.Count -gt 0) { Write-Host $esito.Uscita[-1] } }

function SitoAcceso {
  $c = New-Object System.Net.Sockets.TcpClient
  try { $c.Connect('127.0.0.1', $Porta); return $true } catch { return $false } finally { $c.Close() }
}

function AttendiSito([bool]$acceso) {
  for ($i = 0; $i -lt 20; $i++) {
    if ((SitoAcceso) -eq $acceso) { return $true }
    Start-Sleep -Milliseconds 500
  }
  return $false
}

# Ferma solo chi ascolta sulla porta del sito ed e' un node che esegue il server.mjs di QUESTA installazione: mai un processo
# scelto per nome o per un PID scritto in un file (dopo un riavvio quel numero puo' essere di un altro programma).
function FermaSito {
  $fermato = $false
  $ascolti = @(Get-NetTCPConnection -LocalAddress 127.0.0.1 -LocalPort $Porta -State Listen -ErrorAction SilentlyContinue)
  foreach ($a in $ascolti) {
    $pid_ = $a.OwningProcess
    $proc = Get-CimInstance Win32_Process -Filter "ProcessId = $pid_" -ErrorAction SilentlyContinue
    if ($proc -and $proc.Name -ieq 'node.exe' -and $proc.CommandLine -and $proc.CommandLine.IndexOf($server, [StringComparison]::OrdinalIgnoreCase) -ge 0) {
      $esito = Esegui (Join-Path $sistema32 'taskkill.exe') @('/PID', "$pid_", '/T', '/F')
      if ($esito.Codice -eq 0) { $fermato = $true } else { Avvisa "Non riesco a fermare il sito (PID $pid_): $($esito.Uscita -join ' ')" }
    } else {
      Avvisa "La porta $Porta e' occupata da un programma che non e' il server.mjs di questa cartella (PID $pid_): non lo tocco."
    }
  }
  if ($fermato) { [void](AttendiSito $false) }
  return $fermato
}

function ContieneSegno($file, $segno) {
  return (Test-Path -LiteralPath $file) -and ((Get-Content -Raw -LiteralPath $file) -match [regex]::Escape($segno))
}

function PathUtenteContiene($dir) {
  $lista = [Environment]::GetEnvironmentVariable('Path', 'User')
  if (-not $lista) { return $false }
  foreach ($voce in ($lista -split ';')) {
    $voce = [Environment]::ExpandEnvironmentVariables($voce.Trim()).TrimEnd('\')
    if ($voce -ieq $dir.TrimEnd('\')) { return $true }
  }
  return $false
}

if ($Ferma) {
  Dire "Fermo il sito sulla porta $Porta"
  if (FermaSito) { Write-Host 'Fermato. Per riavviarlo rilancia .\install.ps1.' } else { Write-Host 'Nessun sito acceso da solo su quella porta.' }
  exit 0
}

$agenti = @()
if ($ConCodex) { $agenti += 'codex' }
if ($ConAntigravity) { $agenti += 'antigravity' }
if ($ConGeminiCli) { $agenti += 'gemini-cli' }
$chatMcp = Join-Path $qui 'mod\server\chat-mcp.ts'

if ($Controlla) {
  if (-not (Get-Command node -ErrorAction SilentlyContinue)) { Manca 'node' 'Serve Node 24 o piu'' recente (https://nodejs.org).' }
  & node $chatMcp --controlla
  exit $LASTEXITCODE
}

if ($Disinstalla) {
  Dire "Disinstallo autostrada (il cervello in $cervello resta)"
  [void](FermaSito)
  if (ContieneSegno $voceAvvio 'AUTOSTRADA_STANDALONE') { Remove-Item -Force -LiteralPath $voceAvvio }
  if (ContieneSegno $comando 'entra.mjs') { Remove-Item -Force -LiteralPath $comando }
  if (Get-Command claude -ErrorAction SilentlyContinue) {
    UltimaRiga (Esegui 'claude' @('plugin', 'uninstall', 'autostrada@autostrada'))
    UltimaRiga (Esegui 'claude' @('plugin', 'marketplace', 'remove', 'autostrada'))
  }
  Write-Host 'Fatto. Se avevi aggiunto la cartella .local\bin al PATH, toglila da "Modifica le variabili d''ambiente per l''account".'
  if (Get-Command node -ErrorAction SilentlyContinue) {
    if ($ConChat) { & node $chatMcp --installa --rimuovi }
    foreach ($a in $agenti) { & node $chatMcp --installa --target $a --istruzioni --rimuovi }
  }
  Write-Host 'Le registrazioni in Claude Desktop, Codex, Antigravity e Gemini CLI si tolgono con -ConChat / -ConCodex / -ConAntigravity / -ConGeminiCli insieme a -Disinstalla.'
  exit 0
}

if (-not (Get-Command node -ErrorAction SilentlyContinue)) { Manca 'node' 'Serve Node 24 o piu'' recente (https://nodejs.org).' }
$maggiore = [int](& node -p "process.versions.node.split('.')[0]")
if ($maggiore -lt 24) { Manca 'Node 24 o piu'' recente' "Hai la $(& node --version): il sito legge file .ts e usa node:sqlite." }
if (-not (Get-Command git -ErrorAction SilentlyContinue)) { Manca 'git' 'Serve per le copie isolate e per aggiornare autostrada (https://git-scm.com).' }
$programmaClaude = Get-Command claude -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $programmaClaude) { Manca 'Claude Code (comando claude)' 'Installalo da https://claude.com/claude-code e rilancia.' }
if ($programmaClaude.Source -notlike '*.exe') {
  Avvisa "Attenzione: claude e' $($programmaClaude.Source), non un .exe: il plugin funziona, ma le Corse del sito avviano solo claude.exe (installer nativo di Claude Code)."
}

# I percorsi finiscono in file letti da cmd e da wscript senza Unicode: lettere accentate e % non reggono.
if (-not $SenzaAvvio) {
  foreach ($p in $cervello, $home_, $cartellaAvvio) {
    if ($p -match '[^\x20-\x7E]' -or $p.Contains('%')) {
      Manca 'un percorso con soli caratteri semplici' "$p ha lettere accentate o %: sposta autostrada e il cervello in una cartella senza, oppure usa -SenzaAvvio."
    }
  }
}
if ($qui -match '[^\x20-\x7E]' -or $qui.Contains('%')) {
  Manca 'un percorso con soli caratteri semplici' "$qui ha lettere accentate o %: sposta autostrada in una cartella senza (il comando autostrada-sito la ricorda)."
}

$passi = if ($SenzaAvvio) { 4 } else { 5 }

Dire "1/$passi Sito"
if (-not (Test-Path (Join-Path $qui 'mod\server\ui\app.js'))) {
  if (-not (Get-Command npm -ErrorAction SilentlyContinue)) { Manca 'npm' 'L''interfaccia non e'' compilata e serve npm per farlo.' }
  Push-Location $qui
  try {
    & npm ci
    if ($LASTEXITCODE -ne 0) { Manca 'un npm ci riuscito' 'Guarda l''errore qui sopra.' }
    & npm run build
    if ($LASTEXITCODE -ne 0) { Manca 'una build riuscita' 'Guarda l''errore qui sopra.' }
  } finally { Pop-Location }
}
Write-Host 'Interfaccia pronta.'

Dire "2/$passi Cervello in $cervello"
foreach ($d in 'sistema', 'utente', 'progetti') { New-Item -ItemType Directory -Force -Path (Join-Path $cervello $d) | Out-Null }
Write-Host 'Cartella pronta. Le note e il resto li crea il plugin al primo avvio; non viene copiato niente da qui.'

Dire "3/$passi Plugin per Claude Code"
UltimaRiga (Esegui 'claude' @('plugin', 'marketplace', 'add', $qui))
UltimaRiga (Esegui 'claude' @('plugin', 'install', 'autostrada@autostrada'))

Dire "4/$passi Comando autostrada-sito"
New-Item -ItemType Directory -Force -Path $bin | Out-Null
$righeComando = @(
  '@echo off',
  'rem Generato da install.ps1 (autostrada). Per toglierlo: install.ps1 -Disinstalla.'
)
if ($SenzaAvvio) {
  $righeComando += 'if /i "%~1"=="--avvia" (echo Il sito non parte da solo: aprilo con /cervello in Claude Code, o rilancia install.ps1 senza -SenzaAvvio.& exit /b 1)'
} else {
  $righeComando += 'if /i "%~1"=="--avvia" goto avvia'
}
$righeComando += "node `"$entra`" %*"
if (-not $SenzaAvvio) {
  $righeComando += 'exit /b %errorlevel%'
  $righeComando += ':avvia'
  $righeComando += "wscript.exe //nologo `"$voceAvvio`""
}
[System.IO.File]::WriteAllText($comando, (($righeComando -join "`r`n") + "`r`n"), [System.Text.Encoding]::ASCII)
Write-Host "Creato $comando"
if (-not (PathUtenteContiene $bin)) {
  if ($AggiungiAlPath) {
    $chiave = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment')
    try {
      $attuale = [string]$chiave.GetValue('Path', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
      $tipo = if ($attuale) { $chiave.GetValueKind('Path') } else { [Microsoft.Win32.RegistryValueKind]::ExpandString }
      $nuovo = if ($attuale) { $attuale.TrimEnd(';') + ';' + $bin } else { $bin }
      $chiave.SetValue('Path', $nuovo, $tipo)
    } finally { $chiave.Close() }
    # Impostare e togliere una variabile d'appoggio fa avvisare Windows che l'ambiente e' cambiato.
    [Environment]::SetEnvironmentVariable('AUTOSTRADA_NOTIFICA', '1', 'User')
    [Environment]::SetEnvironmentVariable('AUTOSTRADA_NOTIFICA', $null, 'User')
    $env:Path = $env:Path.TrimEnd(';') + ';' + $bin
    Write-Host "Aggiunto $bin al PATH dell'utente: i terminali gia' aperti vanno richiusi e riaperti."
  } else {
    Avvisa "Attenzione: $bin non e' nel PATH. Rilancia con -AggiungiAlPath per aggiungerlo (solo al PATH dell'utente), oppure usa il percorso intero: $comando"
  }
}

if (-not $SenzaAvvio) {
  Dire "5/$passi Sito sempre acceso su 127.0.0.1:$Porta (si avvia al login)"
  $nodeExe = Get-Command node -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
  $nodeComando = if ($nodeExe -and $nodeExe.Source -like '*.exe') { $nodeExe.Source } else { 'node' }
  if ($nodeComando -match '[^\x20-\x7E]') { Manca 'un percorso di node con soli caratteri semplici' "$nodeComando ha lettere accentate: usa -SenzaAvvio." }
  function Vbs([string]$valore) { return '"' + $valore.Replace('"', '""') + '"' }
  $righeAvvio = @(
    "' Generato da install.ps1 (autostrada): avvia il sito al login, senza finestra. Per toglierlo: install.ps1 -Disinstalla.",
    'Set sh = CreateObject("WScript.Shell")',
    'Set amb = sh.Environment("Process")',
    'amb("AUTOSTRADA_STANDALONE") = "1"',
    "amb(`"AUTOSTRADA_PORT`") = `"$Porta`"",
    ('amb("AUTOSTRADA_BRAIN") = ' + (Vbs $cervello)),
    ('amb("AUTOSTRADA_CLAUDE") = ' + (Vbs (Join-Path $home_ '.claude'))),
    ('sh.Run ' + (Vbs ('"' + $nodeComando + '" "' + $server + '"')) + ', 0, False')
  )
  New-Item -ItemType Directory -Force -Path $cartellaAvvio | Out-Null
  [System.IO.File]::WriteAllText($voceAvvio, (($righeAvvio -join "`r`n") + "`r`n"), [System.Text.Encoding]::ASCII)
  Write-Host "Creato $voceAvvio"
  [void](FermaSito)
  $avvio = Start-Process -FilePath (Join-Path $sistema32 'wscript.exe') -ArgumentList '//nologo', "`"$voceAvvio`"" -Wait -PassThru
  if ($avvio.ExitCode -ne 0) {
    Avvisa "wscript non ha avviato il sito (codice $($avvio.ExitCode)). Per provarlo a mano: `$env:AUTOSTRADA_STANDALONE='1'; node `"$server`""
  } elseif (AttendiSito $true) {
    Write-Host "Il sito e' acceso su http://127.0.0.1:$Porta/"
  } else {
    Avvisa "Il sito non risponde sulla porta $Porta. Per vedere l'errore avvialo a mano da un terminale: `$env:AUTOSTRADA_STANDALONE='1'; `$env:AUTOSTRADA_BRAIN='$cervello'; `$env:AUTOSTRADA_CLAUDE='$(Join-Path $home_ '.claude')'; node `"$server`""
  }
} else {
  Dire 'Avvio del sito saltato (-SenzaAvvio)'
}

if ($ConChat) {
  Dire 'Chat di Claude Desktop'
  & node (Join-Path $qui 'mod\server\chat-mcp.ts') --installa
  if ($LASTEXITCODE -ne 0) { Manca 'una registrazione della Chat riuscita' 'Guarda l''errore qui sopra.' }
  Write-Host 'Chiudi del tutto Claude Desktop e riaprilo.'
}

foreach ($a in $agenti) {
  Dire "Agente: $a"
  & node $chatMcp --installa --target $a --istruzioni
  if ($LASTEXITCODE -ne 0) { Manca "una registrazione in $a riuscita" 'Guarda l''errore qui sopra.' }
}
if ($agenti.Count -gt 0) { Write-Host 'Per controllare: .\install.ps1 -Controlla' }

@"

Fatto. Prossimi passi:
  - Apri il sito:             autostrada-sito        (stampa il link con --stampa; se spento: autostrada-sito --avvia)
  - In Claude Code:           /cervello
  - Piano Pro nelle Corse:    `$env:CLAUDE_CONFIG_DIR = "`$HOME\.config\autostrada\claude\abbonamento"; claude auth login
  - Corse su Windows: non c'e' il sandbox. Si accendono solo dal sito (Corse > Lavora senza sandbox): leggi prima docs\INSTALLAZIONE.md
  - Per fermare il sito:      .\install.ps1 -Ferma        Per togliere tutto: .\install.ps1 -Disinstalla
"@ | Write-Host

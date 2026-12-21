# Installazione

Linux e Windows. Requisiti: **Node 24+**, **git**, **Claude Code** (comando `claude`). Il resto è facoltativo.

| | Linux / WSL2 (`install.sh`) | Windows nativo (`install.ps1`) |
|---|---|---|
| Plugin, cervello, note pertinenti nei prompt | sì | sì |
| Sito da `/cervello` (vive quanto la sessione) | sì | sì |
| Chat di Claude Desktop (`--con-chat` / `-ConChat`) | sì | sì |
| Sito sempre acceso | `systemd --user` | collegamento in *Esecuzione automatica* (`shell:startup`), senza finestra |
| Comando `autostrada-sito` | link in `~/.local/bin` | `autostrada-sito.cmd` in `%USERPROFILE%\.local\bin` |
| Canali privati (codici, sessioni, approvazioni) | socket Unix 600 | named pipe con token (file privato con `icacls`) |
| Corse, copie isolate, Approvazioni, Controlli, Correzione, Piano dei compiti | sì, nel sandbox di Claude Code | sì, ma **senza sandbox** e solo con il tuo consenso esplicito (vedi sotto) |
| Provato su | Linux vero | solo su un Windows finto nei test; **mai su un Windows vero** |

Per le Corse col sandbox su Windows resta WSL2: lancia `./install.sh` lì dentro.

## Windows (PowerShell)

```
git clone https://github.com/mrdragon1-code/autostrada.git
cd autostrada
powershell -ExecutionPolicy Bypass -File .\install.ps1
```

Scritto per Windows PowerShell 5.1 e per PowerShell 7 (sintassi controllata, esecuzione mai provata su Windows). Lo script, in ordine:

1. controlla Node 24+, git e `claude`, e compila l'interfaccia se manca (`npm ci` e `npm run build`);
2. prepara il cervello `%USERPROFILE%\.claude\cervello` (vuoto: note e memoria le crea il plugin);
3. registra il plugin (`claude plugin marketplace add`, `claude plugin install autostrada@autostrada`);
4. crea `%USERPROFILE%\.local\bin\autostrada-sito.cmd`, che lancia `node "<repo>\mod\server\entra.mjs"`;
5. scrive `autostrada-sito.vbs` nella cartella *Esecuzione automatica* (`shell:startup`) e avvia subito il sito su `127.0.0.1:47400`. Il file imposta `AUTOSTRADA_STANDALONE`, `AUTOSTRADA_PORT`, `AUTOSTRADA_BRAIN` e `AUTOSTRADA_CLAUDE` e lancia `node server.mjs` con la finestra nascosta (`wscript`); non contiene segreti.

Si può rilanciare: ogni passo controlla cosa c'è già e il sito si riavvia. Non tocca `opencode.json` né altri file di altri programmi e non scrive niente in `HKLM` né nel PATH di sistema.

| Opzione | Effetto |
|---|---|
| `-SenzaAvvio` | niente sito sempre acceso (né avvio al login): il sito parte da `/cervello` su una porta casuale, senza Corse, Approvazioni, Controlli |
| `-AggiungiAlPath` | aggiunge `%USERPROFILE%\.local\bin` al PATH **dell'utente** (mai a quello di sistema). Senza, l'installer avvisa e dà il percorso intero. Va riaperto il terminale |
| `-ConChat` | registra la Chat di Claude Desktop (copia di sicurezza della configurazione); poi chiudi del tutto l'app e riaprila |
| `-Ferma` | ferma il sito acceso da solo; per farlo ripartire rilancia l'installer (o `autostrada-sito --avvia`) |
| `-Disinstalla` | ferma il sito, toglie avvio al login, comando e plugin; **il cervello resta**; il PATH non si tocca |
| `-Aiuto` | l'elenco delle opzioni |

Non c'è `-Progetti`: su Windows non c'è il sandbox, quindi non ci sono cartelle da elencare per le Corse.

**Fermare il sito.** `-Ferma` ferma solo chi ascolta su `127.0.0.1:47400` ed è `node.exe` con il `server.mjs` di questa cartella nella riga di comando (se hai spostato autostrada, il sito avviato dalla vecchia cartella non lo riconosce e non lo tocca: fermalo a mano; mai un processo scelto per nome o per un PID salvato in un file, che dopo un riavvio potrebbe essere di un altro programma) e lo toglie con `taskkill /PID <n> /T /F`. A mano: `Get-NetTCPConnection -LocalPort 47400 -State Listen`, poi `taskkill /PID <OwningProcess> /T /F`.

**Percorsi.** I file che scrive l'installer (`.cmd` e `.vbs`) sono ASCII, perché `cmd` e `wscript` non leggono Unicode: se la cartella di autostrada, il cervello o la tua cartella utente hanno lettere accentate o `%`, l'installer lo dice e si ferma (usa `-SenzaAvvio` o sposta la cartella). Gli spazi vanno bene.

### Windows: cosa c'è da sapere

- **Le Corse non hanno il sandbox.** Il sandbox di Claude Code su Windows nativo non esiste. Le Corse, le copie isolate e il resto partono solo se accendi **Corse → Lavora senza sandbox** nel sito (file `<cervello>\sistema\corse.json`, spento per scelta predefinita). I comandi possono leggere e scrivere ovunque nel tuo profilo: ogni comando e ogni modifica chiede il consenso in Approvazioni, ma nessun confine lo impone. Per un confine vero usa WSL2.
- **Il piano Pro** si collega una volta: `$env:CLAUDE_CONFIG_DIR = "$HOME\.config\autostrada\claude\abbonamento"; claude auth login`. Le Corse avviano `claude.exe` (installer nativo): un `claude.cmd` di npm non basta.
- **Se il sito non parte** al login non c'è nessun registro: provalo a mano in un terminale con le stesse variabili (l'installer ne stampa il comando) e guarda l'errore. Se `wscript` è disattivato da un criterio aziendale, l'avvio al login non funziona: usa `-SenzaAvvio`.
- **Un altro utente del computer.** Le named pipe di Windows possono essere aperte da altri utenti locali: i canali privati chiedono per questo un token. Resta un rischio noto, descritto in [FUNZIONAMENTO](FUNZIONAMENTO.md#linux-e-windows) (*Rischio noto*): se il sito non gira, un altro utente locale potrebbe prenotare la pipe prima di lui. L'avvio al login lo riduce; su un computer con più utenti non fidati usa WSL2.
- **Mai provato su un Windows vero.** L'elenco di quello che non è verificato è in [FUNZIONAMENTO](FUNZIONAMENTO.md#non-verificato-su-un-windows-vero). Se lo provi, apri una issue con l'esito (anche «va tutto bene»): versione di Windows e di PowerShell, cosa ha funzionato e cosa no.

## Linux (e WSL2)

```
git clone https://github.com/mrdragon1-code/autostrada.git
cd autostrada
./install.sh
```

Lo script, in ordine:

1. controlla Node, git e `claude`;
2. prepara la cartella del cervello `~/.claude/cervello` (vuota: note e memoria le crea il plugin);
3. registra il plugin: `claude plugin marketplace add` e `claude plugin install autostrada@autostrada`;
4. mette il comando `autostrada-sito` in `~/.local/bin`;
5. installa e avvia l'unità `systemd --user` `autostrada-sito` (sito su `127.0.0.1:47400`).

Si può rilanciare senza danni. Non tocca `opencode.json` né altri file di altri programmi.

### Opzioni

| Opzione | Effetto |
|---|---|
| `--senza-servizio` | niente servizio: il sito parte da `/cervello` su una porta casuale (senza Corse, Approvazioni, Controlli) |
| `--progetti DIR` | cartella dei tuoi progetti dove le corse possono scrivere (si ripete; di base `~/progetti` e `~/Progetti`) |
| `--con-chat` | registra anche il server MCP per la Chat di Claude Desktop (copia di sicurezza di `claude_desktop_config.json`); poi chiudi del tutto l'app e riaprila |
| `--disinstalla` | toglie plugin, servizio e comando; **il cervello resta** |

## Dopo l'installazione

```
autostrada-sito          # apre il sito (il link vale una volta e 5 minuti)
autostrada-sito --stampa # lo stampa soltanto
```

In Claude Code: `/cervello`.

**Piano Pro per le Corse** (facoltativo, un login una volta):

```
CLAUDE_CONFIG_DIR=~/.config/autostrada/claude/abbonamento claude auth login
```

Le chiavi API (`api:<nome>`, `pizzarouter`, `provider:<nome>`) si mettono in `~/.config/opencode/secrets/` con permessi 600: vedi *Corse* nel README. Mai nel repository.

## Facoltativo: Codex, Antigravity, Gemini CLI, hcom

- **Codex / Antigravity / Gemini CLI**: `./install.sh --con-codex --con-antigravity --con-gemini-cli` (Windows: `-ConCodex -ConAntigravity -ConGeminiCli`). Scrive nei loro file di configurazione, con copia di sicurezza, solo ciò che è nostro; la cartella del programma deve esistere già (avvialo prima una volta). Prima di scrivere si può provare con `node mod/server/chat-mcp.ts --installa --target codex --istruzioni --simula`; `./install.sh --controlla` (Windows: `-Controlla`) verifica senza scrivere. Per toglierlo: la stessa opzione insieme a `--disinstalla`.
- **hcom**: non lo installa autostrada: guarda [HCOM.md](HCOM.md).
- Non verificato su Windows con i programmi veri.

## Facoltativo: opencode, OpenClaw, Obsidian

- **opencode**: registra la cartella `opencode/` in `plugins` di `opencode.json` (e, per aprire il sito dalla TUI, in `cli.json`): vedi la sezione *opencode* del README.
- **OpenClaw**: `openclaw plugins install --link <percorso>/openclaw --force --accept-capabilities`.
- **Obsidian**: crea `~/.claude/cervello/sistema/obsidian.json` con `{ "vault": ["~/Documenti/Obsidian Vault"] }`. Senza il file non si legge nessun vault.

## Senza lo script

```
claude plugin marketplace add /percorso/di/autostrada
claude plugin install autostrada@autostrada
```

Per provarla senza installarla: `claude --plugin-dir ./mod`.

## Aggiornare

```
cd autostrada && git pull
claude plugin marketplace update autostrada
systemctl --user restart autostrada-sito
```

Se hai spostato la cartella, rilancia `./install.sh` (rifà il comando e l'unità con il percorso nuovo; con `--con-chat` anche la voce della Chat).

Su Windows: `git pull`, `claude plugin marketplace update autostrada`, poi `.\install.ps1` (rifà il comando e il collegamento con il percorso di adesso e riavvia il sito).

## Se qualcosa non va

- Il sito non parte: `journalctl --user -u autostrada-sito -e`.
- «Il sito non è acceso»: `systemctl --user start autostrada-sito`.
- Le corse non scrivono nel progetto: la cartella non è tra quelle di `--progetti` (rilancia l'installer).
- Windows, «Il sito non è acceso»: `autostrada-sito --avvia` (oppure `.\install.ps1`).

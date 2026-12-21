# Installazione

Linux (completo) e Windows (plugin, cervello e sito da `/cervello`). Requisiti: **Node 24+**, **git**, **Claude Code** (comando `claude`). Il resto è facoltativo.

| | Linux / WSL2 (`install.sh`) | Windows nativo (`install.ps1`) |
|---|---|---|
| Plugin, cervello, note pertinenti nei prompt | sì | sì |
| Sito da `/cervello` (vive quanto la sessione) | sì | sì |
| Chat di Claude Desktop (`--con-chat` / `-ConChat`) | sì | sì |
| Sito sempre acceso (systemd), `autostrada-sito` | sì | no |
| Corse, copie isolate, Approvazioni, Controlli, Correzione, Piano dei compiti | sì | solo con la modalità *senza sandbox* (Corse): il sandbox di Claude Code su Windows non esiste; non verificato su Windows vero (vedi README, Corse → Windows) |

Su Windows, per avere tutto, installa WSL2 e lancia `./install.sh` lì dentro.

## Windows (PowerShell)

```
git clone https://github.com/mrdragon1-code/autostrada.git
cd autostrada
powershell -ExecutionPolicy Bypass -File .\install.ps1
```

Opzioni: `-ConChat` (registra la Chat di Claude Desktop, con copia di sicurezza della configurazione), `-Disinstalla` (toglie il plugin; il cervello resta). Controlla Node, git e `claude`, prepara il cervello e registra il plugin; poi apri il sito con `/cervello` in Claude Code. Il cervello sta in `%USERPROFILE%\.claude\cervello`. Non provato su una macchina Windows vera.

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

## Se qualcosa non va

- Il sito non parte: `journalctl --user -u autostrada-sito -e`.
- «Il sito non è acceso»: `systemctl --user start autostrada-sito`.
- Le corse non scrivono nel progetto: la cartella non è tra quelle di `--progetti` (rilancia l'installer).

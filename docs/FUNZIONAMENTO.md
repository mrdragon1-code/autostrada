# Come funziona autostrada

Autostrada è un cervello condiviso per Claude Code (e, in parte, per opencode, OpenClaw e la Chat di Claude Desktop): una cartella di file Markdown, un plugin che la tiene aggiornata e porta nei prompt le note giuste, e un sito locale per guardarla e governarla.

Questo documento spiega le parti e come parlano tra loro. Per i dettagli di ogni funzione c'è il [README](../README.md); per installare, [INSTALLAZIONE](INSTALLAZIONE.md).

## Le tre parti

```
                 ┌──────────────────────────────┐
  Claude Code ──▶│ mod/hooks   (plugin)         │──▶ legge e scrive il cervello
  (ogni prompt)  │ raccolta · note pertinenti   │
                 └───────┬──────────────────────┘
                         │ socket privato (600)
                 ┌───────▼──────────────────────┐
  Browser ◀─────▶│ mod/server  (sito locale)    │──▶ corse, copie isolate, approvazioni,
  127.0.0.1:47400│ API + interfaccia web/       │    storico, controlli, correzioni
                 └───────▲──────────────────────┘
                         │ file di eventi (.eventi/*.jsonl)
         opencode/  e  openclaw/  (plugin osservatori)
```

1. **Il cervello** (`~/.claude/cervello`, solo file). È la fonte di verità. Si apre anche in Obsidian.
2. **La mod** (`mod/hooks`, plugin di Claude Code). Gira dentro Claude Code: ricopia la memoria, aggiunge le note al prompt, salva i piani.
3. **Il sito** (`mod/server` + `web`). Un server Node senza dipendenze, solo su `127.0.0.1`, con un'interfaccia React compilata in `mod/server/ui`.

I plugin `opencode/` e `openclaw/` sono osservatori: portano il cervello in opencode e mandano gli eventi all'Ufficio. L'MCP `mod/server/chat-mcp.ts` collega la Chat di Claude Desktop e, con `--target`, Codex, Antigravity e Gemini CLI (`integrazioni.ts` scrive nei loro file solo un blocco nostro, con copia di sicurezza; `AUTOSTRADA_CLIENT` dice al server chi lo ha avviato e toglie `diario_salva` agli agenti di codice).

## Il cervello

```
cervello/
  LEGGIMI.md
  sistema/        prompt.md (istruzioni aggiunte a ogni sessione), agenti.json, regole-errori.json,
                  obsidian.json, biblioteca/ (scaffali), sessioni.json (indice derivato)
  utente/         note valide in tutti i progetti
  progetti/<nome>/
    progetto.md   scheda: cartella, stato, priorità, tag, ultima attività
    memoria/      copia automatica della memoria di Claude Code (non modificarla: viene riscritta)
    note/         note tue o di Claude, con frontmatter `name` e `description`
    piani/        i piani approvati in Plan Mode, con la data
  chat/           riassunti delle conversazioni della Chat di Claude Desktop
  .eventi/ .storico/ .cestino/   dati di lavoro del sito (eventi, corse, correzioni, cestino)
```

Le note sono un grafo: i `[[collegamenti]]` si leggono come in Obsidian (percorso, nome del file o titolo). Prima di ogni copia i segreti riconoscibili (chiavi, token, password) diventano `[REDATTO]`.

**Il repository non contiene nessun cervello**: né note, né memoria, né piani, né chat. La mod crea da sola la cartella vuota al primo avvio.

## La mod: cosa fa a ogni passo

- **All'avvio e ogni 30 secondi**: crea la struttura mancante, copia in `memoria/` le note nuove o cambiate, aggiorna la scheda del progetto.
- **A ogni prompt di una persona**: sceglie al più circa 1.500 caratteri di note pertinenti (parole in comune; nessun modello, nessun token spesso per cercarle) e li aggiunge al contesto, senza ripeterli nella stessa conversazione. Sotto le note compaiono fino a 5 puntatori a note collegate (grafo: link scritti, titoli nominati, file in comune, argomenti simili; classifica PageRank personalizzata). I subagent `pianificatore` e `revisore` ricevono le stesse note.
- **Quando approvi un piano**: una copia datata va in `piani/`.
- **Comando `/cervello`**: apre il sito. **`/impara <skill>`**: propone una versione migliorata di una tua skill, con una sola chiamata al modello e la tua approvazione.
- **Protezioni**: Claude non può scrivere nello store del plugin.

Il collegamento tra note si rinforza quando Claude apre un puntatore (due ricordi usati insieme): nello store restano solo coppie di percorsi e un numero che dimezza ogni 30 giorni.

## Il sito

Parte in due modi:

- **Acceso da solo** (consigliato): servizio `systemd --user` `autostrada-sito` (su Windows, un avvio al login: vedi *Linux e Windows*), porta fissa **47400**, `AUTOSTRADA_STANDALONE=1`. Le sessioni di Claude Code si collegano al suo canale (`autostrada.sock.mod`) e usano la stessa porta. Solo in questo modo sono attive le **Corse**, le **copie isolate**, le **Approvazioni** e i **Controlli**.
- **Da `/cervello`**: se il servizio è spento, la mod avvia un sito suo su una porta casuale, che vive quanto la sessione.

### Entrare

Il sito ascolta solo su `127.0.0.1`. Si entra con un link monouso (5 minuti) che si scambia con un cookie `HttpOnly; SameSite=Strict` valido 12 ore. Il comando `autostrada-sito` chiede il link al socket privato (permessi 600) e lo apre nel browser; con `--stampa` lo stampa soltanto. Host e Origin sono controllati, la CSP è stretta.

### Pagine

Panoramica, Progetti (schede, Controlli, Correzione degli errori, Piano dei compiti), Note, Grafo, Biblioteca (scaffali delle note di Obsidian), Prompt di sistema, Agenti e **Ufficio** (una scrivania per agente, da Claude Code, opencode o OpenClaw), Corse (storico e costi, copie isolate), Approvazioni, Salute (regole di rilevamento), Skill, MCP, Idee.

### Corse: Claude Code lanciato dal sito

`claude -p` parte in un sandbox (cartella del progetto e le sue note, rete spenta) con un ambiente costruito da zero. Ogni profilo (`abbonamento`, `pizzarouter`, `api:<nome>`, `provider:<nome>`) ha le sue credenziali in una cartella a parte: non si mescolano mai. Ciò che non è già permesso arriva in **Approvazioni**; senza risposta entro due minuti la risposta è no. Le corse hanno limiti di turni, spesa e tempo, e possono lavorare su una **copia isolata** dei file (ramo `autostrada/<id>` da tenere o scartare). Su Windows nativo il sandbox non esiste: le corse partono solo con l'opt-in *senza sandbox* (`<cervello>/sistema/corse.json`), vedi *Sicurezza in breve*.

### Il ciclo di miglioramento

1. Ogni corsa finita lascia metadati nello storico (mai testo né percorsi).
2. Dallo storico il sito ricava **proposte** per gli agenti (turni o spesa finiti, troppe corse fallite, costo anomalo), con soglie modificabili.
3. **Consenti e applica** cambia solo una voce (turni, spesa o ragionamento), calcolata dal server, annullabile.
4. I **Controlli** (`test`, `typecheck`, `lint` dal `package.json`) li esegue l'agente `verificatore`, senza permessi di scrittura. L'esito che non si può provare vale «non verificato», mai «ok».
5. La **Correzione degli errori** fa lavorare il `correttore` in una copia isolata e il `verificatore` la ricontrolla, fino a risolto, a fine tentativi o a tetto di spesa. Nessuna unione automatica: decidi tu.
6. Il **Piano dei compiti** esegue, uno alla volta e in una sola copia isolata, un elenco di compiti (agenti o verifiche) che scrivi tu o che l'`orchestratore` propone come bozza (propone soltanto: salvi ed esegui tu). Ogni compito riceve solo le note del progetto che indichi; si ferma al primo intoppo (stop, tetto di spesa, verifica non «ok», script dei controlli cambiato). Nessuna unione automatica.

Regola di sicurezza fissa: nessuna correzione automatica tocca strumenti, permessi, profilo o backend.

## Linux e Windows

Quello che cambia tra i due sistemi sta in un posto solo, `mod/server/piattaforma.ts`: cartelle, percorsi, permessi privati, processi, programmi da trovare, apertura del browser. Il resto del codice chiede lì e non guarda `process.platform`. Su Linux ogni funzione fa quello che il codice faceva da sé; su Windows usa le cartelle di sistema (`%LOCALAPPDATA%`, `%APPDATA%`), `icacls` e `taskkill`, sempre con il percorso intero in `System32` e con argomenti separati, mai con una shell. I test provano Windows su Linux con un sistema finto (sistema, ambiente, file e comandi passati dall'esterno).

- **Canali.** I tre canali privati (codici d'ingresso, sessioni di Claude Code, approvazioni delle corse) su Linux sono socket Unix con permessi 600 in `XDG_RUNTIME_DIR`. Su Windows sono named pipe `\\.\pipe\autostrada-<utente>-<nome>`, la cui DACL di default dà lettura a tutti.
- **Token.** Per questo, su Windows, ogni connessione deve cominciare con una riga con un token di sessione: il sito lo genera a ogni avvio (32 byte casuali) e lo scrive in un file privato (`autostrada-<nome>.token`, in una cartella di `%LOCALAPPDATA%\autostrada\run` ristretta con `icacls` al tuo utente, a SYSTEM e agli amministratori). Chi non lo mostra entro 3 secondi viene chiuso. Su Linux non serve (`AUTOSTRADA_CANALE_TOKEN=1` lo accende per le prove).
- **Permessi privati.** `chmod 600` su Linux; su Windows `icacls /inheritance:r /grant:r`, e chi legge verifica che nell'ACL ci siano solo l'utente, SYSTEM e gli amministratori. Se non si riesce a stringere o a verificare, il file si rifiuta o si toglie: mai «forse va bene».
- **Corse senza sandbox.** Il sandbox di Claude Code non esiste su Windows nativo, quindi le corse partono solo con l'opt-in *Corse → Lavora senza sandbox* (`<cervello>/sistema/corse.json`, 0600, spento per scelta predefinita; su Linux ignorato, il sandbox non si spegne mai). Le regole di permesso, l'hook delle approvazioni e la forma esatta delle impostazioni sono in *Sicurezza in breve* e nel README (*Corse → Windows*).
- **Avvio.** Linux: `install.sh` installa l'unità `systemd --user` e un link `autostrada-sito` in `~/.local/bin`. Windows: `install.ps1` scrive `autostrada-sito.vbs` nella cartella *Esecuzione automatica* (`shell:startup`), che imposta le variabili (`AUTOSTRADA_STANDALONE`, `AUTOSTRADA_PORT`, `AUTOSTRADA_BRAIN`, `AUTOSTRADA_CLAUDE`) e lancia `node server.mjs` con la finestra nascosta, e `autostrada-sito.cmd` in `%USERPROFILE%\.local\bin`, che lancia `node entra.mjs`. Dal plugin di opencode, che non può avviare un `.cmd` senza shell, il link lo chiede `node entra.mjs` direttamente. Il sito si ferma con `install.ps1 -Ferma` (`taskkill /T /F` sul solo processo che ascolta la porta 47400 ed è `node` con il `server.mjs` di questa cartella).

### Rischio noto su Windows: la pipe prenotata

Su Linux il socket sta in una cartella tua e il kernel garantisce che sia tuo. Su Windows il nome di una named pipe è condiviso da tutti gli utenti del computer: se il sito non gira, un altro utente locale può creare per primo la pipe con lo stesso nome e restare in ascolto. Che cosa ottiene e che cosa no:

- **Il token non si ruba.** Alla chiusura normale il sito toglie il suo file del token e i client, senza file, non si collegano nemmeno. Dopo una chiusura brusca (un crash, o `taskkill /F` come fa `install.ps1 -Ferma`) il file resta: il client lo legge e lo manda a chi tiene la pipe. È il token dell'ultimo avvio, che a ogni avvio cambia, quindi non apre niente.
- **Dati falsi.** Un finto server può però rispondere a `autostrada-sito` (un codice e una porta a sua scelta: il comando controlla solo che siano una porta valida e un testo, non che il sito sia quello vero, e apre sempre `127.0.0.1`) e al ponte `/cervello` delle sessioni di Claude Code. Non c'è ancora una **prova reciproca del token**: il client prova al server di conoscerlo, il server non prova niente al client.
- **Mitigazioni oggi.** Restringono la finestra, non la chiudono: l'avvio al login accende il sito (e prenota la pipe) appena entri, ma un altro utente già collegato può arrivare prima; l'installer controlla che il sito risponda dopo l'avvio e, se non risponde, lo dice; `autostrada-sito` apre sempre e soltanto `127.0.0.1` e rifiuta una risposta lunga o mal formata.
- **Da fare:** una prova del token anche da parte del server (una risposta firmata con il token, verificata dal client prima di fidarsi). Su un computer con più utenti non fidati, per ora usa WSL2.

### Non verificato su un Windows vero

Tutto quello che segue è scritto seguendo la documentazione di Windows e di Claude Code e provato solo su un Windows finto (sistema e comandi simulati), mai su una macchina Windows vera. Dillo a chi lo prova.

- **`icacls` reale**: il formato dell'uscita (anche nelle lingue diverse dall'italiano e dall'inglese: i nomi di «Administrators» e «SYSTEM» tradotti), il rifiuto dei permessi larghi, le ACL ereditate.
- **Named pipe reali**: l'ascolto e il blocco di un secondo sito sullo stesso nome, la chiusura di chi non mostra il token, l'errore se un altro utente tiene già la pipe.
- **`taskkill`**: l'albero di processi di una corsa fermata, e `install.ps1 -Ferma` (trovare il processo dalla porta con `Get-NetTCPConnection` e dalla riga di comando con `Get-CimInstance`).
- **`apiKeyHelper` con `cmd`**: la chiave passata con `type "<file>"`, con i percorsi con spazi.
- **Regole Read/Edit `//c/…`**: la forma dei percorsi di Windows nelle regole di permesso di Claude Code.
- **La forma exec degli hook**: `command` più `args` senza shell per l'hook delle approvazioni.
- **I nomi degli strumenti**: `PowerShell` e le regole gemelle di Bash; il confronto dei pattern con `*` al posto dei separatori; `CLAUDE_CODE_GIT_BASH_PATH` se Git Bash non è nel percorso standard.
- **L'avvio al login**: il file `.vbs` in *Esecuzione automatica* (con `wscript` e le sue restrizioni aziendali), l'avvio immediato di `install.ps1`, `autostrada-sito.cmd` (compreso `--avvia`) e l'aggiunta al PATH dell'utente.
- **`install.ps1`** in Windows PowerShell 5.1 e in PowerShell 7: la sintassi e le regole di PSScriptAnalyzer sono controllate, l'esecuzione no.
- **I test su Windows**: una parte presuppone Linux (permessi 0o600, FIFO, socket Unix, script `#!/bin/sh`, un `claude` finto con shebang) e si salta da sola su `win32`; il resto non è mai stato eseguito su Windows, e la CI ci prova (`.github/workflows/ci.yml`) senza ancora bloccare.

Se lo provi su Windows, **apri una issue** su GitHub con l'esito, anche se va tutto bene: versione di Windows e di PowerShell, cosa hai provato (installazione, `autostrada-sito`, una corsa, la Chat) e cosa non ha funzionato, con il messaggio che hai visto. Niente chiavi né percorsi privati nel testo.

## Sicurezza in breve

- Solo locale, solo `127.0.0.1`, socket con permessi 600 (su Windows named pipe con token, vedi *Linux e Windows*), un solo sito per socket.
- Nessuna chiave nel repository né nei file del cervello: le chiavi stanno in `~/.config/opencode/secrets/` (permessi 600) e passano ai processi con `apiKeyHelper`, mai negli argomenti o nell'ambiente.
- Il sandbox riduce i danni; il cancello vero è la tua approvazione.
- Windows: senza sandbox. Con l'opt-in **Corse → Lavora senza sandbox** (`<cervello>/sistema/corse.json`, 0600, spento per scelta predefinita; ignorato su Linux, dove il sandbox non si spegne mai) i comandi possono leggere e scrivere ovunque nel profilo: ogni comando e ogni modifica chiede il consenso in Approvazioni, ma nessun confine lo impone. Il sito non scrive il blocco `sandbox`, nega ai percorsi privati Read/Edit e le regole Bash/PowerShell gemelle, mette `ask` su ogni strumento che scrive, esegue comandi o va in rete, e segna la corsa «senza sandbox» nello storico. Verificato con prove su un Windows finto: le impostazioni generate, il rifiuto senza consenso, l'identità di quelle di Linux. **Non verificato su un Windows vero:** le regole di percorso `//c/…`, il matching dei pattern dei comandi, l'hook senza shell, `apiKeyHelper` via `cmd`, i nomi degli strumenti PowerShell.
- Redazione dei segreti: riduce il rischio, non lo elimina (vedi *Limiti* nel README).

## Sviluppo

```
npm ci
npm test             # claude plugin test mod + node --test "test/*.test.mjs"
npm run typecheck:server && npm run typecheck:web
npm run build        # interfaccia in mod/server/ui
npm run test:opencode   # serve bun
npm run test:e2e        # Playwright (dopo la build)
```

Requisiti: Node 24 o più recente (file `.ts` letti direttamente e `node:sqlite`), git, Claude Code. Per opencode serve `bun` solo per i test.

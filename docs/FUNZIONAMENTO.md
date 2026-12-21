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

I plugin `opencode/` e `openclaw/` sono osservatori: portano il cervello in opencode e mandano gli eventi all'Ufficio. L'MCP `mod/server/chat-mcp.ts` collega la Chat di Claude Desktop.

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

- **Acceso da solo** (consigliato): servizio `systemd --user` `autostrada-sito`, porta fissa **47400**, `AUTOSTRADA_STANDALONE=1`. Le sessioni di Claude Code si collegano al suo socket (`autostrada.sock.mod`) e usano la stessa porta. Solo in questo modo sono attive le **Corse**, le **copie isolate**, le **Approvazioni** e i **Controlli**.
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

## Sicurezza in breve

- Solo locale, solo `127.0.0.1`, socket con permessi 600, un solo sito per socket.
- Nessuna chiave nel repository né nei file del cervello: le chiavi stanno in `~/.config/opencode/secrets/` (permessi 600) e passano ai processi con `apiKeyHelper`, mai negli argomenti o nell'ambiente.
- Il sandbox riduce i danni; il cancello vero è la tua approvazione.
- Windows: senza sandbox. Con l'opt-in **Corse → Lavora senza sandbox** (`<cervello>/sistema/corse.json`, 0600, spento per scelta predefinita; ignorato su Linux, dove il sandbox non si spegne mai) i comandi possono leggere e scrivere ovunque nel profilo: ogni comando e ogni modifica chiede il consenso in Approvazioni, ma nessun confine lo impone. Il sito non scrive il blocco `sandbox`, nega ai percorsi privati Read/Edit e le regole Bash/PowerShell gemelle, mette `ask` su ogni strumento che scrive, esegue comandi o va in rete, e segna la corsa «senza sandbox» nello storico. Verificato con prove su un Windows finto: le impostazioni generate, il rifiuto senza consenso, l'identità di quelle di Linux. **Non verificato su un Windows vero:** le regole di percorso `//c/…`, il matching dei pattern dei comandi, l'hook senza shell, `apiKeyHelper` via `cmd`, i nomi degli strumenti PowerShell.
- Redazione dei segreti: riduce il rischio, non lo elimina (vedi *Limiti* nel README).

## Sviluppo

```
npm ci
npm test             # claude plugin test mod + node --test test/
npm run typecheck:server && npm run typecheck:web
npm run build        # interfaccia in mod/server/ui
npm run test:opencode   # serve bun
npm run test:e2e        # Playwright (dopo la build)
```

Requisiti: Node 24 o più recente (file `.ts` letti direttamente e `node:sqlite`), git, Claude Code. Per opencode serve `bun` solo per i test.

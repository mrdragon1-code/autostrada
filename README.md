# Autostrada

Un cervello condiviso per Claude Code. La mod raccoglie in una sola cartella (`~/.claude/cervello`, apribile anche come vault di Obsidian) la memoria che Claude Code salva per ogni progetto, i piani che approvi e le note tue o di Claude, e a ogni prompt porta nel contesto solo le poche note pertinenti.

## Cosa fa

- **Cervello**: `sistema/prompt.md` (istruzioni aggiunte al prompt di sistema), `utente/` (note valide ovunque), `progetti/<nome>/` con la scheda `progetto.md`, la copia della memoria in `memoria/`, le note in `note/` e i piani approvati in `piani/`.
- **Raccolta**: all'avvio e ogni 30 secondi copia le note nuove o cambiate della memoria nativa, con i segreti riconoscibili sostituiti da `[REDATTO]`.
- **Autostrada**: a ogni tuo prompt aggiunge al massimo circa 1.500 caratteri di note pertinenti (parole in comune, nessun modello, zero token in più per cercarle), senza ripeterle nella stessa conversazione. Le stesse note arrivano ai subagent `pianificatore` e `revisore`. Sotto le note scelte compaiono, come puntatori (titolo, percorso, perché; al massimo 5 e 600 caratteri), le note **collegate** da un `[[collegamento]]`, in entrata o in uscita: l'IA le apre solo se servono. Oltre ai link scritti, il grafo deduce (solo dentro lo stesso progetto o con le note tue) chi nomina il titolo di un'altra nota, chi cita gli stessi file o simboli e chi parla degli stessi argomenti, e sceglie i puntatori per vicinanza (PageRank personalizzato, sempre lo stesso risultato, nessun modello). Quando Claude apre uno dei puntatori, il legame con le note per cui era stato indicato si rinforza, come due ricordi che si usano insieme: nello store del plugin restano solo coppie di percorsi e un numero, che dimezza ogni 30 giorni e dopo qualche mese è dimenticato; i `[[link]]` scritti non cambiano mai e il rinforzo si aggiunge senza far entrare note di altri progetti. I collegamenti si leggono come in Obsidian (percorso, nome del file o titolo; quelli dentro il codice non contano) e valgono anche per l'indice e la ricerca del sito. La pagina **Grafo** del sito disegna note, progetti e le sessioni di Code che le hanno scritte, lette o generate; i collegamenti si accendono e spengono per tipo (scritti, titolo nominato, file in comune, argomenti simili, sessioni, progetto), passando sopra uno si legge perché c'è, e «Mostra» limita la vista a una nota e ai suoi vicini a 1 o 2 salti. Aprendo una nota, «Collegate» dà gli stessi legami e «Vedi nel grafo» la mette al centro. **Obsidian**: i vault elencati in `sistema/obsidian.json` (`{ "vault": ["~/Documenti/Obsidian Vault"] }`, senza il file non si legge niente) entrano nel grafo come note di Obsidian, in sola lettura: solo vault veri dentro la tua cartella personale (non in una cartella nascosta, non dentro il cervello né dentro un altro vault), senza seguire collegamenti simbolici né cartelle nascoste, con un tetto di 2000 note e 32 MB per vault; del testo escono solo titolo e collegamenti, oscurati (e il nome di un file citato da due note). Un `[[collegamento]]` di una nota del cervello che nel cervello non porta a niente ma porta a una nota del vault viene seguito (mai il contrario), e `cervello_collegate` dà alla Chat il titolo e il file di quelle note. «Apri in Obsidian» apre una nota del vault, e una del cervello se il cervello è tra i vault che Obsidian conosce (*Apri cartella come vault*). **Biblioteca**: con migliaia di note non si naviga, si cerca. Per ogni vault il sito raggruppa le note in scaffali per argomento (5-60 note, divisi in sotto-scaffali se serve, riuniti in sezioni se sono tanti) senza modelli e con lo stesso risultato per le stesse note: legami scritti, titoli nominati, file in comune, somiglianza dei testi, tag di Obsidian e cartelle, con un algoritmo di comunità (Louvain); il nome dello scaffale è il tag o la cartella che hanno quasi tutte le sue note, altrimenti le parole che le distinguono. Lo scrive in `sistema/biblioteca/` (all'avvio e, se il vault cambia, entro un minuto; solo i file cambiati, permessi 600): un `INDICE.md` con gli scaffali e, per ognuno, un catalogo con titolo, una riga di descrizione e il percorso di ogni nota, mai il corpo e sempre oscurato. Claude Code e opencode aprono l'indice, poi lo scaffale, poi la nota con Read; la Chat ha `biblioteca_indice`, `biblioteca_cerca` (classificata) e `biblioteca_leggi`; la pagina **Biblioteca** del sito mostra gli scaffali e le note con «Apri in Obsidian». **Stabilità**: accanto ai cataloghi il sito scrive `stato.json` (per vault, gli scaffali e le sigle delle loro note: mai percorsi, titoli o testo). Alla volta dopo, le note che già c'erano restano nel loro scaffale e quelle nuove vanno dove hanno più legami (o in «Altre note»), gli scaffali troppo grandi si dividono e quelli troppo piccoli si uniscono; così gli id, e con loro i file dei cataloghi, non cambiano se il vault cambia poco. Quando in tutto sono cambiate più del 20% delle note si rifà tutto da capo, e uno scaffale nuovo prende l'id di quello vecchio con cui ha almeno metà delle note in comune (sull'insieme delle note dei due). Lo stato lo scrive solo il sito; la Chat lo legge e basta, e chiunque lo legga lo valida (id, sigle, numeri, tetti): se è rovinato o è di un altro vault si ignora. Se si cancella o si rovina a mano un file della biblioteca, al giro dopo torna. Limiti: misurato solo su vault sintetici (il tuo ne ha pochi); dopo un rifacimento completo gli id si conservano solo in parte (circa tre su quattro nelle prove); gli argomenti davvero nuovi si trovano solo a quel rifacimento; il file `sistema/biblioteca/` non è una nota del cervello.
- **Piani**: quando approvi un piano in Plan Mode, una copia datata va in `piani/` del progetto.
- **Sito** (`/cervello`): progetti, note, grafo, prompt di sistema e l'**ufficio**, con una scrivania per ogni agente (chi lavora, chi dorme, cosa ha sul monitor, attività al minuto) e i report del revisore. Ogni scrivania dice da dove viene (Claude Code, opencode, OpenClaw) e, se l'agente ripete lo stesso passo (6 volte di fila, o 4 giri di due o tre passi), compare «Gira in tondo»: è solo un avviso, non ferma niente.
- **Skill che migliorano** (scheda Skill, o `/impara <skill>`): scrivi cosa non va in una tua skill di `~/.claude/skills`; Claude propone una versione nuova con **una sola** chiamata al modello (modello e tetto al giorno li scegli nel sito, con il contatore dei token). Vedi le differenze e approvi o rifiuti: l'approvazione vale solo per la proposta che hai visto. Prima di installare la mod salva la versione precedente, che rimetti con Annulla. L'intestazione della skill (nome, permessi) non cambia mai. Senza almeno una tua correzione non parte nessuna chiamata. La mod conta anche, senza testo, i test riparati e le modifiche del revisore mentre la skill era attiva, e segnala le skill ferme da 60 giorni. Le skill aggiornate da qui sono protette da Claude; dal sito puoi proteggerle tutte. La stessa scheda dice quali skill di `~/.claude/skills` vedono Claude Code, opencode e OpenClaw, e per OpenClaw propone il comando che le aggiunge (`openclaw config set skills.load.extraDirs …`): lo mostra soltanto, lo lanci tu.
- **Modello del revisore**: lo scegli nell'ufficio (Automatico, Sonnet, Opus, Fable). Non scende mai sotto il `model` del file del revisore né sotto il modello chiesto da Claude. La scelta sta nello store del plugin, non in un file del sito.

## Agenti dal sito

Nell'Ufficio ogni agente di `~/.claude/agents/<nome>.md` si imposta dalla sua scheda (*Impostazioni*) o si crea (*Nuovo agente*): descrizione e istruzioni, modello, **ragionamento** (`effort`: `low`, `medium`, `high`, `xhigh`, `max`), strumenti, turni massimi, colore e dove gira (`piano-claude`, `pizzarouter` o `entrambi`, con modello, profilo e spesa massima in `<cervello>/sistema/agenti.json`).

- Il ragionamento sta in un solo posto, il campo `effort:` del file: vale in Claude Code, nelle corse del sito e in opencode (dove diventa la *variant* del modello; sulle catene di riserva di quota-router arriva come scarto rispetto all'effort configurato di ogni voce).
- I campi che il sito non mostra (`hooks`, `mcpServers`, `permissionMode`, `skills`, `memory`, `background`, `isolation`, ...) restano intatti nel file.
- Il salvataggio controlla l'`etag`: se il file è cambiato altrove il sito lo dice e non lo sovrascrive.
- *Elimina* sposta il file in `<cervello>/.cestino/<data>/agenti/` e toglie la riga da `agenti.json`; per ripristinarlo si rimette il file in `~/.claude/agents`.
- Le scrivanie finite si tolgono con *Congeda* (una) o *Pulisci i finiti* (tutte).

## Corse: Claude Code lanciato dal sito

La pagina **Corse** (solo con il sito standalone) lancia `claude -p` in un progetto e mostra cosa fa. Il progetto deve avere `cartella:` nella sua scheda `progetto.md`; la casa, i suoi antenati e i posti privati sono rifiutati.

Si sceglie con cosa parte, per ogni corsa:

| Profilo | Credenziali |
|---|---|
| `abbonamento` | il piano Pro, con un login fatto una volta in una cartella dedicata: `CLAUDE_CONFIG_DIR=~/.config/autostrada/claude/abbonamento claude auth login` |
| `pizzarouter` | la chiave `~/.config/opencode/secrets/pizzarouter.key` |
| `api:<nome>` | la chiave Anthropic `~/.config/opencode/secrets/anthropic-<nome>.key` |
| `provider:<nome>` | un servizio compatibile con l'API Anthropic: `secrets/provider-<nome>.json` e la chiave `secrets/provider-<nome>.key` (600) |

Il file di un provider generico dice indirizzo e modelli, mai la chiave:

```json
{ "etichetta": "Il mio router", "baseUrl": "https://router.example.com", "modelli": { "sonnet": "claude-sonnet-5-5", "opus": "claude-opus-5-5" } }
```

`baseUrl` è `https://` (o `http://` verso `127.0.0.1`/`localhost`), senza credenziali né query. I modelli sono solo Claude
(`claude-…`): un modello di altri richiede di cambiare la regola nel codice. Un alias che manca (per esempio `haiku`) non
si lancia: non si sceglie mai un altro modello al suo posto. Il provider compare da solo tra i profili delle Corse e degli agenti.

- **Le credenziali non si mescolano.** Ogni profilo ha la sua cartella di configurazione sotto `~/.config/autostrada/claude/`, e il processo parte con un ambiente costruito da zero (mai `ANTHROPIC_*`, `CLAUDE_CODE_*` o `USE_*` ereditati). Le chiavi si passano solo con `apiKeyHelper`: non finiscono né negli argomenti né nell'ambiente. Il token del piano Pro non esce mai dal binario `claude`: il sito gli chiede solo `claude auth status`. Se `system/init` dichiara una fonte di credenziali diversa da quella voluta, la corsa si ferma subito.
- **Sandbox.** Ogni corsa gira nel sandbox di Claude Code (`failIfUnavailable`) e vede solo due cartelle: quella del progetto e le sue note nel cervello (`progetti/<nome>/`). Il resto della casa, le chiavi, `.ssh`, le configurazioni, le cronologie e i socket del sito non esistono per Bash, né per Read, Write ed Edit; la rete è spenta (nemmeno un sito si può aprire dal sandbox). Gli strumenti installati nella casa (nvm, cargo, `~/.local/bin`) non partono: quelli di sistema sì. Niente MCP del progetto, niente sessioni salvate.
- **Permessi.** Quello che non è già permesso arriva in **Approvazioni**: *Consenti una volta*, *Nega* o *Ferma l'agente*. Se nessuno decide entro due minuti, o se qualcosa va storto, la risposta è no.
- **Limiti.** 30 turni e 1 $ per corsa (da 1 a 100 e da 0,01 a 20 $), 15 minuti in tutto, prompt fino a 20.000 caratteri. Col piano Pro una corsa alla volta, in tutto al massimo tre. Le ultime 30 corse stanno in memoria e spariscono con il sito; quello che resta è lo storico (sotto).
- **Stop.** *Ferma* manda SIGINT, poi SIGTERM e SIGKILL a tutto il gruppo di processi; anche spegnendo il sito le corse si fermano (con systemd copre anche un SIGKILL il cgroup).
- **Copia isolata.** Con la casella *Su una copia isolata dei file* la corsa non tocca il progetto: lavora su una copia dei suoi file all'ultimo commit, in `~/.local/share/autostrada/worktrees/<id>/` (con `AUTOSTRADA_WORKTREES` si cambia, ma mai dentro un posto privato). Alla fine la pagina Corse mostra le differenze file per file; *Tieni* le mette in un ramo `autostrada/<id>` del repo (senza spostare HEAD né toccare i file del progetto), *Scarta* toglie la copia (finché la copia si prepara, o se la preparazione si è interrotta, si può solo scartare). Il git della copia sta fuori dalla sua cartella, quindi l'agente non può cambiarlo, non ha comandi git e non vede le altre copie né le loro schede.
- **Storico e costi.** Ogni corsa finita (anche fermata o fallita) lascia una riga in `<cervello>/.storico/corse.jsonl` (file 0600 in una cartella 0700), e la pagina Corse la mostra in *Storico e costi*, con i totali di oggi, 7 giorni, 30 giorni e sempre, per accesso. Nel file ci sono solo metadati: agente, accesso, progetto, modello, effort, esito, tipo di errore, turni, costo e token (nei nomi delle convenzioni OpenTelemetry GenAI: `gen_ai.usage.input_tokens` comprende anche i token letti e scritti in cache); mai la richiesta, il risultato o percorsi. Oltre 2 MiB il file passa a `corse.jsonl.1`, che sostituisce il precedente; la pagina legge le ultime 100 corse. Il costo è quello che dichiara Claude Code (≈), non una fattura. Se il registro non si può scrivere la corsa non ne risente e la pagina lo dice.
- **Proposte e correzioni.** Dallo storico il sito ricava, senza modelli e senza chiamate, proposte per gli agenti (turni o spesa finiti, troppe corse fallite o fermate, costo molto più alto degli altri) e le mostra in **Salute**. Le soglie (giorni da guardare, corse minime, quota di fallite, moltiplicatore del costo…) sono sei numeri con un minimo e un massimo che cambi da **Salute → Regole di rilevamento**, con l'anteprima di cosa uscirebbe; stanno in `<cervello>/sistema/regole-errori.json` (0600) e non eseguono niente. Le stesse proposte entrano in **Approvazioni → Correzioni proposte** (icona a chiave inglese e contatore nel menu), una coda che non scade come invece fanno i permessi: una sola per agente e tipo, il testo si modifica (da allora il sito non lo riscrive), quelle scartate non tornano finché il problema c'è, e quelle che non hai toccato spariscono da sole quando il problema non c'è più. Stanno in `<cervello>/.storico/correzioni.json` (0600, solo testo oscurato). Il sito non applica mai niente da solo: solo il tuo **Consenti e applica** cambia una voce della scheda dell'agente, e solo una di tre: turni massimi (la metà in più, al più 100) per «turni finiti», spesa massima (la metà in più, al più 20 $) per «spesa finita», un gradino in meno di ragionamento per «costoso» se la scheda ne ha uno scelto. Mai strumenti, permessi, profilo o backend. Il valore nuovo lo ricalcola il server dalla scheda di adesso, non dal testo (anche se l'hai modificato) né dal browser: se la scheda è cambiata dopo che hai visto la proposta non si applica niente (409). La modifica va in `<cervello>/.storico/correzioni.json` e si annulla da **Applicate → Annulla la modifica**, se la scheda ha ancora il valore scritto. Se la scheda è cambiata dopo (o l'agente non c'è più) non si può più annullare: **Togli dal registro** toglie la voce senza toccare la scheda, e se il problema c'è ancora la proposta torna nuova. Le altre proposte (istruzioni, descrizione) restano da fare a mano dalla scheda.
- **Controlli.** Nella scheda di un progetto (Progetti) il blocco **Controlli** mostra quelli che il suo `package.json` dichiara: solo `test`, `typecheck` e `lint`, ognuno con il comando fisso (`npm test` o `npm run <nome>`) e lo script che farebbe partire. **Lancia i controlli** avvia una corsa dell'agente `verificatore` (si crea solo con **Crea l'agente verificatore**; ha Bash, Read, Grep e Glob, mai Edit né Write): sandbox senza rete, ogni comando chiede il tuo consenso in Approvazioni, al più 20 turni e 0,5 $, e per scelta predefinita in una copia isolata (che parte dall'ultimo commit e non ha le dipendenze installate: i controlli che ne hanno bisogno risultano «non eseguito»; senza copia i comandi lavorano nella cartella vera). Il sito non esegue niente da sé e non rifà il controllo: legge l'ultimo blocco json del rapporto, in un formato fisso, e ciò che non torna (voce mancante, «ok» con errori, righe in più, corsa fallita o fermata) vale **non verificato**, mai «ok». Gli esiti (controllo, esito, numero di errori, al più 5 righe oscurate) stanno in `<cervello>/.storico/errori.jsonl` (0600, ruota a 2 MiB come il registro delle corse) e si vedono sotto i controlli. Se il sito si spegne durante una verifica, quella corsa non lascia esiti.
- **Correzione degli errori.** Sotto i controlli, se l'ultimo esito di un controllo è «errori», **Correggi in una copia isolata** avvia un ciclo: il correttore (agente `correttore`, che si crea solo con un pulsante; ha Read, Grep, Glob, Edit, Write e Bash) lavora in una copia isolata del progetto e il verificatore ricontrolla la stessa copia, a turno. Parte solo da un tuo clic e ogni modifica e ogni comando chiedono il tuo consenso in Approvazioni; il progetto vero non si tocca mai e non c'è nessuna unione automatica: alla fine tieni o scarti la copia da Corse → Copie isolate. Il ciclo si ferma quando tutti i controlli scelti danno «ok» (**risolto**), quando i tentativi (da 1 a 5, predefiniti 3) o il tetto di spesa del ciclo (da 0,1 a 20 $, predefinito 3 $; ogni corsa ha il suo tetto dentro quello che resta, e un costo non dichiarato si conta per intero) finiscono, quando un controllo non migliora rispetto al giro prima (prima i controlli non a posto, poi quelli di cui non si sa niente, poi gli errori) o quando una corsa fallisce o la fermi (**non risolto** o **interrotto**, con l'elenco di ciò che resta). Uno solo alla volta in tutto il sito, e mai durante una verifica dello stesso progetto. Il profilo è quello scelto all'inizio per tutto il ciclo: nessun ripiego su un altro. Se il correttore cambia lo script di un controllo in `package.json` (per far passare i test) il ciclo si ferma. Quello che il sito non può sapere è se un test è stato indebolito: guarda le differenze prima di tenere la copia. Gli esiti delle verifiche del ciclo sono segnati «ciclo di correzione» e non contano come punto di partenza di un altro ciclo, che parte sempre dallo stato del progetto; finché il ciclo dura la sua copia non si può tenere né scartare, nemmeno tra una corsa e l'altra. Un tentativo senza verifica (correttore fallito o fermato, tetto di spesa) si mostra «non ricontrollato», mai «0 errori». Il ciclo vive in memoria: se il sito si spegne si interrompe (la copia resta); i cicli finiti restano in `<cervello>/.storico/cicli.jsonl` (0600).
- Ogni corsa compare nell'Ufficio come una scrivania; il testo del revisore va nei report.

Il piano Pro si usa così per uso personale e locale, con il binario `claude` non modificato: per volumi alti servono la chiave API o PizzaRouter. Nell'unità systemd le cartelle dove le corse devono scrivere vanno in `ReadWritePaths` (`opencode/autostrada-sito.service`; quella delle copie isolate la crea l'unità stessa), e il repo di un progetto deve stare in una di quelle perché *Tieni* possa scrivervi il ramo. Le variabili `AUTOSTRADA_CLAUDE_BIN`, `AUTOSTRADA_SECRETS`, `AUTOSTRADA_PROFILES` e `AUTOSTRADA_APPROVA_SOCKET` cambiano il binario, le cartelle e il socket (servono alle prove).

## Chat di Claude Desktop

`mod/server/chat-mcp.ts` è un server MCP locale, senza dipendenze, che collega la scheda **Chat** dell'app al cervello e alle sessioni di Claude Code. Si registra una volta:

```
node mod/server/chat-mcp.ts --installa   # aggiunge "autostrada-chat" a claude_desktop_config.json, con copia di sicurezza
```

Poi si chiude del tutto l'app e la si riapre. La voce punta a questo file: se la cartella si sposta, si rilancia il comando. Per toglierlo si cancella `autostrada-chat` da `mcpServers`.

- **La Chat legge** (`cervello_cerca`, `cervello_leggi`, `sessioni_elenca`, `sessioni_leggi`): memoria, note, piani e le sessioni di Code. Non legge `sistema/` né i risultati degli strumenti; i segreti riconoscibili escono come `[REDATTO]`.
- **La Chat scrive** (`nota_salva`): solo note nuove in `utente/` (valgono in tutti i progetti) o in `progetti/<nome>/note/`, con `type: chat` e l'avviso «non verificata». Non modifica né cancella niente.
- **I collegamenti** (`cervello_collegate`): per una nota dà le note vicine con il motivo e le sessioni di Code in cui è nata (`originSessionId`), è stata scritta o è stata letta. Le sessioni si leggono a pezzi, solo ciò che è nuovo, in `<cervello>/sistema/sessioni.json` (600, derivato: si cancella e si rifà; una chat cancellata sparisce anche da lì): per ognuna id, cartella, date, titolo oscurato e percorsi delle note e dei file del progetto toccati; mai testo di chat, input o risultati degli strumenti. La prima volta, con centinaia di MB di chat, l'indice si completa in più chiamate, dalle sessioni più recenti. Lo strumento non modifica note né chat, ma scrive quel file, perciò non è segnato «sola lettura».
- **Il diario delle conversazioni** (`diario_salva`): un riassunto per conversazione in `<cervello>/chat/`, che la Chat riscrive man mano (max 4000 caratteri, segreti riconoscibili oscurati). Non entra da solo nei prompt e non compare nel sito: Claude Code lo cerca quando richiami una chat. Perché la Chat lo tenga, aggiungi alle preferenze personali di Claude: «Tieni il diario delle nostre conversazioni con diario_salva (autostrada-chat): salvalo quando emerge qualcosa da ricordare e aggiornalo quando c'è qualcosa di nuovo. Se lo strumento non c'è, ignora.» Il «consenti sempre» va bene su `diario_salva`, che scrive solo lì.
- Claude Code vede delle chat solo ciò che la Chat salva, come riassunto: non il testo intero, e la Chat può dimenticarsi di farlo. Le chat di claude.ai nel browser e sul telefono non passano da qui.
- Una nota salvata dalla Chat finisce nei prompt di Code: l'avviso riduce il rischio di testo ostile copiato da una pagina web, non lo toglie. Conviene lasciare la conferma su `nota_salva`.

## Limiti

- Claude non può scrivere nella cartella dati del plugin né nello store dei plugin: Write ed Edit vengono rifiutati, come i comandi della shell che nominano quelle cartelle. Per la shell il controllo guarda solo il testo del comando: ferma gli errori, non un tentativo deliberato di aggirarlo.
- Il sandbox delle corse riduce i danni, non è un confine di sicurezza: il cancello vero è la tua approvazione. WebFetch e WebSearch non sono nel sandbox e passano sempre dall'approvazione.
- Le copie isolate sono dei soli file tracciati all'ultimo commit: non ci sono le modifiche non committate, `node_modules`, i file ignorati e `.env`, quindi niente test che hanno bisogno di dipendenze (e `npm install` non gira, con la rete spenta); i file LFS sono i loro puntatori e i sottomoduli non si copiano. Il repo deve avere la radice nella cartella del progetto o sopra; una cartella senza git non ha copia isolata. Al massimo 20 copie, ognuna fino a 20.000 file e 512 MB; un file più grande di 16 MB si mostra come binario. Un `.gitignore` scritto dall'agente nasconde quei file anche a *Tieni*; i file speciali (socket, FIFO, collegamenti fisici a file di fuori, file illeggibili, nomi che git rifiuta) non si tengono mai e *Tieni* risponde 409 finché ci sono; un repo creato dall'agente dentro un sottomodulo non cambia il commit tenuto. Una corsa fermata o finita lascia la copia dov'è finché non scegli. *Tieni* e *Scarta* funzionano solo dal sito avviato da solo: due siti sulla stessa cartella delle copie non si coordinano.
- Nel cervello scrivono anche gli agenti, quindi il sito legge le note solo se sono file normali di al più 2 MiB, le scrive con un file temporaneo e un rinomina, e il salvataggio di una nota controlla l'impronta (`etag`) come quello degli agenti: se la nota è cambiata altrove lo dice e non la sovrascrive.
- Un solo sito per socket: se ne parte un secondo, o due insieme, il primo che arriva tiene i socket dei codici e delle approvazioni e l'altro si ferma dicendolo. Il blocco è del sistema (un nome astratto di Linux), quindi sparisce da solo anche se il sito muore di colpo; sugli altri sistemi resta il solo controllo di chi ascolta già.
- Le sessioni del sito durano 12 ore dall'ultimo uso (al massimo 20) e le richieste partite da un altro sito sono rifiutate. Il link d'ingresso vale una volta e 5 minuti, ma `autostrada-sito` lo passa in argomento a `xdg-open`, dove per qualche istante lo vedono gli altri processi del tuo utente: con `autostrada-sito --stampa` lo stampa e lo incolli tu.
- La redazione dei segreti (`[REDATTO]`) riduce il rischio, non lo elimina: restano fuori, per esempio, `DB_PASS=`, `Authorization: Token|ApiKey|Digest`, le firme negli URL e alcuni token di servizi minori.

## Installazione

```
git clone https://github.com/<utente>/autostrada.git && cd autostrada
./install.sh
```

Requisiti: Linux, Node 24+, git, Claude Code. Dettagli, opzioni e disinstallazione in [docs/INSTALLAZIONE.md](docs/INSTALLAZIONE.md); come funziona tutto in [docs/FUNZIONAMENTO.md](docs/FUNZIONAMENTO.md). Il repository non contiene nessuna nota: il cervello lo crea il plugin, vuoto, sul tuo computer.

Senza lo script: `claude plugin marketplace add <percorso>` e `claude plugin install autostrada@autostrada`. Per provarla senza installarla: `claude --plugin-dir ./mod`.

## Sviluppo

```
npm test          # claude plugin test mod, poi i test di node (test/)
npm run validate  # claude plugin validate mod
npm run test:opencode  # plugin di opencode (serve bun)
npm run build     # il sito (web/) dentro mod/server/ui
npm run typecheck:server && npm run typecheck:web
npm run test:e2e  # il sito nel browser (Playwright; usa mod/server/ui, quindi prima `npm run build`)
```

## OpenClaw

La cartella `openclaw/` è il plugin `autostrada-eventi` di OpenClaw: ogni sessione e ogni subagent diventano scrivanie nell'Ufficio, accanto a quelle di opencode e di Claude Code. È solo un osservatore: aggiunge righe a `<cervello>/.eventi/openclaw.jsonl` (stesso formato di opencode) e non ha hook che possano cambiare o bloccare qualcosa. Nei file c'è un identificativo breve della sessione (un hash: mai canali o interlocutori), il nome dello strumento con una breve etichetta già ripulita dai segreti e l'esito; mai argomenti, prompt o risultati. Al massimo 300 eventi al minuto.

```
openclaw plugins install --link <percorso>/autostrada/openclaw --force --accept-capabilities
openclaw plugins reload autostrada-eventi        # niente riavvio del gateway
openclaw plugins inspect autostrada-eventi --runtime
openclaw plugins uninstall autostrada-eventi     # per toglierlo
```

I turni degli agenti ACP (`/acp spawn`) mostrano solo l'inizio e la fine, non i singoli strumenti. Il plugin gira dentro il Gateway senza sandbox: per questo è breve, senza dipendenze e senza altro accesso che quel file.

## opencode

La cartella `opencode/` porta il cervello in opencode (plugin server V2, registrato in `plugins` di `opencode.json`
con il percorso della cartella): sezione di sistema e note pertinenti, gli agenti di `~/.claude/agents`, gli eventi
per l'ufficio. Ogni agente può girare sul piano Claude, su PizzaRouter o su entrambi: la scelta sta in
`<cervello>/sistema/agenti.json` e si cambia dal sito. Il server MCP `opencode/src/mcp.ts` lascia a Claude Code
delegare compiti agli agenti di opencode; senza un agente risponde `autostrada-lettore`, che legge soltanto.
Il server carica il plugin una volta per cartella di lavoro e ogni istanza riceve gli eventi di tutte: il file degli
eventi lo scrive una sola, la più anziana tra quelle vive.

Il sito può restare acceso da solo: `opencode/autostrada-sito.service` è l'unità `systemd --user`
(`AUTOSTRADA_STANDALONE=1`); `mod/server/entra.mjs` dà un link d'ingresso nuovo dal socket privato del server.

**Una sola porta.** Con il sito acceso da solo, `/cervello` non apre un secondo sito: la sessione di Claude Code si collega
al socket privato delle sessioni (`autostrada.sock.mod`, 600) con `mod/server/ponte.mjs` e usa la stessa porta (47400).
Le azioni che servono Claude Code (skill, subagent, cartelle) vanno alla sessione collegata più recente; senza sessioni
collegate rispondono 503 come prima. Se il sito acceso da solo è spento, `/cervello` ne avvia uno suo su una porta
qualsiasi, come sempre.

**Apri sito in opencode.** `opencode/src/tui.tsx` è la parte della TUI: all'avvio apre il sito nel browser (una volta per
avvio, solo in una sessione grafica locale, mai via SSH) e mette "Apri sito · /sito" nella schermata iniziale e nella
barra laterale, nella palette (Ctrl+P) e come comando `/sito`. Si attiva con `~/.config/opencode/cli.json`:

```json
{ "plugins": [{ "package": "/percorso/di/autostrada/opencode", "options": { "apriAllAvvio": true } }] }
```

`apriAllAvvio: false` toglie solo l'apertura automatica. Il link d'ingresso vale una volta, quindi ogni apertura ne chiede uno nuovo.

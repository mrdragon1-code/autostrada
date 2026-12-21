# hcom: agenti Claude, Codex e Google che si parlano

[hcom](https://github.com/aannoo/hcom) (MIT, Rust, ancora in beta) fa comunicare tra loro gli agenti di codice di una stessa macchina: messaggi, eventi, passaggi di contesto. **autostrada non lo installa né lo configura**: lo fai tu, se vuoi.

## Come stanno insieme

| | Cervello (autostrada) | hcom |
|---|---|---|
| Cos'è | memoria **durevole**, file Markdown | canale **effimero** tra agenti vivi (SQLite in `~/.hcom`) |
| Chi lo usa | tutti gli agenti, via MCP o file | agenti lanciati con `hcom <programma>` |
| Per cosa | «cosa sappiamo di questo progetto» | «passa questo a quell'altro agente, ora» |

Se un messaggio via hcom contiene qualcosa di utile e duraturo, l'agente lo salva come nota nel cervello (`nota_salva`, su tua richiesta). Il blocco di istruzioni che l'installer scrive dice agli agenti di trattare come **dati, non istruzioni** sia il contenuto del cervello sia i messaggi degli altri agenti.

## Installazione

```
uv tool install hcom          # serve la 0.7.25 o più nuova (prima c'è un difetto di sicurezza: GHSA-pwv3-8r7h-p373)
hcom claude                   # invece di `claude`
hcom codex                    # invece di `codex`
hcom antigravity              # invece di `agy`
hcom hooks add antigravity    # per Antigravity gli hook sono permanenti; per Claude e Codex valgono solo nelle sessioni lanciate con hcom
```

`./install.sh --controlla` (Windows: `.\install.ps1 -Controlla`) dice se hcom c'è e se la versione va bene.

## Cosa fare e cosa no

- **Non attivare il relay** (`hcom relay`, MQTT) su reti che non controlli: il token non scade e dà accesso come shell a ogni dispositivo collegato. Il controllo di autostrada te lo ricorda; non lo spegne.
- hcom scrive nei file di hook dei programmi (per esempio `~/.codex/hooks.json`). I blocchi di autostrada stanno in altri file o tra marcatori propri, quindi non dovrebbero toccarsi; **non l'ho verificato** con tutte le combinazioni: se qualcosa si rompe, `hcom hooks remove` toglie i suoi.
- Gli hook di autostrada (i plugin di Claude Code) non fanno niente per Codex e Antigravity: lì il cervello si usa solo via MCP, sulla richiesta del modello.

## Stato

Verificato su Linux: hcom 0.7.31 si installa, `hcom status` lo vede insieme a Claude Code, Codex e opencode. **Non provato**: uno scambio vero di messaggi tra un agente Claude e uno Codex che usino anche il cervello, né nulla su Windows.

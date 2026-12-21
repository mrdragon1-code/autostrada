#!/usr/bin/env bash
# Installa autostrada per l'utente corrente (Linux). Si può rilanciare: ogni passo controlla prima cosa c'è già.
# Non tocca opencode.json, claude_desktop_config.json né file di altri programmi, a meno che lo chiedi con un'opzione.
set -euo pipefail

QUI="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CERVELLO="${AUTOSTRADA_BRAIN:-$HOME/.claude/cervello}"
BIN="$HOME/.local/bin"
UNITA="$HOME/.config/systemd/user/autostrada-sito.service"
SERVIZIO=1
CHAT=0
DISINSTALLA=0
PROGETTI=()

uso() {
  cat <<'FINE'
Uso: ./install.sh [opzioni]

  --senza-servizio   non installa il sito sempre acceso (systemd --user); il sito parte da /cervello in Claude Code
  --con-chat         registra anche il server MCP per la Chat di Claude Desktop (claude_desktop_config.json, con copia di sicurezza)
  --progetti DIR     cartella dei tuoi progetti dove le corse del sito possono scrivere (si ripete; predefinita: ~/progetti)
  --disinstalla      toglie plugin, servizio e comando; il cervello (le tue note) non si tocca mai
  -h, --aiuto        questo testo
FINE
}

dire() { printf '\033[1m%s\033[0m\n' "$*"; }
manca() { printf 'Manca %s. %s\n' "$1" "$2" >&2; exit 1; }

while [ $# -gt 0 ]; do
  case "$1" in
    --senza-servizio) SERVIZIO=0 ;;
    --con-chat) CHAT=1 ;;
    --progetti) [ $# -ge 2 ] || manca "il valore di --progetti" "Esempio: --progetti ~/lavoro"; PROGETTI+=("$2"); shift ;;
    --disinstalla) DISINSTALLA=1 ;;
    -h|--aiuto|--help) uso; exit 0 ;;
    *) echo "Opzione sconosciuta: $1" >&2; uso >&2; exit 1 ;;
  esac
  shift
done

if [ "$DISINSTALLA" = 1 ]; then
  dire "Disinstallo autostrada (il cervello in $CERVELLO resta)"
  if systemctl --user list-unit-files autostrada-sito.service >/dev/null 2>&1; then
    systemctl --user disable --now autostrada-sito.service 2>/dev/null || true
  fi
  rm -f "$UNITA" && systemctl --user daemon-reload 2>/dev/null || true
  if [ -L "$BIN/autostrada-sito" ]; then rm -f "$BIN/autostrada-sito"; fi
  if command -v claude >/dev/null; then
    claude plugin uninstall autostrada@autostrada 2>/dev/null || true
    claude plugin marketplace remove autostrada 2>/dev/null || true
  fi
  echo "Fatto. La voce autostrada-chat di Claude Desktop, se c'è, si toglie a mano da mcpServers."
  exit 0
fi

[ "$(uname -s)" = Linux ] || manca "Linux" "Questo installer è per Linux; su altri sistemi segui la sezione Installazione di README.md."

command -v node >/dev/null || manca "node" "Serve Node 24 o più recente (https://nodejs.org)."
MAGGIORE="$(node -p 'process.versions.node.split(".")[0]')"
[ "$MAGGIORE" -ge 24 ] || manca "Node 24 o più recente" "Hai la $(node --version): il sito legge file .ts e usa node:sqlite."
command -v git >/dev/null || manca "git" "Serve per le copie isolate e per aggiornare autostrada."
command -v claude >/dev/null || manca "Claude Code (comando claude)" "Installalo da https://claude.com/claude-code e rilancia."

dire "1/5 Sito"
if [ ! -f "$QUI/mod/server/ui/app.js" ]; then
  command -v npm >/dev/null || manca "npm" "L'interfaccia non è compilata e serve npm per farlo."
  (cd "$QUI" && npm ci && npm run build)
fi
echo "Interfaccia pronta."

dire "2/5 Cervello in $CERVELLO"
mkdir -p "$CERVELLO"/{sistema,utente,progetti}
echo "Cartella pronta. Le note e il resto li crea il plugin al primo avvio; non viene copiato niente da qui."

dire "3/5 Plugin per Claude Code"
claude plugin marketplace add "$QUI" 2>&1 | tail -1 || true
claude plugin install autostrada@autostrada 2>&1 | tail -1 || true

dire "4/5 Comando autostrada-sito"
mkdir -p "$BIN"
chmod +x "$QUI/mod/server/entra.mjs"
ln -sfn "$QUI/mod/server/entra.mjs" "$BIN/autostrada-sito"
case ":$PATH:" in *":$BIN:"*) ;; *) echo "Attenzione: $BIN non è nel PATH." ;; esac

if [ "$SERVIZIO" = 1 ]; then
  dire "5/5 Servizio systemd (sito sempre acceso su 127.0.0.1:47400)"
  command -v systemctl >/dev/null || manca "systemctl" "Usa --senza-servizio."
  mkdir -p "$(dirname "$UNITA")" "$HOME/.local/share/autostrada"
  PERCORSI="%h/.claude %t %h/.config/autostrada %h/.local/share/autostrada -%h/progetti -%h/Progetti"
  for p in "${PROGETTI[@]+"${PROGETTI[@]}"}"; do
    p="$(cd "$p" 2>/dev/null && pwd)" || manca "la cartella $p" "Controlla il valore di --progetti."
    case "$p" in *[[:space:]%]*) manca "una cartella senza spazi né %" "$p non va bene nell'unità systemd." ;; esac
    PERCORSI="$PERCORSI $p"
  done
  case "$QUI" in *[[:space:]%]*) manca "un percorso senza spazi né %" "Sposta autostrada in $HOME/autostrada o simili." ;; esac
  sed -e "s#%h/progetti/programmi/autostrada#$QUI#" \
      -e "s#^ReadWritePaths=.*#ReadWritePaths=$PERCORSI#" \
      -e "s#^ExecStart=/usr/bin/node#ExecStart=$(command -v node)#" \
      "$QUI/opencode/autostrada-sito.service" > "$UNITA"
  systemctl --user daemon-reload
  systemctl --user enable --now autostrada-sito.service
  sleep 1
  systemctl --user is-active autostrada-sito.service >/dev/null || echo "Il servizio non è partito: guarda journalctl --user -u autostrada-sito" >&2
else
  dire "5/5 Servizio saltato (--senza-servizio)"
fi

if [ "$CHAT" = 1 ]; then
  dire "Chat di Claude Desktop"
  node "$QUI/mod/server/chat-mcp.ts" --installa
  echo "Chiudi del tutto Claude Desktop e riaprilo."
fi

cat <<FINE

Fatto. Prossimi passi:
  - Apri il sito:             autostrada-sito        (stampa il link con --stampa)
  - In Claude Code:           /cervello
  - Piano Pro nelle Corse:    CLAUDE_CONFIG_DIR=~/.config/autostrada/claude/abbonamento claude auth login
  - opencode (facoltativo):   vedi la sezione "opencode" di README.md
  - Per togliere tutto:       ./install.sh --disinstalla
FINE

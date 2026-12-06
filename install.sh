#!/bin/bash
# install.sh: sets up the AI Usage widget on a Mac, in a few minutes.
#
#   ./install.sh                      first Mac: puts your own Worker online at Cloudflare,
#                                     starts the 15-minute collector, shows a QR for your iPhone
#   ./install.sh --join "<link>"      another Mac: sends to the SAME Worker (use the link or
#                                     "URL|KEY" the first Mac printed; it's in phone-setup.txt)
#   ./install.sh --uninstall          stop the collector and remove ~/.ai-usage-widget
#   ./install.sh --uninstall --cloud  ...and also delete the Worker from Cloudflare
#
# Options:  --name NAME        Worker name (default: ai-usage-widget)
#           --claude-limit     turn on the automatic Claude weekly-limit % (unofficial, see README)
#           --no-claude-limit  leave it off without asking
#           --yes              don't ask questions; use the defaults
#
# One-liner:  curl -fsSL https://raw.githubusercontent.com/pedrokyro/ai-usage-widget/main/install.sh | bash
#
# Safe to run again: it keeps your Worker and key, updates the code, and redeploys.

set -euo pipefail

REPO="pedrokyro/ai-usage-widget"
APP_DIR="${AI_USAGE_HOME:-$HOME/.ai-usage-widget}"
LABEL="io.github.ai-usage-widget.collector"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
SCRIPTABLE="$HOME/Library/Mobile Documents/iCloud~dk~simonbs~Scriptable/Documents"
WRANGLER="npx --yes wrangler@4"

NAME="ai-usage-widget"; JOIN=""; UNINSTALL=0; CLOUD=0; CLAUDE_LIMIT=""; YES=0

# ---------- small helpers ----------
say()  { printf '\n\033[1m== %s ==\033[0m\n' "$*"; }
ok()   { printf '  \033[32m✓\033[0m %s\n' "$*"; }
warn() { printf '  \033[33m!\033[0m %s\n' "$*"; }
die()  { printf '\n\033[31mError:\033[0m %s\n' "$*" >&2; exit 1; }
ask() {   # ask "question" default -> echoes the answer (works even when piped from curl)
  local answer=""
  if [ "$YES" = 1 ] || ! { : </dev/tty; } 2>/dev/null; then echo "$2"; return; fi
  read -r -p "  $1 " answer </dev/tty || true
  echo "${answer:-$2}"
}

while [ $# -gt 0 ]; do
  case "$1" in
    --join) JOIN="${2:-}"; shift ;;
    --uninstall) UNINSTALL=1 ;;
    --cloud) CLOUD=1 ;;
    --name) NAME="${2:-}"; shift ;;
    --claude-limit) CLAUDE_LIMIT=1 ;;
    --no-claude-limit) CLAUDE_LIMIT=0 ;;
    --yes|-y) YES=1 ;;
    -h|--help) sed -n '2,20p' "$0"; exit 0 ;;
    *) die "Unknown option: $1 (try --help)" ;;
  esac
  shift
done
[[ "$NAME" =~ ^[a-z0-9][a-z0-9-]{0,62}$ ]] || die "--name must be lowercase letters, numbers and dashes."

# ---------- uninstall ----------
if [ "$UNINSTALL" = 1 ]; then
  say "Uninstalling"
  launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
  rm -f "$PLIST" && ok "Stopped the 15-minute collector"
  if [ "$CLOUD" = 1 ] && [ -f "$APP_DIR/worker/wrangler.toml" ]; then
    (cd "$APP_DIR/worker" && $WRANGLER delete --force) && ok "Deleted the Worker from Cloudflare"
    KV_ID=$(grep -oE '[0-9a-f]{32}' "$APP_DIR/worker/wrangler.toml" | head -1 || true)
    [ -n "$KV_ID" ] && (cd "$APP_DIR/worker" && $WRANGLER kv namespace delete --namespace-id "$KV_ID" --skip-confirmation 2>/dev/null || $WRANGLER kv namespace delete --namespace-id "$KV_ID") && ok "Deleted its storage"
  fi
  rm -rf "$APP_DIR" && ok "Removed $APP_DIR"
  [ -f "$SCRIPTABLE/AI Usage.js" ] && warn "The widget script is still in Scriptable. Delete it there if you like."
  echo; echo "Done. Nothing else was left behind."
  exit 0
fi

# ---------- 0. Checks ----------
say "0. Checking this Mac"
[ "$(uname)" = "Darwin" ] || die "This installer is for macOS (Linux/Windows collectors are on the roadmap)."
command -v python3 >/dev/null || die "Python 3 is missing. Install it with:  xcode-select --install"
python3 -c 'import sys; sys.exit(sys.version_info < (3, 8))' || die "Python 3.8 or newer is needed."
ok "Python $(python3 -c 'import platform; print(platform.python_version())')"
if [ -z "$JOIN" ]; then
  command -v npx >/dev/null || die "Node.js is needed to talk to Cloudflare. Install it from https://nodejs.org (or: brew install node), then run this again."
  ok "Node $(node --version)"
fi

# Where are the project files? (next to this script, or download them when piped from curl)
SRC=""
if [ -n "${BASH_SOURCE[0]:-}" ] && [ -f "$(dirname "${BASH_SOURCE[0]}")/collector/collector.py" ]; then
  SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
else
  TMP=$(mktemp -d)
  trap 'rm -rf "$TMP"' EXIT
  curl -fsSL "https://github.com/$REPO/archive/refs/heads/main.tar.gz" | tar -xz -C "$TMP" --strip-components 1 \
    || die "Couldn't download the project from GitHub."
  SRC="$TMP"
fi
ok "Project files: $SRC"

# ---------- 1. Copy the collector into ~/.ai-usage-widget ----------
say "1. Installing the collector in $APP_DIR"
mkdir -p "$APP_DIR/worker"
chmod 700 "$APP_DIR"
rm -rf "$APP_DIR/collector"
cp -R "$SRC/collector" "$APP_DIR/collector"
find "$APP_DIR/collector" -name '__pycache__' -prune -exec rm -rf {} +
cp "$SRC/worker/worker.js" "$APP_DIR/worker/worker.js"
cp "$SRC/widget/ai-usage.js" "$APP_DIR/ai-usage.js"
[ -f "$APP_DIR/manual.json" ] || cp "$SRC/collector/manual.example.json" "$APP_DIR/manual.json"
ok "Copied (your manual.json and config.json are never overwritten)"

CONFIG="$APP_DIR/config.json"
config_get() { python3 -c "import json,sys; print(json.load(open(sys.argv[1])).get(sys.argv[2],''))" "$CONFIG" "$1" 2>/dev/null || true; }
config_set() { python3 - "$CONFIG" "$1" "$2" <<'PY'
import json, os, sys
path, key, value = sys.argv[1], sys.argv[2], sys.argv[3]
data = json.load(open(path)) if os.path.exists(path) else {}
data[key] = {"true": True, "false": False}.get(value, value)
with open(path, "w") as f:
    json.dump(data, f, indent=2)
os.chmod(path, 0o600)
PY
}

# ---------- 2. Your own Worker at Cloudflare ----------
if [ -n "$JOIN" ]; then
  say "2. Joining an existing Worker"
  PARSED=$(python3 - "$JOIN" <<'PY'
import sys, urllib.parse
s = sys.argv[1].strip()
if s.startswith("scriptable:"):
    q = urllib.parse.parse_qs(urllib.parse.urlsplit(s).query)
    url, key = q.get("url", [""])[0], q.get("key", [""])[0]
else:
    url, _, key = s.partition("|")
print(url.strip() + "\n" + key.strip())
PY
)
  URL=$(echo "$PARSED" | sed -n 1p); SECRET=$(echo "$PARSED" | sed -n 2p)
  [[ "$URL" == https://* ]] && [ -n "$SECRET" ] || die "--join needs the setup link or \"URL|KEY\" from your first Mac."
  config_set url "$URL"; config_set secret "$SECRET"
  ok "Saved the Worker address and key"
else
  say "2. Putting YOUR Worker online at Cloudflare (free plan is plenty)"
  cd "$APP_DIR/worker"
  if ! $WRANGLER whoami 2>&1 | grep -qiE "associated with the email|You are logged in"; then
    echo "  A browser window will open: log in to Cloudflare (or sign up free) and click Allow."
    $WRANGLER login
  fi
  ok "Logged in to Cloudflare"

  KV_ID=$(grep -oE '[0-9a-f]{32}' wrangler.toml 2>/dev/null | head -1 || true)
  if [ -z "$KV_ID" ]; then
    # Reuse storage from an earlier install with the same name, or make new storage
    KV_ID=$($WRANGLER kv namespace list 2>/dev/null | python3 -c "
import json, sys
try: items = json.load(sys.stdin)
except Exception: items = []
n = sys.argv[1]
print(next((i['id'] for i in items if i.get('title') in (n + '-usage', n + '-' + n + '-usage')), ''))" "$NAME" || true)
    if [ -z "$KV_ID" ]; then
      printf 'name = "%s"\nmain = "worker.js"\ncompatibility_date = "2026-01-01"\n' "$NAME" > wrangler.toml
      KV_OUT=$($WRANGLER kv namespace create "$NAME-usage" 2>&1) || { echo "$KV_OUT"; die "Couldn't create storage."; }
      KV_ID=$(echo "$KV_OUT" | grep -oE '[0-9a-f]{32}' | head -1)
      [ -n "$KV_ID" ] || { echo "$KV_OUT"; die "Couldn't read the new storage id."; }
    fi
  fi
  cat > wrangler.toml <<EOF
# Made by install.sh. Your Worker's name and its storage id.
name = "$NAME"
main = "worker.js"
compatibility_date = "2026-01-01"

[[kv_namespaces]]
binding = "USAGE"
id = "$KV_ID"
EOF
  ok "Storage ready"

  DEPLOY_OUT=$($WRANGLER deploy 2>&1) || { echo "$DEPLOY_OUT"; die "Deploy failed. If it mentions a workers.dev subdomain, open the Cloudflare dashboard → Workers once to pick one, then run this again."; }
  URL=$(echo "$DEPLOY_OUT" | grep -oE 'https://[a-zA-Z0-9.-]+\.workers\.dev' | head -1)
  [ -n "$URL" ] || URL=$(config_get url)
  [ -n "$URL" ] || { echo "$DEPLOY_OUT"; die "Deployed, but couldn't find the Worker's address."; }
  ok "Worker online: $URL"

  SECRET=$(config_get secret)
  if [ -z "$SECRET" ] || [ "$(config_get url)" != "$URL" ]; then
    SECRET=$(openssl rand -hex 24)
    echo "$SECRET" | $WRANGLER secret put SECRET >/dev/null 2>&1 || die "Couldn't set the secret key."
    ok "New secret key set"
  else
    ok "Kept your existing secret key"
  fi
  config_set url "$URL"; config_set secret "$SECRET"
  cd "$APP_DIR"

  # Wait for the Worker to answer before going on (new workers.dev names take a moment)
  for _ in $(seq 1 20); do
    curl -fsS -A "ai-usage-widget-installer" "$URL/health" >/dev/null 2>&1 && break
    sleep 3
  done
fi

# ---------- 3. Optional: automatic Claude weekly-limit % ----------
say "3. Optional: real Claude weekly-limit %"
if [ -z "$CLAUDE_LIMIT" ]; then
  if [ -n "$(config_get claude_limit_auto)" ]; then
    CLAUDE_LIMIT=$([ "$(config_get claude_limit_auto)" = "True" ] && echo 1 || echo 0)
  else
    echo "  The Claude bar can fill itself in. This reads Claude Code's login on this Mac and"
    echo "  asks api.anthropic.com for your weekly usage. The login only ever goes to Anthropic,"
    echo "  never to your Worker. ⚠️  It uses an UNOFFICIAL endpoint that may stop working"
    echo "  (then the bar just falls back to manual.json)."
    case "$(ask 'Turn it on? [y/N]' n)" in [yY]*) CLAUDE_LIMIT=1 ;; *) CLAUDE_LIMIT=0 ;; esac
  fi
fi
config_set claude_limit_auto "$([ "$CLAUDE_LIMIT" = 1 ] && echo true || echo false)"
ok "Automatic Claude limit: $([ "$CLAUDE_LIMIT" = 1 ] && echo on || echo off)  (change it in $CONFIG)"

# ---------- 4. Run every 15 minutes ----------
say "4. Running the collector every 15 minutes"
PY=$(command -v python3)
mkdir -p "$HOME/Library/LaunchAgents"
cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array><string>$PY</string><string>$APP_DIR/collector/collector.py</string></array>
  <key>StartInterval</key><integer>900</integer>
  <key>RunAtLoad</key><true/>
  <key>StandardOutPath</key><string>$APP_DIR/last_run.log</string>
  <key>StandardErrorPath</key><string>$APP_DIR/last_run.log</string>
</dict>
</plist>
EOF
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST"
ok "Scheduled (log: $APP_DIR/last_run.log)"

say "5. First run"
python3 "$APP_DIR/collector/collector.py" || warn "The first run had a problem. Check the message above."

# ---------- 6. The iPhone ----------
say "6. Your iPhone"
LINK=$(python3 -c "import sys,urllib.parse as u; print('scriptable:///run?scriptName=AI%20Usage&url='+u.quote(sys.argv[1],safe='')+'&key='+u.quote(sys.argv[2],safe=''))" "$URL" "$SECRET")
umask 077
printf 'Setup link (scan as QR or open on the iPhone):\n%s\n\nWidget parameter (manual alternative):\n%s|%s\n\nOn another Mac:\n./install.sh --join "%s"\n' \
  "$LINK" "$URL" "$SECRET" "$LINK" > "$APP_DIR/phone-setup.txt"

if [ -d "$SCRIPTABLE" ]; then
  cp "$APP_DIR/ai-usage.js" "$SCRIPTABLE/AI Usage.js"
  ok "Copied the widget script to Scriptable (via iCloud Drive)"
  STEP1="1. Open Scriptable once, and check that 'AI Usage' is in the list (iCloud can take a minute)."
else
  STEP1="1. Install Scriptable (free, App Store). Make a new script named exactly: AI Usage
     and paste in: https://raw.githubusercontent.com/$REPO/main/widget/ai-usage.js"
fi

if [ -z "$JOIN" ]; then
  echo "  $STEP1"
  echo "  2. Point the iPhone camera at this QR code and tap the Scriptable link."
  echo "     (It saves your Worker address + key inside Scriptable on your phone.)"
  echo
  if command -v qrencode >/dev/null; then
    qrencode -t ansiutf8 "$LINK"
  else
    printf '%s' "$LINK" | npx --yes qrcode-terminal@0.12.0 2>/dev/null || warn "Couldn't draw the QR code. Open the link in $APP_DIR/phone-setup.txt on the iPhone instead."
  fi
  echo
  echo "  3. Long-press the home screen → + → Scriptable → Medium → Add Widget."
  echo "     Tap it → Script: AI Usage. Done."
  echo
  echo "  The QR, the link and the command for a second Mac are saved in $APP_DIR/phone-setup.txt"
  echo "  (keep that private: it holds your key)."
fi
echo
ok "All done."

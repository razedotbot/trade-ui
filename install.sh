#!/usr/bin/env bash
# Raze Trade UI on a server, in one command:
#
#   curl -fsSL https://raw.githubusercontent.com/razedotbot/trade-ui/main/install.sh | sudo bash -s -- trade.example.com
#
# Before: point the domain's DNS (an A record) at this server, and open ports
# 80 and 443. The script asks for your Raze API key (or reads RAZE_API_KEY),
# then installs, in /opt/trade-ui: Node.js, the Trade UI server of the latest
# release, and Caddy for HTTPS (a Let's Encrypt certificate for the domain).
# Both run as systemd services (trade-ui, trade-ui-caddy). At the end it prints
# the link where you choose your password.
#
# Run it again to update to the latest release: settings and wallets stay.
# Settings: /etc/trade-ui/trade-ui.env. Wallets (the encrypted vault):
# /var/lib/trade-ui, back it up.
#
# Options: --version vX.Y.Z (instead of the latest release; v0.5.0 or
# later), --key-file FILE (the key in a file, instead of the prompt; or
# RAZE_API_KEY in the environment). Never on the command line: ps shows it.
# Linux with systemd, x86_64 or arm64, run as root.
#
# Everything runs from main, called on the last line: a download cut off
# half way runs nothing.
set -euo pipefail
umask 022

REPO="razedotbot/trade-ui"
PREFIX=/opt/trade-ui
ETC=/etc/trade-ui
DATA=/var/lib/trade-ui
ENV_FILE="$ETC/trade-ui.env"
# Test hooks (a mirror, or a private ACME CA such as Pebble): not for normal use.
DOWNLOAD="${TRADE_UI_DOWNLOAD:-}"
ACME_CA="${TRADE_UI_ACME_CA:-}"
ACME_CA_ROOT="${TRADE_UI_ACME_CA_ROOT:-}"

say() { printf '\033[1m%s\033[0m\n' "$*"; }
die() { printf '\n\033[31mError:\033[0m %s\n' "$*" >&2; exit 1; }
tty_read() { # prompt, variable, [silent]
  [ -r /dev/tty ] || die "no terminal to ask on: pass $4"
  if [ "${3:-}" = silent ]; then read -rs -p "$1" "$2" </dev/tty; echo >/dev/tty; else read -r -p "$1" "$2" </dev/tty; fi
}
env_get() { [ -f "$ENV_FILE" ] && sed -n "s/^$1=//p" "$ENV_FILE" | tail -n1 || true; }
port_busy() { (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null; }
# Releases older than this are refused: before 0.4.4 an order could fill
# twice, and before 0.5.0 a release has no server bundle to install.
MIN_VERSION=0.5.0
version_ok() { [ "$(printf '%s\n%s\n' "$MIN_VERSION" "${1#v}" | sort -V | head -n1)" = "$MIN_VERSION" ]; }
# GET with the API key as a header read from stdin, never in curl's arguments.
api_get() { printf 'x-api-key: %s\n' "$KEY" | curl -s -o /dev/null -w '%{http_code}' -m 15 -H @- "$1" || true; }

# Start the service and wait until it answers (PORT is set by main).
start_and_wait() {
  systemctl restart trade-ui >/dev/null 2>&1 || true
  for _ in $(seq 1 60); do
    curl -fs -o /dev/null -m 2 "http://127.0.0.1:$PORT/api/auth/status" && return 0
    sleep 1
  done
  return 1
}

main() {

DOMAIN="" KEY="${RAZE_API_KEY:-}" VERSION=""
while [ $# -gt 0 ]; do
  case "$1" in
    --key|--key=*) die "a key on the command line shows in ps: paste it at the prompt, or use --key-file FILE or RAZE_API_KEY" ;;
    --key-file) [ -r "${2:-}" ] || die "cannot read the key file ${2:-}"; KEY="$(cat "$2")"; shift 2 ;;
    --key-file=*) [ -r "${1#*=}" ] || die "cannot read the key file ${1#*=}"; KEY="$(cat "${1#*=}")"; shift ;;
    --version) VERSION="${2:-}"; shift 2 ;;
    --version=*) VERSION="${1#*=}"; shift ;;
    -h|--help) sed -n '2,25p' "$0" 2>/dev/null || true; exit 0 ;;
    -*) die "unknown option $1" ;;
    *) DOMAIN="$1"; shift ;;
  esac
done

if [ -n "$VERSION" ]; then
  printf '%s' "$VERSION" | grep -Eq '^v?[0-9]+\.[0-9]+\.[0-9]+$' || die "--version takes a release like v$MIN_VERSION"
  case "$VERSION" in v*) ;; *) VERSION="v$VERSION" ;; esac
  version_ok "$VERSION" || die "Trade UI $VERSION is too old for this script: before 0.4.4 an order could fill twice, and only v$MIN_VERSION or later has a server bundle. Pick v$MIN_VERSION or later."
fi
[ "$(id -u)" = 0 ] || die "run it as root (sudo bash -s -- $DOMAIN)"
command -v systemctl >/dev/null && [ -d /run/systemd/system ] || die "this needs a Linux server with systemd"
for c in curl tar gzip sha256sum sha512sum getent; do command -v "$c" >/dev/null || die "$c is missing (apt install curl tar gzip coreutils)"; done
case "$(uname -m)" in
  x86_64|amd64) NODE_ARCH=x64 CADDY_ARCH=amd64 ;;
  aarch64|arm64) NODE_ARCH=arm64 CADDY_ARCH=arm64 ;;
  *) die "unsupported CPU $(uname -m): x86_64 or arm64 only" ;;
esac

# ── what to install ─────────────────────────────────────────────────────
if [ -z "$DOMAIN" ]; then
  old="$(env_get TRADE_UI_PUBLIC_URL)"; DOMAIN="${old#https://}"
fi
[ -n "$DOMAIN" ] || tty_read "Domain for Trade UI (its DNS must point at this server), e.g. trade.example.com: " DOMAIN "" "the domain as the first argument"
DOMAIN="${DOMAIN#https://}"; DOMAIN="${DOMAIN#http://}"; DOMAIN="${DOMAIN%%/*}"; DOMAIN="$(printf '%s' "$DOMAIN" | tr 'A-Z' 'a-z')"
printf '%s' "$DOMAIN" | grep -Eq '^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z0-9-]{2,}$' || die "\"$DOMAIN\" is not a domain name"
getent ahosts "$DOMAIN" >/dev/null || die "$DOMAIN does not resolve yet. Add a DNS A record for it pointing at this server's IP address, wait a minute, and run this again."

[ -n "$KEY" ] || KEY="$(env_get RAZE_API_KEY)"
if [ -z "$KEY" ]; then
  echo "Your Raze API key: get one at https://raze.bot/keys"
  tty_read "Paste it here (hidden): " KEY silent "--key-file FILE or RAZE_API_KEY"
fi
KEY="$(printf '%s' "$KEY" | tr -d '[:space:]')"
[ -n "$KEY" ] || die "no API key"
code="$(api_get https://api.raze.bot/prices)"
case "$code" in
  401|403) die "api.raze.bot refused this key. Copy it again from https://raze.bot/keys" ;;
  2*) ;;
  *) echo "  (could not check the key with api.raze.bot: HTTP $code; going on)" ;;
esac

if [ -z "$DOWNLOAD" ]; then
  if [ -n "$VERSION" ]; then DOWNLOAD="https://github.com/$REPO/releases/download/$VERSION"
  else DOWNLOAD="https://github.com/$REPO/releases/latest/download"; fi
fi

TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
fetch() { curl -fsSL --retry 3 -o "$2" "$1" || die "could not download $1"; }

# ── an install exposed by 0.5.0 ─────────────────────────────────────────
# Trade UI 0.5.0's script left node/ and app/ owned by the archives' uids
# (1000, 1001): whoever has one of those accounts could have changed the code
# that holds the vault. Then nothing under PREFIX is run, not even to read a
# version: it is all installed again from verified downloads.
EXPOSED=""
if [ -d "$PREFIX" ]; then
  EXPOSED="$(find "$PREFIX" \( ! -user root -o ! -group root -o \( -perm /022 ! -type l \) \) -printf '%u:%g %M %p\n' 2>/dev/null | head -n 5 || true)"
fi
if [ -n "$EXPOSED" ]; then
  OWNERS="$(find "$PREFIX" \( ! -user root -o ! -group root \) -printf '%u (uid %U)\n' 2>/dev/null | sort -u | paste -sd, - | sed 's/,/, /g' || true)"
  say "This install was exposed"
  echo "  Files under $PREFIX were not only root's, for example:"
  printf '%s\n' "$EXPOSED" | sed 's/^/    /'
  echo "  Their owners (${OWNERS:-none: group or world writable}) could have changed the code"
  echo "  that holds your vault. Nothing from it is run: Node.js, Trade UI and Caddy are"
  echo "  installed again from verified downloads. Trade UI stops now: its vault locks,"
  echo "  and automatic orders pause until you unlock it again."
  echo "  If one of those accounts exists on this server and is not yours alone, treat the"
  echo "  vault as exposed: move your funds to new wallets."
  systemctl stop trade-ui trade-ui-caddy 2>/dev/null || true
  rm -rf "$PREFIX/node" "$PREFIX/node.new" "$PREFIX/app" "$PREFIX/app.new" "$PREFIX/app.old" "$PREFIX/app.failed" "$PREFIX/bin"
  chown root:root "$PREFIX" && chmod 755 "$PREFIX"
fi

# ── Node.js ─────────────────────────────────────────────────────────────
say "1/4 Node.js"
fetch https://nodejs.org/dist/latest-v24.x/SHASUMS256.txt "$TMP/node.sums"
NODE_FILE="$(grep -oE "node-v[0-9.]+-linux-$NODE_ARCH\.tar\.gz" "$TMP/node.sums" | head -n1)"
[ -n "$NODE_FILE" ] || die "no Node.js 24 build for linux-$NODE_ARCH"
NODE_VER="${NODE_FILE%-linux-*}"
# Always from the verified download: the node/ already there is never run,
# not even for its version (an install exposed by 0.5.0 and re-run with
# 0.5.1 is root's again, so nothing shows a node another account swapped).
fetch "https://nodejs.org/dist/latest-v24.x/$NODE_FILE" "$TMP/$NODE_FILE"
(cd "$TMP" && grep " $NODE_FILE\$" node.sums | sha256sum -c --quiet) || die "Node.js download does not match its checksum"
rm -rf "$PREFIX/node.new" && mkdir -p "$PREFIX/node.new"
tar --no-same-owner --no-same-permissions -xzf "$TMP/$NODE_FILE" -C "$PREFIX/node.new" --strip-components=1
rm -rf "$PREFIX/node" && mv "$PREFIX/node.new" "$PREFIX/node"
echo "  $NODE_VER"

# ── Trade UI ────────────────────────────────────────────────────────────
say "2/4 Trade UI"
fetch "$DOWNLOAD/SHA256SUMS.txt" "$TMP/sums"
fetch "$DOWNLOAD/raze-trade-ui-server.tar.gz" "$TMP/raze-trade-ui-server.tar.gz"
(cd "$TMP" && grep ' raze-trade-ui-server.tar.gz$' sums | sha256sum -c --quiet) || die "Trade UI download does not match its checksum"
rm -rf "$PREFIX/app.new" && mkdir -p "$PREFIX/app.new"
tar --no-same-owner --no-same-permissions -xzf "$TMP/raze-trade-ui-server.tar.gz" -C "$PREFIX/app.new"
APP_VER="$("$PREFIX/node/bin/node" -p 'require(process.argv[1]).version' "$PREFIX/app.new/package.json" 2>/dev/null || echo "?")"
version_ok "$APP_VER" || die "the downloaded Trade UI is $APP_VER: this script installs $MIN_VERSION or later"
id tradeui >/dev/null 2>&1 || useradd --system --home-dir "$DATA" --shell /usr/sbin/nologin tradeui
mkdir -p "$ETC" && chmod 755 "$ETC"

PORT="$(env_get PORT)"
if [ -z "$PORT" ]; then
  PORT=3000
  while port_busy "$PORT"; do PORT=$((PORT + 1)); done
fi
SETUP="$(env_get TRADE_UI_SETUP_TOKEN)"
[ -n "$SETUP" ] || SETUP="$(head -c 18 /dev/urandom | base64 | tr '+/' '-_' | tr -d '=')"
umask 077
cat >"$ENV_FILE.new" <<EOF
# Raze Trade UI settings (README → Configuration). Restart after a change:
#   systemctl restart trade-ui
RAZE_API_KEY=$KEY
TRADE_UI_PUBLIC_URL=https://$DOMAIN
PORT=$PORT
TRADE_UI_SETUP_TOKEN=$SETUP
EOF
# Keep the lines the user added (RPCs and the rest).
if [ -f "$ENV_FILE" ]; then
  grep -vE '^(RAZE_API_KEY|TRADE_UI_PUBLIC_URL|PORT|TRADE_UI_SETUP_TOKEN)=|^# (Raze Trade UI settings|  systemctl restart)' "$ENV_FILE" >>"$ENV_FILE.new" || true
fi
mv "$ENV_FILE.new" "$ENV_FILE"
umask 022

cat >/etc/systemd/system/trade-ui.service <<EOF
[Unit]
Description=Raze Trade UI
After=network-online.target
Wants=network-online.target

[Service]
User=tradeui
Group=tradeui
WorkingDirectory=$PREFIX/app
Environment=NODE_ENV=production
Environment=HOST=127.0.0.1
Environment=TRADE_UI_DATA_DIR=$DATA
EnvironmentFile=$ENV_FILE
ExecStart=$PREFIX/node/bin/node $PREFIX/app/server.mjs
Restart=on-failure
RestartSec=3
StateDirectory=trade-ui
StateDirectoryMode=0700
NoNewPrivileges=true
PrivateTmp=true
PrivateDevices=true
ProtectSystem=strict
ProtectHome=true
ProtectKernelTunables=true
ProtectKernelModules=true
ProtectControlGroups=true
RestrictSUIDSGID=true
LockPersonality=true
CapabilityBoundingSet=
UMask=0077
# The unlocked key lives in this process's memory: no core dumps of it.
LimitCORE=0

[Install]
WantedBy=multi-user.target
EOF

WAS_RUNNING=0 OLD_VER="the version before"
if systemctl is-active --quiet trade-ui; then
  WAS_RUNNING=1
  OLD_VER="$("$PREFIX/node/bin/node" -p 'require(process.argv[1]).version' "$PREFIX/app/package.json" 2>/dev/null || echo "?")"
  echo "  Trade UI $OLD_VER is running: updating restarts it. Its vault locks, and"
  echo "  automatic orders (limit, take-profit, stop-loss) pause until you unlock it again."
fi
systemctl stop trade-ui 2>/dev/null || true
rm -rf "$PREFIX/app.old"; [ -d "$PREFIX/app" ] && mv "$PREFIX/app" "$PREFIX/app.old"
mv "$PREFIX/app.new" "$PREFIX/app"
# The code and Node.js the service runs belong to root, whatever the archives
# said and whatever an older install left: no other account may change them.
chown -R root:root "$PREFIX" && chmod -R go-w "$PREFIX"
systemctl daemon-reload
systemctl enable trade-ui >/dev/null 2>&1 || true
if ! start_and_wait; then
  journalctl -u trade-ui -n 30 --no-pager || true
  [ -d "$PREFIX/app.old" ] || die "Trade UI $APP_VER did not start (its log is above)"
  # Back to the version that ran before, as it was.
  systemctl stop trade-ui 2>/dev/null || true
  rm -rf "$PREFIX/app.failed" && mv "$PREFIX/app" "$PREFIX/app.failed" && mv "$PREFIX/app.old" "$PREFIX/app"
  start_and_wait || die "Trade UI $APP_VER did not start, and neither did the version before it (its log is above)"
  die "Trade UI $APP_VER did not start (its log is above): back on the version before it ($OLD_VER), which is running. Unlock it to resume your orders."
fi
echo "  Trade UI $APP_VER on 127.0.0.1:$PORT"

# ── HTTPS ───────────────────────────────────────────────────────────────
say "3/4 HTTPS (Caddy)"
OWN_CADDY=1
if ! systemctl is-active --quiet trade-ui-caddy && { port_busy 80 || port_busy 443; }; then
  OWN_CADDY=0
fi
if [ "$OWN_CADDY" = 1 ]; then
  CADDY_TAG="$(curl -fsSLI -o /dev/null -w '%{url_effective}' https://github.com/caddyserver/caddy/releases/latest)"; CADDY_TAG="${CADDY_TAG##*/}"
  CADDY_VER="${CADDY_TAG#v}"
  printf '%s' "$CADDY_VER" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$' || die "could not find Caddy's latest release"
  # Always from the verified download too, like Node.js: the binary already
  # there is never run.
  CF="caddy_${CADDY_VER}_linux_${CADDY_ARCH}.tar.gz"
  fetch "https://github.com/caddyserver/caddy/releases/download/$CADDY_TAG/$CF" "$TMP/$CF"
  fetch "https://github.com/caddyserver/caddy/releases/download/$CADDY_TAG/caddy_${CADDY_VER}_checksums.txt" "$TMP/caddy.sums"
  (cd "$TMP" && grep " $CF\$" caddy.sums | sha512sum -c --quiet) || die "Caddy download does not match its checksum"
  mkdir -p "$TMP/caddy" "$PREFIX/bin" && tar -xzf "$TMP/$CF" -C "$TMP/caddy" caddy
  install -m 755 "$TMP/caddy/caddy" "$PREFIX/bin/caddy.new" && mv "$PREFIX/bin/caddy.new" "$PREFIX/bin/caddy"
  echo "  Caddy $CADDY_VER"
  {
    # No admin API: any local account could reconfigure Caddy through it.
    # A change of this file takes a restart: systemctl restart trade-ui-caddy.
    printf '{\n\tadmin off\n'
    if [ -n "$ACME_CA" ]; then
      printf '\tacme_ca %s\n' "$ACME_CA"
      [ -n "$ACME_CA_ROOT" ] && printf '\tacme_ca_root %s\n' "$ACME_CA_ROOT"
    fi
    printf '}\n\n%s {\n\treverse_proxy 127.0.0.1:%s\n}\n' "$DOMAIN" "$PORT"
  } >"$ETC/Caddyfile"
  cat >/etc/systemd/system/trade-ui-caddy.service <<EOF
[Unit]
Description=HTTPS for Raze Trade UI (Caddy)
After=network-online.target trade-ui.service
Wants=network-online.target

[Service]
DynamicUser=yes
StateDirectory=trade-ui-caddy
Environment=XDG_DATA_HOME=/var/lib/trade-ui-caddy XDG_CONFIG_HOME=/var/lib/trade-ui-caddy HOME=/var/lib/trade-ui-caddy
ExecStart=$PREFIX/bin/caddy run --config $ETC/Caddyfile --adapter caddyfile
AmbientCapabilities=CAP_NET_BIND_SERVICE
CapabilityBoundingSet=CAP_NET_BIND_SERVICE
Restart=on-failure
RestartSec=3
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true

[Install]
WantedBy=multi-user.target
EOF
  systemctl daemon-reload
  systemctl enable trade-ui-caddy >/dev/null 2>&1 || true
  systemctl restart trade-ui-caddy
  if command -v ufw >/dev/null && ufw status 2>/dev/null | grep -q '^Status: active'; then
    ufw allow 80/tcp >/dev/null && ufw allow 443/tcp >/dev/null && echo "  opened ports 80 and 443 in ufw"
  fi
fi

# ── done ────────────────────────────────────────────────────────────────
say "4/4 Certificate for $DOMAIN"
URL="https://$DOMAIN"
if [ "$OWN_CADDY" = 1 ]; then
  ok=0
  for _ in $(seq 1 90); do
    if curl -fsS -o /dev/null -m 5 --resolve "$DOMAIN:443:127.0.0.1" "$URL/api/auth/status" 2>/dev/null; then ok=1; break; fi
    sleep 2
  done
  if [ "$ok" = 0 ]; then
    journalctl -u trade-ui-caddy -n 15 --no-pager | grep -iE 'error|challenge|obtain' | tail -n 6 || true
    echo
    echo "No certificate yet. Check that $DOMAIN points at this server's public IP"
    echo "($(getent ahosts "$DOMAIN" | awk '{print $1}' | sort -u | tr '\n' ' ')) and that ports 80 and 443 are open"
    echo "(also in your provider's firewall). Caddy keeps trying: journalctl -u trade-ui-caddy -f"
  fi
else
  echo "  Ports 80/443 are already served by another web server on this machine: Trade UI"
  echo "  was set up without its own HTTPS. Add this to that server, e.g. in Caddy:"
  echo
  echo "    $DOMAIN {"
  echo "        reverse_proxy 127.0.0.1:$PORT"
  echo "    }"
  echo
  echo "  (Nginx: proxy_pass http://127.0.0.1:$PORT with Host, X-Forwarded-Proto and the WebSocket upgrade.)"
fi

INIT="$(curl -fsS -m 5 "http://127.0.0.1:$PORT/api/auth/status" 2>/dev/null || true)"
echo
if printf '%s' "$INIT" | grep -q '"initialized":false'; then
  say "Trade UI $APP_VER is ready. Open this link to choose your password:"
  echo
  echo "    $URL/?setup=$SETUP"
  echo
  echo "The link works once, for the first password. Keep the recovery key it shows offline."
else
  say "Trade UI $APP_VER is running at $URL"
  [ "$WAS_RUNNING" = 1 ] && echo "Its vault is locked after the update: unlock it there to resume your orders."
fi
echo "Settings: $ENV_FILE · wallets: $DATA (back it up) · logs: journalctl -u trade-ui"
}

main "$@"

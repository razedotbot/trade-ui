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
# Options: --key KEY (instead of the prompt), --version vX.Y.Z (instead of
# the latest release). Linux with systemd, x86_64 or arm64, run as root.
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

DOMAIN="" KEY="${RAZE_API_KEY:-}" VERSION=""
while [ $# -gt 0 ]; do
  case "$1" in
    --key) KEY="${2:-}"; shift 2 ;;
    --key=*) KEY="${1#*=}"; shift ;;
    --version) VERSION="${2:-}"; shift 2 ;;
    --version=*) VERSION="${1#*=}"; shift ;;
    -h|--help) sed -n '2,20p' "$0" 2>/dev/null || true; exit 0 ;;
    -*) die "unknown option $1" ;;
    *) DOMAIN="$1"; shift ;;
  esac
done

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
  tty_read "Paste it here (hidden): " KEY silent "--key KEY or RAZE_API_KEY=…"
fi
KEY="$(printf '%s' "$KEY" | tr -d '[:space:]')"
[ -n "$KEY" ] || die "no API key"
code="$(curl -s -o /dev/null -w '%{http_code}' -m 15 -H "x-api-key: $KEY" https://api.raze.bot/prices || true)"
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

# ── Node.js ─────────────────────────────────────────────────────────────
say "1/4 Node.js"
fetch https://nodejs.org/dist/latest-v24.x/SHASUMS256.txt "$TMP/node.sums"
NODE_FILE="$(grep -oE "node-v[0-9.]+-linux-$NODE_ARCH\.tar\.gz" "$TMP/node.sums" | head -n1)"
[ -n "$NODE_FILE" ] || die "no Node.js 24 build for linux-$NODE_ARCH"
NODE_VER="${NODE_FILE%-linux-*}"
if [ "$("$PREFIX/node/bin/node" --version 2>/dev/null || true)" = "${NODE_VER#node-}" ]; then
  echo "  $NODE_VER already there"
else
  fetch "https://nodejs.org/dist/latest-v24.x/$NODE_FILE" "$TMP/$NODE_FILE"
  (cd "$TMP" && grep " $NODE_FILE\$" node.sums | sha256sum -c --quiet) || die "Node.js download does not match its checksum"
  rm -rf "$PREFIX/node.new" && mkdir -p "$PREFIX/node.new"
  tar --no-same-owner --no-same-permissions -xzf "$TMP/$NODE_FILE" -C "$PREFIX/node.new" --strip-components=1
  rm -rf "$PREFIX/node" && mv "$PREFIX/node.new" "$PREFIX/node"
  echo "  $NODE_VER"
fi

# ── Trade UI ────────────────────────────────────────────────────────────
say "2/4 Trade UI"
fetch "$DOWNLOAD/SHA256SUMS.txt" "$TMP/sums"
fetch "$DOWNLOAD/raze-trade-ui-server.tar.gz" "$TMP/raze-trade-ui-server.tar.gz"
(cd "$TMP" && grep ' raze-trade-ui-server.tar.gz$' sums | sha256sum -c --quiet) || die "Trade UI download does not match its checksum"
rm -rf "$PREFIX/app.new" && mkdir -p "$PREFIX/app.new"
tar --no-same-owner --no-same-permissions -xzf "$TMP/raze-trade-ui-server.tar.gz" -C "$PREFIX/app.new"
APP_VER="$("$PREFIX/node/bin/node" -p 'require(process.argv[1]).version' "$PREFIX/app.new/package.json" 2>/dev/null || echo "?")"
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

systemctl stop trade-ui 2>/dev/null || true
rm -rf "$PREFIX/app.old"; [ -d "$PREFIX/app" ] && mv "$PREFIX/app" "$PREFIX/app.old"
mv "$PREFIX/app.new" "$PREFIX/app"
# The code and Node.js the service runs belong to root, whatever the archives
# said and whatever an older install left: no other account may change them.
chown -R root:root "$PREFIX" && chmod -R go-w "$PREFIX"
systemctl daemon-reload
systemctl enable --now trade-ui >/dev/null 2>&1 || true
for _ in $(seq 1 60); do
  curl -fs -o /dev/null -m 2 "http://127.0.0.1:$PORT/api/auth/status" && break
  sleep 1
done
curl -fsS -o /dev/null -m 2 "http://127.0.0.1:$PORT/api/auth/status" || { journalctl -u trade-ui -n 30 --no-pager; die "Trade UI did not start (its log is above)"; }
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
  if "$PREFIX/bin/caddy" version 2>/dev/null | grep -q "^v$CADDY_VER "; then
    echo "  Caddy $CADDY_VER already there"
  else
    CF="caddy_${CADDY_VER}_linux_${CADDY_ARCH}.tar.gz"
    fetch "https://github.com/caddyserver/caddy/releases/download/$CADDY_TAG/$CF" "$TMP/$CF"
    fetch "https://github.com/caddyserver/caddy/releases/download/$CADDY_TAG/caddy_${CADDY_VER}_checksums.txt" "$TMP/caddy.sums"
    (cd "$TMP" && grep " $CF\$" caddy.sums | sha512sum -c --quiet) || die "Caddy download does not match its checksum"
    mkdir -p "$TMP/caddy" "$PREFIX/bin" && tar -xzf "$TMP/$CF" -C "$TMP/caddy" caddy
    install -m 755 "$TMP/caddy/caddy" "$PREFIX/bin/caddy.new" && mv "$PREFIX/bin/caddy.new" "$PREFIX/bin/caddy"
    echo "  Caddy $CADDY_VER"
  fi
  {
    if [ -n "$ACME_CA" ]; then
      printf '{\n\tacme_ca %s\n' "$ACME_CA"
      [ -n "$ACME_CA_ROOT" ] && printf '\tacme_ca_root %s\n' "$ACME_CA_ROOT"
      printf '}\n\n'
    fi
    printf '%s {\n\treverse_proxy 127.0.0.1:%s\n}\n' "$DOMAIN" "$PORT"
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
ExecReload=$PREFIX/bin/caddy reload --config $ETC/Caddyfile --adapter caddyfile --force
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
fi
echo "Settings: $ENV_FILE · wallets: $DATA (back it up) · logs: journalctl -u trade-ui"

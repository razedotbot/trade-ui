# Raze Trade UI

A trading terminal for [Raze](https://raze.bot) that runs on your own computer
or server: launchpads, charts, swaps, limit orders, take-profit and stop-loss,
a wallet tracker and price alerts, on Solana and eight EVM chains. Your wallets
stay encrypted on your machine, behind your password.

## Start in a few minutes

Try it first, with live data and trading off: [raze.bot/demo](https://raze.bot/demo).

**1. Get your Raze API key** at [raze.bot/keys](https://raze.bot/keys): sign
up, pick a plan and copy the key.

**2a. On your computer:** download the app, open it, paste the key, choose a
password. Nothing to edit.

| Windows | macOS | Linux |
| --- | --- | --- |
| [Installer (.exe)](https://github.com/razedotbot/trade-ui/releases/latest/download/raze-trade-ui-setup.exe) | [Apple Silicon (.dmg)](https://github.com/razedotbot/trade-ui/releases/latest/download/raze-trade-ui-mac-arm64.dmg) · [Intel (.dmg)](https://github.com/razedotbot/trade-ui/releases/latest/download/raze-trade-ui-mac-x64.dmg) | [AppImage](https://github.com/razedotbot/trade-ui/releases/latest/download/raze-trade-ui-linux-x86_64.AppImage) · [.deb](https://github.com/razedotbot/trade-ui/releases/latest/download/raze-trade-ui-linux-amd64.deb) |

The installers are not signed yet (each is attested and checksummed: see
[Signing](#signing)). On Windows, click **More info → Run anyway**.
On macOS, open the app once, then go to **System Settings → Privacy & Security →
Open Anyway**. On Linux, make the AppImage executable (`chmod +x`) and run it.

**2b. On a server, in the browser over HTTPS:** point a domain at the server
(a DNS A record, e.g. `trade.example.com`), then run this on the server:

```bash
curl -fsSL https://raw.githubusercontent.com/razedotbot/trade-ui/main/install.sh | sudo bash -s -- trade.example.com
```

It asks for the key, installs Trade UI with a certificate for the domain, and
prints the link where you choose your password:

```
Trade UI 0.7.1 is ready. Open this link to choose your password:

    https://trade.example.com/?setup=Xq3…
```

Run the same command again to update (the restart locks the vault: unlock it to
resume your orders). Trade UI tells you when a new version is out: a button at
the top shows what changed and the command to run. Any Linux server with systemd works
(Debian, Ubuntu…; x86_64 or arm64), with ports 80 and 443 open.

**3. Trade:** after the password, Trade UI shows your recovery key once. Write
it down. Then add a wallet (create a new one, or import a key) and fund it.

---

[Raze](https://raze.bot) is a developer API for crypto apps: multi-chain market
data over REST and WebSocket, quotes and unsigned swap transactions on Solana
and EVM chains, and a token-launch API ([API docs](https://raze.bot/docs)).
This terminal is an open-source client of it: you can read its code to see how
the API is used, or fork it for your own product. There is no account and no
third-party login: one Raze API key, and one password for the vault.

| Lock screen | Trenches |
| --- | --- |
| ![The lock screen](.github/assets/lock.png) | ![Trenches: new, migrating and migrated launches, live](.github/assets/trenches.png) |

## Contents

- [Start in a few minutes](#start-in-a-few-minutes)
- [How it works](#how-it-works)
- [Run it from the source](#run-it-from-the-source)
- [Host it on a server](#host-it-on-a-server)
- [Desktop app](#desktop-app)
- [Configuration](#configuration)
- [The lock and the wallets](#the-lock-and-the-wallets)
- [Swaps](#swaps)
- [Orders: limit, take-profit, stop-loss](#orders-limit-take-profit-stop-loss)
- [Alerts](#alerts)
- [Wallet tracker](#wallet-tracker)
- [Deploy](#deploy)
- [Development](#development)
- [Troubleshooting](#troubleshooting)
- [Security](SECURITY.md) · [License](LICENSE)

## How it works

```
 browser ──────────────► Trade UI server (server.mjs) ──────► api.raze.bot   market data, REST + WebSocket
  │ pages, charts,         │ the lock: password → session          (RAZE_API_KEY added here)
  │ addresses only         │ the vault: encrypted keys      ──────► router.raze.bot  quotes, swap builds (?chain=), launches
  │                        │ signs swaps and transfers      ──────► Solana / EVM RPCs  send, confirm, balances
  └─ never sees a key      └─ data/vault.json (0600)
```

- **One server process** serves the app and holds everything secret: the Raze
  API key (from its environment) and the vault of wallet keys (in its data
  folder). The browser gets addresses, balances and charts.
- **Everything under `/api/` is locked** until the password is entered. The
  password unlocks the vault; locking forgets the key.
- **Swaps:** the server asks the router for a quote and keeps it; the browser
  shows it and, to trade, names it. The server builds exactly that quote on
  the router for your wallet, signs it with the vault's key and sends it; the
  browser waits for the confirmation.

The full security model, and what it does not cover, is in
[SECURITY.md](SECURITY.md).

## Run it from the source

Requirements: Node.js 22.18 or newer (24 recommended), and a Raze API key from
[raze.bot](https://raze.bot).

```bash
git clone <this repository> trade-ui
cd trade-ui
npm ci
cp .env.example .env        # put your key in RAZE_API_KEY
npm run build
npm start
```

The server prints a link on its first start:

```
> trade-ui 0.7.1 on http://127.0.0.1:3000
  First run: choose your password at
    http://127.0.0.1:3000/?setup=Xq3…
```

Open it and choose a password. Trade UI then shows your **recovery key** once:
nine groups of four characters. Write it down and keep it offline; if you ever
forget the password, it sets a new one and your wallets stay. From then on
every visit asks for the password. The setup code in the link proves you run
the server; without it nobody can set the first password.

Prefer a window of its own? See [Desktop app](#desktop-app). On a server, use
[the install script](#one-command) instead.

## Host it on a server

Trade UI on a VPS is the same server, reached through **HTTPS**: over plain
HTTP your password would cross the network readable.

### One command

```bash
curl -fsSL https://raw.githubusercontent.com/razedotbot/trade-ui/main/install.sh | sudo bash -s -- trade.example.com
```

[install.sh](install.sh) needs a Linux server with systemd (x86_64 or arm64),
the domain's DNS pointing at it, and ports 80 and 443 open. It asks for your
Raze API key (or reads it from `--key-file FILE` or `RAZE_API_KEY`: never on
the command line, where `ps` would show it),
checks it with the API, and installs everything in `/opt/trade-ui`: Node.js 24,
the server of the latest release (`raze-trade-ui-server.tar.gz` on the release
page, checked against `SHA256SUMS.txt`), and [Caddy](https://caddyserver.com),
which gets the Let's Encrypt certificate. Trade UI runs as the `trade-ui`
service on 127.0.0.1, Caddy as `trade-ui-caddy`. At the end the script prints
the setup link.

- Settings: `/etc/trade-ui/trade-ui.env` (`RAZE_API_KEY`, `TRADE_UI_PUBLIC_URL`,
  and any other variable from [Configuration](#configuration)), then
  `systemctl restart trade-ui`.
- Wallets: `/var/lib/trade-ui`. Back it up.
- Update: run the command again (`--version v0.7.1` pins a release; nothing
  before v0.5.0). Settings and wallets stay. The restart locks the vault, so
  automatic orders pause until you unlock it again. If the new version does
  not start, the script puts the previous one back and starts it.
- Installed with the 0.5.0 script: before updating, run
  `sudo find /opt/trade-ui ! -user root | head`. If it prints anything, its
  files belonged to uid 1000 or 1001, and whoever has such an account
  (`getent passwd 1000 1001`) could have changed the code that holds your
  vault: if that is not you alone, move your funds to new wallets. The script
  never runs the Node.js or Caddy already there: it installs them again from
  their verified downloads every time.
- Already re-ran the 0.5.1 script over such an install, on a server where an
  account with uid 1000 or 1001 is not yours alone? That re-run ran the
  installed `node` as root, which such an account could have replaced, and
  then made every file root's, so the check above no longer shows anything.
  Treat the whole server as compromised, not only the vault: move your funds
  to new wallets and set up a new server.
- Caddy runs without its admin API (no local account can reconfigure it): after
  a change to `/etc/trade-ui/Caddyfile`, `systemctl restart trade-ui-caddy`.
- A web server already on ports 80/443: the script leaves it alone, installs
  Trade UI without its own HTTPS, and prints the `reverse_proxy` block to add.
- Logs: `journalctl -u trade-ui`, `journalctl -u trade-ui-caddy`.
- Remove: `systemctl disable --now trade-ui trade-ui-caddy`, then delete
  `/opt/trade-ui`, `/etc/trade-ui` and the two units in `/etc/systemd/system`
  (and `/var/lib/trade-ui` only once its wallets are backed up or empty).

### With Docker

```bash
cp .env.example .env
# RAZE_API_KEY=…
# TRADE_UI_PUBLIC_URL=https://trade.example.com
docker compose up -d
docker compose logs trade-ui     # the first-run link with the setup code
```

[docker-compose.yml](docker-compose.yml) publishes the port on 127.0.0.1 only;
the vault is in the `trade-ui-data` volume. Put a reverse proxy in front, for
example [Caddy](deploy/Caddyfile), which gets the certificate and passes
WebSockets as they are:

```
trade.example.com {
	reverse_proxy 127.0.0.1:3000
}
```

### With systemd

```bash
npm ci && npm run build && npm run bundle   # dist/server: the server and what it needs
sudo mkdir -p /opt/trade-ui && sudo cp -r dist/server/. /opt/trade-ui/
sudo useradd --system --home /var/lib/trade-ui tradeui
sudo install -m 600 .env /etc/trade-ui.env
sudo cp deploy/trade-ui.service /etc/systemd/system/
sudo systemctl enable --now trade-ui
journalctl -u trade-ui                       # the first-run link
```

The [unit](deploy/trade-ui.service) runs it as its own user, listening on
127.0.0.1, with the vault in `/var/lib/trade-ui`.

### A public demo

`TRADE_UI_DEMO=1` turns a server into a demo anyone can open: every screen with
live data, no lock screen, no password, no vault. Everything that would trade,
sign, hold a wallet, place an order, set an alert, follow a wallet or launch is
switched off, in the page and on the server (a `403 demo`), and the page
invites people to get Trade UI and a key instead. Raze runs one at
[raze.bot/demo](https://raze.bot/demo).

The API key stays on the server as always, and the proxies carry only what the
UI reads: `GET` on the API paths it uses, the WebSocket channels it subscribes
to, quotes, and no RPC. So that the demo is not a free API, every call needs
the short-lived cookie the demo's page sets (only the page starts a session;
its calls renew it), must come from that page, and counts against a limit per
visitor (an address from the reverse proxy's `X-Forwarded-For`; an IPv6 /64 is
one visitor, and the /64s of a /48 share ten times one visitor's limits) and
one for all visitors. A WebSocket closes when its session
ends, and carries the `wallet` channel only for the tracker's wallets:

| Variable | Default | |
|---|---|---|
| `TRADE_UI_DEMO` | — | `1`: demo mode |
| `TRADE_UI_DEMO_TRACKED` | — | the tracker's wallets, `label:chain[\|chain]:address`, comma-separated |
| `TRADE_UI_DEMO_RPS`, `TRADE_UI_DEMO_BURST` | 2, 60 | requests a second per visitor, and the burst (one person browsing) |
| `TRADE_UI_DEMO_GLOBAL_RPS`, `TRADE_UI_DEMO_GLOBAL_BURST` | 50, 200 | the same, all visitors together |
| `TRADE_UI_DEMO_VISITORS` | 20000 | visitors tracked at once |
| `TRADE_UI_DEMO_NETWORK` | 10 | an IPv6 /48 together: this many times one visitor's requests, sockets and subscriptions |
| `TRADE_UI_DEMO_SESSION_MINUTES` | 15 | life of the page's session cookie (the page renews it) |
| `TRADE_UI_DEMO_SOCKETS`, `TRADE_UI_DEMO_STREAMS` | 3, 2 | WebSockets and event streams of the API open per visitor |
| `TRADE_UI_DEMO_SOCKETS_TOTAL`, `TRADE_UI_DEMO_STREAMS_TOTAL` | 200, 12 | the same, all visitors together |
| `TRADE_UI_DEMO_SUBSCRIPTIONS` | 80 | WebSocket subscriptions per visitor, on all its sockets (the busiest page opens 67) |

Under a path of another site (`https://example.com/demo`), build and run with
the same `TRADE_UI_BASE_PATH`:

```bash
TRADE_UI_BASE_PATH=/demo npm run build && npm run bundle
TRADE_UI_DEMO=1 TRADE_UI_BASE_PATH=/demo TRADE_UI_PUBLIC_URL=https://example.com/demo node dist/server/server.mjs
```

and route `/demo` and `/demo/*` (WebSockets included) to it, before the site:

```
@demo path /demo /demo/*
handle @demo {
	reverse_proxy 127.0.0.1:3000
}
```

### Checklist

- HTTPS in front, and `TRADE_UI_PUBLIC_URL` set to its address: Trade UI
  answers `localhost` and IP addresses, and a domain only once it is told
  about it (protection against DNS rebinding); with an `https://` address it
  also marks its cookie `Secure` and sends HSTS.
- Nginx instead of Caddy: pass `Host`, `X-Forwarded-Proto`, and the WebSocket
  upgrade (`proxy_http_version 1.1`, `Upgrade`, `Connection`).
- Choose a long password: the server can be reached by anyone who finds it.
  Wrong passwords slow down for the address that typed them (up to 5 minutes
  between attempts), so a guesser elsewhere cannot lock you out. Behind a
  reverse proxy on the same machine the address is taken from the proxy's
  `X-Forwarded-For` (Caddy and Nginx set it).
- Back up the data folder and keep the recovery key offline: without the
  password or the recovery key, the vault cannot be opened.

## Desktop app

Installers are attached to each [release](../../releases), under names without
the version, so `releases/latest/download/<name>` always gives the latest:
`raze-trade-ui-setup.exe` (and `raze-trade-ui-portable.exe`) for Windows,
`raze-trade-ui-mac-arm64.dmg` and `raze-trade-ui-mac-x64.dmg` for macOS,
`raze-trade-ui-linux-x86_64.AppImage`, `raze-trade-ui-linux-arm64.AppImage`,
`raze-trade-ui-linux-amd64.deb` and `raze-trade-ui-linux-x64.tar.gz` for Linux.

On first launch the app asks for your Raze API key, with a link to
[raze.bot/keys](https://raze.bot/keys), then for the vault password. Your own
Solana RPC can be set later in Settings. It runs the same server inside,
listening on 127.0.0.1 only.

- Settings: menu **Trade UI → Settings…** (API key, RPC). **Lock** is
  Ctrl/Cmd+L.
- Data: **Trade UI → Open data folder** — `config.env` (the API key) and
  `data/vault.json`. On Linux `~/.config/Raze Trade UI`, on macOS
  `~/Library/Application Support/Raze Trade UI`, on Windows
  `%APPDATA%\Raze Trade UI`.

### Updates

From 0.6.0 the app updates itself. Every hour it asks GitHub for the newest
release; when there is one, it downloads the file for your install in the
background and checks it against the release's `SHA256SUMS.txt`. A button at
the top then says **Restart to update**. The update goes in when you click
it, or when you quit the app. Restarting locks Trade UI, so orders and alerts
pause until you unlock it again. Before you update, the window shows what
changed in each version you are about to get. After the update, *What's new*
shows the new version's changes once.

- **Trade UI → Check for Updates…** checks now; **Trade UI → What's New**
  opens the changelog. Settings → Updates turns the automatic download off and
  shows skipped versions.
- In place: the Windows installer (it runs silently over the old one), the
  Linux AppImage (the new file takes the old one's name), the `.deb` (asks for
  your password through `pkexec`), and macOS (the new app takes the old one's
  place in Applications). The portable `.exe`, the `tar.gz`, and an app run
  from the dmg tell you about the update and open its download.
- The app talks to `api.github.com`, `raw.githubusercontent.com` and GitHub's
  download servers for this, and to nothing else new. The checksum guards
  against a broken download, not against GitHub itself: the installers are
  not signed yet ([Signing](#signing)).
- An app from before 0.6.0 does not have the updater: install 0.6.0 by hand
  once.

### Build it yourself

```bash
npm ci
npm run dist          # this OS; or dist:linux, dist:win, dist:mac
ls release/
```

Each OS builds best on itself; [the workflow](.github/workflows/release.yml)
builds all three on GitHub Actions and attaches them to a draft release when a
`v*` tag is pushed.

### Publish a release

For maintainers. A release is what installed apps update to, so it goes out
through one script, from `main` as pushed:

1. `npm version X.Y.Z --no-git-tag-version`.
2. Add the version's section at the top of [CHANGELOG.md](CHANGELOG.md):
   English, for the people using Trade UI. The app shows it as *What's new*
   and in its update window; the format is at the top of the file.
3. Write the full release notes into a file: `##` sections by area, a bullet
   for everything that changed for the user since the last tag.
   `scripts/release-log.sh` lists the commits, grouped by area.
4. Commit `Release X.Y.Z`, push, then
   `RELEASE_NOTES_FILE=notes.md scripts/release.sh`.

The script refuses short notes (no `##` section, fewer than 3 bullets, under
400 characters) and a version without its changelog section. It also refuses
a dirty tree, or a `HEAD` that is not `origin/main`. It then tags `vX.Y.Z`
and waits for the workflow to build, checksum and attest every installer
into a draft. Last, it publishes the draft with the changelog, the notes, how
to update, and the downloads. `DRY_RUN=1` prints the release text and stops
there. The updater never sees a draft, so nothing updates before that last
step.

### Signing

The installers are not signed with an Apple or Windows certificate yet, so the
first launch shows a warning:

- **Windows** (SmartScreen, "Windows protected your PC"): **More info → Run
  anyway**.
- **macOS** (Gatekeeper, "could not verify"): close the warning, then **System
  Settings → Privacy & Security → Open Anyway** (the button stays for about an
  hour after the try), and confirm with your password. Right-click → Open no
  longer skips the check since macOS 15.

What every release does carry, for free: `SHA256SUMS.txt` and a GitHub
build-provenance attestation for each file, which proves the file was built by
this repository's workflow from a public commit, not uploaded by hand. To
check a download, with the [GitHub CLI](https://cli.github.com):

```bash
gh attestation verify raze-trade-ui-setup.exe --repo razedotbot/trade-ui
sha256sum -c SHA256SUMS.txt --ignore-missing   # macOS: shasum -a 256 -c …
```

To sign in CI, set these repository secrets: `CSC_LINK` and
`CSC_KEY_PASSWORD` (Apple Developer ID certificate), `APPLE_ID`,
`APPLE_APP_SPECIFIC_PASSWORD` and `APPLE_TEAM_ID` (notarization),
`WIN_CSC_LINK` and `WIN_CSC_KEY_PASSWORD` (Windows). The next `v*` tag is then
signed; a build without them stays unsigned.

## Configuration

All of it lives in the server's environment or `.env` (desktop: `config.env`).
None of it reaches the browser.

| Variable | Default | |
| --- | --- | --- |
| `RAZE_API_KEY` | — | Your Raze key. Sent as `x-api-key` to the API and the router. |
| `RAZE_API_BASE` | `https://api.raze.bot` | The market-data API. |
| `RAZE_ROUTER_BASE` | `https://router.raze.bot` | The router: quotes and builds. Every call names its chain with `?chain=`. The `/sol` of older `.env` files means the same address. |
| `RAZE_ROUTER_EVM_BASE` | `https://router.raze.bot` | The router of the EVM chains, if you run it apart. The `/evm` of older `.env` files means the default. |
| `RAZE_LAUNCH_BASE` | `https://router.raze.bot/launch` | Token launches: unsigned launch builds. Same key. |
| `EVM_RPC_URL_ETH`, `_BSC`, `_BASE`, `_ROBINHOOD`, `_ARC`, `_XLAYER`, `_MONAD`, `_ELYSIUM` | free public RPCs (below) | Sends, reads balances and receipts. Must answer `eth_getTransactionReceipt`. Use your own for real volume. |
| `EVM_WS_URL_ETH`, `_BSC`, … (same suffixes) | your RPC's with `ws(s)://`, else the defaults below | New blocks (`newHeads`), on which a sent swap's receipt is read. |
| `SOLANA_RPC_URL` | `https://api.mainnet-beta.solana.com` | Sends and confirms, reads balances. Must accept v1 transactions (SIMD-0385). Use your own for real volume; a key in the URL stays on the server. |
| `SOLANA_WS_URL` | the RPC URL with `ws(s)://` | Confirmations. |
| `LAUNCH_RPC_URL` | `SOLANA_RPC_URL` | The Solana RPC the launch router reads the chain through, called from Raze's server: it must be public, and Raze sees its URL. |
| `SWAP_PRIORITY_MAX_LAMPORTS` | `500000` | Cap of the router's priority-fee estimate when you set none. |
| `SWAP_MAX_SLIPPAGE_BPS` | `5000` | The most slippage a quote may ask for (5000 = 50 %). |
| `HOST` | `127.0.0.1` | Where to listen. |
| `PORT` | `3000` | |
| `TRADE_UI_DATA_DIR` | `./data` | The vault's folder. |
| `TRADE_UI_PUBLIC_URL` | — | The address you open it at, when it is a domain name (needed then). |
| `TRADE_UI_ALLOWED_HOSTS` | — | More host names to answer for, comma-separated. |
| `TRADE_UI_SETUP_TOKEN` | random | A fixed first-run setup code (automation). |
| `TRADE_UI_UPDATE_CHECK` | on | `0` stops the hourly check for a new release on GitHub (a server only: the desktop app checks from its own process). |

The EVM defaults: Ethereum and Robinhood `https://ethereum-rpc.publicnode.com`
and `https://robinhood-rpc.publicnode.com`; BNB Chain
`https://bsc-dataseed.bnbchain.org`; Base `https://mainnet.base.org`. The last
two are the chains' own endpoints because publicnode's free tier does not
answer receipts there. New blocks come from publicnode's WebSockets. Arc
`https://rpc.mainnet.arc.io`, X Layer `https://rpc.xlayer.tech` (new blocks
from `wss://xlayer.drpc.org`), Monad `https://rpc.monad.xyz` and Elysium
`https://rpc.elysium.kinetiq.xyz`, the chains' own; Elysium's has no WebSocket,
so a swap's receipt is read every 2 seconds there.

## The lock and the wallets

**The password** is chosen on the first run and asked on every visit, by every
browser. Wrong passwords slow down. **Lock** (the padlock in the top bar, or
Ctrl/Cmd+L on desktop) ends every session at once, with every stream and
WebSocket they had open; so does the idle delay (Portfolio → *Security* →
Lock automatically: 5 minutes to 4 hours, or never) and a restart.
Change the password from the same panel; the recovery key keeps working.

**Forgot the password?** On the lock screen, *Forgot your password?* → enter
the recovery key and a new password. The wallets stay as they are; every other
open Trade UI goes back to the lock screen. The recovery key keeps working
afterwards, like a hardware wallet's recovery phrase. Lost it, or think
someone saw it? Portfolio → *Security* → *New recovery key* (asks the password)
retires the old one. Without both the password and the recovery key the vault
stays closed: keep exported keys as a last backup.

**The Portfolio page** (top bar → Portfolio) is where the wallets live. Its
head shows the value, the cash (SOL / ETH / BNB, USDC, USD1) and the realized
PnL of the wallets in view; below, the wallet column beside the Holdings and
Activity tabs (on a phone the column is a third tab, *Wallets*). Each wallet
shows its value on this chain. A click puts that wallet alone in view (value,
PnL, holdings, activity) and opens its actions; *All wallets* goes back to the
sum. The view never changes which wallets trade: the trading switch does.
Under the column: *Security* (auto-lock, password, recovery key) and *Lock*.
`/wallets`, the old page, redirects here.

Every wallet is a key in the vault: there are no watch-only addresses (an
older vault's are left out when it opens) and no demo wallets.

- **New wallet** — Solana or EVM; several at once, numbered.
- **Import key** — Solana: base58 (Phantom, Solflare, Backpack export) or a
  keypair file (`solana-keygen`, `id.json`). EVM: the hex key (MetaMask,
  Rabby). One per line for many, or load a file. Seed phrases are not
  supported: export the account's private key from your wallet.
- **Export key** (password) — base58 and the keypair JSON, or EVM hex.
- **Send SOL** (password) — to any address, or everything ("Max").
- **Delete** (password) — the key leaves the vault for good.
- **Trading switch** — which wallets the panels and quick buys trade with
  (also in the top bar's wallet picker). Several at once: one trade each.

One EVM key is the same address on every EVM chain (Ethereum, BNB Chain,
Base, Robinhood, Arc, X Layer, Monad, Elysium) and trades on all of them. Sending coins runs on Solana for now.

Upgrading from a version that kept wallets in the browser (unencrypted, in
`localStorage`): the Portfolio page offers to move them into the vault and then
erases the browser copy. An entry the vault refuses stays in the browser, with
the reason, until you discard it. The desktop app starts from an empty
browser: import those keys by hand.

## Swaps

On Solana the Raze router swaps; on the EVM chains the Raze EVM router does (below, [On the EVM chains](#on-the-evm-chains)).

Where you trade: the token page's panel (market buy and sell, presets, the
floating Instant Trade panel), the ⚡ quick buy on Trenches and Discover rows and the
sidebar's quick buy / sell, and `/swap` for any pair.

Every trade is the same path:

1. **Quote** — `GET /api/swap/quote/stream` → router `GET /quote/stream`: the
   typed amount's quote, sent again when the price moves, shown under the
   amount (output, impact, venues) while the page is visible. A trade with no
   quote on screen (presets, quick buy and sell) asks once, on
   `GET /api/swap/quote`. The server keeps each answer for a minute and hands
   the browser a `quoteToken` with it. A trade that loses more than 10 % to
   its price impact is asked about first, once for all the wallets that make
   it; the router quotes none that loses more than half.
2. **Build, sign, send** — `POST /api/wallets/{id}/swap` with that token: the
   server asks the router to build the quote it kept, as the router gave it,
   for the wallet (`/swap-instructions`, so the floor shown is the floor the
   program enforces), checks the wallet is the only signer, signs with the
   vault's key and sends with preflight: a swap that would fail is refused
   before it costs a fee. Nothing the browser sends can change the route, the
   amounts or the minimum received.
3. **Confirm** — `signatureSubscribe` on `/api/solana/ws`, which the server
   forwards to the RPC's WebSocket.

The priority fee is the panel's ⛽ value (total lamports); slippage is the 🔥
value, up to `SWAP_MAX_SLIPPAGE_BPS` (50 % unless you set it). A sell by % reads the exact token balance: 100% sells every last unit.
A market trade is swapped on the router when you press the button; limit
orders, take-profit and stop-loss are [run by the server](#orders-limit-take-profit-stop-loss).
Trade UI launches tokens on the [Deploy](#deploy) page.

### On the EVM chains

The same places trade, through the EVM router (`RAZE_ROUTER_EVM_BASE`), with
an EVM wallet of the vault:

The EVM router speaks the Solana router's API (`inputMint`, `outputMint`,
`amount`; a quote with `routePlan`; `/swap` with the quote as `quoteResponse`).

1. **Quote** — `GET /api/evm/quote?chain&inputMint&outputMint&amount` →
   router `GET /quote`, kept a minute under a `quoteToken`, shown under the
   amount (output, minimum, venue) and refreshed every 2 s while visible.
2. **Build, check, sign, send** — `POST /api/wallets/{id}/swap` with that
   token: the router builds the kept quote for the wallet (`POST /swap` with
   it as `quoteResponse`). The server signs only if the router's simulation
   passed and every transaction is what the quote says: from this wallet, on
   this chain, with the quote's amount and minimum; approvals
   (`setupTransactions`) only of the token you pay with, only to the venue's
   router, for at most the amount; the swap (`swapTransaction`) to that
   router with the quote's value. It signs them as EIP-1559 transactions with
   the router's gas and fees and sends them in nonce order.
3. **Confirm** — `POST /api/evm/confirm`: the server reads the swap's receipt
   on each new block the chain's WebSocket announces, and says if it reverted.

The EVM router quotes exact amounts in: on EVM chains you buy by what you
spend and sell by an amount or a share of the holding (the panel says so for
the other denominations). Slippage tops out at 50 %. A token you pay with is
approved for the exact amount before the swap, in its own transaction; the
priority fee setting is Solana's (the router suggests EVM fees).

## Orders: limit, take-profit, stop-loss

A token's trading panel has three tabs besides **Market**:

- **Limit** — a limit buy (spend an amount of the chain's coin once the price
  or the market cap falls to a value) or a limit sell (sell a share of the
  position once it rises to one).
- **TP/SL** — take-profit and stop-loss levels on a position you hold, as
  many as ten, each a share of it, set in % from now. Placed together, the
  levels of a wallet share one position: 50 % then 50 % sells half, then the
  rest, and once it is all sold the other levels are cancelled.
- **Alert** — see [Alerts](#alerts).

One order is placed per active wallet of the chain. The **Orders** page
(`G O`) lists them live, open and past, on every chain or the open one, with
their transactions; an order can be cancelled until it is being sent.

They run on the Trade UI server (`server/orders/`), not in the browser:

- **Trigger** — the API's live `token` channel, pushed after each trade
  (one WebSocket from the server, `server/market-feed.mjs`); nothing polls.
  Only live prices count: while the socket is down no order fires.
- **Execution** — the same quote → build → check → sign → send as a manual
  swap ([Swaps](#swaps)), on Solana and every EVM chain, with the order's
  slippage (capped by `SWAP_MAX_SLIPPAGE_BPS`). The quote's price must be on
  the order's side of the trigger (within the slippage), or nothing is signed;
  an order is not asked about its price impact.
- **Never twice** — two compare-and-set writes in the vault: armed → firing,
  then firing → sending, which saves the signature or hash before anything
  is sent. After a restart, a sending order is looked up on chain, never
  resent. One server per data folder: a second one refuses to start.
- **Failures** — a send proven not to fill (refused before the pool took it,
  failed on chain, expired) arms the order again, up to three signed tries;
  a quote or build that fails costs no try. Any other send error is settled
  on chain; one that may still land is marked *check tx* and waits for you.
  On EVM a retry reuses the nonce, so only one can be mined.
- **The lock** — orders are kept encrypted in the vault and sign with its
  keys, so they run only while it is unlocked and the server runs. To leave
  them running, set auto-lock to *Never* on a server you trust.

[SECURITY.md](SECURITY.md#orders-what-runs-while-you-are-away) has the details.

## Alerts

The **Alert** tab of a token's trading panel sets an alert when the price or
the market cap goes above or below a value. The server watches it on the
same live channel and fires it once; it is kept in the vault, so it lasts
across restarts (and, like orders, is watched while the vault is unlocked).
An open Trade UI shows a fired alert as a browser notification (once you
allow them), a toast and a chime (*Play a sound when an alert fires* in the
panel). The Orders page's **Alerts** tab lists them, to arm again or delete.

## Wallet tracker

The **Tracker** page (`G R`) follows any wallet on any chain: paste a Solana
or EVM address, give it a label, pick its chains. Their trades stream live
from the API's `wallet` channel into one feed, filtered by side, chain,
minimum USD and token. **Buy** and **Sell** on a row trade the same token
with your active wallets of its chain — a set amount of the chain's coin
(per chain) or a share of the holding — as ordinary manual swaps. The list
is kept in the vault.

## Deploy

Top bar → **Deploy** (or `G L`) deploys a token and bundles the first buys
from vault wallets, through the Raze router's launch routes
(`RAZE_ROUTER_BASE/launch`, same key). Nothing else is called: Raze builds,
the vault signs, your RPC sends.

| Chain | Launchpads | Who buys |
| --- | --- | --- |
| Solana | Pump.fun (SOL or USDC, Mayhem, holder rewards), Raydium LaunchLab (LetsBonk, Bonkers, Balanced, StonkFun), USD1, Surge, Bags (Meteora DBC, fee claimers), Meteora DAMM v2 (a pool of its own: opening market cap, fee, lock), Meteora DBC (on a config of yours already on chain) | The creator inside the create, then one buy per bundle wallet, up to 50 wallets |
| Robinhood Chain | pons.family V2 | The deployer only; the other wallets are exempt from the snipe tax |
| BNB Chain, Base, Robinhood Chain, X Layer, Monad | Flap (a tax token: buy and sell tax to you, its duration, an anti-farmer window; Flap pins the metadata) | The deployer only |
| BNB Chain | Genius (BNB, USDT or USDC) | The deployer only |
| Base | Clanker v4 | Every wallet (10 at most), inside the deploy, paid by the deployer |
| Robinhood Chain, Arc, Ethereum | Raze's own Uniswap V2 / V3 / V4 factory (your liquidity, LP burned or to you) | The deployer in the launch, then each wallet's own buy |
| Ethereum, Base, Robinhood Chain | Doppler (Raze pins the metadata, or give your own URL) | The deployer in the launch, then each wallet's own buy |
| Arc | LIFT, in USDC (Raze pins the metadata, or give your own URL) | The deployer in the launch, then each wallet's own buy |
| Robinhood Chain | LIFT, in ETH (Raze pins the metadata, or give your own URL) | The deployer only |
| BNB Chain, Base, Robinhood Chain, Arc, X Layer, Monad | Clanker v5 (buy and sell tax) | The deployer only |
| BNB Chain, Base, Robinhood Chain, X Layer, Monad | o1 (Raze pins the metadata, or give your own URL) | The deployer only |
| Ethereum / Base | Stockereum (fee, holder rewards) / Quadra (fee) | The deployer only |
| Robinhood Chain | Bags (your metadata URL), pools.trade | The deployer only |
| Monad | nad.fun (your metadata URL) | The deployer only |
| Elysium | Montra (fee, who gets it; your metadata URL) | The deployer in the launch, then each wallet's own buy (16 wallets at most) |
| Elysium | Evermor (creator fee, Fair launch rules), Ascend (fee; only the name and the ticker go on chain) | The deployer only |

On the EVM chains the server checks every transaction the router built before
a key signs it: from a wallet of this launch, on this chain, a plain EIP-1559
transaction under a gas ceiling, spending no more than that wallet was asked
to (plus the launch fee), to a contract the router named, an approve only to
such a contract. The deployer's transactions go first, each confirmed; a
launchpad that needs an approve or a wrap first is built again once it
landed; the other wallets' buys go only after the launch's receipt says it
succeeded. Not offered: Four.meme and IGNIX (they need a create signed by
their own service and API key), co-buys that exist only as an EIP-7702 batch
(Trade UI never delegates a wallet's code), and Ethereum launches that must go
through a private relay. A launchpad the router adds later is named on the page
until Trade UI launches on it. A LaunchLab platform its admin has closed
(Bonkers, on 2026-12-28) is refused by the router before anything is signed.

1. **Token** — name, ticker, an image URL (public http(s) or ipfs: Raze
   downloads it and uploads image and metadata to IPFS), description, links;
   or a ready metadata URI under *Advanced*. Click (or drop a file on) the
   logo to upload one instead: PNG, JPEG, GIF or WebP up to 4 MB, kept 30
   minutes and served at `TRADE_UI_PUBLIC_URL/launch-media/<random id>` for
   Raze to download. That needs Trade UI on a public address; from
   localhost, paste a URL.
2. **Wallets** — the creator and its buy, then the bundle wallets and an
   amount each (*Set all*, *Randomize* ±15%). *Create* adds fresh wallets to
   the vault; fund them from the Portfolio first. A wallet that looks short of
   its buy plus fees turns red.
3. **Launch** (password) — `POST /api/launch`: the server builds on the router
   with the wallets' addresses and `LAUNCH_RPC_URL`, signs every empty
   signature slot with the vault's keys (the mint's comes signed; a slot or
   fee payer outside the launch is refused) and sends:
   - **Safe** (default): the create, its confirmation, then the buys, each
     simulated first; a buy that would fail costs nothing.
   - **Same block**: the buys right behind the create, without simulation, to
     land in its block or the next. A buy that arrives first fails and pays
     its fee.

   The page follows the job (`GET /api/launch/jobs/:id`): each transaction's
   signature and status, then the mint and a link to its token page.

Not here: Jito bundles (Raze's router can add a tip to the last buy, but
landing a bundle needs a block engine, which is neither Raze nor an RPC),
vanity mint grinding (paste a vanity mint's secret under *Advanced*), and
funding many wallets at once.

## Development

```bash
npm ci
cp .env.example .env
npm run dev               # http://127.0.0.1:3000, hot reload (setup link in the log)
npm test                  # server: vault, lock, quotes, signing, orders, the gate; browser: trades, key import
npm run typecheck
npm run electron:dev      # the desktop shell around the dev server
```

Always start it through `server.mjs` (`npm run dev` / `npm start`), not `next`
directly: the API routes refuse to serve without the lock in front of them.

| Path | |
| --- | --- |
| `server.mjs` | The server: Next.js behind the gate. |
| `server/` | The lock (`auth.mjs`), the vault (`vault.mjs`, `keys.mjs`), the routes (`api.mjs`), the gate (`gate.mjs`), kept quotes (`quotes.mjs`), swaps and transfers (`solana.mjs`, `evm.mjs`), launches (`launch.mjs`), the WebSocket proxies. |
| `server/orders/` | The order engine: pure rules (`model.mjs`) and states and sends (`engine.mjs`). The live feed is `market-feed.mjs`; alerts `alerts.mjs`, tracked wallets `tracked.mjs`, their routes and event stream `automation.mjs`. |
| `src/app/` | Pages (`discover`, `trenches`, `token`, `portfolio` with the wallets, `swap`, `deploy`, `orders`, `tracker`) and the proxy routes under `api/`. |
| `src/components/automation/` | The order, TP/SL and alert panels, the Orders page's tables, the alert notifier. |
| `src/components/shell/LockGate.tsx` | The lock screen and first run. |
| `src/lib/vault/` | The browser's client for the lock and the wallets. |
| `electron/` | The desktop shell and its first-run window. |
| `scripts/bundle-server.mjs` | `dist/server` (self-contained server) and `dist/app` (desktop). |
| `test/` | Server tests (`node --test`); the browser's tests sit beside their code (`src/lib/**/*.test.ts`). |
| `test/fork/` | Order execution end to end on local forks, outside `npm test`: `node test/fork/solana.mjs` (a local Solana mainnet fork such as surfpool, `FORK_SOLANA_RPC`, default `127.0.0.1:18899`) and `node test/fork/evm.mjs` (anvil forking Base, `FORK_EVM_RPC`, default `127.0.0.1:18545`); each file's header has the command to start the fork. They refuse any RPC that is not local. |

## Troubleshooting

- **"Trade UI does not answer for this host name"** — you opened it at an
  address it was not told about. Set `TRADE_UI_PUBLIC_URL` (or
  `TRADE_UI_ALLOWED_HOSTS`) and restart.
- **"No Raze API key on this server"** — `RAZE_API_KEY` is empty: set it in
  `.env` (desktop: Settings…) and restart.
- **"Wrong setup code"** — copy the code from the server's log of *this* start;
  a fixed one can be set with `TRADE_UI_SETUP_TOKEN`.
- **Forgot the password** — lock screen → *Forgot your password?*, with the
  recovery key. Lost that too: stop Trade UI, move `vault.json` out of the
  data folder, start again: a new vault, into which you import the keys you
  exported.
- **"Start Trade UI with npm run dev or npm start"** — the API routes were
  reached without `server.mjs` in front (plain `next dev`/`next start`).

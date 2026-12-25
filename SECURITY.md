# Security

Trade UI holds private keys, so its security model is spelled out here. If
something below does not hold, that is a vulnerability: please report it.

## Reporting a vulnerability

Use GitHub's private vulnerability reporting: the repository's **Security** tab
→ **Report a vulnerability**. Do not open a public issue for it. Include what
an attacker needs (network position, access to the machine, a page open in the
same browser…) and what they get.

## What protects the keys

- **The vault.** Every wallet lives in `vault.json` in the data folder
  (`TRADE_UI_DATA_DIR`, or the app's folder on desktop), file mode 0600. It is
  one AES-256-GCM ciphertext under a random 256-bit data key. The data key is
  stored twice, wrapped with AES-256-GCM: under a key derived from your
  password with scrypt (N=2^17, r=8, p=1, 16-byte salt), and under a key
  derived from the recovery key with HKDF-SHA256 (its own salt). Each wrap
  binds its derivation parameters as associated data; every write uses fresh
  IVs and replaces the file atomically. Addresses and labels are inside the
  ciphertext too: a locked vault shows nothing.
- **The recovery key.** 160 random bits, shown once when the vault is made
  (nine groups of four characters, the last a checksum that catches typos),
  never stored by Trade UI. On the lock screen it replaces a forgotten
  password; it is throttled like a password, though 160 bits cannot be
  guessed. Anyone who has it and can reach your Trade UI can set a new
  password and use the wallets, so keep it offline. Making a new one (which
  asks the password) retires the old one and changes the data key, so an old
  copy of the file opened with an old password or recovery key says nothing
  about what the vault holds afterwards. Changing the password keeps the data
  key and the recovery key.
- **The lock.** The key exists only in the server's memory while the vault is
  unlocked. Locking (the lock button, the idle delay, a restart) zeroes it and
  ends every session. Each browser that typed the password holds a session: a
  random 256-bit token in an `HttpOnly`, `SameSite=Strict` cookie, of which the
  server keeps only the SHA-256.
- **Wrong passwords.** Counted per client: per address for unlock and setup,
  per session for the checks an unlocked browser makes (export, delete, send,
  password change). After four in a row that client waits: 2 s, doubling, up
  to 5 minutes. Someone guessing from elsewhere cannot lock you out, or out of
  an open session. Across all clients, after 20 failures in a row attempts are
  paced to one a second, which bounds a guesser that rotates addresses; one
  right password ends it. The counts live in memory: a restart clears them,
  and also locks the vault. There is no wipe after N attempts: on a server
  reachable from the internet, anyone could trigger it. Behind a reverse proxy
  on the same machine, the client's address is the proxy's last
  `X-Forwarded-For` entry; from anywhere else that header is ignored.
- **Passwords asked again** for what cannot be undone: exporting a key,
  deleting a wallet that has one, sending SOL, launching a token (it spends
  from up to 50 wallets at once). Trades do not ask: they are the point of a
  trading terminal.
- **What the server signs.** Only (1) a swap transaction it has just received
  from the configured router (`RAZE_ROUTER_BASE`) for that wallet, after
  checking that the wallet is its one and only signer, (2) on the EVM chains,
  the approvals and swap the EVM router (`RAZE_ROUTER_EVM_BASE`) has just
  built for that wallet, after its simulation passed and after checking each
  one: this wallet and chain, the quote's amount and minimum, approvals only
  of the input token, only to the venue's router named in the quote and for
  at most the amount, the swap to that router with the quote's value, and a
  bounded gas limit. A router that takes tokens through Uniswap's Permit2
  (the same contract on every chain) gets two approvals instead: the input
  token approved to Permit2 for at most the amount, then Permit2 allowing
  only the quote's router to move at most the amount of that token, expiring
  within 30 minutes (the router asks for about a minute). Approving the
  token to Permit2 replaces any allowance another app had given Permit2 for
  that token in this wallet (often unlimited), so that app may ask for its
  approval again. The server never signs Permit2 messages (EIP-712 permits);
  (3) a SOL
  transfer it builds itself; and (4) a launch the router's launch routes
  (`RAZE_ROUTER_BASE/launch`) have just built for the wallets the password
  confirmed: on Solana only the empty signature slots, each of which must be
  one of those wallets, in transactions paid by one of them (the mint's and
  Bags' slots come signed); on Robinhood Chain only the deployer's
  transactions to the launch's factory or router (an approval: of the pair
  token), with a bounded gas limit and a value of at most the dev buy plus
  the launch fee. There is no endpoint that signs bytes sent by the browser.
- **What a launch sends to Raze.** The wallets' addresses, the token's
  metadata, and the RPC URL the router reads the chain through
  (`LAUNCH_RPC_URL`, else `SOLANA_RPC_URL`): Raze's server calls it, so a key
  in that URL is seen by Raze. Give it a separate URL if that matters. A
  vanity mint's secret, when you enter one, goes to the router too: it signs
  the create.
- **One path without a session: uploaded token images.** An image uploaded on
  the Deploy page (session required, only with `TRADE_UI_PUBLIC_URL` set) is
  served at `/launch-media/<128-bit random id>.<ext>` to anyone with the URL,
  since Raze's server downloads it with no session: only PNG, JPEG, GIF or
  WebP recognised by their bytes, at most 4 MB, as an inert image
  (`nosniff`, a sandboxing CSP), kept in memory 30 minutes. A token's logo is
  public once launched anyway.
- **What a swap may be.** The quote is the router's: the server asks for it,
  keeps it for a minute and gives the browser a random token for it. A trade
  names the token, and the router builds that quote as it gave it: a browser
  (or anything holding a session) cannot change the route, the amounts or the
  minimum received. The slippage a quote may ask for is capped by
  `SWAP_MAX_SLIPPAGE_BPS` (default 50 %). The router is trusted to build the
  swap it quoted, as with any aggregator.
- **A session's work ends with it.** Locking closes every stream and
  WebSocket a session opened, including handshakes still waiting for the
  upstream, and drops the kept quotes. A swap or transfer whose session ended
  while the router or the RPC was answering is not signed.
- **The browser never holds a key** unless you export one. The Raze API key
  never reaches it either: the server adds it to the requests it proxies, and
  nothing the browser sends can point those proxies elsewhere. The browser
  stores no wallet list either: addresses and labels are read from the vault
  while it is unlocked; its own storage keeps preferences, the watchlist and
  hidden tokens.

## Orders: what runs while you are away

Limit buys and sells, take-profits and stop-losses are placed from a token's
trading panel and run on this server (`server/orders/`), not in the browser:
closing the tab does not stop them.

- **They need the unlocked vault.** An order signs with the wallet's key, and
  the key exists only while the vault is unlocked. The orders themselves are
  kept inside the vault's ciphertext (with the wallets), so a locked vault
  neither shows nor runs them. When the vault locks (the lock button, the
  idle delay, a restart, the server stopping) every order stops at once: a
  trigger that comes while it is locked is missed. At the next unlock they
  start again from their saved state, and an order whose condition then holds
  fires on the next price. To keep orders running while you are away, set
  auto-lock to *Never* (Settings → Security) on a server you trust, and keep
  the server running. The Orders page and the panel say which applies.
- **What fires them.** The Raze API's live `token` channel, pushed after each
  trade (one WebSocket from the server, the API key in a header); nothing is
  polled. A limit buy fires at or below its price or market cap, a limit sell
  and a take-profit at or above, a stop-loss at or below. Only a live price
  counts: when the socket drops, the server forgets every last price, and an
  order placed, armed again or resumed meanwhile waits for the next pushed
  one.
- **The fill must match the trigger.** When an order fires, the router is
  asked for a quote at that moment, and the quote is priced in USD before
  anything is built (the chain's coin priced by the same feed, the token's
  decimals read from the chain). A buy or a stop-loss is signed only at or
  below its trigger plus the order's slippage, a sell or a take-profit only
  at or above its trigger minus it; a market-cap trigger is turned into a
  price with the tick that fired it. Otherwise nothing is signed and the
  order stays armed for the next price. A manual swap that loses more than
  10 % to its price impact is asked about; an order is not, so a stop-loss
  sells for what the pool pays then (the router quotes nothing that loses
  more than half). The swap is then built, checked and
  signed exactly like a manual one (above), with the order's own slippage
  (capped by `SWAP_MAX_SLIPPAGE_BPS`) as the minimum the program or contract
  enforces.
- **Never twice.** An order fires only by moving from *armed* to *firing* in
  a vault write that checks it is still armed; it is signed only by moving
  from *firing* to *sending* in another such write, which saves the
  transaction's signature (or hash and nonce) before anything is sent. A
  cancel, a second trigger or a lock in between makes that write fail, and
  then nothing is sent. After a restart or a lock, a *firing* order is armed
  again (nothing of it was signed) and a *sending* one is looked up on chain
  by its saved signature, never sent again.
- **One server per data folder.** A second Trade UI started on the same
  `TRADE_UI_DATA_DIR` refuses to start (`trade-ui.pid` in the folder, kept
  fresh while the server runs). Each vault write also holds a lock file and
  goes through only if the file is still the one this server last read or
  wrote; a vault changed by anything else is refused (`vault_changed`), never
  overwritten. Each write is flushed to disk, the file and then its folder,
  before it counts.
- **Sends that do not fill.** A swap is all or nothing: on chain it fills at
  or above its minimum, or fails and spends only the fee. Proof that a
  signed transaction was *not* sent is narrow: a Solana preflight refusal
  (the RPC's simulation failed it, code -32002 with its error), or an EVM
  node rejecting it before its pool took it (fee too low, not enough funds,
  intrinsic gas). Any other answer after a signed transaction left (a
  timeout, an HTTP error, an "Internal error" body, "already known") may
  hide a send that went out, so it is settled on chain like a send that
  answered. Two answers mean the same bytes may have landed already (a
  gateway that sent them again): Solana's "AlreadyProcessed" counts as sent,
  and EVM's "nonce too low" counts as sent when the transaction's own hash
  is on chain, and is otherwise left to the chain too. Failures before anything is signed (a quote, a build, the router
  down) do not count against the order: it stays armed and tries again on
  later prices, after a pause that grows to 30 seconds. Signed tries proven
  unfilled (refused, failed on chain, expired) count: after three the order
  is marked failed. A Solana transaction counts as expired only 20 blocks
  past its last valid block height, as seen by a node that has reached that
  height, and only where an empty status proves it never landed: within 250
  slots of a slot read just before it was sent (the node's status cache
  still covers it), or once the RPC shows it keeps the history of those
  slots: its ledger reaches back to the send and lists every block from the
  slot read before it up to the last valid block height (consecutive
  heights, no hole), and one status call finds a transaction of the first
  and of the last of those blocks but not ours. Otherwise it is marked
  *check tx*. An EVM transaction with no receipt after two minutes, or a Solana
  one without a known expiry and not seen after three, is marked *check tx*:
  it may still land, so it is never retried by itself; arming it again asks
  you to check the explorer first.
- **EVM nonces.** Every swap of an order is pinned to one nonce, the
  swap's own, before it is sent, and the pin lists every swap ever signed
  on it. A retry signs the new swap on that nonce (approvals the new build
  still needs go just before it) or not at all, raising the fee by a quarter
  so it replaces a swap still in the pool; so at most one of them can be
  mined. When the approvals no longer fit before the pinned nonce (an
  earlier approval was mined and the router asks for one again), only the
  approvals are sent, from the pinned nonce on: once the first is mined and
  five blocks deep it has used that nonce, so no earlier swap can land, and
  the order trades afresh. Whether one of its swaps landed, or another transaction took the
  nonce, is decided by one rule wherever it comes up (a send that answered
  an error, a swap without a receipt, a retry, an order armed again by hand,
  a restart): the server reads the block number, the wallet's mined count,
  then the receipt of every swap in the pin. One of them mined fills the
  order. A used nonce with no receipt is never read as taken: the server
  finds the block where the wallet's nonce count passes the pinned nonce
  and reads that block's own transaction on it. One of the order's swaps:
  its receipt decides. Another transaction: the nonce counts as taken once
  the node is five blocks past that block. A receipt that frees the nonce
  (a reverted swap, the order's own approval) waits for the same five
  blocks: a shallower reorg could drop it and land an older swap there. Anything less certain (a block or
  count the node cannot serve, a receipt not readable yet) leaves the order
  *check tx* with its pin, never armed again without it.
- **Sizes.** A limit buy spends a fixed amount of the chain's coin. A sell
  sells a share of the position, read from the chain when it fires: the
  levels placed together for a wallet share one position, so 50% then 50%
  sells half, then the rest. A level does not fire while another level of
  its group is being sent; after each fill the wallet's balance is read, the
  other levels are cancelled when nothing is left, and the last price is
  judged again (a level the price ran through meanwhile fires then). A
  wallet that holds nothing fails the order without retrying.
- **The states**: *armed*, *firing* (claimed, nothing signed yet), *sending*
  (signed, its signature saved), *filled*, *failed*, *cancelled*, and
  *check tx* (sent, outcome not known).
- **Alerts** (price or market cap, above or below) fire on the same feed, once,
  and are kept in the vault too: they need it unlocked as well. The browser
  shows them as a notification with a sound when it is open.
- **Tracked wallets** (the Tracker page) are kept in the vault too. A
  one-click buy or sell there is an ordinary manual swap from your active
  wallets, built, checked and signed like any other.
- Placing, cancelling and reading orders, alerts and tracked wallets needs a
  session like every other route; the server checks every field (chain,
  token, wallets of the chain's family, amounts, shares, slippage).

- **What the order engine trusts.** Two things it does not check:
  - *The router's last valid block height for Solana.* Expiry is counted
    from the `lastValidBlockHeight` the router returns with the build, not
    read from the transaction's blockhash. The 150-block margin covers a
    small error; a router that returned one far too low could make a
    transaction that can still land count as expired.
  - *A JSON-RPC batch is answered by one node.* The nonce count and the
    receipts are read in one batch so that they agree. If a load balancer
    splits it, the reads can disagree: then a swap may be read late, but
    never as beaten by another transaction, which is proven only from the
    block that used the nonce. EVM orders need an RPC that answers batches;
    the server checks each one when it starts (Settings → Connection).

## What protects the server

- Everything under `/api/` needs a session, except the lock's own routes:
  the market-data proxy, the router, the Solana RPC proxy, the wallet routes
  and both WebSocket proxies. Pages and static files are public; they are this
  open-source app.
- Requests that change something need the `x-trade-ui: 1` header and, when the
  browser sends one, an Origin of the same host: another site cannot make your
  browser act. WebSockets check the Origin too.
- Host names are checked against DNS rebinding, wherever the server listens:
  `localhost` and IP addresses are answered, and a domain name only when it is
  `TRADE_UI_PUBLIC_URL`'s or listed in `TRADE_UI_ALLOWED_HOSTS`.
- What Next.js serves under `/api/` only runs behind that gate: the gate adds
  a per-process secret header that the route handlers require, and drops any
  copy a client sends.
- The proxies follow no redirects (the API key would go with them), cap the
  size of what they forward, and serve the API's answers only as JSON, text
  or event streams, with `nosniff` and a sandboxing CSP: an answer cannot
  become a page of this site.
- The first password can only be set with the setup code printed in the
  server's log (the desktop app passes it itself), so a fresh install on a
  public address cannot be claimed by someone else.

## Updates

- The desktop app (from 0.6.0) and a server ask GitHub's API for the newest
  release of `razedotbot/trade-ui` once an hour. Only published releases
  count: a draft is never offered. A server only shows the new version and the
  command that updates it; nothing is downloaded or replaced on it.
- The desktop app downloads the file for its install from the release and
  checks it against the release's `SHA256SUMS.txt` before keeping it; a file
  that does not match is deleted. Both come from GitHub, so this catches a
  broken or cut download, not a compromised GitHub account or repository. The
  installers are not signed yet; each file carries a build-provenance
  attestation you can check by hand (README → Signing).
- Nothing installs while you trade: the new version goes in when you click
  **Restart to update** or quit the app. The restart locks the vault and
  closes its sessions, like any restart. A `.deb` update runs `pkexec dpkg -i`
  and asks for your password. On macOS the new app takes the old one's place
  in two renames, and a failed swap puts the old one back.
- The updater is reached only from the app's own window, on its local origin
  (`window.tradeUi.update` in `electron/preload.cjs`); it takes no URL or path
  from the page. `TRADE_UI_UPDATE_API` and `TRADE_UI_UPDATE_RAW` (read from the
  environment only) point it at another release server, for tests.

## The demo mode

`TRADE_UI_DEMO=1` (README → A public demo) is for a server open to anyone. It
creates no vault and holds no wallet: the routes that would sign, trade, hold
keys, place orders, set alerts, follow wallets or launch answer `403 demo`
(server/demo.mjs), whatever the page sends. Without a session, the proxies
carry `GET` on the API paths the UI reads, the API WebSocket with the browser's
frames checked one by one (only `subscribe`, `unsubscribe` and `ping` on the
UI's channels, a capped number of subscriptions, no subscriptions in the URL),
quotes and token decimals; never the RPC proxies. So that the demo is no
free API, a call through it is no better than browsing:
- it needs the session cookie the demo's own page sets: HttpOnly, SameSite
  Strict, 15 minutes, signed with a secret derived from the API key and bound
  to the visitor. Only loading the page starts a session: the auth status the
  page asks for every few minutes renews a valid one and starts none;
- it must come from that page (`Sec-Fetch-Site` and `Origin`, when sent,
  name the demo's own origin);
- each visitor gets about what one person clicking around needs: 2 requests
  a second with a burst of 60 (quotes count 3), 3 WebSockets (a page uses
  one) and 2 of the API's event streams. An IPv6 visitor is its /64, so
  rotating addresses inside it does not help, and the /64s of one /48 share
  ten times one visitor's requests, sockets and subscriptions, so rotating
  /64s does not multiply them either, while a mobile carrier's devices (each
  its own /64 in shared ranges) do not share a single visitor's;
- the API WebSocket is checked at each upgrade and closed when the visitor's
  session ends (the page renews the session while it is open, and reconnects
  with the renewed cookie). Its subscriptions are capped per visitor, on all
  its sockets together, at about what the busiest page opens (80), and the
  `wallet` channel carries only the tracker's wallets;
- all visitors together get a ceiling (50 requests a second, bursts of 200),
  and the table of visitors is capped (20,000), so address rotation cannot
  grow it. A visitor joins that table only once the ceiling has room for
  its call, so a burst of new addresses refused for the ceiling takes no
  room from real visitors. In front of the demo at raze.bot, a rate-limit
  rule of the CDN on `/demo/api/*` stops one address before it reaches the
  server.

The visitor's address is the last `X-Forwarded-For` entry from a reverse
proxy on the same machine: a client cannot forge it, so it is only as good
as that proxy (behind Cloudflare, the proxy must take the visitor's address
from `CF-Connecting-IP` only for Cloudflare's ranges, as Caddy's
`trusted_proxies` does). The key itself never reaches the browser. A script
can still read market data, as slowly as a person browsing, and the demo
key's own limit at the API stays the last ceiling.

## What you are responsible for

- **HTTPS** whenever Trade UI is reached from another machine. Over plain HTTP
  the password and the session cookie cross the network readable; the lock
  screen warns about it.
- **The machine.** Whoever controls the server (or your computer, for the
  desktop app) while the vault is unlocked can use the keys. Memory of a
  running Node process is not protected against its own operator. The Docker
  and systemd setups turn core dumps off, so a crash does not write the key
  to disk; elsewhere that is the system's setting.
- **Backups.** Keep the recovery key offline, apart from the vault file, and
  back up the file. Without the password or the recovery key the file is
  useless; exported keys are the last resort.
- **The RPC and the router you configure** see your transactions, like any
  RPC and aggregator.

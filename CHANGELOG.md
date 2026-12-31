# Changelog

<!--
The app shows this file: What's new after an update (this version's section as
slides, the earlier ones under them), and the update window before one (the
new version's file, read from its tag). scripts/release.sh will not publish a
version without its section here, and puts it at the top of the GitHub release.

  ## <version> · <YYYY-MM-DD> · <the release in a few words>
  One or two sentences on the release as a whole.

  ### <a change, as the person sees it>
  headline: <two to four words, the slide's large type>
  chips: <two to four short words>, <...>
  A short paragraph: what they can now see or do, and how.

Newest version first. Say what changed for the person using Trade UI, not what
was refactored. `code` and **bold** are shown as such.
-->

## 0.8.2 · 2026-12-31 · The right trader on EVM trades
On Ethereum, Base, BNB Chain and Robinhood, live trades now settle on the wallet that signed them.

### Who really traded
headline: The real trader
chips: Trades, EVM chains, Live
Some swaps go through a bot's contract, and the live list used to keep that contract as the trader until you opened the page again. The row now changes to the wallet that signed, usually within a second, so filters, labels and the wallet you open from it are the right ones. A list of trades that was still loading when the wallet changed no longer brings the contract back. While nobody knows who signed, the row shows "–".

## 0.8.1 · 2026-12-31 · Every plan's rate, without errors
When Trade UI asks for more than your plan's requests a second, the requests now wait their turn. Pages used to show errors instead, above all on the Free plan.

### Pages wait instead of failing
headline: No more 429
chips: Free plan, Pages, Live data
A page that opens with many requests at once used to show "too many requests" in some of its panels. They now go through one queue, as fast as your plan allows, and the page fills in a little later. A refused request costs no credits. One that has waited 45 seconds still shows the error.

### Your trades go first
headline: Trades first
chips: Buy, Sell, Launch
When requests are waiting, buys and sells go ahead of everything else, and launches come right after. Quotes on screen share the rest with the pages, so a window left open on a quote does not keep another one empty.

### Quotes you no longer need
headline: Fewer credits
chips: Quotes, Amount
Type a new amount while the last quote is still waiting its turn, and that one is dropped before it is asked, so you do not pay for it.

### The right limit
headline: Clear refusals
chips: Deploy, API key
A launch refused by your plan's requests a second now says so. "At most 10 a minute" appears only when you reach that limit.

## 0.8.0 · 2026-12-31 · Every launchpad on the Deploy page
The Deploy page now launches on 13 more launchpads across Solana and the EVM chains. A live connection that keeps dropping no longer eats your plan's credits.

### Launch almost anywhere
headline: 13 more launchpads
chips: Solana, EVM, Elysium
New on Solana: Surge, Meteora DAMM v2 and Meteora DBC. New on the EVM chains: Clanker v5, o1, Stockereum, Quadra, Bags, pools.trade, nad.fun, Montra, Evermor and Ascend, each on its own chains. Pick one and its settings appear: taxes, trading fee, opening market cap, who gets the creator fees.

### Know before you sign
headline: Clear refusals
chips: Bonkers, LaunchLab, Deploy
Bonkers has closed launches in SOL on its side. A launch there is now refused with that reason before anything is signed. It used to be signed and then fail. When the chain cannot be read for a moment, it says to try again.

### A bad connection costs less
headline: Fewer credits
chips: WebSocket, Reconnect, Credits
When the live connection kept dropping, each tab opened it again about 24 times a minute, and every time was billed. It now waits longer after each drop, up to about half a minute: in our test a token page went from 184 credits a minute to 13. With a steady connection nothing changes.

## 0.7.1 · 2026-12-26 · Trades with a big price impact
On Solana, a trade that loses more than 10% to its price impact was quoted but could not be sent, so a large holding of a small token could not be sold at once. Now it can.

### A big price impact is your call
headline: Trade anyway?
chips: Solana, Buy, Sell
Trading a lot of a small token moves its price against you. When that costs more than 10%, Trade UI says how much and asks before it sends, once for all your wallets. The router still quotes nothing that loses more than half.

### Stop-losses that sell
headline: Orders go through
chips: Limit, Take-profit, Stop-loss
Limit, take-profit and stop-loss orders had the same problem: past 10% of price impact they fired and were refused. They now sell or buy as set, without asking: a limit buy, a limit sell and a take-profit still wait for a quote on the right side of their price.

### It says why
headline: Clear reasons
chips: Liquidity, Fees, Slippage
When an amount cannot be quoted the panel says why: not enough liquidity, a loss over half, or pools that keep too much in fees. A swap refused because the price moved says so on every route. The `SWAP_ALLOW_SPLIT` setting is gone: the router splits a swap over up to four routes whenever that pays more.

## 0.7.0 · 2026-12-25 · Live quotes, and fewer requests
On Solana, quotes now arrive live from the router instead of being asked for again and again. A swap always uses the settings on screen, and the pages ask the API for less, so your plan's credits last longer.

### Quotes that follow the price
headline: Live quotes
chips: Solana, Swap page, Trading panel
The swap page and the trading panel keep one stream open to the router, and a new quote arrives when the price moves. An hour on the swap page now costs 60 credits, where it could cost up to 4,500. The EVM chains still ask every few seconds.

### A swap uses what you see
headline: Your settings, always
chips: Slippage, DEX routing, Amount
Change the slippage or turn a DEX off, press **Swap** right away, and the trade goes out with the new setting. Before, it could still use the quote asked a moment earlier. When a quote is refused, the page now says why.

### Fewer requests on every page
headline: Lighter pages
chips: Token page, Search, Portfolio
Opening a Solana token takes 19 API requests instead of 32, and the portfolio 37 instead of 49. A search asks once, when you stop typing, instead of once per letter. A token opened from a list shows its name, price and figures at once.

### A trades table that waits for you
headline: Read it in peace
chips: Trades, Older trades
Keep the pointer on a token's trades and the rows hold still: new trades wait until you move away. Scroll down and older ones keep loading, up to 500. Before, the list stopped growing while the pointer was on it.

### Your EVM wallets, recognised
headline: EVM, sorted out
chips: Labels, Your trades, Balances
An EVM address is now the same wallet however its letters are written. Your labels and your own trades show on every EVM chain, your USDC and USDT0 balances are read when you pay with them, and a wallet address pasted in the search opens that wallet.

### The Deploy page matches the router
headline: Launches, checked
chips: LIFT, Clanker, Bags
LIFT on Robinhood Chain launches in ETH, Clanker takes up to 10 wallets, and Bags fees can go to a Moltbook account or a domain. If Trade UI loses the connection during a launch it keeps following it, instead of calling it failed.

## 0.6.0 · 2026-12-20 · Updates inside the app
The desktop app now updates itself, and every update tells you what changed before and after you install it. A self-hosted server tells you when a new version is out and how to install it.

### Updates that install themselves
headline: Always up to date
chips: Desktop, Background download, SHA-256
The desktop app looks for a new version every hour. It downloads it in the background and checks it against the release's SHA-256. Then a button at the top says **Restart to update**. If you would rather not restart now, it installs when you quit. This works with the Windows installer, the Linux AppImage and .deb, and macOS. The portable and tar.gz builds tell you about the update and open its download.

### See what changed before you update
headline: Read it first
chips: Changelog, Every version, Skip
The update window lists the changes in each version you are about to get, including the ones in between if you skipped a few. It also shows the download progress and links to the full release notes. You can skip a version, and the top bar stops showing it.

### What's new, once
headline: What's new
chips: Slides, Earlier updates
After an update, Trade UI shows the new version's changes once, as a few slides. Open them again, with every earlier version, from the settings menu, Settings → Updates, or the desktop menu (Trade UI → What's New).

### Servers know too
headline: Your server, told
chips: install.sh, Docker, Source
A self-hosted Trade UI checks GitHub every hour and shows the same changelog. It also gives the command that updates it, for the way it was installed: install.sh, Docker or a checkout. Set `TRADE_UI_UPDATE_CHECK=0` to turn the check off.

## 0.5.5 · 2026-12-19 · A feed that reconnects, and attested downloads
The market feed reconnects when the API stops answering, and every file of a release can be checked against GitHub's build provenance.

### A feed that never goes quiet
headline: Reconnects by itself
chips: Orders, Market feed
When the API stops answering the feed's pings, the server closes the socket and opens a new one, instead of waiting on a dead connection. Orders and alerts keep their live prices.

### Downloads you can verify
headline: Built here, provably
chips: Attestations, SHA256SUMS
Every file of the release carries a GitHub build-provenance attestation: `gh attestation verify <file> --repo razedotbot/trade-ui` proves it was built by this repository's workflow from the release's tag.

## 0.5.4 · 2026-12-18 · The Solana router at router.raze.bot/sol
Trade UI follows the Solana router to its new address. Nothing changes in the order engine, the desktop app or the vault.

### The Solana router's new address
headline: router.raze.bot/sol
chips: Router, Launches
`RAZE_ROUTER_BASE` now defaults to `https://router.raze.bot/sol`, and an old bare `https://router.raze.bot` is read as `/sol`, so there is nothing to edit. Launches have their own base, `RAZE_LAUNCH_BASE`.

## 0.5.3 · 2026-12-14 · install.sh and demo fixes
The fixes from the review of 0.5.2: one for servers set up with install.sh, two for the public demo.

### install.sh trusts only fresh downloads
headline: Verified, every run
chips: install.sh, Security
Node.js and Caddy are installed again from their verified downloads on every run: the script never runs the copies already installed.

## 0.5.2 · 2026-12-14 · An exposed install is installed again
The fixes from the review of 0.5.1, for servers set up with the 0.5.0 install.sh, and limits for the public demo.

### An exposed install is reinstalled, not run
headline: Nothing runs from it
chips: install.sh, Security
If anything under /opt/trade-ui does not belong to root, the script runs nothing from it. It says the install was exposed, stops Trade UI and installs everything again from verified downloads.

## 0.5.1 · 2026-12-14 · Review fixes for 0.5.0
Fixes for servers set up with the 0.5.0 install.sh, and two narrow order-safety fixes, one for EVM and one for Solana.

### The server's code belongs to root
headline: Root owns the code
chips: install.sh, Security
The files the service runs now belong to root. A re-run says what it does, and goes back to the version before if the new one does not start.

## 0.5.0 · 2026-12-14 · Set up in a few minutes
On your computer: download, open, paste your Raze API key, choose a password. On a server: one command that sets up HTTPS and prints the link where you choose your password.

### A desktop app that asks for what it needs
headline: Download, paste, trade
chips: Desktop, First run
The first window asks for your Raze API key and checks it, then you choose a password and write down your recovery key. Nothing to edit by hand.

### A server in one command
headline: One command
chips: install.sh, HTTPS, Caddy
`install.sh` installs Node.js, Trade UI and Caddy with a certificate for your domain, as systemd services, and prints the setup link. Run it again to update.

## 0.4.4 · 2026-12-14 · Order-engine fixes
Closes two narrow cases where an automatic order could trade a second time, and one where a stop-loss could stop selling.

### Orders that never trade twice
headline: Exactly once
chips: Orders, EVM, Solana
Whether a swap landed is proven from the chain's blocks, not from empty receipts, and a stop-loss whose approval went through sells with a fresh swap.

## 0.4.3 · 2026-12-13 · EVM order safety
Two more timing cases where a slow EVM order could buy a second time are fixed.

### One rule for "did it land"
headline: Read from the chain
chips: Orders, EVM
Every EVM order keeps every swap it signed on one nonce, and decides what became of them with one read of the chain.

## 0.4.2 · 2026-12-13 · Order safety
More answers that could make an order buy or sell twice are fixed, each with a test.

### Unclear answers settle on chain
headline: Checked, not guessed
chips: Orders, EVM, Solana
"Nonce too low" and "AlreadyProcessed" no longer count as "not sent": the order is settled by its saved hash or signature.

## 0.4.1 · 2026-12-13 · Fixes for 0.4.0's orders
An independent review of the order engine found ways an order could send twice or fill at the wrong price; all are fixed.

### The fill price matches the trigger
headline: No bad fills
chips: Orders, Slippage
A limit or stop order is signed only within its trigger plus slippage, and an ambiguous error never sends it again.

## 0.4.0 · 2026-12-13 · Orders, a wallet tracker and alerts
Limit, take-profit and stop-loss orders that your own server runs, a wallet tracker and price alerts.

### Orders your server runs
headline: Limit, TP, SL
chips: Orders, Solana, EVM
Limit buys and sells, take-profit and stop-loss levels, triggered by price or market cap from the API's live channel. They run on your Trade UI server with the vault's keys, so closing the tab does not stop them.

### Tracker and alerts
headline: Watch and get told
chips: Tracker, Alerts
Follow wallets' trades on the Tracker page, and get an alert when a token crosses a price or market cap.

## 0.3.2 · 2026-12-13 · Every screen from 390 to 1920 px
The layout fits phones, tablets and wide screens.

### Fits any screen
headline: 390 to 1920 px
chips: Layout, Mobile
Every page was laid out again for widths from a phone to a wide monitor.

## 0.3.1 · 2026-12-12 · Cleanup
A cleanup of the code, with no change in what you see.

### Tidier inside
headline: Cleaner code
chips: Maintenance
Unused code went away and the rest was tidied, with no change in behaviour.

## 0.3.0 · 2026-12-11 · Trade UI, open source
The first release from the public repository: the self-hosted trading terminal for the Raze API, as a desktop app and a server.

### Your own trading terminal
headline: Self-hosted, open
chips: MIT, Desktop, Server
Market data, swaps on Solana and EVM chains, and a password-locked wallet vault, on your computer or your own server. No Raze backend and no third-party login.

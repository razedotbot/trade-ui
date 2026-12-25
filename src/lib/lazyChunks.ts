// The code the first page does without: the other pages, a token's page and its
// panels. One `import()` each, used by the `lazy()` that renders the part and
// by `prefetchChunks`: webpack makes a chunk of its own for every `import()`
// call, so a second call elsewhere would download a second copy of the part.
import { KNOWN_TOKENS } from "../components/SwapCard/tokens";
import { prefetchTokenImages } from "../hooks/useTokenImages";
import { getActiveChain } from "./chains";
import { quoteMints } from "./quoteMints";
// The stylesheets of those parts come with the first page. Next renders the
// stylesheet of a lazy chunk in the React tree, and until it has loaded React
// applies no update at all, a typed letter included.
import automationCss from "../components/automation/automation.module.css";
import chartCss from "../components/TVChart/styles.module.css";
import tableCss from "../components/WalletTable/styles.module.css";

export const chunks = {
  discover: () => import("../app/discover/page"),
  trenches: () => import("../app/trenches/page"),
  portfolio: () => import("../app/portfolio/page"),
  swap: () => import("../app/swap/page"),
  deploy: () => import("../app/deploy/page"),
  orders: () => import("../app/orders/page"),
  tracker: () => import("../app/tracker/page"),
  token: () => import("../components/TokenLayout"),
  trades: () => import("../components/TradesTable"),
  holders: () => import("../components/HoldersTable"),
  topTraders: () => import("../components/TopTradersTable"),
  tradingPanel: () => import("../components/TradingPanel"),
  priceChange: () => import("../components/PriceChangeStrip"),
};

/** Loads every part in the background, so opening another page or a token does
 *  not wait for its code. Called once, from the Shell. */
export function prefetchChunks() {
  // Named here, or webpack drops them from the first page as unused.
  void [automationCss, chartCss, tableCss];

  const start = () => {
    for (const load of Object.values(chunks)) load().catch(() => { /* asked again when the part opens */ });

    // The swap cards' coin logos (looked up by address, then downloaded), so
    // the Swap page opens with them instead of waiting on two round trips.
    const chain = getActiveChain();
    void prefetchTokenImages(
      chain,
      chain === "sol" ? KNOWN_TOKENS.map((t) => t.mint) : quoteMints(chain).map((q) => q.mint ?? "native"),
    );
  };

  // Wait for the current page to settle before competing for bandwidth.
  if (typeof requestIdleCallback === "function") requestIdleCallback(start);
  else setTimeout(start, 2000);
}

"use client";

import { currentPath, withBasePath } from "../../lib/basePath";
import { lazy, Suspense, useEffect } from "react";
import { SelectedTokenProvider } from "../../contexts/SelectedTokenContext";
import { useChain } from "../../contexts/ChainContext";
import { getActiveChain, isChainId, setActiveChain } from "../../lib/chains";
import { chunks } from "../../lib/lazyChunks";
import { parseTokenPath, tokenHref } from "../../lib/tokenHref";
import { PageSpinner } from "../atoms/Spinner";

const TokenLayout = lazy(() => chunks.token().then((m) => ({ default: m.TokenLayout })));

const Fallback = () => <PageSpinner />;

/** Token UI mounted from the URL by ClientPages — not by the Next.js page. */
export function TokenPageHost({ pathname }: { pathname: string }) {
  const parsed = parseTokenPath(pathname);
  const mint = parsed?.address ?? "";
  const chain = parsed?.chain;
  const { setChain } = useChain();

  // Sync the module-level chain before children fetch. Same 0x address can
  // exist on eth/base/bsc, so the URL chain must win immediately.
  if (typeof chain === "string" && isChainId(chain) && getActiveChain() !== chain) {
    setActiveChain(chain);
  }

  useEffect(() => {
    if (!mint) return;
    if (typeof chain === "string" && isChainId(chain)) {
      setChain(chain, { reload: false });
    }
    const canonical = tokenHref(mint, typeof chain === "string" ? chain : undefined);
    if (currentPath() !== canonical) {
      window.history.replaceState(null, "", withBasePath(canonical));
    }
  }, [mint, chain, setChain]);

  if (!mint) return null;

  const hostKey = `${typeof chain === "string" ? chain : getActiveChain()}:${mint}`;

  return (
    <SelectedTokenProvider key={hostKey} defaultMint={mint}>
      <Suspense fallback={<Fallback />}>
        <TokenLayout mint={mint} />
      </Suspense>
    </SelectedTokenProvider>
  );
}

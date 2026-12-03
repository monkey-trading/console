"use client";

/** The server's preview of a basket's legs, asked a moment after they last changed and again every few seconds while they stay the same. */

import { useEffect, useState } from "react";

import type { MultiPreviewRequest, MultiPreviewWire } from "@/lib/engine/multi-types";
import { previewKeyOf } from "@/lib/basket";
import type { ConsoleStore } from "@/lib/store/store";

const SETTLE_MS = 300;
const REFRESH_MS = 3_000;

/** The answer for `request` (null while none), or `"failed"` when the server could not give one; an answer for other legs is never shown. */
export function useMultiPreview(store: ConsoleStore, request: MultiPreviewRequest | null): MultiPreviewWire | "failed" | null {
  const key = request === null ? null : previewKeyOf(request);
  const [answer, setAnswer] = useState<{ key: string; value: MultiPreviewWire | "failed" } | null>(null);
  useEffect(() => {
    if (request === null || key === null) return undefined;
    let live = true;
    let sent = 0;
    let shown = 0;
    // Reads overlap, and one that answers after a newer one is dropped, so an older price never replaces a newer one.
    const take = (n: number, value: MultiPreviewWire | "failed") => { if (live && n > shown) { shown = n; setAnswer({ key, value }); } };
    const ask = () => { const n = ++sent; void store.deps.client.previewMulti(request).then((value) => take(n, value), () => take(n, "failed")); };
    const first = setTimeout(ask, SETTLE_MS);
    const again = setInterval(ask, REFRESH_MS);
    return () => { live = false; clearTimeout(first); clearInterval(again); };
    // The request is named by its key: the same legs ask nothing new.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store, key]);
  return answer !== null && answer.key === key ? answer.value : null;
}

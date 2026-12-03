"use client";

/** The server's preview of a basket's legs, from a `MultiPreviewFeed` that drops an answer when the legs change. */

import { useEffect, useState, useSyncExternalStore } from "react";

import type { MultiPreviewRequest } from "@/lib/engine/multi-types";
import { MultiPreviewFeed, type MultiPreviewAnswer } from "@/lib/multi-preview";
import { previewKeyOf } from "@/lib/basket";
import type { ConsoleStore } from "@/lib/store/store";

const BROWSER_TIMERS = { setTimeout: (run: () => void, ms: number) => setTimeout(run, ms), clearTimeout: (h: unknown) => clearTimeout(h as number), setInterval: (run: () => void, ms: number) => setInterval(run, ms), clearInterval: (h: unknown) => clearInterval(h as number) };

/** The answer for `request` (null while none), or `"failed"` when the server could not give one. */
export function useMultiPreview(store: ConsoleStore, request: MultiPreviewRequest | null): MultiPreviewAnswer {
  const [feed] = useState(() => new MultiPreviewFeed((r) => store.deps.client.previewMulti(r), BROWSER_TIMERS));
  const key = request === null ? null : previewKeyOf(request);
  useSyncExternalStore(feed.subscribe, () => feed.answer, () => null);
  useEffect(() => { feed.follow(request); }, [feed, key]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => feed.close(), [feed]);
  // Only an answer for the legs this render is for, whatever the effect has yet to do.
  return feed.answerFor(request);
}

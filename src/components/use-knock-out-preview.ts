"use client";

/** The server's preview of a knock-out order, from a `PreviewFeed` that drops its answer when the order changes. */

import { useEffect, useState, useSyncExternalStore } from "react";

import type { OrderPreviewRequest, OrderPreviewWire } from "@/lib/engine/portfolio-types";
import { PreviewFeed, type PreviewAnswer } from "@/lib/multi-preview";
import { knockOutPreviewKey } from "@/lib/knock-out-ticket";
import type { ConsoleStore } from "@/lib/store/store";

const TIMERS = { setTimeout: (run: () => void, ms: number) => setTimeout(run, ms), clearTimeout: (h: unknown) => clearTimeout(h as number), setInterval: (run: () => void, ms: number) => setInterval(run, ms), clearInterval: (h: unknown) => clearInterval(h as number) };

/** The answer for `request` (null while none), or `"failed"`; an answer for another order is never returned. */
export function useKnockOutPreview(store: ConsoleStore, request: OrderPreviewRequest | null): PreviewAnswer<OrderPreviewWire> {
  const [feed] = useState(() => new PreviewFeed<OrderPreviewRequest, OrderPreviewWire>((r) => store.deps.client.preview(r), knockOutPreviewKey, TIMERS));
  const key = request === null ? null : knockOutPreviewKey(request);
  useSyncExternalStore(feed.subscribe, () => feed.answer, () => null);
  useEffect(() => { feed.follow(request); }, [feed, key]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => feed.close(), [feed]);
  return feed.answerFor(request);
}

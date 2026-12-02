"use client";

/**
 * Opens the house reads for as long as a page that follows them is mounted, and pauses them while the tab is hidden or the
 * node is not trusted. Returns the page's gates: blocked while the node is not trusted, ready once its first answers
 * landed, fresh while they keep refreshing. With `feedsOnly`, a page that shows only the dashboard feeds and the account
 * scan, which every page reads, opens the feeds alone and leaves the House page's state and queue reads closed.
 */

import { useEffect } from "react";

import { readBlock } from "@/lib/engine/attestation";
import { openHousePanel } from "@/lib/store/house";
import type { ConsoleState } from "@/lib/store/state";

import { useSession } from "../ConsoleProvider";
import { useSelected } from "./use-feed";

/** The page's trust and read gates: blocked while the node is not trusted, ready once its first answers landed, fresh while they keep refreshing. */
export const selectGate = (s: ConsoleState) => ({ blocked: readBlock(s.attestation, s.stream) !== null, ready: s.houseReady, fresh: s.houseFresh });

/** The gates of a page that follows the house reads, which this hook opens while the page is mounted. */
export function useHouseReads(feedsOnly = false) {
  const { store } = useSession();
  // The house reads open with the page and close when it is left.
  useEffect(() => {
    if (!feedsOnly) return openHousePanel(store);
    store.houseStats.setOpen(true);
    return () => store.houseStats.setOpen(false);
  }, [store, feedsOnly]);
  const gate = useSelected(selectGate);
  const { blocked } = gate;
  // A hidden tab, or a node that is not trusted right now, reads nothing: the feeds pause with it and resume at their own pace when it shows again.
  useEffect(() => {
    const sync = () => store.houseStats.setVisible(document.visibilityState !== "hidden" && !blocked);
    sync();
    document.addEventListener("visibilitychange", sync);
    return () => {
      document.removeEventListener("visibilitychange", sync);
      store.houseStats.setVisible(true);
    };
  }, [store, blocked]);
  return { ...gate, simulated: store.deps.client.signatures === "none" };
}

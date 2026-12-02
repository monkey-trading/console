/** The senior notes page's read: `GET /v1/notes`, the terms, totals, capacity and redemption queue, which the page's own requests read again at once. */

import type { NotesView } from "../engine/notes-types";
import type { FeedSpec } from "./house-stats";
import type { ConsoleStore } from "./store";

/** How often the notes are read again: coupons accrue once a staking period and the queue moves with requests. */
const NOTES_EVERY_MS = 10_000;

/** The feed key for `enclave`, the verified signer whose answers it holds; a different enclave answers afresh. */
export const notesKey = (enclave: string | null): string => `notes:${enclave ?? "-"}`;

/** The notes read; a server that predates the notes answers 404, which a feed reads as not served. */
export function notesFeed(store: ConsoleStore, enclave: string | null): FeedSpec<NotesView> {
  return { key: notesKey(enclave), everyMs: NOTES_EVERY_MS, read: () => store.deps.client.notes.view() };
}

/** The live client's senior notes routes: one signed read, and the two signed requests the account key authorizes. */

import type { ActionResult, NotesRoutes } from "./client";
import type { NotesRequest, NotesView } from "./notes-types";

/** `get` reads a path signed by the enclave, and `post` sends a signed request and answers with the events its command produced. */
export function liveNotes(get: (path: string) => Promise<unknown>, post: (path: string, body: unknown) => Promise<ActionResult>): NotesRoutes {
  return {
    // The attested enclave signed this answer for this request, so its shape is the engine's.
    view: async () => (await get("/v1/notes")) as NotesView,
    subscribe: (request: NotesRequest) => post("/v1/notes/subscribe", request),
    redeem: (request: NotesRequest) => post("/v1/notes/redeem", request),
  };
}

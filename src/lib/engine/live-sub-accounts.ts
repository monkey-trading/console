/** The live client's sub-account routes: the two signed requests only the owner's wallet key authorizes. */

import type { ActionResult } from "./client";
import type { OpenSubAccountRequest, SubAccountRoutes, TransferRequest } from "./sub-account-types";

/** `post` sends a signed request and answers with the events its command produced. */
export function liveSubAccounts(post: (path: string, body: unknown) => Promise<ActionResult>): SubAccountRoutes {
  return {
    open: (request: OpenSubAccountRequest) => post("/v1/sub-accounts", request),
    transfer: (request: TransferRequest) => post("/v1/transfers", request),
  };
}

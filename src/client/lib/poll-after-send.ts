import type { QueryClient } from "@tanstack/react-query";
import { pollMailboxNow } from "./invoices-api";

/** When, after a send, the mailbox is polled: the provider's receipts usually arrive within a minute. */
export const POLL_AFTER_SEND_MS = [15_000, 45_000] as const;

/**
 * Asks the Worker to poll the mailbox a couple of times after a PEC send, so the invoice leaves
 * "sending" as soon as the receipts are in instead of at the next ten-minute tick. Fire and
 * forget: a failed or skipped poll changes nothing, the cron still runs.
 */
export function pollAfterSend(
  queryClient: QueryClient,
  invoiceId: string,
  delays: readonly number[] = POLL_AFTER_SEND_MS,
): void {
  for (const delay of delays) {
    setTimeout(() => {
      void pollMailboxNow()
        .then(({ ran }) =>
          ran
            ? Promise.all([
                queryClient.invalidateQueries({ queryKey: ["invoices"] }),
                queryClient.invalidateQueries({ queryKey: ["invoice", invoiceId] }),
                queryClient.invalidateQueries({ queryKey: ["transmissions", invoiceId] }),
              ])
            : undefined,
        )
        .catch(() => undefined);
    }, delay);
  }
}

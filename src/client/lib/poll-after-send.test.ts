import { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ poll: vi.fn() }));
vi.mock("./invoices-api", () => ({ pollMailboxNow: mocks.poll }));

import { POLL_AFTER_SEND_MS, pollAfterSend } from "./poll-after-send";

beforeEach(() => {
  vi.useFakeTimers();
  mocks.poll.mockReset();
});
afterEach(() => vi.useRealTimers());

describe("pollAfterSend", () => {
  it("polls the mailbox after each delay and refreshes the invoice when a poll ran", async () => {
    mocks.poll.mockResolvedValue({ ran: true });
    const queryClient = new QueryClient();
    const invalidate = vi.spyOn(queryClient, "invalidateQueries").mockResolvedValue();
    pollAfterSend(queryClient, "i1");
    expect(mocks.poll).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(POLL_AFTER_SEND_MS[0]);
    expect(mocks.poll).toHaveBeenCalledTimes(1);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["invoice", "i1"] });
    await vi.advanceTimersByTimeAsync(POLL_AFTER_SEND_MS[1]);
    expect(mocks.poll).toHaveBeenCalledTimes(2);
  });

  it("does not refresh when the poll was skipped, and ignores a failed call", async () => {
    mocks.poll.mockResolvedValueOnce({ ran: false }).mockRejectedValueOnce(new Error("offline"));
    const queryClient = new QueryClient();
    const invalidate = vi.spyOn(queryClient, "invalidateQueries").mockResolvedValue();
    pollAfterSend(queryClient, "i1");
    await vi.advanceTimersByTimeAsync(POLL_AFTER_SEND_MS[1]);
    expect(mocks.poll).toHaveBeenCalledTimes(2);
    expect(invalidate).not.toHaveBeenCalled();
  });
});

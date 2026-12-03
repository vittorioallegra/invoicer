import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { I18nextProvider } from "react-i18next";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../shared/errors";
import { createI18n } from "../i18n";
import { runSendFlow } from "../lib/send-flow";
import { type Preflight, SendError, SendSheet } from "./send-sheet";

vi.mock("../lib/send-flow", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/send-flow")>()),
  runSendFlow: vi.fn(),
}));

afterEach(cleanup);

async function show(
  number: string,
  channel?: "pec" | "manual",
  extra: { preflight?: () => Promise<Preflight>; onSent?: (id: string) => void } = {},
) {
  const i18n = await createI18n("en");
  render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={new QueryClient()}>
        <SendSheet
          invoiceId="i1"
          open
          onOpenChange={() => {}}
          summary={{ client: "Bianchi", total: "122.00", number }}
          onSent={extra.onSent ?? (() => {})}
          channel={channel}
          {...(extra.preflight ? { preflight: extra.preflight } : {})}
        />
      </QueryClientProvider>
    </I18nextProvider>,
  );
}

describe("SendSheet review text", () => {
  it("says a number will be reserved for an invoice without one, with no empty number", async () => {
    await show("");
    const text = screen.getByText(/New invoice to Bianchi/).textContent ?? "";
    expect(text).toContain("a number is reserved");
    expect(text).not.toContain("  ");
  });

  it("states that the reserved number is used when the invoice already has one", async () => {
    await show("7");
    const text = screen.getByText(/Invoice 7 to Bianchi/).textContent ?? "";
    expect(text).toContain("the reserved number 7 is used");
    expect(text).not.toContain("a number is reserved");
  });
});

describe("SendSheet as the Finalize dialog", () => {
  it("explains the checks and, on the manual channel, that the XML is uploaded on the Agenzia delle Entrate website", async () => {
    await show("", "manual", { preflight: async () => ({ ok: false, problems: [] }) });
    expect(screen.getByText("Finalize invoice")).toBeTruthy();
    const text = screen.getByText(/The invoice will be checked/).textContent ?? "";
    expect(text).toContain("Agenzia delle Entrate website");
    expect(text).toContain("exported as XML");
    expect(screen.getByRole("button", { name: "Finalize with passkey" })).toBeTruthy();
  });

  it("lists the problems and does nothing else when a check fails", async () => {
    vi.mocked(runSendFlow).mockClear();
    const preflight = vi.fn(
      async (): Promise<Preflight> => ({
        ok: false,
        problems: [
          {
            key: "lines.0.vat",
            label: "Line 1: VAT",
            message: "Choose a VAT rate",
            field: "lines.0.vat",
          },
        ],
      }),
    );
    await show("", "pec", { preflight });
    fireEvent.click(screen.getByRole("button", { name: "Finalize with passkey" }));
    expect(await screen.findByText(/cannot be finalised yet/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Line 1: VAT" })).toBeTruthy();
    expect(runSendFlow).not.toHaveBeenCalled();
  });

  it("starts clean when reopened: no error or problem from an earlier attempt", async () => {
    vi.mocked(runSendFlow).mockClear();
    vi.mocked(runSendFlow).mockRejectedValueOnce(
      new ApiError({
        type: "about:blank",
        title: "Conflict",
        status: 409,
        code: "conflict",
        anchor: "error-conflict",
        detail: "date_before_last_issue (2026-11-03)",
      }),
    );
    const i18n = await createI18n("en");
    const queryClient = new QueryClient();
    const sheet = (open: boolean) => (
      <I18nextProvider i18n={i18n}>
        <QueryClientProvider client={queryClient}>
          <SendSheet
            invoiceId="i1"
            open={open}
            onOpenChange={() => {}}
            summary={{ client: "Bianchi", total: "122.00", number: "" }}
            onSent={() => {}}
            channel="pec"
            preflight={async () => ({ ok: true, invoiceId: "i1" })}
          />
        </QueryClientProvider>
      </I18nextProvider>
    );
    const { rerender } = render(sheet(true));
    fireEvent.click(screen.getByRole("button", { name: "Finalize with passkey" }));
    expect(await screen.findByText(/already issued on 3 Nov 2026/)).toBeTruthy();
    rerender(sheet(false));
    rerender(sheet(true));
    await waitFor(() => expect(screen.queryByText(/already issued on/)).toBeNull());
  });

  it("runs the send flow for the invoice the preflight saved when every check passes", async () => {
    vi.mocked(runSendFlow).mockResolvedValue({ messageId: "m1", fileName: "IT1_00001.xml" });
    const onSent = vi.fn();
    await show("", "manual", { preflight: async () => ({ ok: true, invoiceId: "new1" }), onSent });
    fireEvent.click(screen.getByRole("button", { name: "Finalize with passkey" }));
    await waitFor(() => expect(onSent).toHaveBeenCalledWith("new1"));
    expect(vi.mocked(runSendFlow).mock.calls.at(-1)?.[0]).toBe("new1");
    expect(vi.mocked(runSendFlow).mock.calls.at(-1)?.[2]).toBe("manual");
  });
});

describe("SendError", () => {
  it("explains a date before the last issued number of the series", async () => {
    const i18n = await createI18n("en");
    render(
      <I18nextProvider i18n={i18n}>
        <SendError
          error={
            new ApiError({
              type: "about:blank",
              title: "Conflict",
              status: 409,
              code: "conflict",
              anchor: "error-conflict",
              detail: "date_before_last_issue (2026-11-03)",
            })
          }
        />
      </I18nextProvider>,
    );
    expect(screen.getByText(/already issued on 3 Nov 2026/)).toBeTruthy();
  });
});

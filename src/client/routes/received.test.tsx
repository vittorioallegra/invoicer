import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReceivedInvoiceRecord } from "../../shared/received";
import { createI18n } from "../i18n";
import { createAppRouter } from "../router";

const mocks = vi.hoisted(() => ({ api: vi.fn(), apiFile: vi.fn() }));

vi.mock("../lib/auth-client", () => ({
  authClient: {
    useSession: () => ({
      data: { user: { id: "1", twoFactorEnabled: true } },
      isPending: false,
      error: null,
      refetch: vi.fn(),
    }),
  },
}));
vi.mock("../lib/api", () => ({ api: mocks.api, apiFile: mocks.apiFile }));

const fixture = (name: string) =>
  new Uint8Array(readFileSync(resolve(process.cwd(), "src/client/import/fixtures", name)));

const record = (over: Partial<ReceivedInvoiceRecord>): ReceivedInvoiceRecord => ({
  id: "r1",
  parseStatus: "pending",
  supplierName: null,
  supplierVat: null,
  number: null,
  issueDate: null,
  documentType: null,
  currency: "EUR",
  totalCents: null,
  vatCents: null,
  paymentFlag: "unpaid",
  paidDate: null,
  source: "pec",
  receivedAt: 1,
  original: { fileName: "IT01234567890_00001.xml.p7m", kind: "received", size: 5783 },
  ...over,
});

async function renderAt(path: string) {
  const i18n = await createI18n("en");
  const router = createAppRouter(createMemoryHistory({ initialEntries: [path] }));
  render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <RouterProvider router={router} />
      </QueryClientProvider>
    </I18nextProvider>,
  );
  return router;
}

beforeEach(() => {
  mocks.api.mockReset();
  mocks.apiFile.mockReset();
});
afterEach(cleanup);

describe("received invoices (AC 10)", () => {
  it("reads a P7M delivered by the mailbox poll and lists supplier, number, date and total of the source XML", async () => {
    mocks.apiFile.mockResolvedValue({
      bytes: fixture("IT01234567890_FPR01.xml.p7m"),
      fileName: null,
    });
    let stored = record({});
    const reported: unknown[] = [];
    mocks.api.mockImplementation(
      async (path: string, init?: { method?: string; body?: string }) => {
        if (path === "/api/received" && !init) return { received: [stored] };
        if (path === "/api/received/r1/parsed" && init?.method === "PUT") {
          const body = JSON.parse(init.body ?? "{}") as { summary: Record<string, unknown> };
          reported.push(body);
          stored = record({ parseStatus: "parsed", ...body.summary });
          return { received: stored };
        }
        throw new Error(`unexpected ${path}`);
      },
    );

    await renderAt("/received?year=all");
    expect(await screen.findByRole("link", { name: /SOCIETA' ALPHA SRL.*No\. 123/ })).toBeTruthy();
    // The same values the source XML carries (taxable 5.00 + VAT 1.10 = 6.10).
    expect(reported).toEqual([
      {
        status: "parsed",
        summary: {
          supplierName: "SOCIETA' ALPHA SRL",
          supplierVat: "IT01234567890",
          number: "123",
          issueDate: "2014-12-18",
          documentType: "TD01",
          currency: "EUR",
          totalCents: 610,
          vatCents: 110,
        },
      },
    ]);
    // Once in the row, once in the recap.
    expect(screen.getAllByText(/€\s?6\.10/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/18\/12\/2014|18 Dec 2014/).length).toBeGreaterThan(0);
  });

  it("marks a file that is not an invoice as failed instead of retrying", async () => {
    mocks.apiFile.mockResolvedValue({
      bytes: new TextEncoder().encode("not an invoice"),
      fileName: null,
    });
    const reported: unknown[] = [];
    let stored = record({ original: { fileName: "x.xml", kind: "received", size: 14 } });
    mocks.api.mockImplementation(
      async (path: string, init?: { method?: string; body?: string }) => {
        if (path === "/api/received" && !init) return { received: [stored] };
        if (init?.method === "PUT") {
          reported.push(JSON.parse(init.body ?? "{}"));
          stored = { ...stored, parseStatus: "failed" };
          return { received: stored };
        }
        throw new Error(`unexpected ${path}`);
      },
    );
    await renderAt("/received?year=all");
    expect(await screen.findByText("This file could not be read")).toBeTruthy();
    await waitFor(() => expect(reported).toEqual([{ status: "failed" }]));
  });

  it("shows the readable invoice and a download of the original", async () => {
    mocks.apiFile.mockResolvedValue({
      bytes: fixture("IT01234567890_FPR01.xml.p7m"),
      fileName: null,
    });
    mocks.api.mockImplementation(async (path: string) => {
      if (path === "/api/received/r1") {
        return {
          received: record({
            parseStatus: "parsed",
            supplierName: "SOCIETA' ALPHA SRL",
            number: "123",
            issueDate: "2014-12-18",
            totalCents: 610,
          }),
        };
      }
      throw new Error(`unexpected ${path}`);
    });
    await renderAt("/received/r1");
    expect(await screen.findByText("Supplier")).toBeTruthy();
    // The customer of a received invoice is always the owner: not shown.
    expect(screen.queryByText("Customer")).toBeNull();
    // The actions are in the "more actions" menu, not spread over the title row.
    expect(screen.queryByRole("button", { name: "Download original" })).toBeNull();
    fireEvent.click(await screen.findByRole("button", { name: "More actions" }));
    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
      "Mark as paid",
      "Download original",
    ]);
    expect(screen.getAllByText(/SOCIETA' ALPHA SRL/).length).toBeGreaterThan(0);
    expect(screen.getByText("Cash")).toBeTruthy();
  });

  it("titles the page with the supplier, then number and date, then the chips, and repeats none of it in the body", async () => {
    mocks.apiFile.mockResolvedValue({
      bytes: fixture("IT01234567890_FPR01.xml.p7m"),
      fileName: null,
    });
    mocks.api.mockImplementation(async (path: string) => {
      if (path === "/api/received/r1") {
        return {
          received: record({
            parseStatus: "parsed",
            supplierName: "SOCIETA' ALPHA SRL",
            number: "123",
            issueDate: "2014-12-18",
            documentType: "TD04",
            source: "import",
            totalCents: 610,
          }),
        };
      }
      throw new Error(`unexpected ${path}`);
    });
    await renderAt("/received/r1");
    const title = await screen.findByRole("heading", { level: 1, name: "SOCIETA' ALPHA SRL" });
    const column = title.parentElement as HTMLElement;
    expect(within(column).getByText(/^No\. 123 dated /)).toBeTruthy();
    for (const chip of ["Unpaid", "Imported", "Credit note"]) {
      expect(within(column).getByText(chip)).toBeTruthy();
    }
    expect(
      (column.parentElement as HTMLElement).contains(
        screen.getByRole("button", { name: "More actions" }),
      ),
    ).toBe(true);
    await screen.findByText("Supplier");
    // The body has the supplier's details but neither its name, nor a second number/date header.
    expect(screen.getAllByText(/SOCIETA' ALPHA SRL/)).toHaveLength(1);
    expect(screen.queryByText(/^Dated /)).toBeNull();
  });

  it("explains that an invoice without an original file has none to show and offers no download", async () => {
    mocks.api.mockImplementation(async (path: string) => {
      if (path === "/api/received/r1") {
        return {
          received: record({
            parseStatus: "parsed",
            supplierName: "Tool Shop",
            number: "7",
            issueDate: "2024-01-05",
            totalCents: 12200,
            original: null,
          }),
        };
      }
      throw new Error(`unexpected ${path}`);
    });
    await renderAt("/received/r1");
    expect(await screen.findByText(/has no original file/)).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "More actions" }));
    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
      "Mark as paid",
    ]);
    expect(mocks.apiFile).not.toHaveBeenCalled();
  });
});

describe("received list filters and recap", () => {
  const thisYear = Number(
    new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Rome", year: "numeric" }).format(
      new Date(),
    ),
  );
  const parsed = (id: string, over: Partial<ReceivedInvoiceRecord>) =>
    record({
      id,
      parseStatus: "parsed",
      supplierName: "Alpha Srl",
      supplierVat: "IT01234567890",
      number: id,
      documentType: "TD01",
      issueDate: `${thisYear}-03-10`,
      totalCents: 10000,
      source: "import",
      original: null,
      ...over,
    });
  const serve = (received: ReceivedInvoiceRecord[]) =>
    mocks.api.mockImplementation(async (path: string) => {
      if (path === "/api/received") return { received };
      throw new Error(`unexpected ${path}`);
    });
  it("shows the VAT in grey under the total, only where there is any", async () => {
    serve([
      parsed("vat", { totalCents: 12200, vatCents: 2200 }),
      parsed("none", { totalCents: 5000, vatCents: 0 }),
      parsed("credit", { documentType: "TD04", totalCents: 1220, vatCents: 220 }),
    ]);
    await renderAt("/received");
    const row = async (number: string) =>
      (
        await screen.findByRole("link", { name: new RegExp(`No\\. ${number}`) })
      ).textContent?.replace(/\s/g, " ") ?? "";
    expect(await row("vat")).toContain("VAT € 22.00");
    expect(await row("none")).not.toContain("VAT");
    expect(await row("credit")).toContain("VAT -€ 2.20");
  });

  const list = [
    parsed("a1", { totalCents: 12200, vatCents: 2200 }),
    parsed("a2", { issueDate: `${thisYear - 1}-11-02`, totalCents: 5000, paymentFlag: "paid" }),
    parsed("b1", {
      supplierName: "Beta GmbH",
      supplierVat: null,
      totalCents: 800,
      currency: "CHF",
    }),
  ];
  const recap = () =>
    screen.getByRole("region", { name: "Summary of the listed received invoices" });

  it("lists the current year by default, and every year once asked, with one recap amount per currency", async () => {
    serve(list);
    const router = await renderAt("/received");
    await screen.findByRole("link", { name: /Alpha Srl.*No\. a1/ });
    expect((screen.getByLabelText("Year") as HTMLSelectElement).value).toBe(String(thisYear));
    expect(screen.queryByText(/No\. a2/)).toBeNull();
    expect(within(recap()).getAllByText(/122[.,]00/).length).toBeGreaterThan(0);
    expect(within(recap()).getByText(/Taxable amount\s+€\s?100[.,]00/)).toBeTruthy();
    expect(within(recap()).getByText(/VAT\s+€\s?22[.,]00/)).toBeTruthy();
    expect(within(recap()).queryByText("Invoices")).toBeNull();
    fireEvent.change(screen.getByLabelText("Year"), { target: { value: "all" } });
    await waitFor(() => expect(router.state.location.search).toMatchObject({ year: "all" }));
    expect(screen.getByText(/No\. a2/)).toBeTruthy();
    expect(within(recap()).getAllByText(/172[.,]00/).length).toBeGreaterThan(0);
    expect(within(recap()).getAllByText(/CHF/).length).toBeGreaterThan(0);
  });

  it("filters by year and by sender through the URL, and clears the filters", async () => {
    serve(list);
    const router = await renderAt("/received");
    await screen.findByRole("link", { name: /Alpha Srl.*No\. a1/ });
    fireEvent.change(screen.getByLabelText("Year"), { target: { value: String(thisYear - 1) } });
    await waitFor(() =>
      expect(router.state.location.search).toMatchObject({ year: String(thisYear - 1) }),
    );
    expect(screen.queryByText(/No\. a1/)).toBeNull();
    expect(screen.getByText(/No\. a2/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Year"), { target: { value: String(thisYear) } });
    await waitFor(() => expect(router.state.location.search).toEqual({}));
    expect(screen.queryByText(/No\. a2/)).toBeNull();
    fireEvent.change(screen.getByLabelText("Sender"), { target: { value: "beta gmbh" } });
    await waitFor(() =>
      expect(router.state.location.search).toMatchObject({ supplier: "beta gmbh" }),
    );
    expect(screen.queryByRole("link", { name: /Alpha Srl/ })).toBeNull();
    expect(screen.getByRole("link", { name: /Beta GmbH.*No\. b1/ })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    await waitFor(() => expect(router.state.location.search).toEqual({}));
  });

  it("reads again, once, an invoice read before the VAT was kept, and leaves the others alone", async () => {
    mocks.apiFile.mockResolvedValue({
      bytes: fixture("IT01234567890_FPR01.xml.p7m"),
      fileName: null,
    });
    const reported: { summary: { vatCents: number | null } }[] = [];
    let stored = [
      parsed("old", { original: { fileName: "a.p7m", kind: "received", size: 5783 } }),
      parsed("done", {
        vatCents: 0,
        original: { fileName: "b.p7m", kind: "received", size: 5783 },
      }),
      parsed("noFile", {}),
    ];
    mocks.api.mockImplementation(
      async (path: string, init?: { method?: string; body?: string }) => {
        if (path === "/api/received" && !init) return { received: stored };
        if (path === "/api/received/old/parsed" && init?.method === "PUT") {
          reported.push(JSON.parse(init.body ?? "{}"));
          stored = stored.map((item) => (item.id === "old" ? { ...item, vatCents: 110 } : item));
          return { received: stored[0] };
        }
        throw new Error(`unexpected ${path}`);
      },
    );
    await renderAt("/received?year=all");
    await waitFor(() => expect(reported).toHaveLength(1));
    expect(reported[0]?.summary.vatCents).toBe(110);
    expect(mocks.apiFile).toHaveBeenCalledTimes(1);
    expect(mocks.apiFile.mock.calls[0]?.[0]).toContain("/old/");
    expect(await within(recap()).findByText(/VAT\s+€\s?1[.,]10/)).toBeTruthy();
  });

  it("does not mark an invoice failed when the second read of its file fails", async () => {
    mocks.apiFile.mockRejectedValue(new Error("offline"));
    const puts: unknown[] = [];
    mocks.api.mockImplementation(async (path: string, init?: { method?: string }) => {
      if (init?.method === "PUT") puts.push(path);
      if (path === "/api/received") {
        return {
          received: [
            parsed("old", { original: { fileName: "a.p7m", kind: "received", size: 5783 } }),
          ],
        };
      }
      throw new Error(`unexpected ${path}`);
    });
    await renderAt("/received?year=all");
    await waitFor(() => expect(mocks.apiFile).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(puts).toEqual([]);
  });

  it("says when nothing matches the filters", async () => {
    serve(list);
    await renderAt("/received?year=2001");
    expect(await screen.findByText("No received invoices match these filters.")).toBeTruthy();
  });
});

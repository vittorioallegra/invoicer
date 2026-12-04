import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { InvoiceSummary } from "../../shared/invoice";
import type { InvoiceRecap } from "../../shared/invoice-filters";
import { createI18n } from "../i18n";
import { createAppRouter } from "../router";

const mocks = vi.hoisted(() => ({ api: vi.fn() }));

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
vi.mock("../lib/api", () => ({ api: mocks.api }));

const summary = (over: Partial<InvoiceSummary>): InvoiceSummary => ({
  id: "i1",
  source: "app",
  documentType: "TD01",
  state: "draft",
  paymentFlag: "unpaid",
  clientName: "Acme S.r.l.",
  number: null,
  year: null,
  issueDate: null,
  invoiceDate: null,
  dueDate: null,
  currency: "EUR",
  totalCents: 12200,
  numberReserved: false,
  linkedInvoiceId: null,
  rejectionDeadline: null,
  vatCents: null,
  contributionCents: null,
  ritenutaCents: null,
  ...over,
});

type Lists = {
  to_issue?: InvoiceSummary[];
  issued?: InvoiceSummary[];
  all?: InvoiceSummary[];
  years?: number[];
  recap?: InvoiceRecap;
};

function serve(lists: Lists) {
  mocks.api.mockImplementation(async (path: string, init?: { method?: string }) => {
    const scope = /scope=(\w+)/.exec(path)?.[1] as keyof Lists | undefined;
    if (scope === "all") {
      return {
        invoices: lists.all ?? [],
        years: lists.years ?? [new Date().getFullYear()],
        recap: lists.recap ?? {
          count: lists.all?.length ?? 0,
          toSendCount: 0,
          byCurrency: [{ currency: "EUR", invoicedCents: 0, toCollectCents: 0, toSendCents: 0 }],
        },
      };
    }
    if (scope) return { invoices: lists[scope] ?? [] };
    if (path === "/api/clients") return { clients: [{ id: "c1", name: "Acme S.r.l." }] };
    if (path === "/api/numbering-series") {
      return {
        series: [
          { id: "default", name: "Default", isDefault: true },
          { id: "s2", name: "Credit", isDefault: false },
        ],
      };
    }
    if (path === "/api/onboarding") {
      return { checklist: [], complete: true, send: { ready: true, reasons: [] }, pecTest: null };
    }
    if (path.endsWith("/release-number") && init?.method === "POST") return { invoice: {} };
    throw new Error(`unexpected ${path}`);
  });
}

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
});
afterEach(cleanup);

describe("invoice lists", () => {
  it("shows the first-run call to action when there are no invoices at all", async () => {
    serve({});
    await renderAt("/");
    expect(await screen.findByText("No invoices yet")).toBeTruthy();
  });

  it("hides the To send section on Home when nothing is waiting to be sent", async () => {
    serve({ to_issue: [], issued: [summary({ id: "z", state: "delivered" })] });
    await renderAt("/");
    await waitFor(() => expect(mocks.api.mock.calls.length).toBeGreaterThan(1));
    expect(await screen.findByRole("heading", { level: 1, name: "Home" })).toBeTruthy();
    expect(screen.queryByRole("region", { name: "To send" })).toBeNull();
    expect(screen.queryByText("Nothing to send.")).toBeNull();
  });

  it("lays the four filters out on one row on a wide screen when there are several series", async () => {
    serve({ all: [summary({ id: "a" })] });
    await renderAt("/invoices");
    await screen.findByLabelText("Numbering");
    const grid = screen.getByLabelText("Year").closest("div.grid") as HTMLElement;
    expect(grid.querySelectorAll("select").length).toBe(4);
    expect(grid.className).toContain("lg:grid-cols-4");
  });

  it("has one New invoice action, on the Invoices page, and none in the sidebar", async () => {
    serve({ all: [summary({ id: "a" })] });
    await renderAt("/invoices");
    expect((await screen.findAllByText(/Acme S\.r\.l\./)).length).toBeGreaterThan(0);
    const links = screen.getAllByRole("link", { name: "New invoice" });
    expect(links).toHaveLength(1);
    expect(links[0]?.getAttribute("href")).toBe("/invoices/new");
  });

  it("lists every unsent invoice under To send on Home with one status, planned or not", async () => {
    serve({
      to_issue: [
        summary({ id: "a", state: "planned", invoiceDate: "2026-12-01" }),
        summary({ id: "b", clientName: "Beta Srl" }),
      ],
    });
    await renderAt("/");
    const section = await screen.findByRole("region", { name: "To send" });
    expect(await within(section).findByText(/Acme S\.r\.l\./)).toBeTruthy();
    // One badge per row; the section title is the other match.
    expect(
      within(section)
        .getAllByText("To send")
        .filter((node) => node.tagName !== "H2"),
    ).toHaveLength(2);
    expect(within(section).queryByText(/Draft|Planned/)).toBeNull();
    expect(within(section).getByText(/Beta Srl/)).toBeTruthy();
    expect(screen.queryByText("No invoices yet")).toBeNull();
  });

  it("shows To send in yellow, like an overdue invoice, once the invoice date has passed", async () => {
    serve({
      to_issue: [
        summary({ id: "past", clientName: "Past Srl", invoiceDate: "2020-01-01" }),
        summary({ id: "future", clientName: "Future Srl", invoiceDate: "2099-01-01" }),
        summary({ id: "none", clientName: "Undated Srl", invoiceDate: null }),
      ],
    });
    await renderAt("/");
    const section = await screen.findByRole("region", { name: "To send" });
    await within(section).findByText("Past Srl");
    const badgeOf = (client: string) =>
      (within(section).getByText(client).closest("li") as HTMLElement).querySelector(
        "span.rounded-full",
      ) as HTMLElement;
    expect(badgeOf("Past Srl").className).toContain("bg-warning-soft");
    expect(badgeOf("Future Srl").className).toContain("bg-muted");
    expect(badgeOf("Undated Srl").className).toContain("bg-muted");
  });

  it("shows the number asked for on an unsent invoice, as it will be printed", async () => {
    serve({
      to_issue: [
        summary({
          id: "a",
          clientName: "Asked Srl",
          requestedNumber: "12/CH",
          invoiceDate: "2099-01-01",
        }),
        summary({ id: "b", clientName: "Unnumbered Srl", invoiceDate: "2099-01-01" }),
      ],
    });
    await renderAt("/");
    const section = await screen.findByRole("region", { name: "To send" });
    const rowOf = (client: string) =>
      (within(section).getByText(client).closest("li") as HTMLElement).textContent ?? "";
    await within(section).findByText("Asked Srl");
    expect(rowOf("Asked Srl")).toContain("No. 12/CH");
    expect(rowOf("Unnumbered Srl")).not.toContain("No.");
  });

  it("calls the nav item Invoices and lists every invoice with its status and payment status", async () => {
    serve({
      all: [
        summary({
          id: "a",
          state: "delivered",
          number: "7",
          issueDate: "2026-03-01",
          paymentFlag: "overdue",
        }),
        summary({ id: "b", documentType: "TD04", state: "sent", number: "8", totalCents: 5000 }),
        summary({ id: "c", clientName: "Beta Srl" }),
      ],
    });
    await renderAt("/invoices");
    expect(await screen.findByText(/No\. 7/)).toBeTruthy();
    expect(screen.getAllByRole("link", { name: "Invoices" }).length).toBeGreaterThan(0);
    expect(screen.getByRole("heading", { name: "Invoices" })).toBeTruthy();
    const list = screen.getByText(/No\. 7/).closest("ul") as HTMLElement;
    expect(within(list).getByText("Delivered")).toBeTruthy();
    expect(within(list).getByText("Overdue")).toBeTruthy();
    expect(screen.getByText(/No\. 8/)).toBeTruthy();
    expect(within(list).getByText("Credit note")).toBeTruthy();
    expect(screen.getByText(/Beta Srl/)).toBeTruthy();
    // A credit note shows as a negative amount.
    expect(screen.getByText(/-€ 50\.00|−€ 50\.00|€ -50\.00/)).toBeTruthy();
  });

  it("shows the payment chip only on finalised payable rows, not on unsent, rejected or credit notes", async () => {
    serve({
      all: [
        summary({ id: "p", state: "delivered", number: "1", paymentFlag: "paid" }),
        summary({ id: "u", state: "sent", number: "2", paymentFlag: "unpaid" }),
        summary({ id: "d", state: "draft" }),
        summary({ id: "r", state: "rejected", number: "3" }),
        summary({ id: "x", state: "rejected_expired", number: "4" }),
        summary({ id: "c", documentType: "TD04", state: "delivered", number: "5" }),
      ],
    });
    await renderAt("/invoices");
    await screen.findByText(/No\. 1/);
    const list = screen.getByText(/No\. 1/).closest("ul") as HTMLElement;
    expect(within(list).getAllByText("Paid")).toHaveLength(1);
    expect(within(list).getAllByText("Unpaid")).toHaveLength(1);
  });

  it("keeps the old /issued address working by redirecting to /invoices", async () => {
    serve({});
    const router = await renderAt("/issued");
    expect(await screen.findByText("No invoices yet")).toBeTruthy();
    expect(router.state.location.pathname).toBe("/invoices");
  });

  it("shows an empty state on Invoices", async () => {
    serve({});
    await renderAt("/invoices");
    expect(await screen.findByText("No invoices yet")).toBeTruthy();
  });

  it("asks the server for the filters in the URL and writes changes back to it", async () => {
    serve({ all: [summary({ id: "a", state: "delivered", number: "1" })] });
    const router = await renderAt("/invoices?year=all&status=paid&client=c1&series=s2");
    await screen.findByText(/No\. 1/);
    const call = mocks.api.mock.calls
      .map(([path]) => String(path))
      .find((p) => p.includes("scope=all"));
    const params = new URLSearchParams(call?.split("?")[1]);
    expect(Object.fromEntries(params)).toEqual({
      scope: "all",
      year: "all",
      status: "paid",
      client: "c1",
      series: "s2",
    });
    expect((screen.getByLabelText("Status") as HTMLSelectElement).value).toBe("paid");
    expect(screen.queryByLabelText("Search")).toBeNull();

    fireEvent.change(screen.getByLabelText("Status"), { target: { value: "delivered" } });
    await waitFor(() =>
      expect(router.state.location.search).toMatchObject({ status: "delivered" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    await waitFor(() => expect(router.state.location.search).toEqual({}));
  });

  it("defaults the year to the current Rome year and offers the years with invoices", async () => {
    serve({ all: [], years: [new Date().getFullYear(), 2024] });
    await renderAt("/invoices");
    await screen.findByText("No invoices yet");
    const year = new Date().getFullYear();
    expect(mocks.api.mock.calls.some(([p]) => String(p).includes(`year=${year}`))).toBe(true);
    const options = within(screen.getByLabelText("Year") as HTMLSelectElement)
      .getAllByRole("option")
      .map((o) => o.textContent);
    expect(options).toEqual(["All years", String(year), "2024"]);
  });

  it("shows the total, then the VAT in grey, only where there is any", async () => {
    serve({
      all: [
        summary({
          id: "a",
          clientName: "With Vat",
          totalCents: 12688,
          vatCents: 2288,
          contributionCents: 400,
        }),
        summary({ id: "b", clientName: "No Vat", totalCents: 5000, vatCents: 0 }),
        summary({
          id: "c",
          clientName: "Refund Srl",
          documentType: "TD04",
          totalCents: 1220,
          vatCents: 220,
        }),
      ],
    });
    await renderAt("/invoices");
    const row = async (name: string) => (await screen.findByText(name)).closest("a") as HTMLElement;
    const withVat = await row("With Vat");
    expect(within(withVat).getByText("€ 126.88")).toBeTruthy();
    // The contribution is not listed per row.
    expect(within(withVat).queryByText(/Contribution/)).toBeNull();
    expect(within(withVat).getByText("VAT € 22.88")).toBeTruthy();
    const noVat = await row("No Vat");
    expect(within(noVat).getByText("€ 50.00")).toBeTruthy();
    expect(within(noVat).queryByText(/VAT|Contribution/)).toBeNull();
    const credit = await row("Refund Srl");
    expect(within(credit).getByText("-€ 12.20")).toBeTruthy();
    expect(within(credit).getByText("VAT -€ 2.20")).toBeTruthy();
    expect(within(credit).queryByText(/Contribution/)).toBeNull();
  });

  it("shows what the client pays, the total less the ritenuta, without listing the withholding", async () => {
    serve({
      all: [
        summary({
          id: "w",
          clientName: "Acme Ritenuta",
          totalCents: 122000,
          vatCents: 22000,
          ritenutaCents: 20000,
        }),
      ],
    });
    await renderAt("/invoices");
    const row = (await screen.findByText("Acme Ritenuta")).closest("a") as HTMLElement;
    expect(within(row).getByText("€ 1,020.00")).toBeTruthy();
    expect(within(row).queryByText(/Withholding/)).toBeNull();
    expect(within(row).getByText("VAT € 220.00")).toBeTruthy();
  });

  it("shows the server recap in cards, one amount per currency", async () => {
    serve({
      all: [summary({ id: "a" })],
      recap: {
        count: 3,
        toSendCount: 2,
        toCollectCount: 4,
        unknownVatCount: 0,
        byCurrency: [
          {
            currency: "EUR",
            invoicedCents: 1234567,
            vatCents: 222709,
            contributionCents: 40000,
            toCollectCents: 70000,
            toSendCents: 5000,
          },
          {
            currency: "USD",
            invoicedCents: 7000,
            vatCents: 0,
            contributionCents: 0,
            toCollectCents: 0,
            toSendCents: 0,
          },
        ],
      },
    });
    await renderAt("/invoices");
    const recap = await screen.findByRole("region", { name: "Summary of the listed invoices" });
    const card = (label: string) => within(recap).getByText(label).closest("div") as HTMLElement;
    const invoiced = within(card("Invoiced"));
    expect(invoiced.getByText("€ 12,345.67")).toBeTruthy();
    // 12,345.67 - 2,227.09 VAT - 400.00 contribution.
    expect(invoiced.getByText("Taxable amount € 9,718.58")).toBeTruthy();
    expect(invoiced.getByText("Contribution € 400.00")).toBeTruthy();
    expect(invoiced.getByText("VAT € 2,227.09")).toBeTruthy();
    // The USD line has no contribution: that line is left out.
    expect(invoiced.getByText("US$ 70.00")).toBeTruthy();
    expect(invoiced.getByText("Taxable amount US$ 70.00")).toBeTruthy();
    expect(invoiced.getAllByText(/^Contribution/)).toHaveLength(1);
    expect(within(card("To collect")).getByText("€ 700.00")).toBeTruthy();
    expect(within(card("To collect")).getByText("4 invoices")).toBeTruthy();
    expect(within(card("To send")).getByText("€ 50.00")).toBeTruthy();
    expect(within(card("To send")).getByText("2 invoices")).toBeTruthy();
    expect(within(recap).queryByText("Invoices")).toBeNull();
  });
});

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type ClientRecord, EMPTY_CLIENT_DEFAULTS } from "../../shared/client";
import { ApiError } from "../../shared/errors";
import { EMPTY_INVOICE_DATA, type InvoiceRecord } from "../../shared/invoice";
import { createI18n } from "../i18n";
import { emptyForm, emptyLine, type InvoiceForm } from "../lib/invoice-form";
import { createAppRouter } from "../router";

const mocks = vi.hoisted(() => ({
  api: vi.fn(),
  runSend: vi.fn(),
  downloadUrl: vi.fn(),
  downloadBytes: vi.fn(),
  renderPreview: vi.fn(),
}));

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
vi.mock("../lib/invoice-download", () => ({
  downloadUrl: mocks.downloadUrl,
  downloadBytes: mocks.downloadBytes,
}));
vi.mock("../pdf/generate", () => ({
  renderPreviewPdf: mocks.renderPreview,
  renderPreviewXml: mocks.renderPreview,
}));
vi.mock("../lib/send-flow", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/send-flow")>()),
  runSendFlow: mocks.runSend,
}));

/** What GET /api/invoices/next-number answers; tests change it to simulate another device. */
let proposal = 8;
/** The date of the last issued number the endpoint reports (null = none issued yet). */
let lastIssueDate: string | null = null;
const YEAR = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Rome", year: "numeric" }).format(
  new Date(),
);

const acme: ClientRecord = {
  id: "c1",
  type: "it_company",
  name: "Acme S.r.l.",
  vatNumber: "12345678903",
  taxCode: null,
  foreignTaxId: null,
  countryCode: "IT",
  address: "Via Roma 1",
  postalCode: "00100",
  city: "Roma",
  province: "RM",
  recipientCode: "0000000",
  pec: null,
  email: null,
  pdfLanguage: "it",
  currency: "EUR",
  defaults: {
    applyCassa: true,
    applyRitenuta: true,
    terms: { kind: "custom", days: 30 },
    seriesId: null,
  },
};
/** The owner's Tax details: what a client's cassa and ritenuta flags copy onto a new invoice. */
const TAX = {
  regimeFiscale: "RF01",
  cassa: { type: "rivalsa_inps", rateBp: 400, mode: "excluded", subjectToRitenuta: true },
  ritenuta: { type: "RT01", rateBp: 2000, baseBp: 10000, causale: "A" },
};
const exemptClient: ClientRecord = {
  ...acme,
  id: "c2",
  name: "Forfettario Cliente",
  defaults: EMPTY_CLIENT_DEFAULTS,
};
const brokenClient: ClientRecord = { ...acme, id: "c3", name: "Broken", vatNumber: "12345678900" };

const profile = {
  name: "Mario Rossi",
  vatNumber: "12345678903",
  taxCode: null,
  address: "Via Milano 2",
  postalCode: "20100",
  city: "Milano",
  province: "MI",
  country: "IT",
  regimeFiscale: "RF01",
};

const DEFAULT_SERIES = {
  id: "default",
  name: "Italia",
  prefix: null,
  suffix: null,
  isDefault: true,
};
const CH_SERIES = { id: "ch", name: "Svizzera", prefix: "CH-", suffix: null, isDefault: false };

const ACCOUNTS = [
  {
    id: "pm1",
    label: "Fineco",
    iban: "IT60X0542811101000000123456",
    bic: null,
    accountHolder: "Mario Rossi",
    isDefault: true,
  },
  {
    id: "pm2",
    label: "Revolut",
    iban: "DE89370400440532013000",
    bic: "REVODEB2",
    accountHolder: "Mario Rossi",
    isDefault: false,
  },
];

const ready = { ready: true, reasons: [] };

function record(over: Partial<InvoiceRecord> = {}): InvoiceRecord {
  return {
    id: "i1",
    source: "app",
    documentType: "TD01",
    state: "draft",
    paymentFlag: "unpaid",
    paidDate: null,
    clientId: "c1",
    clientName: "Acme S.r.l.",
    hasOriginal: false,
    number: null,
    seriesId: "default",
    requestedNumber: null,
    year: null,
    issueDate: null,
    invoiceDate: null,
    dueDate: null,
    currency: "EUR",
    totalCents: 12200,
    linkedInvoiceId: null,
    linked: null,
    reissuesInvoiceId: null,
    lines: [
      {
        description: "Consulting",
        note: "",
        quantityMilli: 2000,
        unit: "h",
        unitPriceCents: 5000,
        vatRateBp: 2200,
        natura: null,
      },
    ],
    data: EMPTY_INVOICE_DATA,
    editorForm: null,
    numberReserved: false,
    sentManually: false,
    rejection: null,
    reissuedById: null,
    ...over,
  };
}

function serve(
  opts: {
    send?: object;
    invoice?: InvoiceRecord;
    clients?: ClientRecord[];
    tax?: object;
    series?: object[];
  } = {},
) {
  mocks.api.mockImplementation(async (path: string, init?: { method?: string }) => {
    if (path === "/api/clients")
      return { clients: opts.clients ?? [acme, exemptClient, brokenClient] };
    if (path === "/api/profile") return { profile };
    if (path === "/api/tax") return { tax: opts.tax ?? TAX };
    if (path === "/api/payment-methods") return { paymentMethods: ACCOUNTS };
    if (path === "/api/numbering-series") return { series: opts.series ?? [DEFAULT_SERIES] };
    if (path === "/api/onboarding") {
      return { checklist: [], complete: true, send: opts.send ?? ready, pecTest: null };
    }
    if (path === "/api/invoices?scope=issued") return { invoices: [] };
    if (path.startsWith("/api/invoices/next-number")) {
      const series = new URLSearchParams(path.split("?")[1]).get("series");
      return {
        year: Number(YEAR),
        series: series ?? "default",
        next: series === "ch" ? 3 : proposal,
        lastIssueDate,
      };
    }
    if (path === "/api/invoices" && init?.method === "POST")
      return { invoice: record({ id: "new1" }) };
    if (path.endsWith("/courtesy-email")) return { draft: null, ask: null, ready: false, log: [] };
    if (path.startsWith("/api/invoices/") && opts.invoice) return { invoice: opts.invoice };
    throw new Error(`unexpected ${path}`);
  });
}

async function renderEditor(path = "/invoices/new") {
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
}

const field = (label: string | RegExp) =>
  label === "Client"
    ? screen.getByRole("combobox", { name: "Client" })
    : screen.getByLabelText(label);
const type = (label: string | RegExp, value: string) =>
  fireEvent.change(field(label), { target: { value } });
/** The link above the title (the app navigation has links of the same name). */
const backLink = (name: string) => {
  const link = screen.getAllByRole("link", { name }).find((l) => !l.closest("nav"));
  if (!link) throw new Error(`no back link ${name}`);
  return link;
};
/** The body of the PATCH sent to the invoice (the payment meta), or null before it is sent. */
const patchBody = () => {
  const call = mocks.api.mock.calls.find(
    ([path, init]) =>
      path === "/api/invoices/i1" && (init as { method?: string } | undefined)?.method === "PATCH",
  );
  return call ? JSON.parse((call[1] as { body: string }).body) : null;
};
/** The page is ready: the form (edit mode) or the compact document (view mode of a saved invoice). */
const loaded = () =>
  waitFor(() => {
    const ready =
      screen.queryByRole("combobox", { name: "Client" }) ??
      screen.queryByRole("region", { name: "Invoice details" });
    if (!ready) throw new Error("not loaded");
    return ready;
  });
const openActions = () => fireEvent.click(screen.getByRole("button", { name: "More actions" }));
const action = (name: string) => fireEvent.click(screen.getByRole("menuitem", { name }));
const edit = () => {
  openActions();
  action("Edit");
};
const menuItems = () => screen.getAllByRole("menuitem").map((item) => item.textContent);
const cancel = () => fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

/** A saved invoice whose stored form is `over` on top of one complete line. */
function savedWith(
  over: Partial<InvoiceForm> = {},
  line: Partial<InvoiceForm["lines"][number]> = {},
) {
  const form: InvoiceForm = {
    ...emptyForm(),
    clientId: "c1",
    language: "en",
    lines: [{ ...emptyLine(), description: "Consulting", price: "50", vat: "rate:2200", ...line }],
    ...over,
  };
  return record({ editorForm: form as unknown as InvoiceRecord["editorForm"] });
}
/** The Finalize dialog's problem list says `message`. */
function dialogHas(dialog: HTMLElement, message: string | RegExp) {
  const text = dialog.textContent ?? "";
  if (typeof message === "string") expect(text).toContain(message);
  else expect(text).toMatch(message);
}
/** Attempts a Finalize from view mode and returns the dialog with its problem list. */
async function attemptFinalize() {
  fireEvent.click(await screen.findByRole("button", { name: "Finalize" }));
  fireEvent.click(await screen.findByRole("button", { name: "Finalize with passkey" }));
  const dialog = await screen.findByRole("dialog");
  expect(await within(dialog).findByText(/cannot be finalised yet/)).toBeTruthy();
  return dialog;
}

/** Picks the first problem of the Finalize dialog: it closes and the form opens in edit mode. */
function pickProblem(dialog: HTMLElement) {
  const button = within(dialog)
    .getAllByRole("button")
    .find((b) => b.classList.contains("underline"));
  if (!button) throw new Error("no problem to pick");
  fireEvent.click(button);
}

beforeEach(() => {
  mocks.api.mockReset();
  mocks.runSend.mockReset();
  mocks.downloadUrl.mockReset();
  mocks.downloadBytes.mockReset();
  mocks.renderPreview.mockReset();
  proposal = 8;
  lastIssueDate = null;
});
afterEach(cleanup);

describe("Invoice editor", () => {
  it("prefills a new invoice from the client defaults and the default bank account", async () => {
    serve();
    await renderEditor();
    await loaded();
    type("Client", "c1");
    expect((screen.getByLabelText("Cassa / rivalsa") as HTMLSelectElement).value).toBe(
      "rivalsa_inps",
    );
    expect((screen.getByLabelText("Ritenuta") as HTMLSelectElement).value).toBe("RT01");
    expect((screen.getByLabelText("Bank account") as HTMLSelectElement).value).toBe("pm1");
    expect((screen.getByLabelText("Payment method") as HTMLSelectElement).value).toBe("MP05");
    // VAT is never prefilled, not even from the client: the owner chooses it per line.
    expect((screen.getByLabelText("VAT") as HTMLSelectElement).value).toBe("");
    // The client's payment terms prefill the select, the custom days and the computed due date.
    expect((screen.getByLabelText("Payment terms") as HTMLSelectElement).value).toBe("custom");
    expect((screen.getByLabelText("Days from invoice date") as HTMLInputElement).value).toBe("30");
    expect((screen.getByLabelText("Due date") as HTMLInputElement).value).toMatch(
      /^\d{2}\/\d{2}\/\d{4}$/,
    );
  });

  it("copies the Tax details onto the invoice only for the flags the client has on", async () => {
    serve({ clients: [{ ...acme, defaults: { ...acme.defaults, applyRitenuta: false } }] });
    await renderEditor();
    await loaded();
    type("Client", "c1");
    expect((screen.getByLabelText("Cassa / rivalsa") as HTMLSelectElement).value).toBe(
      "rivalsa_inps",
    );
    expect((screen.getByLabelText("Ritenuta") as HTMLSelectElement).value).toBe("");

    cleanup();
    serve({ tax: { regimeFiscale: "RF01", cassa: null, ritenuta: null } });
    await renderEditor();
    await loaded();
    type("Client", "c1");
    // Nothing applies: the section stays closed until it is opened.
    const toggle = screen.getByRole("button", { name: /Contribution, withholding and stamp duty/ });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByLabelText("Cassa / rivalsa")).toBeNull();
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect((screen.getByLabelText("Cassa / rivalsa") as HTMLSelectElement).value).toBe("");
    expect((screen.getByLabelText("Ritenuta") as HTMLSelectElement).value).toBe("");
  });

  it("computes the due date from the terms and the invoice date, and it is never typed", async () => {
    serve();
    await renderEditor();
    await loaded();
    type("Client", "c1");
    type("Invoice date", "2026-11-10");
    const due = () => screen.getByLabelText("Due date") as HTMLInputElement;
    expect(due().value).toBe("10/12/2026");
    expect(due().readOnly).toBe(true);
    type("Payment terms", "eom_30");
    expect(due().value).toBe("31/12/2026");
    type("Payment terms", "custom");
    type("Days from invoice date", "90");
    expect(due().value).toBe("08/02/2027");

    type("Invoice date", "2026-11-20");
    expect(due().value).toBe("18/02/2027");

    type("Description", "Consulting");
    type("Unit price", "50");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(mocks.api).toHaveBeenCalledWith(
        "/api/invoices",
        expect.objectContaining({ method: "POST" }),
      ),
    );
    const call = mocks.api.mock.calls.find(([path]) => path === "/api/invoices");
    const body = JSON.parse(((call?.[1] ?? {}) as { body?: string }).body ?? "{}");
    expect(body.dueDate).toBe("2027-02-18");
    expect(body.data.payment).toMatchObject({ terms: { kind: "custom", days: 90 } });
    expect(body.data.payment).not.toHaveProperty("dueDateCustom");
  });

  it("computes the due date for each terms choice and shows the days only for custom", async () => {
    serve();
    await renderEditor();
    await loaded();
    type("Client", "c1");
    type("Invoice date", "2026-11-10");
    const due = () => screen.getByLabelText("Due date") as HTMLInputElement;
    type("Payment terms", "eom_15");
    expect(screen.queryByLabelText("Days from invoice date")).toBeNull();
    expect(due().value).toBe("15/12/2026");
    type("Payment terms", "eom_60");
    expect(due().value).toBe("31/01/2027");
    type("Payment terms", "custom");
    type("Days from invoice date", "5");
    expect(due().value).toBe("15/11/2026");
    type("Payment terms", "invoice_date");
    expect(screen.queryByLabelText("Days from invoice date")).toBeNull();
    expect(due().value).toBe("10/11/2026");
  });

  it("has no terms and no due date when the client has no default terms", async () => {
    serve();
    await renderEditor();
    await loaded();
    type("Client", "c1");
    type("Payment terms", "");
    expect(screen.queryByLabelText("Due date")).toBeNull();
  });

  it("shows the amount due live, with no contribution chip and an expandable breakdown", async () => {
    serve();
    await renderEditor();
    await loaded();
    type("Client", "c1");
    type("Description", "Consulting");
    type("Unit price", "1.200,00");
    type("VAT", "rate:2200");
    // 1,200.00 + 4% rivalsa 48.00 = 1,248.00 taxable; VAT 22% = 274.56; ritenuta 20% of 1,248.00 = 249.60; due 1,272.96.
    const totals = screen.getByRole("region", { name: "Totals" });
    expect(within(totals).getByText(/1,272\.96/)).toBeTruthy();
    expect(within(totals).queryByText(/Contribution (added|included)/)).toBeNull();
    fireEvent.click(within(totals).getByRole("button", { name: /Amount due/ }));
    expect(within(totals).getByText("VAT")).toBeTruthy();
    // The ritenuta row shows how it was computed: rate and the amount it applies to.
    expect(within(totals).getByText("Withholding tax 20% on € 1,248.00")).toBeTruthy();
    // The contribution row names its percentage and the active mode, in both modes.
    expect(within(totals).getByText("Contribution INPS rivalsa 4% (added on top)")).toBeTruthy();
    expect(within(totals).queryByText("Taxable amount")).toBeNull();
    type("Applies", "included");
    // Typed 1,200.00 with the contribution inside: base 1,153.85 + 46.15 = 1,200.00.
    expect(within(totals).getByText("Taxable amount")).toBeTruthy();
    expect(within(totals).getByText("€ 1,153.85")).toBeTruthy();
    expect(within(totals).getByText("Contribution INPS rivalsa 4%")).toBeTruthy();
    expect(within(totals).getByText("€ 46.15")).toBeTruthy();
    expect(within(totals).getByText("Taxable total")).toBeTruthy();
    expect(within(totals).queryByText(/added on top/)).toBeNull();
  });

  it("starts every line without VAT and flags it only after a failed Finalize", async () => {
    serve();
    await renderEditor();
    await loaded();
    const message = "Choose a VAT rate or an exemption for this line.";
    type("Description", "Consulting");
    type("Unit price", "50");
    expect(screen.queryByText(message)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Add line" }));
    expect((screen.getAllByLabelText("VAT") as HTMLSelectElement[]).map((s) => s.value)).toEqual([
      "",
      "",
    ]);
    expect(screen.queryByText(message)).toBeNull();

    cleanup();
    serve({ invoice: savedWith({}, { vat: "" }) });
    await renderEditor("/invoices/i1");
    await loaded();
    expect(screen.queryByText(message)).toBeNull();
    const dialog = await attemptFinalize();
    dialogHas(dialog, message);
    pickProblem(dialog);
    expect(screen.getAllByText(message).length).toBeGreaterThan(0);
  });

  it("keeps the amounts of the filled lines when a line without VAT is added", async () => {
    serve();
    await renderEditor();
    await loaded();
    type("Description", "Consulting");
    type("Unit price", "50");
    type("Quantity", "2");
    expect(screen.getByText("€ 100.00")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Add line" }));
    expect(screen.getAllByTestId("invoice-line")).toHaveLength(2);
    expect(screen.getByText("€ 100.00")).toBeTruthy();
  });

  it("shows no problem while typing, saves whatever was typed with the raw text, and flags it on Finalize", async () => {
    serve();
    await renderEditor();
    await loaded();
    expect(screen.queryByText("This field is required.")).toBeNull();
    type("Unit price", "1,2,3");
    expect(screen.queryByText(/Enter an amount such as/)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(mocks.api).toHaveBeenCalledWith(
        "/api/invoices",
        expect.objectContaining({ method: "POST" }),
      ),
    );
    const call = mocks.api.mock.calls.find(
      ([path, init]) => path === "/api/invoices" && init?.method,
    );
    expect(JSON.parse(call?.[1].body).editorForm.lines[0].price).toBe("1,2,3");

    cleanup();
    serve({ invoice: savedWith({}, { price: "1,2,3" }) });
    await renderEditor("/invoices/i1");
    await loaded();
    expect(screen.queryByText(/Enter an amount such as/)).toBeNull();
    const dialog = await attemptFinalize();
    dialogHas(dialog, /Enter an amount such as/);
  });

  it("points at the client's missing data only after a failed Finalize", async () => {
    const banner = "This client's data is not complete enough for an e-invoice:";
    serve();
    await renderEditor();
    await loaded();
    type("Client", "c3");
    expect(screen.queryByText(banner)).toBeNull();

    cleanup();
    serve({ invoice: savedWith({ clientId: "c3" }) });
    await renderEditor("/invoices/i1");
    await loaded();
    expect(screen.queryByText(banner)).toBeNull();
    pickProblem(await attemptFinalize());
    expect(await screen.findByText(banner)).toBeTruthy();
    expect(screen.getAllByText(/check digit does not match/).length).toBeGreaterThan(0);
  });

  it("prefills the legal text of a natura line and requires it only after a failed Finalize", async () => {
    const message = "Add the legal reference for this exemption.";
    serve();
    await renderEditor();
    await loaded();
    type("Client", "c2");
    type("VAT", "natura:N2.2");
    const text = screen.getByLabelText("Legal reference for N2.2") as HTMLTextAreaElement;
    expect(text.value).toContain("L. 190/2014");
    fireEvent.change(text, { target: { value: "" } });
    expect(screen.queryByText(message)).toBeNull();

    cleanup();
    serve({
      invoice: savedWith({ clientId: "c2", naturaTexts: { "N2.2": "" } }, { vat: "natura:N2.2" }),
    });
    await renderEditor("/invoices/i1");
    await loaded();
    expect(screen.queryByText(message)).toBeNull();
    const dialog = await attemptFinalize();
    dialogHas(dialog, message);
    pickProblem(dialog);
    expect(screen.getAllByText(message).length).toBeGreaterThan(0);
  });

  it("suggests bollo for exempt amounts above 77.47 EUR, dismissibly, and never in USD", async () => {
    serve();
    await renderEditor();
    await loaded();
    type("Client", "c2");
    type("VAT", "natura:N2.2");
    type("Unit price", "100,00");
    expect(await screen.findByText(/Exempt amounts exceed/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByText(/Exempt amounts exceed/)).toBeNull();

    cleanup();
    serve();
    await renderEditor();
    await loaded();
    type("Client", "c2");
    type("VAT", "natura:N2.2");
    type("Currency", "USD");
    type("Unit price", "100,00");
    expect(screen.queryByText(/Exempt amounts exceed/)).toBeNull();
  });

  it("warns, without blocking, about an invoice dated more than 12 days back", async () => {
    serve();
    await renderEditor();
    await loaded();
    type("Invoice date", "2020-03-01");
    expect(await screen.findByText(/within 12 days of its date/)).toBeTruthy();
    expect(screen.queryByLabelText(/Deferred invoice/)).toBeNull();
    type("Invoice date", "");
    expect(screen.queryByText(/within 12 days of its date/)).toBeNull();
  });

  it("opens the contribution section when one applies and summarises it when closed", async () => {
    serve({
      clients: [{ ...acme, defaults: { ...acme.defaults, applyRitenuta: true, applyCassa: true } }],
      tax: {
        regimeFiscale: "RF01",
        cassa: { type: "TC04", rateBp: 400, mode: "excluded", subjectToRitenuta: false },
        ritenuta: { type: "RT06", rateBp: 2000, baseBp: 1000, causale: "A" },
      },
    });
    await renderEditor();
    await loaded();
    const toggle = () =>
      screen.getByRole("button", { name: /Contribution, withholding and stamp duty/ });
    expect(toggle().getAttribute("aria-expanded")).toBe("false");
    expect(toggle().textContent).toContain("None applied");
    type("Client", "c1");
    expect(toggle().getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(screen.getByLabelText("Apply bollo (virtual stamp)"));
    fireEvent.click(toggle());
    expect(toggle().getAttribute("aria-expanded")).toBe("false");
    expect(toggle().textContent).toContain("TC04 4% · RT06 20% of 10% · stamp duty");
    // Open: one border around the box, the panel set apart from the header by a separator.
    fireEvent.click(toggle());
    const panel = document.getElementById("inv-extras-panel") as HTMLElement;
    expect(panel.className).toContain("border-t");
    expect(panel.className).toContain("p-4");
    expect(panel.parentElement?.className).toContain("border");
  });

  it("shows an always-visible optional note on each line and saves it", async () => {
    serve();
    await renderEditor();
    await loaded();
    type("Client", "c1");
    type("Description", "Consulting");
    type("Note (optional)", "Phase 1");
    type("Unit price", "50");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(mocks.api).toHaveBeenCalledWith(
        "/api/invoices",
        expect.objectContaining({ method: "POST" }),
      ),
    );
    const call = mocks.api.mock.calls.find(([path]) => path === "/api/invoices");
    const body = JSON.parse(((call?.[1] ?? {}) as { body?: string }).body ?? "{}");
    expect(body.lines[0]).toMatchObject({ description: "Consulting", note: "Phase 1" });
  });

  it("reorders lines with the move buttons and saves them in that order", async () => {
    serve();
    await renderEditor();
    await loaded();
    type("Client", "c1");
    type("Description", "First");
    type("Unit price", "10");
    type("VAT", "rate:2200");
    fireEvent.click(screen.getByRole("button", { name: "Add line" }));
    const descriptions = () =>
      (screen.getAllByLabelText("Description") as HTMLInputElement[]).map((i) => i.value);
    fireEvent.change(screen.getAllByLabelText("Description")[1] as HTMLElement, {
      target: { value: "Second" },
    });
    fireEvent.change(screen.getAllByLabelText("Unit price")[1] as HTMLElement, {
      target: { value: "20" },
    });
    fireEvent.change(screen.getAllByLabelText("VAT")[1] as HTMLElement, {
      target: { value: "rate:2200" },
    });
    // Disabled at the ends.
    expect(screen.getByRole("button", { name: "Move up line 1" })).toHaveProperty("disabled", true);
    expect(screen.getByRole("button", { name: "Move down line 2" })).toHaveProperty(
      "disabled",
      true,
    );
    fireEvent.click(screen.getByRole("button", { name: "Move up line 2" }));
    expect(descriptions()).toEqual(["Second", "First"]);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(mocks.api).toHaveBeenCalledWith(
        "/api/invoices",
        expect.objectContaining({ method: "POST" }),
      ),
    );
    const call = mocks.api.mock.calls.find(([path]) => path === "/api/invoices");
    const body = JSON.parse(((call?.[1] ?? {}) as { body?: string }).body ?? "{}");
    expect(body.lines.map((line: { description: string }) => line.description)).toEqual([
      "Second",
      "First",
    ]);
  });

  it("saves the invoice note", async () => {
    serve();
    await renderEditor();
    await loaded();
    type("Client", "c1");
    type("Description", "Consulting");
    type("Unit price", "50");
    type("VAT", "rate:2200");
    type("Note", "Printed on the invoice");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(mocks.api).toHaveBeenCalledWith(
        "/api/invoices",
        expect.objectContaining({ method: "POST" }),
      ),
    );
    const call = mocks.api.mock.calls.find(([path]) => path === "/api/invoices");
    const body = JSON.parse(((call?.[1] ?? {}) as { body?: string }).body ?? "{}");
    expect(body.data.note).toBe("Printed on the invoice");
    expect(body.notes).toBeUndefined();
  });

  it("flags a description and note that do not fit Descrizione together only after a failed Finalize", async () => {
    const message = /must fit 1000 characters together/;
    serve({ invoice: savedWith({}, { description: "D".repeat(600), note: "N".repeat(500) }) });
    await renderEditor("/invoices/i1");
    await loaded();
    expect(screen.queryByText(message)).toBeNull();
    edit();
    type("Unit price", "60");
    expect(screen.queryByText(message)).toBeNull();
    cancel();
    fireEvent.click(await screen.findByRole("button", { name: "Discard changes" }));
    const dialog = await attemptFinalize();
    dialogHas(dialog, message);
    pickProblem(dialog);
    expect(screen.getAllByText(message).length).toBeGreaterThan(0);
  });

  it("offers the accounts and saves the chosen one as a copy on the invoice", async () => {
    serve();
    await renderEditor();
    await loaded();
    const select = screen.getByLabelText("Bank account") as HTMLSelectElement;
    expect([...select.options].map((o) => o.textContent)).toEqual([
      "None",
      "Fineco · IT60 •••• 3456",
      "Revolut · DE89 •••• 3000",
    ]);
    type("Bank account", "pm2");
    type("Client", "c1");
    // Choosing a client does not override the chosen account.
    expect(select.value).toBe("pm2");
    type("Description", "Consulting");
    type("Unit price", "50");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(mocks.api).toHaveBeenCalledWith(
        "/api/invoices",
        expect.objectContaining({ method: "POST" }),
      ),
    );
    const call = mocks.api.mock.calls.find(([path]) => path === "/api/invoices");
    const body = JSON.parse(((call?.[1] ?? {}) as { body?: string }).body ?? "{}");
    expect(body.data.payment).toEqual({
      method: "MP05",
      iban: "DE89370400440532013000",
      bic: "REVODEB2",
      bankName: "",
      accountHolder: "Mario Rossi",
      terms: { kind: "custom", days: 30 },
    });
  });

  it("keeps the details of a deleted account on an existing invoice", async () => {
    const invoice = record({
      data: {
        ...EMPTY_INVOICE_DATA,
        payment: {
          method: "MP05",
          iban: "FR1420041010050500013M02606",
          bic: null,
          accountHolder: null,
          bankName: "Old Bank",
          terms: null,
        },
      },
    });
    serve({ invoice });
    await renderEditor("/invoices/i1");
    await loaded();
    // View mode shows the saved details as text; Edit shows the select.
    expect(screen.getByText("FR1420041010050500013M02606")).toBeTruthy();
    edit();
    const select = screen.getByLabelText("Bank account") as HTMLSelectElement;
    expect(select.selectedOptions[0]?.textContent).toBe("Saved on this invoice · FR14 •••• 2606");
    // Deleting later from Settings never reaches this copy; clearing it is explicit.
    type("Bank account", "");
    expect(select.value).toBe("");
  });

  it("saves a draft whatever the send readiness, and lists the blocking reasons", async () => {
    serve({ send: { ready: false, reasons: ["profile_incomplete", "pec_test_missing"] } });
    await renderEditor();
    await loaded();
    type("Client", "c1");
    type("Description", "Consulting");
    type("Unit price", "50");
    expect(screen.getByText("You cannot send invoices yet:")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(mocks.api).toHaveBeenCalledWith(
        "/api/invoices",
        expect.objectContaining({ method: "POST" }),
      ),
    );
    const call = mocks.api.mock.calls.find(([path]) => path === "/api/invoices");
    const body = JSON.parse(((call?.[1] ?? {}) as { body?: string }).body ?? "{}");
    expect(body).toMatchObject({
      documentType: "TD01",
      clientId: "c1",
      lines: [{ description: "Consulting", quantityMilli: 1000, unitPriceCents: 5000 }],
    });
  });

  it("finalises for the manual AdE channel when only the PEC setup is missing", async () => {
    serve({ invoice: record(), send: { ready: false, reasons: ["pec_credentials_missing"] } });
    mocks.runSend.mockResolvedValue({ messageId: null, fileName: "IT1_00001.xml" });
    await renderEditor("/invoices/i1");
    await loaded();
    expect(screen.getByText(/instead of sending it by PEC/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Finalize" }));
    expect((await screen.findByText(/exported as XML/)).textContent).toContain(
      "Agenzia delle Entrate website",
    );
    fireEvent.click(screen.getByRole("button", { name: "Finalize with passkey" }));
    await waitFor(() => expect(mocks.runSend).toHaveBeenCalled());
    expect(mocks.runSend.mock.calls[0]?.[0]).toBe("i1");
    expect(mocks.runSend.mock.calls[0]?.[2]).toBe("manual");
  });

  it("does not finalise without the company details: it points to them", async () => {
    serve({
      invoice: record(),
      send: { ready: false, reasons: ["profile_incomplete", "pec_credentials_missing"] },
    });
    await renderEditor("/invoices/i1");
    await loaded();
    fireEvent.click(screen.getByRole("button", { name: "Finalize" }));
    fireEvent.click(await screen.findByRole("button", { name: "Finalize with passkey" }));
    const link = await screen.findByRole("link", { name: "The company details are not complete." });
    expect(link.getAttribute("href")).toBe("/settings/profile");
    expect(mocks.runSend).not.toHaveBeenCalled();
  });

  it("shows the client title once: as the select label, with no repeated heading", async () => {
    serve();
    await renderEditor();
    await loaded();
    expect(screen.getAllByText("Client")).toHaveLength(1);
    expect(screen.queryByRole("heading", { name: "Client" })).toBeNull();
    expect(screen.getByRole("region", { name: "Client" })).toBeTruthy();
  });

  it("titles a saved invoice with its client, then number and date, then its chips", async () => {
    serve({ invoice: record({ state: "sent", number: "7", year: 2026, issueDate: "2026-03-05" }) });
    await renderEditor("/invoices/i1");
    await loaded();
    const title = await screen.findByRole("heading", { level: 1, name: "Acme S.r.l." });
    const column = title.parentElement as HTMLElement;
    expect(within(column).getByText(/^No\. 7 dated /)).toBeTruthy();
    expect(within(column).getByText("Sent")).toBeTruthy();
    expect(
      (column.parentElement as HTMLElement).contains(
        screen.getByRole("button", { name: "More actions" }),
      ),
    ).toBe(true);
  });

  it("opens a saved unsent invoice in view mode: Finalize then More actions on the title row, the rest in the menu", async () => {
    serve({ invoice: record() });
    await renderEditor("/invoices/i1");
    await loaded();
    await screen.findByText("No. 8");
    expect(screen.queryByRole("toolbar")).toBeNull();
    const title = screen.getByRole("heading", { level: 1 });
    const more = screen.getByRole("button", { name: "More actions" });
    expect(more.getAttribute("aria-haspopup")).toBe("menu");
    const finalize = screen.getByRole("button", { name: "Finalize" });
    expect(finalize.className).toContain("bg-primary");
    // The other actions live in the menu only.
    for (const name of ["Edit", "Duplicate", "Delete", "Download", "Record payment", "Send"]) {
      expect(screen.queryByRole("button", { name })).toBeNull();
    }
    const follows = (a: HTMLElement, b: HTMLElement) =>
      Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(follows(title, more)).toBe(true);
    // From md the Finalize group sits left of the menu, which ends the title row.
    expect(finalize.closest("[class*='md:order-2']")).not.toBeNull();
    expect(more.closest("[class*='md:order-3']")).not.toBeNull();
    // Nothing to download or pay before finalising; Delete comes last.
    fireEvent.click(more);
    expect(menuItems()).toEqual(["Edit", "Preview PDF", "Preview XML", "Duplicate", "Delete"]);
    expect(
      within(screen.getByRole("menuitem", { name: "Delete" })).getByText("Delete").className,
    ).toContain("text-danger");
    // No save or cancel in view mode: the page is a compact read-only document, without fields.
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
    expect(screen.queryByLabelText("Description")).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.queryByRole("button", { name: "Add line" })).toBeNull();
    expect(screen.queryByRole("button", { name: "New client" })).toBeNull();
    const compact = screen.getByRole("region", { name: "Invoice details" });
    expect(within(compact).getByText("Consulting")).toBeTruthy();
    // The totals are in the document: no sticky bar in view mode.
    expect(within(compact).getByRole("group", { name: "Totals" })).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Totals" })).toBeNull();
    // Deleting still asks for a confirmation first.
    action("Delete");
    const dialog = await screen.findByRole("dialog", { name: "Delete the invoice?" });
    expect(within(dialog).getByRole("button", { name: "Cancel" })).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "Confirm delete" })).toBeTruthy();
  });

  it("edits a saved invoice: Edit shows Cancel and Save instead of the title actions, Save returns to view mode", async () => {
    serve({ invoice: record() });
    await renderEditor("/invoices/i1");
    await loaded();
    edit();
    for (const name of ["More actions", "Finalize"]) {
      expect(screen.queryByRole("button", { name })).toBeNull();
    }
    const cancelButton = screen.getByRole("button", { name: "Cancel" });
    const save = screen.getByRole("button", { name: "Save" }) as HTMLButtonElement;
    expect(
      cancelButton.compareDocumentPosition(save) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(save.disabled).toBe(true);
    // The first field takes the focus.
    await waitFor(() => expect(document.activeElement).toBe(field("Client")));
    type("Description", "Consulting, edited");
    fireEvent.click(save);
    await waitFor(() =>
      expect(mocks.api).toHaveBeenCalledWith(
        "/api/invoices/i1",
        expect.objectContaining({ method: "PUT" }),
      ),
    );
    // Back in view mode with the new text, and the focus on More actions.
    const editButton = await screen.findByRole("button", { name: "More actions" });
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    expect(screen.queryByLabelText("Description")).toBeNull();
    expect(screen.getByText("Consulting, edited")).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(editButton));
  });

  it("shows the same values in the form that the compact view showed, and Cancel returns to the view", async () => {
    serve({
      invoice: savedWith({ invoiceNote: "Thanks", paymentMethod: "MP05" }, { price: "50" }),
    });
    await renderEditor("/invoices/i1");
    await loaded();
    const compact = screen.getByRole("region", { name: "Invoice details" });
    expect(within(compact).getByText("Consulting")).toBeTruthy();
    expect(within(compact).getByText("Thanks")).toBeTruthy();
    expect(within(compact).getByText("Bank transfer")).toBeTruthy();
    edit();
    expect(screen.queryByRole("region", { name: "Invoice details" })).toBeNull();
    expect((field("Description") as HTMLInputElement).value).toBe("Consulting");
    expect((field("Unit price") as HTMLInputElement).value).toBe("50");
    expect((field("Note") as HTMLTextAreaElement).value).toBe("Thanks");
    expect((field("Payment method") as HTMLSelectElement).value).toBe("MP05");
    // The sticky totals bar belongs to edit mode.
    expect(screen.getByRole("region", { name: "Totals" })).toBeTruthy();
    cancel();
    expect(screen.getByRole("region", { name: "Invoice details" })).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Totals" })).toBeNull();
  });

  it("restores the stored values on Cancel, asking only when something changed", async () => {
    serve({ invoice: record() });
    await renderEditor("/invoices/i1");
    await loaded();
    // Nothing changed: Cancel leaves at once.
    edit();
    cancel();
    expect(screen.getByRole("button", { name: "More actions" })).toBeTruthy();
    // Changed: the first click asks, the second discards.
    edit();
    type("Description", "Typed and abandoned");
    cancel();
    expect(screen.getByRole("button", { name: "Save" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Discard changes" }));
    const editButton = screen.getByRole("button", { name: "More actions" });
    expect(screen.getByText("Consulting")).toBeTruthy();
    expect(screen.queryByText("Typed and abandoned")).toBeNull();
    expect(screen.queryByLabelText("Description")).toBeNull();
    expect(document.activeElement).toBe(editButton);
    expect(mocks.api).not.toHaveBeenCalledWith(
      "/api/invoices/i1",
      expect.objectContaining({ method: "PUT" }),
    );
    // Editing again starts from the stored values.
    edit();
    expect((screen.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("starts a new invoice in edit mode, with Cancel back to the list and no Finalize", async () => {
    serve();
    await renderEditor();
    await loaded();
    expect(screen.queryByRole("button", { name: "Finalize" })).toBeNull();
    expect(screen.queryByRole("button", { name: "More actions" })).toBeNull();
    expect((field("Description") as HTMLInputElement).disabled).toBe(false);
    type("Description", "Consulting");
    cancel();
    fireEvent.click(screen.getByRole("button", { name: "Discard changes" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Invoices" })).toBeTruthy();
    expect(mocks.api).not.toHaveBeenCalledWith("/api/invoices", expect.anything());
  });

  it("opens a just duplicated invoice in edit mode", async () => {
    serve({ invoice: record() });
    const base = mocks.api.getMockImplementation();
    mocks.api.mockImplementation(async (path: string, init?: { method?: string }) => {
      if (path === "/api/invoices/i1/duplicate" || path === "/api/invoices/d1") {
        return { invoice: record({ id: "d1" }) };
      }
      return base?.(path, init);
    });
    await renderEditor("/invoices/i1");
    await loaded();
    openActions();
    action("Duplicate");
    await screen.findByRole("button", { name: "Cancel" });
    expect((field("Description") as HTMLInputElement).disabled).toBe(false);
    expect(screen.queryByRole("button", { name: "Finalize" })).toBeNull();
  });

  it("offers neither Edit nor Delete on a finalised invoice", async () => {
    serve({
      invoice: record({ state: "delivered", number: "7", year: 2026, issueDate: "2026-03-01" }),
    });
    await renderEditor("/invoices/i1");
    await screen.findByRole("button", { name: "More actions" });
    openActions();
    expect(screen.queryByRole("menuitem", { name: "Edit" })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: "Delete" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    expect(screen.getByRole("menuitem", { name: "Duplicate" })).toBeTruthy();
  });

  it("lets a reserved but never sent invoice be deleted, with no manual release", async () => {
    serve({
      invoice: record({ state: "sending", number: "9", year: 2026, numberReserved: true }),
    });
    await renderEditor("/invoices/i1");
    await screen.findByRole("button", { name: "More actions" });
    expect(screen.getByText(/A number is reserved for this invoice/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Release number" })).toBeNull();
    // It is locked (no Edit); the detail panel offers Send for it.
    expect(screen.queryByRole("button", { name: "Finalize" })).toBeNull();
    openActions();
    expect(screen.queryByRole("menuitem", { name: "Edit" })).toBeNull();
    action("Delete");
    expect(await screen.findByRole("dialog", { name: "Delete the invoice?" })).toBeTruthy();
  });

  it("keeps Save disabled until the form differs from what was loaded or last saved", async () => {
    serve({ invoice: record() });
    await renderEditor("/invoices/i1");
    await loaded();
    edit();
    const save = () => screen.getByRole("button", { name: "Save" }) as HTMLButtonElement;
    expect(save().disabled).toBe(true);
    type("Description", "Consulting, edited");
    expect(save().disabled).toBe(false);
    // Typing the loaded text back is no change.
    type("Description", "Consulting");
    expect(save().disabled).toBe(true);
    type("Description", "Consulting, edited");
    fireEvent.click(save());
    await waitFor(() =>
      expect(mocks.api).toHaveBeenCalledWith(
        "/api/invoices/i1",
        expect.objectContaining({ method: "PUT" }),
      ),
    );
    // Saved: back in view mode; editing again starts disabled.
    await screen.findByRole("button", { name: "More actions" });
    edit();
    expect(save().disabled).toBe(true);
  });

  it("keeps Save disabled on a new invoice until something is entered", async () => {
    serve();
    await renderEditor();
    await loaded();
    expect((screen.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(true);
    type("Description", "Consulting");
    expect((screen.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(
      false,
    );
  });

  it("starts with a back link to the Invoices list, whatever the invoice state", async () => {
    serve({ invoice: record() });
    await renderEditor("/invoices/i1");
    await loaded();
    expect(backLink("Invoices").getAttribute("href")).toBe("/invoices");
    cleanup();
    serve({ invoice: record({ state: "delivered", number: "7", year: 2026 }) });
    await renderEditor("/invoices/i1");
    await screen.findByText("Delivered");
    expect(backLink("Invoices").getAttribute("href")).toBe("/invoices");
  });

  it("shows the To send chip in yellow when the invoice date is already past, grey otherwise", async () => {
    serve({ invoice: record({ state: "draft", invoiceDate: "2020-01-01" }) });
    await renderEditor("/invoices/i1");
    expect((await screen.findByText("To send")).closest("span")?.className).toContain("warning");
    expect(
      screen.getByText("To send").closest("span")?.querySelector("svg")?.getAttribute("class"),
    ).toContain("lucide-clock");
    cleanup();
    serve({ invoice: record({ state: "draft", invoiceDate: "2999-01-01" }) });
    await renderEditor("/invoices/i1");
    expect((await screen.findByText("To send")).closest("span")?.className).not.toContain(
      "warning",
    );
  });

  it("offers a credit note for an invoice sent without the PEC, but not for one sent by PEC", async () => {
    serve({
      invoice: record({ state: "sent", number: "7", year: 2026, sentManually: true }),
    });
    await renderEditor("/invoices/i1");
    await screen.findByText(/^No\. 7/);
    openActions();
    expect(screen.getByRole("menuitem", { name: "Create credit note" })).toBeTruthy();
    cleanup();
    serve({ invoice: record({ state: "sent", number: "7", year: 2026 }) });
    await renderEditor("/invoices/i1");
    await screen.findByText(/^No\. 7/);
    openActions();
    expect(screen.queryByRole("menuitem", { name: "Create credit note" })).toBeNull();
  });

  it("lists Duplicate, credit note, payment, Send email and the stored PDF and XML of a finalised invoice in the menu", async () => {
    serve({
      invoice: record({ state: "delivered", number: "7", year: 2026, issueDate: "2026-03-01" }),
    });
    await renderEditor("/invoices/i1");
    await screen.findByText(/^No\. 7/);
    expect(screen.queryByRole("button", { name: "Finalize" })).toBeNull();
    const trigger = screen.getByRole("button", { name: "More actions" });
    expect(trigger.getAttribute("aria-haspopup")).toBe("menu");
    fireEvent.click(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(menuItems()).toEqual([
      "Duplicate",
      "Create credit note",
      "Record payment",
      "Send email",
      "Download PDF",
      "Download XML",
    ]);
    fireEvent.click(screen.getByRole("menuitem", { name: "Download XML" }));
    expect(mocks.downloadUrl).toHaveBeenCalledWith("/api/invoices/i1/xml");
    // Nothing else sits on the page: no Delete, no Save, no separate buttons.
    expect(screen.queryByRole("button", { name: "Delete" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Duplicate" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Create credit note" })).toBeNull();
  });

  it("downloads the stored PDF of a sent invoice, which never changes", async () => {
    serve({
      invoice: record({ state: "delivered", number: "7", year: 2026, issueDate: "2026-03-01" }),
    });
    await renderEditor("/invoices/i1");
    await screen.findByText(/^No\. 7/);
    fireEvent.click(screen.getByRole("button", { name: "More actions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Download PDF" }));
    expect(mocks.downloadUrl).toHaveBeenCalledWith("/api/invoices/i1/pdf");
  });

  it("previews an unsent invoice with the proposed number and saves it as preview-<client>.pdf", async () => {
    serve({ invoice: record() });
    const bytes = new Uint8Array([1, 2, 3]);
    mocks.renderPreview.mockResolvedValue({ bytes, fileName: "preview-acme-s-r-l.pdf" });
    await renderEditor("/invoices/i1");
    await screen.findByText("No. 8");
    fireEvent.click(screen.getByRole("button", { name: "More actions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Preview PDF" }));
    await waitFor(() =>
      expect(mocks.downloadBytes).toHaveBeenCalledWith(
        bytes,
        "preview-acme-s-r-l.pdf",
        "application/pdf",
      ),
    );
    expect(mocks.renderPreview).toHaveBeenCalledWith(
      "i1",
      expect.objectContaining({ number: "8" }),
    );
    expect(mocks.downloadUrl).not.toHaveBeenCalled();
  });

  it("previews with the requested number of the series, as printed", async () => {
    serve({
      invoice: record({ seriesId: "ch", requestedNumber: 12 }),
      series: [DEFAULT_SERIES, CH_SERIES],
    });
    mocks.renderPreview.mockResolvedValue({ bytes: new Uint8Array(), fileName: "preview.pdf" });
    await renderEditor("/invoices/i1");
    await screen.findByText("No. CH-12");
    fireEvent.click(screen.getByRole("button", { name: "More actions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Preview PDF" }));
    await waitFor(() =>
      expect(mocks.renderPreview).toHaveBeenCalledWith(
        "i1",
        expect.objectContaining({ number: "CH-12" }),
      ),
    );
  });

  it("disables Preview with a reason when the invoice has no client", async () => {
    serve({ invoice: record({ clientId: null, clientName: null }) });
    await renderEditor("/invoices/i1");
    await screen.findByText("No. 8");
    fireEvent.click(screen.getByRole("button", { name: "More actions" }));
    const item = screen.getByRole("menuitem", { name: /Preview PDF/ });
    expect(item.getAttribute("aria-disabled")).toBe("true");
    expect(item.textContent).toContain("Choose a client");
    fireEvent.click(item);
    expect(mocks.renderPreview).not.toHaveBeenCalled();
  });

  it("shows a toast and no download when the preview fails", async () => {
    serve({ invoice: record() });
    mocks.renderPreview.mockRejectedValue(new Error("boom"));
    await renderEditor("/invoices/i1");
    await screen.findByText("No. 8");
    fireEvent.click(screen.getByRole("button", { name: "More actions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Preview PDF" }));
    expect(await screen.findByText("The preview could not be created. Try again.")).toBeTruthy();
    expect(mocks.downloadBytes).not.toHaveBeenCalled();
  });

  it("offers no Preview on a finalised invoice", async () => {
    serve({
      invoice: record({ state: "delivered", number: "7", year: 2026, issueDate: "2026-03-01" }),
    });
    await renderEditor("/invoices/i1");
    await screen.findByText(/^No\. 7/);
    fireEvent.click(screen.getByRole("button", { name: "More actions" }));
    expect(screen.queryByRole("menuitem", { name: /Preview/ })).toBeNull();
  });

  it("closes the actions menu with Escape", async () => {
    serve({
      invoice: record({ state: "sent", number: "7", year: 2026, issueDate: "2026-03-01" }),
    });
    await renderEditor("/invoices/i1");
    await screen.findByText(/^No\. 7/);
    const trigger = screen.getByRole("button", { name: "More actions" });
    fireEvent.click(trigger);
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("checks the invoice on Finalize, lists what fails with links to the fields and does nothing else", async () => {
    serve({ invoice: record({ clientId: null, clientName: null }) });
    await renderEditor("/invoices/i1");
    await loaded();
    fireEvent.click(screen.getByRole("button", { name: "Finalize" }));
    // The dialog says what is checked and what happens next.
    expect(await screen.findByText(/finalised and sent to the SdI/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Finalize with passkey" }));
    const problem = await screen.findByRole("button", { name: "Client" });
    expect(screen.getByText(/cannot be finalised yet/)).toBeTruthy();
    expect(mocks.runSend).not.toHaveBeenCalled();
    expect(mocks.api).not.toHaveBeenCalledWith(
      "/api/invoices/i1",
      expect.objectContaining({ method: "PUT" }),
    );
    // Choosing the problem closes the dialog and moves the focus to the field.
    fireEvent.click(problem);
    await waitFor(() => expect(document.activeElement).toBe(field("Client")));
  });

  it("saves what is on screen and then runs the send flow when every check passes", async () => {
    serve({ invoice: record() });
    mocks.runSend.mockResolvedValue({ messageId: "m1", fileName: "IT1_00001.xml" });
    await renderEditor("/invoices/i1");
    await loaded();
    // Edit, Save, then Finalize: the invoice that is sent is the one that was edited.
    edit();
    type("Description", "Consulting, edited");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    fireEvent.click(await screen.findByRole("button", { name: "Finalize" }));
    fireEvent.click(await screen.findByRole("button", { name: "Finalize with passkey" }));
    await waitFor(() => expect(mocks.runSend).toHaveBeenCalled());
    const puts = mocks.api.mock.calls.filter(
      ([path, init]) => path === "/api/invoices/i1" && init?.method === "PUT",
    );
    expect(puts.length).toBeGreaterThan(0);
    expect(JSON.parse(puts[puts.length - 1]?.[1].body).lines[0].description).toBe(
      "Consulting, edited",
    );
    expect(mocks.runSend.mock.calls[0]?.[0]).toBe("i1");
    expect(mocks.runSend.mock.calls[0]?.[2]).toBe("pec");
  });

  it("opens the inline client creation sheet", async () => {
    serve();
    await renderEditor();
    await loaded();
    fireEvent.click(screen.getByRole("button", { name: "New client" }));
    expect(await screen.findByRole("heading", { name: "New client" })).toBeTruthy();
  });

  it("keeps every field, the document type included, editable on a saved unsent invoice (a duplicate)", async () => {
    serve({ invoice: record({ state: "planned" }) });
    await renderEditor("/invoices/i1");
    await loaded();
    edit();
    expect((field("Document type") as HTMLSelectElement).disabled).toBe(false);
    type("Document type", "TD04");
    expect((field("Document type") as HTMLSelectElement).value).toBe("TD04");
  });

  it("locks the document type once the invoice is finalised", async () => {
    serve({
      invoice: record({ state: "delivered", number: "7", year: 2026, issueDate: "2026-03-01" }),
    });
    await renderEditor("/invoices/i1");
    await screen.findByText(/^No\. 7/);
    // The type is read-only text of the compact document: no select, no Edit.
    expect(screen.queryByLabelText("Document type")).toBeNull();
    expect(screen.getByText("Invoice (TD01)")).toBeTruthy();
    openActions();
    expect(screen.queryByRole("menuitem", { name: "Edit" })).toBeNull();
  });

  it("shows an issued invoice read-only, with a payment chip, no save and no read-only banner", async () => {
    serve({
      invoice: record({ state: "delivered", number: "7", year: 2026, issueDate: "2026-03-01" }),
    });
    await renderEditor("/invoices/i1");
    expect(await screen.findByText(/^No\. 7/)).toBeTruthy();
    expect(screen.queryByText(/can no longer be edited/)).toBeNull();
    expect(screen.queryByLabelText("Description")).toBeNull();
    expect(screen.getByText("Consulting")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    expect(screen.getByText("Unpaid")).toBeTruthy();
    // The old payment status section and the transmission section are gone.
    expect(screen.queryByText("Payment status")).toBeNull();
    expect(screen.queryByRole("heading", { name: "Transmission" })).toBeNull();
  });

  it("shows no add-line or client buttons on a finalised invoice and keeps the extras readable", async () => {
    serve({
      invoice: record({
        state: "delivered",
        number: "7",
        year: 2026,
        issueDate: "2026-03-01",
        data: {
          ...EMPTY_INVOICE_DATA,
          bollo: true,
          bolloCharge: "issuer",
          cassa: { type: "rivalsa_inps", rateBp: 400, mode: "excluded", subjectToRitenuta: false },
          ritenuta: { type: "RT01", rateBp: 2000, baseBp: 10000, causale: "A" },
        },
      }),
    });
    await renderEditor("/invoices/i1");
    await screen.findByText(/^No\. 7/);
    expect(screen.queryByRole("button", { name: "Add line" })).toBeNull();
    expect(screen.queryByRole("button", { name: "New client" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Edit client/ })).toBeNull();
    // No fields: the contribution, the withholding tax and the stamp duty are rows of the totals.
    expect(screen.queryByRole("button", { name: /Contribution, withholding/ })).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();
    const totals = screen.getByRole("group", { name: "Totals" });
    expect(totals.textContent).toContain("Contribution INPS rivalsa 4%");
    expect(totals.textContent).toContain("Withholding tax 20% on");
    expect(totals.textContent).toContain("Bollo");
    expect(totals.textContent).toContain("Borne by me");
  });

  describe("bollo charge", () => {
    const natura = [
      {
        description: "Consulting",
        note: "",
        quantityMilli: 1000,
        unit: null,
        unitPriceCents: 10000,
        vatRateBp: null,
        natura: "N4" as const,
      },
    ];

    it("charges the bollo to the client by default with a read-only generated line, or to the issuer with none", async () => {
      serve({
        invoice: record({
          lines: natura,
          data: { ...EMPTY_INVOICE_DATA, bollo: true },
        }),
      });
      await renderEditor("/invoices/i1");
      await loaded();
      // View mode lists the stamp duty as a line of the document.
      expect(screen.getByText(/^Added automatically · N/)).toBeTruthy();
      edit();
      const client = screen.getByRole("radio", { name: "Charged to the client" });
      expect((client as HTMLInputElement).checked).toBe(true);
      const line = screen.getByTestId("stamp-line");
      expect(line.textContent).toContain("Stamp duty");
      expect(line.textContent).toContain("2.00");
      expect(line.querySelector("input, button")).toBeNull();
      fireEvent.click(screen.getByRole("radio", { name: "Borne by me" }));
      expect(screen.queryByTestId("stamp-line")).toBeNull();
    });

    it("moves an unsent legacy invoice to the client rule and shows a finalised one as stored", async () => {
      serve({
        invoice: record({
          lines: natura,
          data: { ...EMPTY_INVOICE_DATA, bollo: true, bolloCharge: "legacy" },
        }),
      });
      await renderEditor("/invoices/i1");
      await loaded();
      edit();
      expect(screen.getByTestId("stamp-line")).toBeTruthy();
      cleanup();
      serve({
        invoice: record({
          state: "delivered",
          number: "7",
          year: 2026,
          issueDate: "2026-03-01",
          lines: natura,
          data: { ...EMPTY_INVOICE_DATA, bollo: true, bolloCharge: "legacy" },
        }),
      });
      await renderEditor("/invoices/i1");
      await screen.findByText(/^No\. 7/);
      // Stored as the old rule: no generated line, the 2.00 stays in the total.
      expect(screen.queryByTestId("stamp-line")).toBeNull();
      expect(screen.queryByText(/Added automatically/)).toBeNull();
      expect(screen.queryByRole("radio")).toBeNull();
      const totals = screen.getByRole("group", { name: "Totals" });
      expect(within(totals).getByText("Bollo").nextElementSibling?.textContent).toContain("2.00");
    });
  });

  it("records a payment from the actions menu with the date, then updates", async () => {
    serve({
      invoice: record({ state: "delivered", number: "7", year: 2026, issueDate: "2026-03-01" }),
    });
    await renderEditor("/invoices/i1");
    await screen.findByText(/^No\. 7/);
    openActions();
    action("Record payment");
    const dialog = await screen.findByRole("dialog");
    const date = within(dialog).getByLabelText("Payment date") as HTMLInputElement;
    expect(date.value).toMatch(/^\d{2}\/\d{2}\/\d{4}$/);
    const save = within(dialog).getByRole("button", { name: "Save" }) as HTMLButtonElement;
    fireEvent.change(date, { target: { value: "" } });
    expect(save.disabled).toBe(true);
    fireEvent.change(date, { target: { value: "2026-12-12" } });
    expect(save.disabled).toBe(false);
    fireEvent.click(save);
    await waitFor(() => {
      expect(patchBody()).toEqual({
        paymentFlag: "paid",
        paidDate: "2026-12-12",
      });
    });
  });

  it("shows a Paid chip with the date and offers Edit payment, to change the date or revoke", async () => {
    serve({
      invoice: record({
        state: "delivered",
        number: "7",
        year: 2026,
        issueDate: "2026-03-01",
        paymentFlag: "paid",
        paidDate: "2026-12-12",
      }),
    });
    await renderEditor("/invoices/i1");
    const chip = await screen.findByTitle("Paid on 12 Dec 2026");
    expect(chip.textContent).toContain("Paid");
    openActions();
    expect(screen.queryByRole("menuitem", { name: "Record payment" })).toBeNull();
    action("Edit payment");
    const dialog = await screen.findByRole("dialog");
    const date = within(dialog).getByLabelText("Payment date") as HTMLInputElement;
    expect(date.value).toBe("12/12/2026");
    const save = within(dialog).getByRole("button", { name: "Save" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.change(date, { target: { value: "2026-12-14" } });
    fireEvent.click(save);
    await waitFor(() => {
      expect(patchBody()).toEqual({ paymentFlag: "paid", paidDate: "2026-12-14" });
    });
    mocks.api.mockClear();
    openActions();
    action("Edit payment");
    fireEvent.click(
      within(await screen.findByRole("dialog")).getByRole("button", { name: "Revoke" }),
    );
    await waitFor(() => {
      expect(patchBody()).toEqual({ paymentFlag: "unpaid" });
    });
  });

  it("offers no payment action or chip on a credit note", async () => {
    serve({
      invoice: record({
        documentType: "TD04",
        state: "delivered",
        number: "8",
        year: 2026,
        issueDate: "2026-03-01",
      }),
    });
    await renderEditor("/invoices/i1");
    await screen.findByText("Delivered");
    expect(screen.queryByRole("button", { name: "Record payment" })).toBeNull();
    expect(screen.queryByText("Unpaid")).toBeNull();
  });

  it("lays each line out as a bordered card with the note and the read-only amount", async () => {
    serve({ invoice: record() });
    await renderEditor("/invoices/i1");
    await loaded();
    edit();
    const line = await screen.findByTestId("invoice-line");
    expect(line.className).toContain("rounded-card");
    expect(within(line).getByLabelText("Note (optional)")).toBeTruthy();
    expect(within(line).getByText("Amount")).toBeTruthy();
  });

  it("right-aligns the line amount with its label", async () => {
    serve({ invoice: record() });
    await renderEditor("/invoices/i1");
    await loaded();
    edit();
    const line = await screen.findByTestId("invoice-line");
    const label = within(line).getByText("Amount");
    expect(label.parentElement?.className).toContain("text-right");
    expect(label.nextElementSibling?.className).toContain("justify-end");
  });

  it("shows move and remove controls only with two or more lines", async () => {
    const two = record().lines.concat(record().lines);
    serve({ invoice: record() });
    await renderEditor("/invoices/i1");
    await loaded();
    edit();
    await screen.findByTestId("invoice-line");
    expect(screen.queryByRole("button", { name: /^Move (up|down) line/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Remove line/ })).toBeNull();
    cleanup();
    serve({ invoice: record({ lines: two }) });
    await renderEditor("/invoices/i1");
    await loaded();
    // View mode has no line controls either.
    expect(screen.queryByRole("button", { name: /^Move up line/ })).toBeNull();
    edit();
    expect(screen.getAllByRole("button", { name: /^Move up line/ })).toHaveLength(2);
    expect(screen.getAllByRole("button", { name: /^Remove line/ })).toHaveLength(2);
  });

  it("hides the line controls once the invoice is finalised", async () => {
    const two = record().lines.concat(record().lines);
    serve({
      invoice: record({
        lines: two,
        state: "delivered",
        number: "7",
        year: 2026,
        issueDate: "2026-03-01",
      }),
    });
    await renderEditor("/invoices/i1");
    await loaded();
    expect(screen.getAllByText("Consulting")).toHaveLength(2);
    expect(screen.queryByTestId("invoice-line")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Move (up|down) line/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Remove line/ })).toBeNull();
  });
});

describe("Invoice editor, number on the invoice", () => {
  const numberInput = () => screen.getByLabelText("Number") as HTMLInputElement;
  const postedBody = () => {
    const call = mocks.api.mock.calls.find(
      ([path, init]) =>
        path === "/api/invoices" && (init as { method?: string } | undefined)?.method === "POST",
    );
    return JSON.parse(((call?.[1] ?? {}) as { body?: string }).body ?? "{}");
  };
  const fillAndSave = async () => {
    type("Client", "c1");
    type("Description", "Consulting");
    type("Unit price", "50");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(postedBody().documentType).toBe("TD01"));
    return postedBody();
  };

  it("prefills the next free number of the year and leaves it automatic when untouched", async () => {
    serve();
    await renderEditor();
    await loaded();
    await waitFor(() => expect(numberInput().value).toBe("8"));
    expect(numberInput().disabled).toBe(false);
    expect(screen.queryByText(/leaves a gap/)).toBeNull();
    expect((await fillAndSave()).requestedNumber).toBeNull();
  });

  it("sends the edited number and warns, without blocking, when it leaves a gap", async () => {
    serve();
    await renderEditor();
    await loaded();
    await waitFor(() => expect(numberInput().value).toBe("8"));
    fireEvent.change(numberInput(), { target: { value: "12" } });
    expect(
      screen.getByText(new RegExp(`the numbers 8 to 11 of ${YEAR} will stay unused`)),
    ).toBeTruthy();
    fireEvent.change(numberInput(), { target: { value: "9" } });
    expect(screen.getByText(new RegExp(`the number 8 of ${YEAR} will stay unused`))).toBeTruthy();
    fireEvent.change(numberInput(), { target: { value: "120" } });
    expect((await fillAndSave()).requestedNumber).toBe(120);
  });

  it("treats a number equal to the proposal as automatic, and rejects text only on Finalize", async () => {
    const message = "Enter a whole number, 1 or more.";
    serve();
    await renderEditor();
    await loaded();
    await waitFor(() => expect(numberInput().value).toBe("8"));
    fireEvent.change(numberInput(), { target: { value: "ab" } });
    expect(screen.queryByText(message)).toBeNull();
    fireEvent.change(numberInput(), { target: { value: "8" } });
    expect((await fillAndSave()).requestedNumber).toBeNull();

    cleanup();
    serve({ invoice: savedWith({ requestedNumber: "ab" }) });
    await renderEditor("/invoices/i1");
    await loaded();
    edit();
    expect(screen.queryByText(message)).toBeNull();
    cancel();
    const dialog = await attemptFinalize();
    dialogHas(dialog, message);
    pickProblem(dialog);
    expect(screen.getAllByText(message).length).toBeGreaterThan(0);
  });

  it("points out a number below the next free one only after a failed Finalize", async () => {
    const message = "The number must be 8 or higher: lower numbers are already issued.";
    serve();
    await renderEditor();
    await loaded();
    await waitFor(() => expect(numberInput().value).toBe("8"));
    fireEvent.change(numberInput(), { target: { value: "3" } });
    expect(screen.queryByText(message)).toBeNull();

    cleanup();
    serve({ invoice: savedWith({ requestedNumber: "3" }) });
    await renderEditor("/invoices/i1");
    await loaded();
    edit();
    await waitFor(() => expect(numberInput().value).toBe("3"));
    expect(screen.queryByText(message)).toBeNull();
    cancel();
    const dialog = await attemptFinalize();
    dialogHas(dialog, message);
    pickProblem(dialog);
    expect(screen.getAllByText(message).length).toBeGreaterThan(0);
  });

  it("shows the series select even with a single series", async () => {
    serve();
    await renderEditor();
    await loaded();
    expect((field("Series") as HTMLSelectElement).options).toHaveLength(1);
  });

  it("lays the document fields out three rows of two: type and date, series and number, language and currency", async () => {
    serve();
    await renderEditor();
    await loaded();
    const grid = field("Document type").closest("div.grid") as HTMLElement;
    expect(grid.className).toContain("sm:grid-cols-2");
    expect(grid.className).not.toContain("grid-cols-3");
    const order = ["Document type", "Invoice date", "Series", "Number", "Language", "Currency"].map(
      (label) => Array.from(grid.querySelectorAll("label, select, input")).indexOf(field(label)),
    );
    expect(order.every((index, i) => index >= 0 && (i === 0 || index > (order[i - 1] ?? 0)))).toBe(
      true,
    );
  });

  it("prefills the language from the client, keeps an edit and saves it on the invoice", async () => {
    const english = { ...acme, pdfLanguage: "en" as const };
    serve({ clients: [english, { ...acme, id: "c2", name: "Beta", pdfLanguage: "it" as const }] });
    await renderEditor();
    await loaded();
    expect((field("Language") as HTMLSelectElement).value).toBe("it");
    type("Client", "c1");
    expect((field("Language") as HTMLSelectElement).value).toBe("en");
    type("Language", "it");
    fireEvent.change(screen.getByLabelText("Description"), { target: { value: "Work" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(mocks.api.mock.calls.some(([path]) => path === "/api/invoices")).toBe(true),
    );
    const call = mocks.api.mock.calls.find(([path]) => path === "/api/invoices");
    const body = JSON.parse(((call?.[1] ?? {}) as { body?: string }).body ?? "{}");
    expect(body.data.language).toBe("it");
  });

  it("applies everything inherited from the client when a saved invoice changes client", async () => {
    const beta: ClientRecord = {
      ...acme,
      id: "c3",
      name: "Beta Ltd",
      pdfLanguage: "en",
      defaults: { ...EMPTY_CLIENT_DEFAULTS, terms: { kind: "eom_30" } },
    };
    serve({ clients: [acme, beta], invoice: record({ clientId: "c3", clientName: "Beta Ltd" }) });
    await renderEditor("/invoices/i1");
    await loaded();
    edit();
    type("Client", "c1");
    expect((field("Language") as HTMLSelectElement).value).toBe("it");
    expect((field("Payment terms") as HTMLSelectElement).value).toBe("custom");
    expect((field("Days from invoice date") as HTMLInputElement).value).toBe("30");
    expect(screen.getByText(/RT01/)).toBeTruthy();
    type("Client", "c3");
    expect((field("Language") as HTMLSelectElement).value).toBe("en");
    expect((field("Payment terms") as HTMLSelectElement).value).toBe("eom_30");
    expect(screen.queryByText(/RT01/)).toBeNull();
  });

  it("opens a stored invoice without a language in the client's language", async () => {
    serve({ clients: [{ ...acme, pdfLanguage: "en" }], invoice: record() });
    await renderEditor("/invoices/i1");
    await loaded();
    expect(
      within(screen.getByRole("group", { name: "Document" })).getByText("English"),
    ).toBeTruthy();
    edit();
    expect((field("Language") as HTMLSelectElement).value).toBe("en");
  });

  it("starts in the client's series, proposes its number and sends the series", async () => {
    const swiss = { ...acme, defaults: { ...acme.defaults, seriesId: "ch" } };
    serve({ series: [DEFAULT_SERIES, CH_SERIES], clients: [swiss] });
    await renderEditor();
    await loaded();
    expect((screen.getByLabelText("Series") as HTMLSelectElement).value).toBe("default");
    type("Client", "c1");
    await waitFor(() =>
      expect((screen.getByLabelText("Series") as HTMLSelectElement).value).toBe("ch"),
    );
    await waitFor(() => expect(numberInput().value).toBe("3"));
    expect(mocks.api).toHaveBeenCalledWith(expect.stringContaining("series=ch"));
    const body = await fillAndSave();
    expect(body.seriesId).toBe("ch");
    expect(body.requestedNumber).toBeNull();
  });

  it("shows the number as it will be printed on the title row, and nothing while it is unknown", async () => {
    serve({ series: [DEFAULT_SERIES, CH_SERIES] });
    await renderEditor();
    await loaded();
    expect(await screen.findByText("No. 8")).toBeTruthy();
    const heading = screen.getByRole("heading", { level: 1, name: "New invoice" });
    expect(heading.parentElement?.textContent).toContain("No. 8");
    type("Series", "ch");
    expect(await screen.findByText("No. CH-3")).toBeTruthy();
    fireEvent.change(numberInput(), { target: { value: "" } });
    fireEvent.change(numberInput(), { target: { value: "12" } });
    expect(screen.getByText("No. CH-12")).toBeTruthy();
    // Text that is not a number cannot be printed.
    fireEvent.change(numberInput(), { target: { value: "x" } });
    expect(screen.queryByText(/^No\. /)).toBeNull();
  });

  it("shows the assigned number of a stored invoice on the title row", async () => {
    serve({
      series: [DEFAULT_SERIES, CH_SERIES],
      invoice: record({ state: "sending", number: "CH-7", seriesId: "ch", year: 2026 }),
    });
    await renderEditor("/invoices/i1");
    await loaded();
    expect(screen.getAllByText("No. CH-7")).toHaveLength(1);
  });

  it("switching the series proposes that series' next number", async () => {
    serve({ series: [DEFAULT_SERIES, CH_SERIES] });
    await renderEditor();
    await loaded();
    await waitFor(() => expect(numberInput().value).toBe("8"));
    type("Series", "ch");
    await waitFor(() => expect(numberInput().value).toBe("3"));
  });

  it("shows the series of an issued invoice read-only", async () => {
    serve({
      series: [DEFAULT_SERIES, CH_SERIES],
      invoice: record({
        state: "sending",
        number: "CH-7",
        seriesId: "ch",
        year: 2026,
        issueDate: "2026-03-01",
      }),
    });
    await renderEditor("/invoices/i1");
    await loaded();
    // Read-only text of the compact document and the title row: no Series or Number field.
    expect(screen.queryByLabelText("Series")).toBeNull();
    expect(screen.queryByLabelText("Number")).toBeNull();
    expect(
      within(screen.getByRole("group", { name: "Document" })).getByText("Svizzera"),
    ).toBeTruthy();
    expect(screen.getByText(/^No\. CH-7/)).toBeTruthy();
  });

  it("shows the number requested on a stored draft, editable", async () => {
    serve({ invoice: record({ requestedNumber: 120 }) });
    await renderEditor("/invoices/i1");
    await loaded();
    expect(await screen.findByText("No. 120")).toBeTruthy();
    expect(screen.queryByLabelText("Number")).toBeNull();
    edit();
    await waitFor(() => expect(numberInput().value).toBe("120"));
    expect(numberInput().disabled).toBe(false);
    expect(
      screen.getByText(new RegExp(`the numbers 8 to 119 of ${YEAR} will stay unused`)),
    ).toBeTruthy();
  });

  it("shows the assigned number read-only from reservation on", async () => {
    serve({
      invoice: record({ state: "sending", number: "7", year: 2026, issueDate: "2026-03-01" }),
    });
    await renderEditor("/invoices/i1");
    await loaded();
    expect(screen.getByText(/^No\. 7/)).toBeTruthy();
    expect(screen.queryByLabelText("Number")).toBeNull();
    expect(mocks.api).not.toHaveBeenCalledWith(expect.stringContaining("next-number"));
  });

  it("shows a number taken meanwhile next to the field with the new proposal", async () => {
    serve({ invoice: record({ requestedNumber: 9 }) });
    mocks.runSend.mockRejectedValue(
      new ApiError({
        type: "urn:invoicer:error:number_unavailable",
        title: "Invoice number not available",
        status: 409,
        code: "number_unavailable",
        anchor: "error-number-unavailable",
        detail: "requestedNumber: unavailable (the next free number is 10)",
      }),
    );
    await renderEditor("/invoices/i1");
    await loaded();
    fireEvent.click(await screen.findByRole("button", { name: "Finalize" }));
    fireEvent.click(await screen.findByRole("button", { name: "Finalize with passkey" }));
    proposal = 10;
    expect(
      await screen.findByText("That number is no longer free. The next free number is 10."),
    ).toBeTruthy();
    expect(numberInput().value).toBe("9");
  });
});

describe("Invoice editor, numbering year", () => {
  const lastYear = String(Number(YEAR) - 1);
  const nextNumberYears = () =>
    mocks.api.mock.calls
      .map(([path]) => String(path))
      .filter((path) => path.startsWith("/api/invoices/next-number"))
      .map((path) => new URLSearchParams(path.split("?")[1]).get("year"));

  it("asks for the next number of the invoice date's year, not of today's, for a late invoice", async () => {
    // Dated 31 December of last year, edited now: its number is the old year's.
    serve({ invoice: record({ invoiceDate: `${lastYear}-12-31` }) });
    await renderEditor("/invoices/i1");
    await loaded();
    edit();
    await waitFor(() => expect(nextNumberYears()).toContain(lastYear));
    expect(nextNumberYears()).not.toContain(YEAR);
  });

  it("uses today's year for an invoice dated in the future, and follows the date when it changes", async () => {
    serve({ invoice: record({ invoiceDate: `${YEAR}-12-31` }) });
    await renderEditor("/invoices/i1");
    await loaded();
    edit();
    await waitFor(() => expect(nextNumberYears()).toContain(YEAR));
  });
});

describe("Invoice editor, date before the last issued number", () => {
  it("explains a date too early in the Finalize checks, then on the date field, never before", async () => {
    lastIssueDate = `${YEAR}-12-31`;
    serve({ invoice: record({ invoiceDate: `${YEAR}-01-02` }) });
    await renderEditor("/invoices/i1");
    await loaded();
    const message = /already issued on 31 Dec .*needs a date from/;
    // Nothing is said until a Finalize is attempted, not even in edit mode.
    edit();
    await waitFor(() =>
      expect(mocks.api).toHaveBeenCalledWith(expect.stringContaining("next-number")),
    );
    expect(screen.queryByText(message)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(await screen.findByRole("button", { name: "Finalize" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: /Finalize|Check|Continue/ }));
    expect(await within(dialog).findByText(message)).toBeTruthy();
    expect(mocks.runSend).not.toHaveBeenCalled();
    // Then the date field says it too.
    expect(screen.getAllByText(message).length).toBeGreaterThan(0);
  });
});

describe("Invoice editor, when errors show", () => {
  const message = "Choose a VAT rate or an exemption for this line.";

  it("shows none on open, edit or Cancel, lists them after a failed Finalize and clears them on Cancel or Save", async () => {
    serve({ invoice: savedWith({}, { vat: "" }) });
    await renderEditor("/invoices/i1");
    await loaded();
    expect(screen.queryByText(message)).toBeNull();
    edit();
    type("Description", "Consulting, edited");
    expect(screen.queryByText(message)).toBeNull();
    cancel();
    fireEvent.click(await screen.findByRole("button", { name: "Discard changes" }));
    expect(screen.queryByText(message)).toBeNull();

    // A failed Finalize lists the problem, and choosing it switches to edit mode on the field.
    const dialog = await attemptFinalize();
    dialogHas(dialog, message);
    fireEvent.click(within(dialog).getByRole("button", { name: /Line 1: VAT/ }));
    await screen.findByRole("button", { name: "Cancel" });
    expect(screen.getAllByText(message)).toHaveLength(1);
    // The error stays while the owner edits, and Cancel clears it.
    type("Description", "Consulting, again");
    expect(screen.getAllByText(message)).toHaveLength(1);
    cancel();
    fireEvent.click(await screen.findByRole("button", { name: "Discard changes" }));
    await screen.findByRole("button", { name: "More actions" });
    expect(screen.queryByText(message)).toBeNull();

    // A successful Save clears them too.
    const again = await attemptFinalize();
    fireEvent.click(within(again).getByRole("button", { name: /Line 1: VAT/ }));
    await screen.findByRole("button", { name: "Cancel" });
    expect(screen.getAllByText(message)).toHaveLength(1);
    type("Description", "Consulting, saved");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByRole("button", { name: "More actions" });
    expect(screen.queryByText(message)).toBeNull();
  });
});

describe("Invoice editor, unsaved changes", () => {
  it("asks before leaving edit mode with unsaved changes, and stays or leaves as chosen", async () => {
    serve({ invoice: record() });
    await renderEditor("/invoices/i1");
    await loaded();
    edit();
    fireEvent.change(screen.getByLabelText("Description"), { target: { value: "Changed" } });

    fireEvent.click(backLink("Invoices"));
    const dialog = await screen.findByRole("dialog", { name: "Unsaved changes" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Stay" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect((screen.getByLabelText("Description") as HTMLInputElement).value).toBe("Changed");

    fireEvent.click(backLink("Invoices"));
    fireEvent.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "Leave without saving",
      }),
    );
    await waitFor(() => expect(screen.queryByLabelText("Description")).toBeNull());
  });

  it("leaves without asking when nothing changed", async () => {
    serve({ invoice: record() });
    await renderEditor("/invoices/i1");
    await loaded();
    edit();
    fireEvent.click(backLink("Invoices"));
    await waitFor(() => expect(screen.queryByLabelText("Description")).toBeNull());
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("Invoice editor, rejected invoices", () => {
  const base = { number: "7", year: 2026, issueDate: "2026-03-01" };
  const errors = [
    { code: "00311", description: "CodiceDestinatario non valido" },
    { code: "00999", description: "Altro errore" },
  ];

  it("keeps a rejected invoice editable with the deadline and the SdI error next to the field", async () => {
    serve({
      invoice: record({
        ...base,
        state: "rejected",
        rejection: { at: 0, deadline: Date.now() + 86_400_000, errors },
      }),
    });
    await renderEditor("/invoices/i1");
    expect(await screen.findByText(/Fix and resend by/)).toBeTruthy();
    expect(screen.getByText(/number and issue date stay the same/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Fix & resend" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Delete" })).toBeNull();
    edit();
    expect((screen.getByLabelText("Description") as HTMLInputElement).disabled).toBe(false);
    expect((screen.getByLabelText("Invoice date") as HTMLInputElement).disabled).toBe(true);
    expect(screen.getByRole("button", { name: "Save" })).toBeTruthy();
    // Listed in the banner and repeated next to the client field.
    expect(screen.getAllByText("SdI error 00311: CodiceDestinatario non valido")).toHaveLength(2);
    expect(screen.getAllByText("SdI error 00999: Altro errore")).toHaveLength(1);
    // Never issued, so nothing to pay.
    expect(screen.queryByRole("button", { name: "Record payment" })).toBeNull();
    expect(screen.queryByText("Unpaid")).toBeNull();
  });

  it("offers only the reissue action once the window has closed", async () => {
    serve({ invoice: record({ ...base, state: "rejected_expired" }) });
    await renderEditor("/invoices/i1");
    expect(await screen.findByText("The resend window has closed.")).toBeTruthy();
    expect(screen.queryByLabelText("Description")).toBeNull();
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    expect(screen.getByRole("button", { name: "Reissue as new invoice" })).toBeTruthy();
  });

  it("links to the reissue draft when one already exists", async () => {
    serve({ invoice: record({ ...base, state: "rejected_expired", reissuedById: "n2" }) });
    await renderEditor("/invoices/i1");
    expect(await screen.findByText("Open the reissued invoice")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Reissue as new invoice" })).toBeNull();
  });
});

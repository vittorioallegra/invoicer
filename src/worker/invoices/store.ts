import { romeDateTime } from "../../shared/cron";
import {
  EMPTY_INVOICE_DATA,
  type InvoiceBody,
  type InvoiceListScope,
  type InvoiceRecord,
  type InvoiceSummary,
  invoiceDataSchema,
  REJECTION_EVENT_TYPE,
  type RejectionInfo,
  rejectionDeadline,
  safeTotals,
} from "../../shared/invoice";
import {
  type ClientShare,
  type CurrencyRecap,
  type DashboardStats,
  type InvoiceFilters,
  type InvoiceRecap,
  type MonthlyPoint,
  type PeriodTotal,
  STATUS_FILTER_STATES,
} from "../../shared/invoice-filters";
import type { InvoiceState, PaymentState } from "../../shared/invoice-state";
import { INVOICE_STATES } from "../../shared/invoice-state";
import { formatInvoiceNumber, resolveImportedNumber } from "../../shared/numbering";
import { makeError } from "../problem";
import { nextFreeNumber } from "./numbering";

interface InvoiceRow {
  id: string;
  source: "app" | "imported";
  document_type: "TD01" | "TD04";
  state: InvoiceState;
  payment_flag: "unpaid" | "paid";
  paid_date: string | null;
  client_id: string | null;
  client_name: string | null;
  has_original: number;
  number_raw: string | null;
  number_int: number | null;
  requested_number_int: number | null;
  series_id: string;
  year: number | null;
  issue_date: string | null;
  planned_date: string | null;
  due_date: string | null;
  currency: string;
  data: string | null;
  total_cents: number | null;
  editor_form: string | null;
  linked_invoice_id: string | null;
  reissues_invoice_id: string | null;
}

const SELECT = `SELECT i.id, i.source, i.document_type, i.state, i.payment_flag, i.paid_date, i.client_id,
  COALESCE(c.name, i.counterparty_name) AS client_name,
  EXISTS (SELECT 1 FROM files f WHERE f.invoice_id = i.id AND f.kind = 'import') AS has_original,
  i.number_raw, i.number_int, i.requested_number_int, i.series_id, i.year, i.issue_date, i.planned_date,
  i.due_date, i.currency, i.data, i.total_cents, i.editor_form, i.linked_invoice_id,
  i.reissues_invoice_id
  FROM invoices i LEFT JOIN clients c ON c.id = i.client_id`;

const rank = (state: InvoiceState) => INVOICE_STATES.indexOf(state);

interface RejectionRow {
  invoice_id: string;
  at: number;
  payload: string | null;
}

function parseRejection(row: RejectionRow): RejectionInfo {
  let errors: RejectionInfo["errors"] = [];
  try {
    const payload = JSON.parse(row.payload ?? "null") as {
      errors?: { code?: unknown; description?: unknown }[];
    } | null;
    errors = (payload?.errors ?? []).map((error) => ({
      code: String(error.code ?? ""),
      description: String(error.description ?? ""),
    }));
  } catch {
    // A payload that is not JSON simply carries no error list.
  }
  return { at: row.at, deadline: rejectionDeadline(row.at), errors };
}

/** Latest SdI rejection per invoice, from the receipts recorded by the polling step. */
async function loadRejections(
  db: D1Database,
  invoiceIds: string[],
): Promise<Map<string, RejectionInfo>> {
  const out = new Map<string, RejectionInfo>();
  if (invoiceIds.length === 0) return out;
  const marks = invoiceIds.map(() => "?").join(", ");
  const { results } = await db
    .prepare(
      `SELECT invoice_id, occurred_at AS at, payload FROM events
       WHERE type = ? AND invoice_id IN (${marks}) AND occurred_at IS NOT NULL
       ORDER BY occurred_at ASC`,
    )
    .bind(REJECTION_EVENT_TYPE, ...invoiceIds)
    .all<RejectionRow>();
  for (const row of results) out.set(row.invoice_id, parseRejection(row));
  return out;
}

/** After the 5-day window a rejected invoice becomes `rejected_expired` (guarded on the state). */
export async function expireRejected(db: D1Database, now: Date): Promise<void> {
  const { results } = await db
    .prepare("SELECT id FROM invoices WHERE state = 'rejected'")
    .all<{ id: string }>();
  if (results.length === 0) return;
  const rejections = await loadRejections(
    db,
    results.map((row) => row.id),
  );
  const expired = [...rejections].filter(([, info]) => now.getTime() > info.deadline);
  if (expired.length === 0) return;
  await db.batch(
    expired.map(([id]) =>
      db
        .prepare(
          `UPDATE invoices SET state = 'rejected_expired', state_rank = ?2, updated_at = ?3
           WHERE id = ?1 AND state = 'rejected'`,
        )
        .bind(id, rank("rejected_expired"), now.getTime()),
    ),
  );
}

function effectivePayment(row: InvoiceRow, today: string): PaymentState {
  if (row.payment_flag === "paid") return "paid";
  const issued = row.state !== "draft" && row.state !== "planned";
  return issued && row.due_date !== null && row.due_date < today ? "overdue" : "unpaid";
}

/** Invoices in `sending` where nothing reached the PEC yet. */
async function reservedIds(db: D1Database): Promise<Set<string>> {
  const { results } = await db
    .prepare(
      `SELECT i.id FROM invoices i WHERE i.state = 'sending'
       AND NOT EXISTS (SELECT 1 FROM transmissions t
                        WHERE t.invoice_id = i.id AND t.send_outcome <> 'none')`,
    )
    .all<{ id: string }>();
  return new Set(results.map((row) => row.id));
}

export async function loadInvoice(
  db: D1Database,
  id: string,
  now = new Date(),
): Promise<InvoiceRecord | null> {
  await expireRejected(db, now);
  const row = await db.prepare(`${SELECT} WHERE i.id = ?`).bind(id).first<InvoiceRow>();
  if (!row) return null;
  const { results: lineRows } = await db
    .prepare(
      `SELECT description, note, quantity_milli, unit, unit_price_cents, vat_rate_bp, natura
       FROM invoice_lines WHERE invoice_id = ? ORDER BY position`,
    )
    .bind(id)
    .all<{
      description: string;
      note: string | null;
      quantity_milli: number;
      unit: string | null;
      unit_price_cents: number;
      vat_rate_bp: number | null;
      natura: InvoiceRecord["lines"][number]["natura"];
    }>();
  const linked = row.linked_invoice_id
    ? await db
        .prepare("SELECT number_raw, issue_date FROM invoices WHERE id = ?")
        .bind(row.linked_invoice_id)
        .first<{ number_raw: string | null; issue_date: string | null }>()
    : null;
  const rejection = (await loadRejections(db, [id])).get(id) ?? null;
  const reissue = await db
    .prepare("SELECT id FROM invoices WHERE reissues_invoice_id = ? LIMIT 1")
    .bind(id)
    .first<{ id: string }>();
  const reserved = (await reservedIds(db)).has(id);
  const manual = await db
    .prepare(
      "SELECT 1 AS hit FROM transmissions WHERE invoice_id = ? AND channel = 'manual' LIMIT 1",
    )
    .bind(id)
    .first();
  const data = invoiceDataSchema.safeParse(row.data ? JSON.parse(row.data) : null);
  return {
    id: row.id,
    source: row.source,
    documentType: row.document_type,
    state: row.state,
    paymentFlag: effectivePayment(row, romeDateTime(now).date),
    paidDate: row.paid_date,
    clientId: row.client_id,
    clientName: row.client_name,
    hasOriginal: row.has_original === 1,
    number: row.number_raw,
    requestedNumber: row.number_raw === null ? row.requested_number_int : null,
    seriesId: row.series_id,
    year: row.year,
    issueDate: row.issue_date,
    invoiceDate: row.planned_date,
    dueDate: row.due_date,
    currency: row.currency,
    totalCents: row.total_cents,
    linkedInvoiceId: row.linked_invoice_id,
    linked: linked ? { number: linked.number_raw, issueDate: linked.issue_date } : null,
    reissuesInvoiceId: row.reissues_invoice_id,
    lines: lineRows.map((line) => ({
      description: line.description,
      note: line.note ?? "",
      quantityMilli: line.quantity_milli,
      unit: line.unit,
      unitPriceCents: line.unit_price_cents,
      vatRateBp: line.vat_rate_bp,
      natura: line.natura,
    })),
    data: data.success ? data.data : EMPTY_INVOICE_DATA,
    editorForm: parseEditorForm(row.editor_form),
    numberReserved: reserved,
    sentManually: manual !== null,
    rejection: row.state === "rejected" || row.state === "rejected_expired" ? rejection : null,
    reissuedById: reissue?.id ?? null,
  };
}

const SCOPE_STATES: Record<InvoiceListScope, string> = {
  to_issue: "('draft', 'planned')",
  issued: "('sending', 'sent', 'delivered', 'not_delivered', 'rejected', 'rejected_expired')",
};

export async function listInvoices(
  db: D1Database,
  scope: InvoiceListScope,
  now = new Date(),
): Promise<InvoiceSummary[]> {
  await expireRejected(db, now);
  const order =
    scope === "to_issue"
      ? "i.planned_date IS NULL, i.planned_date ASC, i.created_at DESC"
      : "i.year DESC, i.issue_date DESC, i.number_int DESC, i.created_at DESC";
  const where = `i.state IN ${SCOPE_STATES[scope]}`;
  const { results } = await db
    .prepare(`${SELECT} WHERE ${where} ORDER BY ${order}`)
    .all<InvoiceRow>();
  // VAT and ritenuta from the lines, so a row reads the same here as in the Invoices list.
  const taxes = await loadTaxes(db, results, where, [1]);
  return summarize(db, results, now, taxes);
}

async function summarize(
  db: D1Database,
  results: InvoiceRow[],
  now: Date,
  taxes: Map<string, InvoiceTaxes> = new Map(),
): Promise<InvoiceSummary[]> {
  const reserved = await reservedIds(db);
  const rejections = await loadRejections(
    db,
    results.filter((row) => row.state === "rejected").map((row) => row.id),
  );
  const today = romeDateTime(now).date;
  const shown = results;
  // An unsent invoice shows the number it will be printed with: the one asked for, else the one
  // the editor proposes (the next free one of its series, in the year of its issue date).
  const unsent = (row: InvoiceRow) => row.number_raw === null && row.source === "app";
  const affixes = new Map<string, { prefix: string | null; suffix: string | null }>();
  let defaultSeries = "";
  if (shown.some(unsent)) {
    const { results: series } = await db
      .prepare("SELECT id, prefix, suffix, is_default FROM numbering_series")
      .all<{ id: string; prefix: string | null; suffix: string | null; is_default: number }>();
    for (const entry of series) {
      affixes.set(entry.id, entry);
      if (entry.is_default === 1) defaultSeries = entry.id;
    }
  }
  const proposals = new Map<string, number>();
  const printedNumber = async (row: InvoiceRow): Promise<string | null> => {
    if (!unsent(row)) return null;
    const seriesId = affixes.has(row.series_id) ? row.series_id : defaultSeries;
    let progressive = row.requested_number_int;
    if (progressive === null) {
      const date = row.planned_date && row.planned_date <= today ? row.planned_date : today;
      const key = `${date.slice(0, 4)}|${seriesId}`;
      let next = proposals.get(key);
      if (next === undefined) {
        next = await nextFreeNumber(db, Number(date.slice(0, 4)), seriesId);
        proposals.set(key, next);
      }
      progressive = next;
    }
    return formatInvoiceNumber(
      affixes.get(seriesId) ?? { prefix: null, suffix: null },
      progressive,
    );
  };
  const summaries: InvoiceSummary[] = [];
  for (const row of shown) {
    summaries.push({
      id: row.id,
      source: row.source,
      documentType: row.document_type,
      state: row.state,
      paymentFlag: effectivePayment(row, today),
      clientName: row.client_name,
      number: row.number_raw,
      requestedNumber: await printedNumber(row),
      year: row.year,
      issueDate: row.issue_date,
      invoiceDate: row.planned_date,
      dueDate: row.due_date,
      currency: row.currency,
      totalCents: row.total_cents,
      numberReserved: reserved.has(row.id),
      linkedInvoiceId: row.linked_invoice_id,
      rejectionDeadline: rejections.get(row.id)?.deadline ?? null,
      vatCents: taxes.get(row.id)?.vatCents ?? null,
      contributionCents: taxes.get(row.id)?.contributionCents ?? null,
      ritenutaCents: taxes.get(row.id)?.ritenutaCents ?? null,
    });
  }
  return summaries;
}

export const FINALISED_STATES = ["sending", "sent", "delivered", "not_delivered"];

/**
 * SQL condition (table alias `i`) for an overdue unpaid invoice, with `today` bound at `todayRef`
 * (e.g. `?1`): finalised, not paid, due before today, and never a credit note. Same rule as the
 * `overdue` list filter and the Home count.
 */
export function overdueCondition(todayRef: string): string {
  const finalised = FINALISED_STATES.map((state) => `'${state}'`).join(", ");
  return `i.state IN (${finalised}) AND i.payment_flag <> 'paid' AND i.document_type <> 'TD04'
    AND i.due_date IS NOT NULL AND i.due_date < ${todayRef}`;
}

/**
 * All invoices of the owner matching the filters (Invoices page), newest first by invoice date
 * (issue date, else planned date; an invoice without a date counts as today's), then number.
 * The year filter reads the same date. The recap is computed over exactly the returned set.
 */
export async function listFilteredInvoices(
  db: D1Database,
  filters: InvoiceFilters,
  now = new Date(),
): Promise<{ invoices: InvoiceSummary[]; recap: InvoiceRecap; years: number[] }> {
  await expireRejected(db, now);
  const today = romeDateTime(now).date;
  const dateExpr = "COALESCE(i.issue_date, i.planned_date, ?1)";
  const where: string[] = [];
  const binds: unknown[] = [today];
  const bind = (value: unknown) => {
    binds.push(value);
    return `?${binds.length}`;
  };
  const year = filters.year ?? today.slice(0, 4);
  if (year !== "all") where.push(`substr(${dateExpr}, 1, 4) = ${bind(year)}`);
  if (filters.status) {
    const states = STATUS_FILTER_STATES[filters.status].map((state) => `'${state}'`).join(", ");
    where.push(`i.state IN (${states})`);
    if (filters.status === "paid") where.push("i.payment_flag = 'paid'");
    if (filters.status === "unpaid") where.push("i.payment_flag = 'unpaid'");
    if (filters.status === "overdue") {
      // Same rule as `effectivePayment`; a credit note is never payable.
      where.push(
        `i.payment_flag <> 'paid' AND i.document_type <> 'TD04' AND i.due_date IS NOT NULL AND i.due_date < ${bind(today)}`,
      );
    }
  }
  if (filters.client) where.push(`i.client_id = ${bind(filters.client)}`);
  if (filters.series) where.push(`i.series_id = ${bind(filters.series)}`);
  const { results } = await db
    .prepare(
      `${SELECT} ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
       ORDER BY ${dateExpr} DESC, i.number_int DESC, i.created_at DESC`,
    )
    .bind(...binds)
    .all<InvoiceRow>();
  // Every year that has an invoice (plus the current one) for the year filter.
  const { results: yearRows } = await db
    .prepare(
      `SELECT DISTINCT CAST(substr(COALESCE(issue_date, planned_date, ?1), 1, 4) AS INTEGER) AS y
       FROM invoices`,
    )
    .bind(today)
    .all<{ y: number }>();
  const years = [...new Set([Number(today.slice(0, 4)), ...yearRows.map((row) => row.y)])].sort(
    (a, b) => b - a,
  );
  const taxes = await loadTaxes(db, results, where.join(" AND "), binds);
  return {
    invoices: await summarize(db, results, now, taxes),
    recap: recapOf(results, taxes),
    years,
  };
}

/** Totals per currency, EUR first (and always present), the others alphabetical. */
function periodTotals(by: Map<string, PeriodTotal>): PeriodTotal[] {
  const eur = by.get("EUR") ?? {
    currency: "EUR",
    invoicedCents: 0,
    vatCents: 0,
    contributionCents: 0,
  };
  return [
    eur,
    ...[...by.values()]
      .filter((row) => row.currency !== "EUR")
      .sort((a, b) => a.currency.localeCompare(b.currency)),
  ];
}

/**
 * Counts and invoiced totals for the Home overview. Totals are by invoice date (issue date, else
 * the date set), finalised and not rejected, credit notes subtracted, in integer cents per
 * currency. The counts are SQL; the invoiced figures read this and last year's finalised
 * invoices once (VAT and contribution come from the lines, like the list recap).
 */
export async function dashboardStats(db: D1Database, now = new Date()): Promise<DashboardStats> {
  await expireRejected(db, now);
  const today = romeDateTime(now).date;
  const finalised = FINALISED_STATES.map((state) => `'${state}'`).join(", ");
  const counts = await db
    .prepare(
      `SELECT
         COALESCE(SUM(state IN ('draft', 'planned')), 0) AS to_send,
         COALESCE(SUM(state IN ('rejected', 'rejected_expired')), 0) AS rejected,
         COALESCE(SUM(state IN (${finalised}) AND payment_flag <> 'paid' AND document_type <> 'TD04'
                      AND due_date IS NOT NULL AND due_date < ?1), 0) AS overdue
       FROM invoices`,
    )
    .bind(today)
    .first<{
      to_send: number;
      rejected: number;
      overdue: number;
    }>();

  // To collect: what the client will pay, so the document total less the ritenuta it withholds.
  // The unpaid set is small, so its lines are read to work the ritenuta out (like VAT below).
  const unpaidWhere = `i.state IN (${finalised}) AND i.payment_flag <> 'paid' AND i.currency = 'EUR' AND ?1 IS NOT NULL`;
  const { results: unpaid } = await db
    .prepare(`${SELECT} WHERE ${unpaidWhere}`)
    .bind(today)
    .all<InvoiceRow>();
  const unpaidTaxes = await loadTaxes(db, unpaid, unpaidWhere, [today]);
  const payable = (row: InvoiceRow, taxes: Map<string, InvoiceTaxes>) => {
    const sign = row.document_type === "TD04" ? -1 : 1;
    return sign * ((row.total_cents ?? 0) - (taxes.get(row.id)?.ritenutaCents ?? 0));
  };
  let toCollectCents = 0;
  let overdueCents = 0;
  for (const row of unpaid) {
    toCollectCents += payable(row, unpaidTaxes);
    // The same rule as the overdue count: past its due date, credit notes left out.
    if (row.document_type !== "TD04" && row.due_date !== null && row.due_date < today) {
      overdueCents += payable(row, unpaidTaxes);
    }
  }
  // To send and rejected: the same figure, what the client will pay, for the invoices in EUR.
  const sumOf = async (states: string) => {
    const where = `i.state IN (${states}) AND i.currency = 'EUR' AND ?1 IS NOT NULL`;
    const { results } = await db.prepare(`${SELECT} WHERE ${where}`).bind(today).all<InvoiceRow>();
    const taxes = await loadTaxes(db, results, where, [today]);
    return results.reduce((sum, row) => sum + payable(row, taxes), 0);
  };
  const toSendCents = await sumOf("'draft', 'planned'");
  const rejectedCents = await sumOf("'rejected', 'rejected_expired'");

  const year = today.slice(0, 4);
  const previous = String(Number(year) - 1);
  const where = `i.state IN (${finalised}) AND substr(COALESCE(i.issue_date, i.planned_date, ?1), 1, 4) IN (?2, ?3)`;
  const binds = [today, year, previous];
  const { results: rows } = await db
    .prepare(`${SELECT} WHERE ${where}`)
    .bind(...binds)
    .all<InvoiceRow>();
  const taxes = await loadTaxes(db, rows, where, binds);

  const buckets = {
    year: new Map<string, PeriodTotal>(),
  };
  const monthly: MonthlyPoint[] = Array.from({ length: 12 }, (_, index) => ({
    month: index + 1,
    currentCents: 0,
    previousCents: 0,
  }));
  const clients = new Map<string, ClientShare>();
  let unknownVatCount = 0;
  for (const row of rows) {
    const date = row.issue_date ?? row.planned_date ?? today;
    const sign = row.document_type === "TD04" ? -1 : 1;
    const cents = sign * (row.total_cents ?? 0);
    const tax = taxes.get(row.id);
    const add = (bucket: Map<string, PeriodTotal>) => {
      const sums = bucket.get(row.currency) ?? {
        currency: row.currency,
        invoicedCents: 0,
        vatCents: 0,
        contributionCents: 0,
      };
      sums.invoicedCents += cents;
      sums.vatCents += sign * (tax?.vatCents ?? 0);
      sums.contributionCents += sign * (tax?.contributionCents ?? 0);
      bucket.set(row.currency, sums);
    };
    const month = Number(date.slice(5, 7));
    if (date.startsWith(year)) {
      add(buckets.year);
      if (!tax) unknownVatCount += 1;
      if (row.currency === "EUR") {
        (monthly[month - 1] as MonthlyPoint).currentCents += cents;
        const name = row.client_name ?? "";
        const key = row.client_id ?? `name:${name}`;
        const client = clients.get(key) ?? { name, invoicedCents: 0 };
        client.invoicedCents += cents;
        clients.set(key, client);
      }
    } else {
      if (row.currency === "EUR") (monthly[month - 1] as MonthlyPoint).previousCents += cents;
    }
  }
  return {
    today,
    toSendCount: counts?.to_send ?? 0,
    rejectedCount: counts?.rejected ?? 0,
    overdueCount: counts?.overdue ?? 0,
    toSendCents,
    rejectedCents,
    overdueCents,
    year: periodTotals(buckets.year),
    unknownVatCount,
    toCollectCents,
    toCollectCount: unpaid.length,
    monthly,
    clientShares: [...clients.values()]
      .filter((client) => client.invoicedCents > 0)
      .sort((a, b) => b.invoicedCents - a.invoicedCents),
  };
}

interface InvoiceTaxes {
  vatCents: number;
  contributionCents: number;
  /** Ritenuta d'acconto: part of the document total the client does not pay. */
  ritenutaCents: number;
}

/**
 * VAT and contribution of the invoices in the filtered set, worked out from their lines
 * with the totals engine (one query for all the lines; `?1` is the bound date of the filters,
 * always present, which D1 requires to be used). An invoice without lines, for example one
 * imported from a file, is absent from the map: its VAT is unknown.
 */
async function loadTaxes(
  db: D1Database,
  rows: InvoiceRow[],
  where: string,
  binds: unknown[],
): Promise<Map<string, InvoiceTaxes>> {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const taxes = new Map<string, InvoiceTaxes>();
  if (byId.size === 0) return taxes;
  const { results } = await db
    .prepare(
      `SELECT l.invoice_id, l.description, l.note, l.quantity_milli, l.unit, l.unit_price_cents,
         l.vat_rate_bp, l.natura
       FROM invoice_lines l JOIN invoices i ON i.id = l.invoice_id
       WHERE ?1 IS NOT NULL ${where ? `AND ${where}` : ""} ORDER BY l.invoice_id, l.position`,
    )
    .bind(...binds)
    .all<{
      invoice_id: string;
      description: string;
      note: string | null;
      quantity_milli: number;
      unit: string | null;
      unit_price_cents: number;
      vat_rate_bp: number | null;
      natura: InvoiceRecord["lines"][number]["natura"];
    }>();
  const lines = new Map<string, InvoiceBody["lines"]>();
  for (const line of results) {
    const list = lines.get(line.invoice_id) ?? [];
    list.push({
      description: line.description,
      note: line.note ?? "",
      quantityMilli: line.quantity_milli,
      unit: line.unit,
      unitPriceCents: line.unit_price_cents,
      vatRateBp: line.vat_rate_bp,
      natura: line.natura,
    });
    lines.set(line.invoice_id, list);
  }
  for (const [id, row] of byId) {
    const own = lines.get(id);
    const data = invoiceDataSchema.safeParse(row.data ? JSON.parse(row.data) : null);
    if (!own || !data.success) continue;
    const totals = safeTotals({
      documentType: row.document_type,
      currency: row.currency,
      data: data.data,
      lines: own,
    });
    if (totals)
      taxes.set(id, {
        vatCents: totals.vatCents,
        contributionCents: totals.contributionCents,
        ritenutaCents: totals.ritenutaCents,
      });
  }
  return taxes;
}

/** Recap rules (spec section 6): credit notes subtract; rejected invoices count as not invoiced. */
function recapOf(rows: InvoiceRow[], taxes: Map<string, InvoiceTaxes>): InvoiceRecap {
  const by = new Map<string, CurrencyRecap>();
  const entry = (currency: string) => {
    let found = by.get(currency);
    if (!found) {
      found = {
        currency,
        invoicedCents: 0,
        vatCents: 0,
        contributionCents: 0,
        toCollectCents: 0,
        toSendCents: 0,
      };
      by.set(currency, found);
    }
    return found;
  };
  entry("EUR");
  let toSendCount = 0;
  let toCollectCount = 0;
  let unknownVatCount = 0;
  for (const row of rows) {
    const sign = row.document_type === "TD04" ? -1 : 1;
    const cents = sign * (row.total_cents ?? 0);
    const sums = entry(row.currency);
    if (row.state === "draft" || row.state === "planned") {
      toSendCount += 1;
      // Like the rows: what the client will pay, the total less the ritenuta.
      sums.toSendCents += cents - sign * (taxes.get(row.id)?.ritenutaCents ?? 0);
    } else if (FINALISED_STATES.includes(row.state)) {
      sums.invoicedCents += cents;
      const tax = taxes.get(row.id);
      if (!tax) unknownVatCount += 1;
      const vat = sign * (tax?.vatCents ?? 0);
      sums.vatCents += vat;
      sums.contributionCents += sign * (tax?.contributionCents ?? 0);
      if (row.payment_flag !== "paid") {
        // What the client will actually pay: the document total less the ritenuta it withholds.
        sums.toCollectCents += cents - sign * (tax?.ritenutaCents ?? 0);
        toCollectCount += 1;
      }
    }
  }
  const all = [...by.values()];
  return {
    count: rows.length,
    toSendCount,
    toCollectCount,
    unknownVatCount,
    byCurrency: [
      ...all.filter((sums) => sums.currency === "EUR"),
      ...all
        .filter((sums) => sums.currency !== "EUR")
        .sort((a, b) => a.currency.localeCompare(b.currency)),
    ],
  };
}

/** The stored raw form, or null when there is none or it is not readable. */
function parseEditorForm(text: string | null): unknown {
  if (text === null) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

type Extra = {
  reissuesInvoiceId?: string | null;
  editorForm?: string | null;
  /** The customer name of an invoice rebuilt from an import, shown until a client is chosen. */
  counterpartyName?: string | null;
};

/**
 * Insert statements for the lines of invoice `id`. `guarded` makes each one a no-op unless the
 * invoice row exists (the batch that creates it may have been skipped).
 */
function lineStatements(db: D1Database, id: string, lines: InvoiceBody["lines"], guarded = false) {
  return lines.map((line, index) =>
    db
      .prepare(
        `INSERT INTO invoice_lines
           (id, invoice_id, position, description, note, quantity_milli, unit, unit_price_cents, vat_rate_bp, natura)
         ${
           guarded
             ? "SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM invoices WHERE id = ?2)"
             : "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
         }`,
      )
      .bind(
        crypto.randomUUID(),
        id,
        index,
        line.description,
        line.note || null,
        line.quantityMilli,
        line.unit,
        line.unitPriceCents,
        line.vatRateBp,
        line.natura,
      ),
  );
}

function totalCents(body: InvoiceBody): number | null {
  return safeTotals(body)?.documentTotalCents ?? null;
}

/** Draft, or planned when the invoice date is still in the future (Europe/Rome). */
function openState(invoiceDate: string | null | undefined, now: Date): InvoiceState {
  return invoiceDate && invoiceDate > romeDateTime(now).date ? "planned" : "draft";
}

/** Creates a draft (or a planned invoice when its date is in the future). */
export async function createInvoice(
  db: D1Database,
  body: InvoiceBody,
  extra: Extra = {},
  now = new Date(),
): Promise<string> {
  const id = crypto.randomUUID();
  const state = openState(body.invoiceDate, now);
  await db.batch([
    db
      .prepare(
        `INSERT INTO invoices
           (id, document_type, state, state_rank, payment_flag, source, client_id, planned_date,
            due_date, currency, data, total_cents, linked_invoice_id,
            reissues_invoice_id, requested_number_int, editor_form, series_id, counterparty_name,
            created_at, updated_at)
         VALUES (?, ?, ?, ?, 'unpaid', 'app', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
                 COALESCE(?, (SELECT id FROM numbering_series WHERE is_default = 1)), ?, ?, ?)`,
      )
      .bind(
        id,
        body.documentType,
        state,
        rank(state),
        body.clientId,
        body.invoiceDate,
        body.dueDate,
        body.currency,
        JSON.stringify(body.data),
        totalCents(body),
        body.linkedInvoiceId,
        extra.reissuesInvoiceId ?? null,
        body.requestedNumber,
        extra.editorForm ?? null,
        body.seriesId,
        extra.counterpartyName ?? null,
        now.getTime(),
        now.getTime(),
      ),
    ...lineStatements(db, id, body.lines),
  ]);
  return id;
}

/**
 * Saves the content of an invoice. Draft and planned invoices change freely (the state follows
 * invoice date); a rejected one keeps its state, number and date. The first statement fails
 * on a constraint when the invoice stopped being editable meanwhile, so no line is touched.
 */
export async function updateInvoice(
  db: D1Database,
  id: string,
  body: InvoiceBody,
  now = new Date(),
  editorForm: string | null = null,
  importedNumber: string | null = null,
): Promise<void> {
  const current = await db
    .prepare("SELECT state, document_type, source FROM invoices WHERE id = ?")
    .bind(id)
    .first<{ state: InvoiceState; document_type: string; source: "app" | "imported" }>();
  if (!current) throw makeError("not_found");
  if (current.source === "imported") {
    return updateImported(db, id, body, now, editorForm, importedNumber);
  }
  if (current.state !== "draft" && current.state !== "planned" && current.state !== "rejected") {
    throw makeError("conflict", "invoice_locked");
  }
  if (current.state === "rejected" && current.document_type !== body.documentType) {
    throw makeError("conflict", "document_type_locked");
  }
  const free = current.state !== "rejected";
  const state: InvoiceState = free ? openState(body.invoiceDate, now) : "rejected";
  try {
    await db.batch([
      db
        .prepare(
          `UPDATE invoices SET state_rank = CASE
             WHEN state IN ('draft', 'planned', 'rejected') THEN state_rank ELSE NULL END
           WHERE id = ?`,
        )
        .bind(id),
      db
        .prepare(
          `UPDATE invoices SET document_type = ?2, state = CASE WHEN state = 'rejected' THEN state ELSE ?3 END,
             state_rank = CASE WHEN state = 'rejected' THEN state_rank ELSE ?4 END,
             client_id = ?5, planned_date = ?6, due_date = ?7, currency = ?8,
             data = ?9, total_cents = ?10, linked_invoice_id = ?11, updated_at = ?12,
             editor_form = ?15,
             requested_number_int = CASE WHEN number_int IS NULL THEN ?13 ELSE NULL END,
             series_id = CASE WHEN number_int IS NULL
               THEN COALESCE(?14, (SELECT id FROM numbering_series WHERE is_default = 1))
               ELSE series_id END
           WHERE id = ?1`,
        )
        .bind(
          id,
          body.documentType,
          state,
          rank(state),
          body.clientId,
          body.invoiceDate,
          body.dueDate,
          body.currency,
          JSON.stringify(body.data),
          totalCents(body),
          body.linkedInvoiceId,
          now.getTime(),
          body.requestedNumber,
          body.seriesId,
          editorForm,
        ),
      db.prepare("DELETE FROM invoice_lines WHERE invoice_id = ?").bind(id),
      ...lineStatements(db, id, body.lines),
    ]);
  } catch {
    throw makeError("conflict", "invoice_locked");
  }
}

/**
 * An imported invoice counts as already sent and can never be sent, numbered, released or reissued:
 * every such path calls this first. A missing invoice is left to the caller (not found).
 */
export async function refuseImported(db: D1Database, id: string): Promise<void> {
  const row = await db
    .prepare("SELECT source FROM invoices WHERE id = ?")
    .bind(id)
    .first<{ source: string }>();
  if (row?.source === "imported") throw makeError("conflict", "imported_invoice_never_sent");
}

/** Longest printed number (FatturaPA `Numero`, `String20Type`). */
const MAX_PRINTED_NUMBER = 20;

/**
 * Saves an edit of an imported (historic, already sent) invoice: everything the editor holds, but
 * never its state, rank, payment, transmissions, events or files, and it is never sent again. The
 * printed number is free text; its series and progressive come from `resolveImportedNumber`, its
 * year from the invoice date, and the unique index on series + year + progressive keeps holding
 * (a number held by another invoice is refused with `number_unavailable`). The totals are
 * recomputed from the lines when they can be (else the figures read from the file stay), and the
 * due date follows the payment terms when there are some (else the stored one stays).
 */
async function updateImported(
  db: D1Database,
  id: string,
  body: InvoiceBody,
  now: Date,
  editorForm: string | null,
  typedNumber: string | null,
): Promise<void> {
  const current = await db
    .prepare(
      "SELECT number_raw, series_id, issue_date FROM invoices WHERE id = ? AND source = 'imported'",
    )
    .bind(id)
    .first<{ number_raw: string | null; series_id: string; issue_date: string | null }>();
  if (!current) throw makeError("not_found");
  const printed = (typedNumber ?? "").trim() || current.number_raw || "";
  if (
    printed === "" ||
    // biome-ignore lint/suspicious/noControlCharactersInRegex: rejects control characters on purpose
    /[\u0000-\u001f\u007f]/.test(printed) ||
    (printed.length > MAX_PRINTED_NUMBER && printed !== current.number_raw)
  ) {
    throw makeError("bad_request", "number: invalid");
  }
  const date = body.invoiceDate ?? current.issue_date;
  if (!date) throw makeError("bad_request", "invoiceDate: required");
  const year = Number(date.slice(0, 4));
  const { results: seriesRows } = await db
    .prepare("SELECT id, prefix, suffix, is_default AS isDefault FROM numbering_series")
    .all<{ id: string; prefix: string | null; suffix: string | null; isDefault: number }>();
  const resolved = resolveImportedNumber(
    printed,
    body.seriesId ?? current.series_id,
    seriesRows.map((row) => ({ ...row, isDefault: row.isDefault === 1 })),
  );
  if (!resolved.seriesId) throw makeError("internal_error");
  if (resolved.progressive !== null) {
    const taken = await db
      .prepare(
        "SELECT 1 AS hit FROM invoices WHERE series_id = ? AND year = ? AND number_int = ? AND id <> ?",
      )
      .bind(resolved.seriesId, year, resolved.progressive, id)
      .first();
    if (taken) throw makeError("number_unavailable", "number: unavailable");
  }
  try {
    await db.batch([
      db
        .prepare(
          `UPDATE invoices SET document_type = ?2, client_id = ?3, planned_date = ?4, issue_date = ?4,
             year = ?5, number_raw = ?6, number_int = ?7, series_id = ?8,
             due_date = COALESCE(?9, due_date), currency = ?10, data = ?11,
             total_cents = COALESCE(?12, total_cents), linked_invoice_id = ?13, editor_form = ?14,
             updated_at = ?15
           WHERE id = ?1 AND source = 'imported'`,
        )
        .bind(
          id,
          body.documentType,
          body.clientId,
          date,
          year,
          printed,
          resolved.progressive,
          resolved.seriesId,
          body.dueDate,
          body.currency,
          JSON.stringify(body.data),
          totalCents(body),
          body.linkedInvoiceId,
          editorForm,
          now.getTime(),
        ),
      db.prepare("DELETE FROM invoice_lines WHERE invoice_id = ?").bind(id),
      ...lineStatements(db, id, body.lines),
    ]);
  } catch {
    // Another request took the number between the check and the update.
    throw makeError("number_unavailable", "number: unavailable");
  }
}

/**
 * Deletes an invoice that never got a number; a numbered one is kept for good. Its notifications
 * go with it.
 */
/**
 * Deletes an invoice that never left: an unnumbered draft or planned one, or one whose number is
 * reserved for a send that never reached the PEC (its number stays a gap). One guarded batch: the
 * dependent rows go first, each only while the invoice is still deletable.
 */
export async function deleteInvoice(db: D1Database, id: string): Promise<void> {
  const deletable = `id = ?1 AND source = 'app' AND (
    (state IN ('draft', 'planned') AND number_int IS NULL)
    OR (state = 'sending' AND number_int IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM transmissions t
                         WHERE t.invoice_id = invoices.id AND t.send_outcome <> 'none')))`;
  const guard = `EXISTS (SELECT 1 FROM invoices WHERE ${deletable})`;
  const dependents = [
    `DELETE FROM events WHERE (invoice_id = ?1 OR transmission_id IN
       (SELECT id FROM transmissions WHERE invoice_id = ?1)) AND ${guard}`,
    `DELETE FROM outbox WHERE invoice_id = ?1 AND ${guard}`,
    `DELETE FROM email_log WHERE invoice_id = ?1 AND ${guard}`,
    `DELETE FROM send_challenges WHERE invoice_id = ?1 AND ${guard}`,
    `DELETE FROM notifications WHERE invoice_id = ?1 AND ${guard}`,
    `DELETE FROM transmissions WHERE invoice_id = ?1 AND ${guard}`,
    `DELETE FROM files WHERE invoice_id = ?1 AND ${guard}`,
  ];
  const results = await db.batch([
    ...dependents.map((sql) => db.prepare(sql).bind(id)),
    db.prepare(`DELETE FROM invoices WHERE ${deletable}`).bind(id),
  ]);
  if ((results[results.length - 1]?.meta.changes ?? 0) > 0) return;
  const exists = await db.prepare("SELECT 1 AS hit FROM invoices WHERE id = ?").bind(id).first();
  throw exists ? makeError("conflict", "numbered_invoice_undeletable") : makeError("not_found");
}

/** The body of an existing invoice, ready to become a new one (it never inherits a number). */
export function recordToBody(record: InvoiceRecord): InvoiceBody {
  return {
    documentType: record.documentType,
    clientId: record.clientId,
    currency: record.currency,
    requestedNumber: null,
    seriesId: record.seriesId,
    invoiceDate: null,
    dueDate: null,
    linkedInvoiceId: record.linkedInvoiceId,
    lines: record.lines,
    // A new invoice follows the current bollo rule, never the stored "legacy" one.
    data: {
      ...record.data,
      bolloCharge: record.data.bolloCharge === "legacy" ? "client" : record.data.bolloCharge,
    },
  };
}

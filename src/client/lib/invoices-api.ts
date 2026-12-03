import type { InvoiceListScope, InvoiceRecord, InvoiceSummary } from "../../shared/invoice";
import type { DashboardStats, InvoiceFilters, InvoiceOverview } from "../../shared/invoice-filters";
import { api } from "./api";

export const invoicesQuery = (scope: InvoiceListScope) => ({
  queryKey: ["invoices", scope],
  queryFn: () => api<{ invoices: InvoiceSummary[] }>(`/api/invoices?scope=${scope}`),
});

/** Every invoice matching the filters, with the recap of that set (Invoices page). */
export const invoiceOverviewQuery = (filters: InvoiceFilters) => ({
  queryKey: ["invoices", "all", filters],
  queryFn: () => {
    const params = new URLSearchParams({ scope: "all" });
    for (const [key, value] of Object.entries(filters)) {
      if (value !== undefined) params.set(key, value);
    }
    return api<InvoiceOverview>(`/api/invoices?${params}`);
  },
});

/** Counts and invoiced totals of the Home top strip. */
export const dashboardQuery = {
  queryKey: ["invoices", "dashboard"],
  queryFn: () => api<DashboardStats>("/api/invoices/dashboard"),
};

export const invoiceQuery = (id: string) => ({
  queryKey: ["invoice", id],
  queryFn: () => api<{ invoice: InvoiceRecord }>(`/api/invoices/${id}`),
});

/**
 * The number proposed for a new invoice of the year in a series (the default series when none is
 * given): highest issued in that series (app and imported) + 1.
 */
export const nextNumberQuery = (year: number, seriesId: string | null = null) => ({
  queryKey: ["next-number", year, seriesId],
  queryFn: () =>
    api<{ year: number; series: string; next: number; lastIssueDate: string | null }>(
      `/api/invoices/next-number?year=${year}${seriesId ? `&series=${encodeURIComponent(seriesId)}` : ""}`,
    ),
});

const send = <T>(method: string, path: string, body?: unknown) =>
  api<T>(path, {
    method,
    ...(body === undefined
      ? {}
      : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  });

type One = { invoice: InvoiceRecord };

export const createInvoice = (body: unknown) => send<One>("POST", "/api/invoices", body);
export const updateInvoice = (id: string, body: unknown) =>
  send<One>("PUT", `/api/invoices/${id}`, body);
export const patchInvoice = (id: string, body: unknown) =>
  send<One>("PATCH", `/api/invoices/${id}`, body);
export const deleteInvoice = (id: string) => send<null>("DELETE", `/api/invoices/${id}`);
export const duplicateInvoice = (id: string) =>
  send<One>("POST", `/api/invoices/${id}/duplicate`, {});
export const createCreditNote = (id: string) =>
  send<One>("POST", `/api/invoices/${id}/credit-note`, {});
export const reissueInvoice = (id: string) => send<One>("POST", `/api/invoices/${id}/reissue`, {});
export const reopenInvoice = (id: string) => send<One>("POST", `/api/invoices/${id}/reopen`, {});
export const releaseNumber = (id: string) =>
  send<One>("POST", `/api/invoices/${id}/release-number`, {});

export interface TransmissionsInfo {
  attempts: {
    id: string;
    attempt: number;
    fileName: string;
    channel: "pec" | "manual";
    outcome: "none" | "complete" | "unknown";
    sdiPecAddress: string | null;
    hasXml: boolean;
    hasPdf: boolean;
    startedAt: number;
  }[];
  retry:
    | { allowed: true; mode: "same_attempt" | "new_attempt" }
    | { allowed: false; reason: string; retryAt?: number };
}

export const transmissionsQuery = (id: string) => ({
  queryKey: ["transmissions", id],
  queryFn: () => api<TransmissionsInfo>(`/api/invoices/${id}/transmissions`),
});

export interface Reservation {
  number: number;
  /** The printed number: series prefix + progressive + suffix. */
  numberText: string;
  year: number;
  issueDate: string;
  reused: boolean;
  transmission: { id: string; attempt: number; fileProgressive: number; fileName: string };
}

export const reserveNumber = (id: string) =>
  send<{ reservation: Reservation; invoice: InvoiceRecord }>(
    "POST",
    `/api/invoices/${id}/reserve-number`,
    {},
  );
export const newAttempt = (id: string) =>
  send<{ transmission: { id: string; attempt: number; fileName: string } }>(
    "POST",
    `/api/invoices/${id}/new-attempt`,
    {},
  );
export const uploadXml = (id: string, xml: Uint8Array) =>
  api<{ file: { sha256: string } }>(`/api/invoices/${id}/xml`, {
    method: "PUT",
    headers: { "Content-Type": "application/xml" },
    body: xml as BodyInit,
  });
export const requestSendChallenge = (id: string) =>
  send<{
    challengeId: string;
    options: unknown;
    passkeyAvailable: boolean;
    totpAvailable: boolean;
  }>("POST", `/api/invoices/${id}/send-challenge`, {});
/** Verifies the passkey or code; the send then spends the grant it records. */
export const authorizeSend = (id: string, answer: unknown) =>
  send<{ method: "passkey" | "totp" }>("POST", `/api/invoices/${id}/authorize`, { answer });
export const sendInvoice = (id: string) =>
  send<{ messageId: string; fileName: string; to: string }>("POST", `/api/invoices/${id}/send`, {});
/** Polls the mailbox now (the receipts of a send arrive within a minute). */
export const pollMailboxNow = () => send<{ ran: boolean }>("POST", "/api/jobs/poll", {});
export const manualHandedOver = (id: string) =>
  send<{ ok: true }>("POST", `/api/invoices/${id}/manual/handed-over`, {});
export const manualDelivered = (id: string) =>
  send<{ state: string }>("POST", `/api/invoices/${id}/manual/delivered`, {});

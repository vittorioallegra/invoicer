import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { romeDateTime } from "../../shared/cron";
import { formatDate, formatMoney, type UiLocale } from "../../shared/format";
import type { InvoiceListScope, InvoiceSummary } from "../../shared/invoice";
import { invoicesQuery } from "../lib/invoices-api";
import { Banner } from "./ui/banner";
import { Button } from "./ui/button";
import { ListSkeleton } from "./ui/skeleton";
import { CreditNoteBadge, ImportedBadge, StatusBadge } from "./ui/status-badge";

function useLocale(): UiLocale {
  const { i18n } = useTranslation();
  return i18n.language.startsWith("it") ? "it" : "en";
}

function Row({ invoice, extra }: { invoice: InvoiceSummary; extra?: ReactNode }) {
  const { t } = useTranslation();
  const locale = useLocale();
  const credit = invoice.documentType === "TD04";
  // The invoice date only (the issue date of a sent invoice is that same date, as in the XML).
  const date = invoice.issueDate ?? invoice.invoiceDate;
  const subtitle =
    [
      (invoice.number ?? invoice.requestedNumber)
        ? t("invoice.list.number", { number: invoice.number ?? invoice.requestedNumber })
        : null,
      date !== null ? formatDate(date, locale) : null,
    ]
      .filter(Boolean)
      .join(" · ") || null;
  // Same rule as the editor chip: finalised, not rejected, not a credit note.
  const payable =
    invoice.state !== "draft" &&
    invoice.state !== "planned" &&
    invoice.state !== "rejected" &&
    invoice.state !== "rejected_expired" &&
    !credit;
  // Still to send although its date has passed: yellow, like an overdue invoice.
  const lateToSend =
    (invoice.state === "draft" || invoice.state === "planned") &&
    invoice.invoiceDate !== null &&
    invoice.invoiceDate < romeDateTime(new Date()).date;
  // A credit note is shown negative.
  const money = (cents: number) => formatMoney(credit ? -cents : cents, locale, invoice.currency);
  return (
    <li className="flex flex-col">
      <Link
        to="/invoices/$invoiceId"
        params={{ invoiceId: invoice.id }}
        className="flex min-h-14 items-start gap-3 px-4 py-3 hover:bg-muted focus-visible:bg-muted focus-visible:outline-none"
      >
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium">
            {invoice.clientName ?? t("invoice.list.noClient")}
          </span>
          {subtitle ? (
            <span className="block text-sm text-muted-foreground">{subtitle}</span>
          ) : null}
          {invoice.state === "rejected" && invoice.rejectionDeadline !== null ? (
            <span className="block text-sm text-danger">
              {t("invoice.list.resendBy", {
                date: formatDate(new Date(invoice.rejectionDeadline), locale),
              })}
            </span>
          ) : null}
          <span className="mt-1 flex flex-wrap gap-1">
            {invoice.source === "imported" ? <ImportedBadge /> : null}
            {credit ? <CreditNoteBadge /> : null}
            <StatusBadge status={invoice.state} late={lateToSend} />
            {payable ? <StatusBadge status={invoice.paymentFlag} /> : null}
          </span>
        </span>
        <span className="flex flex-col items-end tabular-nums">
          <span className="font-medium">
            {invoice.totalCents === null
              ? "–"
              : money(invoice.totalCents - (invoice.ritenutaCents ?? 0))}
          </span>
          {invoice.totalCents !== null && invoice.vatCents ? (
            <span className="text-sm text-muted-foreground">
              {t("invoice.list.vat", { amount: money(invoice.vatCents) })}
            </span>
          ) : null}
        </span>
      </Link>
      {extra ? <div className="px-4 pb-3">{extra}</div> : null}
    </li>
  );
}

export interface InvoiceListProps {
  scope: InvoiceListScope;
  /** Rendered when the list is empty (a screen may show a richer empty state instead). */
  empty: ReactNode;
}

/** Minimal invoice list with its skeleton, empty and error states. */
export function InvoiceList({ scope, empty }: InvoiceListProps) {
  const { t } = useTranslation();
  const query = useQuery(invoicesQuery(scope));
  if (query.isPending) {
    return <ListSkeleton rows={3} />;
  }
  if (query.isError) {
    return (
      <Banner
        tone="danger"
        action={
          <Button size="sm" variant="secondary" onClick={() => void query.refetch()}>
            {t("common.retry")}
          </Button>
        }
      >
        {t("common.error")}
      </Banner>
    );
  }
  if (query.data.invoices.length === 0) return <>{empty}</>;
  return <InvoiceRows invoices={query.data.invoices} />;
}

/** The bordered rows of an already loaded list. */
export function InvoiceRows({ invoices }: { invoices: InvoiceSummary[] }) {
  return (
    <ul className="flex flex-col divide-y divide-border overflow-hidden rounded-card border border-border bg-surface">
      {invoices.map((invoice) => (
        <Row key={invoice.id} invoice={invoice} />
      ))}
    </ul>
  );
}

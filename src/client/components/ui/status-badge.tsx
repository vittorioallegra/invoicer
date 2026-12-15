import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { romeDateTime } from "../../../shared/cron";
import { formatDate, type UiLocale } from "../../../shared/format";
import type { InvoiceState, PaymentState } from "../../../shared/invoice-state";
import { isLateToSend, LATE_TO_SEND, STATUS_MAP, TONE_CLASSES } from "../../lib/status";
import { cn } from "../../lib/utils";

/** State pill: icon + text label + colour, so colour is never the only signal. */
export function StatusBadge({
  status,
  detail,
  invoiceDate,
  dueDate,
  className,
}: {
  status: InvoiceState | PaymentState;
  /** The invoice date of an invoice state: still to send with a past date turns the chip yellow. */
  invoiceDate?: string | null | undefined;
  /** The due date of an overdue invoice: the label says when it fell due (today, yesterday, or the date). */
  dueDate?: string | null | undefined;
  /** Extra context (for example the paid date): a tooltip, and read after the label. */
  detail?: string | undefined;
  className?: string;
}) {
  const { t, i18n } = useTranslation();
  const entry =
    invoiceDate !== undefined && isLateToSend(status as InvoiceState, invoiceDate)
      ? { ...STATUS_MAP[status], ...LATE_TO_SEND }
      : STATUS_MAP[status];
  const Icon = entry.icon;
  return (
    <span
      title={detail}
      className={cn(
        "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium",
        TONE_CLASSES[entry.tone],
        className,
      )}
    >
      <Icon aria-hidden className="size-3.5" />
      {status === "overdue" && dueDate
        ? overdueLabel(t, i18n.language.startsWith("it") ? "it" : "en", dueDate)
        : t(`status.${entry.label}`)}
      {detail ? <span className="sr-only">{`, ${detail}`}</span> : null}
    </span>
  );
}

/** Marks an invoice that was read from a file instead of being issued in the app. */
export function ImportedBadge({ className }: { className?: string }) {
  const { t } = useTranslation();
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-full border border-border bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground",
        className,
      )}
    >
      {t("import.badge")}
    </span>
  );
}

/** Marks a credit note (TD04) next to the invoice's name, like the other neutral chips. */
export function CreditNoteBadge({ className }: { className?: string }) {
  const { t } = useTranslation();
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-full border border-border bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground",
        className,
      )}
    >
      {t("received.docType.TD04")}
    </span>
  );
}

const DAY_MS = 86_400_000;

/** "Overdue today", "Overdue yesterday" or "Overdue on <date>", by the due date in Rome time. */
function overdueLabel(t: TFunction, locale: UiLocale, dueDate: string): string {
  const today = romeDateTime(new Date()).date;
  const days = Math.round(
    (Date.parse(`${today}T00:00:00Z`) - Date.parse(`${dueDate}T00:00:00Z`)) / DAY_MS,
  );
  if (days === 0) return t("status.overdueToday");
  if (days === 1) return t("status.overdueYesterday");
  return t("status.overdueOn", { date: formatDate(dueDate, locale) });
}

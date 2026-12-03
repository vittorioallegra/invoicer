import {
  Ban,
  CheckCheck,
  Circle,
  CircleCheck,
  CircleX,
  Clock,
  Loader,
  MailWarning,
  Send,
  TriangleAlert,
} from "lucide-react";
import type { ComponentType } from "react";
import { romeDateTime } from "../../shared/cron";
import type { InvoiceState, PaymentState } from "../../shared/invoice-state";

export type Tone = "neutral" | "info" | "success" | "warning" | "danger";

export interface StatusEntry {
  /** i18n key under `status.` */
  label: Exclude<InvoiceState, "draft" | "planned"> | PaymentState | "to_send";
  tone: Tone;
  /** The icon carries the meaning too: colour is never the only signal. */
  icon: ComponentType<{ className?: string; "aria-hidden"?: boolean }>;
}

/** The user sees no draft: a saved invoice that is not sent is "to send", planned or not. */
const TO_SEND: StatusEntry = { label: "to_send", tone: "neutral", icon: Clock };

/** Single source of truth for state label, colour and icon (spec section 3). */
export const STATUS_MAP: Record<InvoiceState | PaymentState, StatusEntry> = {
  draft: TO_SEND,
  planned: TO_SEND,
  sending: { label: "sending", tone: "info", icon: Loader },
  sent: { label: "sent", tone: "info", icon: Send },
  delivered: { label: "delivered", tone: "success", icon: CheckCheck },
  not_delivered: { label: "not_delivered", tone: "warning", icon: MailWarning },
  rejected: { label: "rejected", tone: "danger", icon: CircleX },
  rejected_expired: { label: "rejected_expired", tone: "danger", icon: Ban },
  paid: { label: "paid", tone: "success", icon: CircleCheck },
  unpaid: { label: "unpaid", tone: "neutral", icon: Circle },
  overdue: { label: "overdue", tone: "warning", icon: TriangleAlert },
};

/** "To send" with an invoice date already past: the same chip and icon, in the warning colour. */
export const LATE_TO_SEND = { tone: "warning" } as const;

/** Still to send although its invoice date has passed. The one rule for every place a state chip is shown. */
export function isLateToSend(state: InvoiceState, invoiceDate: string | null | undefined): boolean {
  return (
    (state === "draft" || state === "planned") &&
    !!invoiceDate &&
    invoiceDate < romeDateTime(new Date()).date
  );
}

export const TONE_CLASSES: Record<Tone, string> = {
  neutral: "bg-muted text-muted-foreground border-border",
  info: "bg-info-soft text-info border-info/30",
  success: "bg-success-soft text-success border-success/30",
  warning: "bg-warning-soft text-warning border-warning/30",
  danger: "bg-danger-soft text-danger border-danger/30",
};

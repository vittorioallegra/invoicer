import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Send } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { InvoiceRecord } from "../../shared/invoice";
import { courtesyEmailQuery } from "../lib/courtesy-email-api";
import {
  manualDelivered,
  manualHandedOver,
  reopenInvoice,
  transmissionsQuery,
} from "../lib/invoices-api";
import { useOnline } from "../lib/online";
import { SendError, SendSheet } from "./send-sheet";
import { Banner } from "./ui/banner";
import { Button } from "./ui/button";
import { toast } from "./ui/toast";

export interface InvoiceDetailProps {
  record: InvoiceRecord;
  clientName: string;
  totalLabel: string;
  /** The PEC can send: Send goes out by PEC; otherwise the owner uploads the XML on the website. */
  sendReady: boolean;
  /** Called once an invoice was taken back to a draft, before its data is reloaded. */
  onReopened?: () => void;
}

/**
 * What a numbered invoice still waits for, with the action that follows: a send that was not
 * completed or whose outcome is unknown, the SdI outcome, the manual AdE channel. It renders
 * nothing once the invoice is delivered or not delivered.
 */
export function InvoiceDetail({
  record,
  clientName,
  totalLabel,
  sendReady,
  onReopened,
}: InvoiceDetailProps) {
  const { t, i18n } = useTranslation();
  const online = useOnline();
  const queryClient = useQueryClient();
  const info = useQuery(transmissionsQuery(record.id));
  const [sendOpen, setSendOpen] = useState(false);

  const refresh = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["invoices"] }),
      queryClient.invalidateQueries({ queryKey: ["invoice", record.id] }),
      queryClient.invalidateQueries({ queryKey: ["transmissions", record.id] }),
    ]);
  };
  const handover = useMutation({
    mutationFn: () => manualHandedOver(record.id),
    onSuccess: refresh,
  });
  const delivered = useMutation({
    mutationFn: () => manualDelivered(record.id),
    onSuccess: refresh,
    onError: () => toast.error(t("common.error")),
  });
  const reopen = useMutation({
    mutationFn: () => reopenInvoice(record.id),
    onSuccess: async () => {
      onReopened?.();
      await refresh();
    },
    onError: () => toast.error(t("common.error")),
  });

  const attempts = info.data?.attempts ?? [];
  const latest = attempts.at(-1);
  const retry = info.data?.retry;
  const when = (ms: number) =>
    new Intl.DateTimeFormat(i18n.language, { dateStyle: "medium", timeStyle: "short" }).format(ms);
  const state = record.state;
  const manualSent = state === "sent" && latest?.channel === "manual";
  // The courtesy email already told the client: then "Delivered" has nothing left to add.
  const courtesy = useQuery({ ...courtesyEmailQuery(record.id), enabled: manualSent });
  const emailSent = courtesy.data?.log.some((entry) => entry.status === "sent") ?? false;

  if (state !== "sending" && state !== "sent" && state !== "rejected") return null;

  return (
    <div className="flex flex-col gap-3">
      {state === "sending" ? (
        <div className="flex flex-col gap-2">
          {latest?.outcome === "complete" ? (
            <Banner tone="info">{t("detail.waitingReceipt")}</Banner>
          ) : null}
          {latest?.outcome === "unknown" ? (
            <Banner tone="warning">
              <p>{t("detail.unknown")}</p>
              {retry && !retry.allowed && retry.reason === "quiet_period" && retry.retryAt ? (
                <p>{t("detail.retryAt", { when: when(retry.retryAt) })}</p>
              ) : null}
              {retry && !retry.allowed && retry.reason === "awaiting_poll" ? (
                <p>{t("detail.awaitingPoll")}</p>
              ) : null}
            </Banner>
          ) : null}
          {latest?.outcome === "unknown" && retry?.allowed ? (
            <div className="flex flex-wrap gap-3">
              <Button disabled={!online} onClick={() => setSendOpen(true)}>
                <Send aria-hidden />
                {t("detail.resendNew")}
              </Button>
            </div>
          ) : null}
          {latest?.outcome === "none" ? (
            <div className="flex flex-col gap-2">
              <div className="flex flex-wrap gap-3">
                {sendReady ? (
                  <Button disabled={!online} onClick={() => setSendOpen(true)}>
                    <Send aria-hidden />
                    {t("invoice.actions.send")}
                  </Button>
                ) : (
                  <Button
                    disabled={!online || handover.isPending}
                    onClick={() => handover.mutate()}
                  >
                    <Send aria-hidden />
                    {t("detail.manualHandedOver")}
                  </Button>
                )}
                <Button
                  variant="secondary"
                  disabled={!online || reopen.isPending}
                  onClick={() => reopen.mutate()}
                >
                  {t("invoice.actions.edit")}
                </Button>
              </div>
              {sendReady ? null : (
                <p className="text-sm text-muted-foreground">{t("detail.manualHint")}</p>
              )}
            </div>
          ) : null}
          {handover.isError ? <SendError error={handover.error} /> : null}
        </div>
      ) : null}

      {state === "sent" ? (
        <Banner tone="info">{t(manualSent ? "detail.manualWaiting" : "detail.waitingSdi")}</Banner>
      ) : null}

      {manualSent && !emailSent && courtesy.isFetched ? (
        <div className="flex flex-wrap gap-3">
          <Button
            variant="secondary"
            disabled={!online || delivered.isPending}
            onClick={() => delivered.mutate()}
          >
            {t("detail.markDelivered")}
          </Button>
        </div>
      ) : null}

      {state === "rejected" ? <Banner tone="warning">{t("detail.fixAndResend")}</Banner> : null}

      <SendSheet
        invoiceId={record.id}
        open={sendOpen}
        onOpenChange={setSendOpen}
        summary={{
          client: clientName,
          number: record.number ?? "",
          total: totalLabel,
        }}
        onSent={() => {
          setSendOpen(false);
          void refresh();
        }}
      />
    </div>
  );
}

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { InvoiceRecord } from "../../shared/invoice";
import { patchInvoice } from "../lib/invoices-api";
import { useOnline } from "../lib/online";
import { Button } from "./ui/button";
import { DatePicker } from "./ui/date-picker";
import { Field } from "./ui/field";
import { Sheet, SheetFooter } from "./ui/sheet";
import { toast } from "./ui/toast";

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * The payment dialog of a finalised invoice, opened from its actions menu: "Record payment" (the
 * payment date, today by default) while it is unpaid; "Edit payment" once paid, to change the date
 * or undo the payment.
 */
export function PaymentDialog({
  record,
  today,
  open,
  onOpenChange,
}: {
  record: InvoiceRecord;
  today: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  const online = useOnline();
  const queryClient = useQueryClient();
  const paid = record.paymentFlag === "paid";
  const stored = paid ? record.paidDate : null;
  const [date, setDate] = useState(stored ?? today);

  useEffect(() => {
    if (open) setDate(stored ?? today);
  }, [open, stored, today]);

  const save = useMutation({
    mutationFn: (undo: boolean) =>
      patchInvoice(
        record.id,
        undo ? { paymentFlag: "unpaid" } : { paymentFlag: "paid", paidDate: date },
      ),
    onSuccess: async (_data, undo) => {
      onOpenChange(false);
      await queryClient.invalidateQueries({ queryKey: ["invoices"] });
      await queryClient.invalidateQueries({ queryKey: ["invoice", record.id] });
      toast.success(
        t(undo ? "invoice.paid.undone" : paid ? "invoice.paid.updated" : "invoice.paid.recorded"),
      );
    },
    onError: () => toast.error(t("common.error")),
  });

  // A recorded payment is saved again only with another date.
  const valid = DATE_ONLY.test(date) && date !== stored;
  const busy = !online || save.isPending;
  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      side="responsive"
      title={t(paid ? "invoice.paid.edit" : "invoice.paid.recordTitle")}
    >
      <form
        noValidate
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (valid && !busy) save.mutate(false);
        }}
      >
        <Field label={t("invoice.paid.date")}>
          {(c) => <DatePicker {...c} value={date} onChange={(e) => setDate(e.target.value)} />}
        </Field>
        <SheetFooter>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            {t("common.cancel")}
          </Button>
          <div className="flex gap-2">
            {paid ? (
              <Button variant="destructive" disabled={busy} onClick={() => save.mutate(true)}>
                {t("invoice.paid.undo")}
              </Button>
            ) : null}
            <Button type="submit" disabled={busy || !valid}>
              {t("invoice.paid.save")}
            </Button>
          </div>
        </SheetFooter>
      </form>
    </Sheet>
  );
}

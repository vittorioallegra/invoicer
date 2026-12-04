import { Plus } from "lucide-react";
import { useTranslation } from "react-i18next";
import { PrimaryActionLink } from "./ui/primary-action";

/** The "New invoice" action of the Invoices page. */
export function NewInvoiceLink() {
  const { t } = useTranslation();
  return (
    <PrimaryActionLink to="/invoices/new" icon={<Plus aria-hidden />} label={t("nav.newInvoice")} />
  );
}

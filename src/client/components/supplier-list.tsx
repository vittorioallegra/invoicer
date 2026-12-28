import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Truck } from "lucide-react";
import { useTranslation } from "react-i18next";
import { formatDate, formatMoney, type UiLocale } from "../../shared/format";
import { supplierDirectory } from "../../shared/received-filters";
import { receivedListQuery } from "../lib/received-api";
import { useReadPending } from "../lib/use-read-pending";
import { Banner } from "./ui/banner";
import { Button } from "./ui/button";
import { EmptyState } from "./ui/empty-state";
import { ListSkeleton } from "./ui/skeleton";

/**
 * Who sent the received invoices. Nothing is stored or edited here: the list is derived from those
 * invoices, reading the ones still pending as the Received page does.
 */
export function SupplierList() {
  const { t, i18n } = useTranslation();
  const locale: UiLocale = i18n.language.startsWith("it") ? "it" : "en";
  const query = useQuery(receivedListQuery);
  const { reading, remaining } = useReadPending(query.data?.received);
  const suppliers = supplierDirectory(query.data?.received ?? []);
  return (
    <>
      {query.isPending ? <ListSkeleton /> : null}
      {query.isError ? (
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
      ) : null}
      {reading ? (
        <p role="status" className="text-sm text-muted-foreground">
          {t("received.list.readingCount", { count: remaining })}
        </p>
      ) : null}
      {query.data && suppliers.length === 0 && !reading ? (
        <EmptyState
          icon={Truck}
          title={t("pages.clients.suppliersEmptyTitle")}
          description={t("pages.clients.suppliersEmptyBody")}
        />
      ) : null}
      {suppliers.length > 0 ? (
        <ul className="flex flex-col divide-y divide-border overflow-hidden rounded-card border border-border bg-surface">
          {suppliers.map((supplier) => (
            <li key={supplier.key}>
              <Link
                to="/received"
                search={{ year: "all", supplier: supplier.key }}
                className="flex min-h-14 items-start gap-3 px-4 py-3 hover:bg-muted focus-visible:bg-muted focus-visible:outline-none"
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{supplier.name}</span>
                  {supplier.vat ? (
                    <span className="block text-sm text-muted-foreground">{supplier.vat}</span>
                  ) : null}
                  <span className="block text-sm text-muted-foreground">
                    {t("suppliers.invoices", { count: supplier.count })}
                    {supplier.lastIssueDate
                      ? ` · ${t("suppliers.last", { date: formatDate(supplier.lastIssueDate, locale) })}`
                      : null}
                  </span>
                </span>
                <span className="text-right font-medium tabular-nums">
                  {supplier.totals.map((total) => (
                    <span key={total.currency} className="block">
                      {formatMoney(total.cents, locale, total.currency)}
                    </span>
                  ))}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      ) : null}
    </>
  );
}

import { useQuery } from "@tanstack/react-query";
import { Link, useSearch } from "@tanstack/react-router";
import type { TFunction } from "i18next";
import { Plus, Users } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { type ClientRecord, clientKind } from "../../shared/client";
import { ClientSheet } from "../components/client-form";
import { Page } from "../components/page";
import { SupplierList } from "../components/supplier-list";
import { Banner } from "../components/ui/banner";
import { Button } from "../components/ui/button";
import { EmptyState } from "../components/ui/empty-state";
import { PrimaryActionButton } from "../components/ui/primary-action";
import { TabLinks, tabLinkClass } from "../components/ui/tab-links";
import { clientsQuery } from "../lib/clients-api";
import { countryName } from "../lib/countries";

/** "Italian company · 12345678903": kind and country, then the tax identifier when there is one. */
function clientSummary(client: ClientRecord, t: TFunction, language: string): string {
  const place = client.countryCode === "IT" ? "it" : "foreign";
  const label = t(`clients.summary.${clientKind(client.type)}_${place}`, {
    country: countryName(client.countryCode, language),
  });
  const id = client.vatNumber ?? client.taxCode ?? client.foreignTaxId;
  return id ? `${label} · ${id}` : label;
}

const TABS = ["clients", "suppliers"] as const;

/** Search params of `/contacts`: clients unless `tab=suppliers`. */
export function validateContactsSearch(search: Record<string, unknown>): { tab?: "suppliers" } {
  return search.tab === "suppliers" ? { tab: "suppliers" } : {};
}

export function ContactsPage() {
  const { t, i18n } = useTranslation();
  // `strict: false` hands back the raw search of the URL, so validate it again here.
  const search = validateContactsSearch(useSearch({ strict: false }) as Record<string, unknown>);
  const tab = search.tab ?? "clients";
  const query = useQuery(clientsQuery);
  const [editing, setEditing] = useState<ClientRecord | "new" | null>(null);

  const open = (value: ClientRecord | "new" | null) => setEditing(value);
  const clients = query.data?.clients ?? [];
  const current = editing && editing !== "new" ? editing : undefined;

  const addButton = (
    <Button onClick={() => open("new")}>
      <Plus aria-hidden />
      {t("clients.add")}
    </Button>
  );

  return (
    <Page
      title={t("pages.clients.title")}
      primary={
        tab === "clients" && clients.length > 0 ? (
          <PrimaryActionButton
            icon={<Plus aria-hidden />}
            label={t("clients.add")}
            onClick={() => open("new")}
          />
        ) : undefined
      }
    >
      <TabLinks label={t("pages.clients.title")}>
        {TABS.map((value) => (
          <Link
            key={value}
            to="/contacts"
            search={value === "suppliers" ? { tab: value } : {}}
            aria-current={value === tab ? "page" : undefined}
            className={tabLinkClass(value === tab)}
          >
            {t(`pages.clients.tabs.${value}`)}
          </Link>
        ))}
      </TabLinks>
      {tab === "suppliers" ? (
        <SupplierList />
      ) : (
        <>
          {query.isPending ? (
            <p role="status" className="text-sm text-muted-foreground">
              {t("common.loading")}
            </p>
          ) : null}
          {query.isError ? <Banner tone="danger">{t("common.error")}</Banner> : null}
          {query.data && clients.length === 0 ? (
            <EmptyState
              icon={Users}
              title={t("pages.clients.emptyTitle")}
              description={t("pages.clients.emptyBody")}
              action={addButton}
            />
          ) : null}
          {clients.length > 0 ? (
            <ul className="flex flex-col divide-y divide-border overflow-hidden rounded-card border border-border bg-surface">
              {clients.map((client) => (
                <li key={client.id}>
                  <button
                    type="button"
                    onClick={() => open(client)}
                    className="flex min-h-14 w-full flex-col items-start gap-0.5 px-4 py-3 text-left hover:bg-muted focus-visible:bg-muted focus-visible:outline-none"
                  >
                    <span className="font-medium">{client.name}</span>
                    <span className="text-sm text-muted-foreground">
                      {clientSummary(client, t, i18n.language)}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </>
      )}
      <ClientSheet
        open={editing !== null}
        onOpenChange={(value) => open(value ? (editing ?? "new") : null)}
        client={current}
        onSaved={() => open(null)}
        onDeleted={() => open(null)}
      />
    </Page>
  );
}

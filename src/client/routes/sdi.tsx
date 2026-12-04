import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Page } from "../components/page";
import { Banner } from "../components/ui/banner";
import { UnmatchedMessages } from "../components/unmatched-messages";
import { SETTINGS_BACK } from "../lib/back-links";
import { settingsQuery } from "../lib/settings-api";

/** The Exchange System (SdI): the PEC address invoices go to, then the messages that match no invoice. */
export function SdiPage() {
  const { t } = useTranslation();
  const query = useQuery(settingsQuery);
  return (
    <Page title={t("sdi.title")} back={SETTINGS_BACK}>
      <section className="space-y-1" aria-labelledby="sdi-address-title">
        <h2 id="sdi-address-title" className="text-base font-medium">
          {t("sdi.addressTitle")}
        </h2>
        <p className="text-sm text-muted-foreground">{t("sdi.addressHint")}</p>
        {query.isPending ? (
          <p role="status" className="text-sm text-muted-foreground">
            {t("common.loading")}
          </p>
        ) : null}
        {query.isError ? <Banner tone="danger">{t("common.error")}</Banner> : null}
        {query.data ? (
          <p className="select-text font-mono text-sm" data-testid="sdi-address">
            {query.data.pec.sdiAddress}
          </p>
        ) : null}
      </section>
      <UnmatchedMessages />
    </Page>
  );
}

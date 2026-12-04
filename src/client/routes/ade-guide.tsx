import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Page } from "../components/page";
import { Banner } from "../components/ui/banner";
import { Button } from "../components/ui/button";
import { toast } from "../components/ui/toast";
import { SETTINGS_BACK } from "../lib/back-links";
import { useOnline } from "../lib/online";
import { putJson, settingsQuery } from "../lib/settings-api";

const STEPS = ["portal", "register", "conservazione"] as const;

/** Static guide: what to do on the AdE portal. Done is confirmed by hand and stored server-side. */
export function AdeGuidePage() {
  const { t } = useTranslation();
  const online = useOnline();
  const queryClient = useQueryClient();
  const query = useQuery(settingsQuery);
  const mark = useMutation({
    mutationFn: (done: boolean) => putJson("/api/settings/ade-guide", { done }),
    onError: () => toast.error(t("common.error")),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["settings"] }),
        queryClient.invalidateQueries({ queryKey: ["onboarding"] }),
      ]);
    },
  });
  const done = query.data?.adeGuideDone ?? false;

  return (
    <Page title={t("ade.title")} back={SETTINGS_BACK}>
      <Banner tone="info" className="max-w-2xl">
        {t("ade.note")}
      </Banner>
      <p className="max-w-2xl text-sm text-muted-foreground">{t("ade.intro")}</p>
      <ol className="flex max-w-2xl list-decimal flex-col gap-4 pl-5">
        {STEPS.map((step) => (
          <li key={step} className="space-y-1">
            <h2 className="text-base font-medium">{t(`ade.steps.${step}.title`)}</h2>
            <p className="text-sm text-muted-foreground">{t(`ade.steps.${step}.body`)}</p>
          </li>
        ))}
      </ol>
      {query.data ? (
        <section className="max-w-2xl space-y-1">
          <h2 className="text-base font-medium">{t("ade.sdiTitle")}</h2>
          <p className="text-sm text-muted-foreground">{t("ade.sdiHint")}</p>
          <p className="font-mono text-sm" data-testid="sdi-address">
            {query.data.pec.sdiAddress}
          </p>
        </section>
      ) : null}
      {query.isError ? <Banner tone="danger">{t("common.error")}</Banner> : null}
      <Button
        className="w-fit"
        variant={done ? "secondary" : "default"}
        disabled={!online || query.isPending || mark.isPending}
        onClick={() => mark.mutate(!done)}
      >
        {done ? t("ade.undo") : t("ade.markDone")}
      </Button>
    </Page>
  );
}

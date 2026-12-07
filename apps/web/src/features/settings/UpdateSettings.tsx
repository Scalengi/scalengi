import { useCallback } from "react";
import type { ReactNode } from "react";
import { ExternalLink } from "lucide-react";
import { updateStatusSchema } from "@scalengi/contracts";
import type { ApiClient } from "../../shared/api.js";
import { useResource } from "../../shared/use-resource.js";
import { ErrorNotice, Loading } from "../../shared/ui.js";
import { SettingsCard } from "../../shared/settings-page/SettingsPage.js";
import { useI18n } from "../../shared/i18n/public.js";

/** Installed version and latest known release, for holders of updates.read. */
export function UpdateSettings({ api }: { api: ApiClient }) {
  const { t, formatDate } = useI18n();
  const load = useCallback(
    (signal: AbortSignal) =>
      api.request("/api/v1/system/updates", updateStatusSchema, { signal }),
    [api],
  );
  const { state, reload } = useResource(load);
  const card = (children: ReactNode) => (
    <SettingsCard
      id="settings-general-updates"
      title={t("settings.updates.title")}
      description={t("settings.updates.description")}
    >
      {children}
    </SettingsCard>
  );
  if (state.status === "loading") return card(<Loading />);
  if (state.status === "error")
    return card(<ErrorNotice error={state.error} retry={reload} />);
  const status = state.data;
  return card(
    <>
      <dl className="update-status">
        <dt>{t("settings.updates.installed")}</dt>
        <dd>{status.installed}</dd>
        <dt>{t("settings.updates.latest")}</dt>
        <dd>{status.latest ?? t("settings.updates.unknown")}</dd>
        {status.checks === "enabled" && (
          <>
            <dt>{t("settings.updates.checkedAt")}</dt>
            <dd>
              {status.checkedAt
                ? formatDate(status.checkedAt, {
                    dateStyle: "medium",
                    timeStyle: "short",
                  })
                : t("settings.updates.never")}
            </dd>
          </>
        )}
      </dl>
      <p role="status">
        {status.checks === "disabled"
          ? t("settings.updates.disabled")
          : status.updateAvailable && status.latest
            ? t("settings.updates.available", { version: status.latest })
            : status.latest
              ? t("settings.updates.upToDate")
              : null}
      </p>
      {status.updateAvailable && (
        <p className="update-links">
          {status.releaseUrl && (
            <a
              href={status.releaseUrl}
              target="_blank"
              rel="noopener noreferrer"
            >
              {t("notifications.release.notes")}
              <ExternalLink size={13} aria-hidden="true" />
            </a>
          )}
          {status.guideUrl && (
            <a href={status.guideUrl} target="_blank" rel="noopener noreferrer">
              {t("notifications.release.guide")}
              <ExternalLink size={13} aria-hidden="true" />
            </a>
          )}
        </p>
      )}
    </>,
  );
}

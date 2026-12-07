import { useCallback } from "react";
import type { ReactNode } from "react";
import {
  modelingGuidanceLibraries,
  modelingGuidanceSchema,
  type ModelingGuidance,
} from "@scalengi/contracts";
import type { ApiClient } from "../../shared/api.js";
import { useMutation, useResource } from "../../shared/use-resource.js";
import { ErrorNotice, Loading } from "../../shared/ui.js";
import {
  SettingRow,
  SettingsCard,
  SettingsForm,
} from "../../shared/settings-page/SettingsPage.js";
import { useI18n } from "../../shared/i18n/public.js";
const path = "/api/v1/organization/modeling-guidance";
/** One switch per library whose notation rules can refuse a link. */
export function ModelingGuidanceSettings({
  api,
  isAdmin,
  onSaved,
}: {
  api: ApiClient;
  isAdmin: boolean;
  onSaved: () => void;
}) {
  const { t } = useI18n();
  const load = useCallback(
    (signal: AbortSignal) =>
      api.request(path, modelingGuidanceSchema, { signal }),
    [api],
  );
  const { state, reload } = useResource(load, true);
  const mutation = useMutation(() => {
    reload();
    onSaved();
  });
  const card = (children: ReactNode) => (
    <SettingsCard
      title={t("settings.guidance.title")}
      description={
        isAdmin
          ? t("settings.guidance.description")
          : `${t("settings.guidance.description")} ${t("settings.guidance.adminOnly")}`
      }
    >
      {children}
    </SettingsCard>
  );
  if (state.status === "loading") return card(<Loading />);
  if (state.status === "error")
    return card(<ErrorNotice error={state.error} retry={reload} />);
  return card(
    <SettingsForm
      busy={mutation.busy}
      error={mutation.error}
      readOnly={!isAdmin}
      onSubmit={(event) => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        const body = Object.fromEntries(
          modelingGuidanceLibraries.map((id) => [id, form.get(id) === "on"]),
        ) as ModelingGuidance;
        void mutation.run(() =>
          api.request(path, modelingGuidanceSchema, { method: "PUT", body }),
        );
      }}
    >
      {modelingGuidanceLibraries.map((id) => (
        <SettingRow
          key={id}
          label={t(`settings.guidance.${id}`)}
          hint={t(`settings.guidance.${id}Hint`)}
          control={
            <input
              type="checkbox"
              role="switch"
              name={id}
              defaultChecked={state.data[id]}
            />
          }
        />
      ))}
      <p className="muted small">{t("settings.guidance.note")}</p>
    </SettingsForm>,
  );
}

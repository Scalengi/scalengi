import { useCallback } from "react";
import type { ReactNode } from "react";
import {
  responsibilityModes,
  responsibilityModeSchema,
  type ResponsibilityMode,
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
const path = "/api/v1/organization/responsibility-mode";
/** Who may be named responsible on diagram elements. */
export function ResponsibilityModeSettings({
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
      api.request(path, responsibilityModeSchema, { signal }),
    [api],
  );
  const { state, reload } = useResource(load, true);
  const mutation = useMutation(() => {
    reload();
    onSaved();
  });
  const card = (children: ReactNode) => (
    <SettingsCard
      title={t("settings.responsibilityMode.title")}
      description={
        isAdmin
          ? t("settings.responsibilityMode.description")
          : `${t("settings.responsibilityMode.description")} ${t("settings.responsibilityMode.adminOnly")}`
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
        const body = { mode: form.get("mode") as ResponsibilityMode };
        void mutation.run(() =>
          api.request(path, responsibilityModeSchema, {
            method: "PUT",
            body,
          }),
        );
      }}
    >
      <fieldset className="responsibility-mode-options">
        <legend className="sr-only">
          {t("settings.responsibilityMode.title")}
        </legend>
        {responsibilityModes.map((mode) => (
          <SettingRow
            key={mode}
            label={t(`settings.responsibilityMode.${mode}`)}
            hint={t(`settings.responsibilityMode.${mode}Hint`)}
            control={
              <input
                type="radio"
                name="mode"
                value={mode}
                defaultChecked={state.data.mode === mode}
              />
            }
          />
        ))}
      </fieldset>
      <p className="muted small">{t("settings.responsibilityMode.note")}</p>
    </SettingsForm>,
  );
}

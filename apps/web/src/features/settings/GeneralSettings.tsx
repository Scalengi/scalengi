import { okSchema } from "@scalengi/contracts";
import type { Workspace } from "@scalengi/contracts";
import type { ApiClient } from "../../shared/api.js";
import { useMutation } from "../../shared/use-resource.js";
import { Field, text } from "../../shared/ui.js";
import { useI18n } from "../../shared/i18n/public.js";
import {
  PageBar,
  SettingsCard,
  SettingsForm,
  SettingsSurface,
} from "../../shared/settings-page/SettingsPage.js";
import { CreateOrganization } from "../session/public.js";
import { BrandingSettings } from "./BrandingSettings.js";
import { ContentLanguageSettings } from "./ContentLanguageSettings.js";
import { LanguageSettings } from "./LanguageSettings.js";
import { UpdateSettings } from "./UpdateSettings.js";

/** Former sections and menu links that open Général at one of its cards. */
export const generalCards: Readonly<Record<string, string>> = {
  branding: "settings-general-branding",
  languages: "settings-general-languages",
  "content-languages": "settings-general-content-languages",
  updates: "settings-general-updates",
  "new-organization": "settings-general-create",
};

/**
 * Général: the organization as its members see the tool (name, languages,
 * branding), the installed version, and the creation of another organization.
 */
export function GeneralSettings({
  api,
  organization,
  canSettings,
  canReadUpdates,
  canCreateOrganization,
  onSaved,
}: {
  api: ApiClient;
  organization: Workspace["organizations"][number];
  canSettings: boolean;
  canReadUpdates: boolean;
  /** Instance administrators only. */
  canCreateOrganization: boolean;
  onSaved: () => void;
}) {
  const { t } = useI18n();
  const mutation = useMutation(onSaved);
  return (
    <SettingsSurface
      bar={<PageBar title={t("settings.sections.organization")} />}
    >
      <div className="settings-surface-body">
        <SettingsCard
          title={t("settings.organization.title")}
          description={
            canSettings
              ? undefined
              : t("settings.organization.managedByAdmins", {
                  name: organization.name,
                })
          }
        >
          <SettingsForm
            busy={mutation.busy}
            error={mutation.error}
            readOnly={!canSettings}
            onSubmit={(event) => {
              event.preventDefault();
              const name = text(event.currentTarget, "name");
              void mutation.run(() =>
                api.request("/api/v1/organization", okSchema, {
                  method: "PUT",
                  body: { name },
                }),
              );
            }}
          >
            <Field label={t("common.name")}>
              <input
                name="name"
                defaultValue={organization.name}
                required
                maxLength={120}
              />
            </Field>
          </SettingsForm>
        </SettingsCard>
        <LanguageSettings
          api={api}
          value={organization.languages}
          isAdmin={canSettings}
          onSaved={onSaved}
        />
        <ContentLanguageSettings
          api={api}
          value={organization.contentLanguages}
          isAdmin={canSettings}
          onSaved={onSaved}
        />
        <BrandingSettings api={api} isAdmin={canSettings} />
        {canReadUpdates && <UpdateSettings api={api} />}
        {canCreateOrganization && (
          <SettingsCard
            id={generalCards["new-organization"]}
            title={t("session.createTitle")}
            description={t("session.createDescription")}
          >
            <CreateOrganization api={api} onSuccess={onSaved} framed={false} />
          </SettingsCard>
        )}
      </div>
    </SettingsSurface>
  );
}

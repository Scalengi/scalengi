import { useState } from "react";
import {
  contentLanguagesSchema,
  supportedLocales,
  type ContentLanguages,
  type Locale,
} from "@scalengi/contracts";
import type { ApiClient } from "../../shared/api.js";
import { useMutation } from "../../shared/use-resource.js";
import { Field } from "../../shared/ui.js";
import {
  SettingRow,
  SettingsCard,
  SettingsForm,
} from "../../shared/settings-page/SettingsPage.js";
import { localeNames, useI18n } from "../../shared/i18n/public.js";

/**
 * Names and texts in several languages (ADR 0057), off by default: the language of what is
 * already entered, and those it is translated into.
 */
export function ContentLanguageSettings({
  api,
  value,
  isAdmin,
  onSaved,
}: {
  api: ApiClient;
  value: ContentLanguages;
  isAdmin: boolean;
  onSaved: () => void;
}) {
  const { t } = useI18n();
  const mutation = useMutation(onSaved);
  const [draft, setDraft] = useState(value);
  const chosen = draft.languages.filter((item) => item !== draft.reference);
  return (
    <SettingsCard
      id="settings-general-content-languages"
      title={t("settings.contentLanguages.title")}
      description={t("settings.contentLanguages.description")}
    >
      <SettingsForm
        busy={mutation.busy}
        error={mutation.error}
        readOnly={!isAdmin}
        onReset={() => setDraft(value)}
        onSubmit={(event) => {
          event.preventDefault();
          void mutation.run(() =>
            api.request(
              "/api/v1/organization/content-languages",
              contentLanguagesSchema,
              { method: "PUT", body: { ...draft, languages: chosen } },
            ),
          );
        }}
      >
        <SettingRow
          label={t("settings.contentLanguages.enabled")}
          hint={t("settings.contentLanguages.enabledHint")}
          control={
            <input
              type="checkbox"
              role="switch"
              name="enabled"
              checked={draft.enabled}
              onChange={(event) =>
                setDraft({ ...draft, enabled: event.currentTarget.checked })
              }
            />
          }
        />
        {draft.enabled && (
          <div className="content-language-choices">
            <Field
              label={t("settings.contentLanguages.reference")}
              hint={t("settings.contentLanguages.referenceHint")}
            >
              <select
                name="reference"
                value={draft.reference}
                onChange={(event) =>
                  setDraft({
                    ...draft,
                    reference: event.target.value as Locale,
                  })
                }
              >
                {supportedLocales.map((locale) => (
                  <option key={locale} value={locale} lang={locale}>
                    {localeNames[locale]}
                  </option>
                ))}
              </select>
            </Field>
            <fieldset className="choices language-choices">
              <legend>{t("settings.contentLanguages.languages")}</legend>
              {supportedLocales
                .filter((locale) => locale !== draft.reference)
                .map((locale) => (
                  <label key={locale} lang={locale}>
                    <input
                      type="checkbox"
                      name="languages"
                      value={locale}
                      checked={chosen.includes(locale)}
                      // The option needs one language: the last one stays.
                      required={!chosen.length}
                      onChange={(event) =>
                        setDraft({
                          ...draft,
                          languages: supportedLocales.filter((item) =>
                            item === locale
                              ? event.currentTarget.checked
                              : chosen.includes(item),
                          ),
                        })
                      }
                    />
                    {localeNames[locale]}
                  </label>
                ))}
            </fieldset>
          </div>
        )}
      </SettingsForm>
    </SettingsCard>
  );
}

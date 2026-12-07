import { useState } from "react";
import {
  languageSettingsSchema,
  supportedLocales,
  type LanguageSettings as Languages,
  type Locale,
} from "@scalengi/contracts";
import type { ApiClient } from "../../shared/api.js";
import { useMutation } from "../../shared/use-resource.js";
import { Field } from "../../shared/ui.js";
import {
  SettingsCard,
  SettingsForm,
} from "../../shared/settings-page/SettingsPage.js";
import { localeNames, useI18n } from "../../shared/i18n/public.js";

/** Languages offered by the organization (ADR 0033); members read it, administrators change it. */
export function LanguageSettings({
  api,
  value,
  isAdmin,
  onSaved,
}: {
  api: ApiClient;
  value: Languages;
  isAdmin: boolean;
  onSaved: () => void;
}) {
  const { t } = useI18n();
  const mutation = useMutation(onSaved);
  const [available, setAvailable] = useState<readonly Locale[]>(
    value.available,
  );
  const [defaultLocale, setDefaultLocale] = useState<Locale>(value.default);
  function toggle(locale: Locale, checked: boolean) {
    // Keep the shipped order; the last language and the default cannot be removed.
    const next = supportedLocales.filter((item) =>
      item === locale ? checked : available.includes(item),
    );
    if (!next.length) return;
    setAvailable(next);
    if (!next.includes(defaultLocale)) setDefaultLocale(next[0] ?? "fr");
  }
  return (
    <SettingsCard
      id="settings-general-languages"
      title={t("settings.languages.title")}
      description={
        isAdmin
          ? t("settings.languages.description")
          : `${t("settings.languages.description")} ${t("settings.languages.adminOnly")}`
      }
    >
      <SettingsForm
        busy={mutation.busy}
        error={mutation.error}
        readOnly={!isAdmin}
        onReset={() => {
          setAvailable(value.available);
          setDefaultLocale(value.default);
        }}
        onSubmit={(event) => {
          event.preventDefault();
          void mutation.run(() =>
            api.request(
              "/api/v1/organization/languages",
              languageSettingsSchema,
              {
                method: "PUT",
                body: { available, default: defaultLocale },
              },
            ),
          );
        }}
      >
        <fieldset className="choices language-choices">
          <legend>{t("settings.languages.available")}</legend>
          {supportedLocales.map((locale) => {
            const only = available.length === 1 && available[0] === locale;
            return (
              <label key={locale} lang={locale}>
                <input
                  type="checkbox"
                  name="available"
                  value={locale}
                  checked={available.includes(locale)}
                  disabled={only}
                  title={only ? t("settings.languages.atLeastOne") : undefined}
                  onChange={(event) =>
                    toggle(locale, event.currentTarget.checked)
                  }
                />
                {localeNames[locale]}
              </label>
            );
          })}
        </fieldset>
        <Field
          label={t("settings.languages.default")}
          hint={t("settings.languages.defaultHint")}
        >
          <select
            name="default"
            value={defaultLocale}
            onChange={(event) => setDefaultLocale(event.target.value as Locale)}
          >
            {available.map((locale) => (
              <option key={locale} value={locale} lang={locale}>
                {localeNames[locale]}
              </option>
            ))}
          </select>
        </Field>
      </SettingsForm>
    </SettingsCard>
  );
}

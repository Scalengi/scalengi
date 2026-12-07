import {
  organizationModulesSchema,
  type OrganizationModules,
} from "@scalengi/contracts";
import type { ApiClient } from "../../shared/api.js";
import { useState } from "react";
import { useMutation } from "../../shared/use-resource.js";
import {
  PageBar,
  SettingRow,
  SettingsCard,
  SettingsForm,
  SettingsSurface,
} from "../../shared/settings-page/SettingsPage.js";
import { localize, useI18n, type I18n } from "../../shared/i18n/public.js";
import {
  describedExtensions,
  installedExtensionIds,
  moduleTexts,
} from "../../extensions/public.js";
const coreModules = ["inventory", "feedback"] as const;
// Separately distributed extensions describe themselves; the Core names none of them.
const modules = (t: I18n["t"], locale: string) => [
  ...describedExtensions().map((extension) => {
    const texts = moduleTexts(extension.id);
    return [
      extension.id,
      texts ? localize(texts.title, locale) : extension.title,
      texts ? localize(texts.description, locale) : extension.description,
    ] as const;
  }),
  ...coreModules.map(
    (id) =>
      [
        id,
        t(`settings.modules.${id}`),
        t(`settings.modules.${id}Description`),
      ] as const,
  ),
];
export function ModulesSettings({
  api,
  value,
  onSaved,
}: {
  api: ApiClient;
  value: OrganizationModules;
  onSaved: () => void;
}) {
  const { t, locale } = useI18n();
  const [draft, setDraft] = useState<Readonly<Record<string, boolean>>>({});
  const mutation = useMutation(() => {
    setDraft({});
    onSaved();
  });
  const shown = modules(t, locale).filter(([id]) =>
    installedExtensionIds.has(id),
  );
  const changes = shown.filter(
    ([id]) => draft[id] !== undefined && draft[id] !== value[id],
  );
  return (
    <SettingsSurface bar={<PageBar title={t("settings.sections.modules")} />}>
      <div className="settings-surface-body">
        <SettingsCard
          title={t("settings.modules.title")}
          description={`${t("settings.modules.description")} ${t("settings.modules.modelingAlwaysOn")}`}
        >
          <SettingsForm
            busy={mutation.busy}
            error={mutation.error}
            dirty={changes.length > 0}
            onReset={() => setDraft({})}
            onSubmit={(event) => {
              event.preventDefault();
              void mutation.run(async () => {
                for (const [id] of changes)
                  await api.request(
                    "/api/v1/organization/modules",
                    organizationModulesSchema,
                    {
                      method: "PUT",
                      body: { module: id, enabled: draft[id] ?? value[id] },
                    },
                  );
              });
            }}
          >
            <div className="module-settings-list">
              {shown.map(([id, label, description]) => {
                const enabled = draft[id] ?? value[id];
                return (
                  <SettingRow
                    key={id}
                    label={label}
                    hint={description}
                    status={
                      enabled
                        ? t("settings.modules.enabled")
                        : t("settings.modules.disabled")
                    }
                    control={
                      <input
                        type="checkbox"
                        role="switch"
                        aria-label={label}
                        checked={enabled}
                        onChange={(event) => {
                          const next = event.currentTarget.checked;
                          setDraft((previous) => ({ ...previous, [id]: next }));
                        }}
                      />
                    }
                  />
                );
              })}
            </div>
          </SettingsForm>
        </SettingsCard>
      </div>
    </SettingsSurface>
  );
}

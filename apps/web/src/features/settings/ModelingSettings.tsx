import type { ApiClient } from "../../shared/api.js";
import { useI18n } from "../../shared/i18n/public.js";
import {
  PageBar,
  SettingsSurface,
} from "../../shared/settings-page/SettingsPage.js";
import { ModelingGuidanceSettings } from "./ModelingGuidanceSettings.js";
import { ResponsibilityModeSettings } from "./ResponsibilityModeSettings.js";

/** Modélisation: the rules the diagrams of the whole organization follow. */
export function ModelingSettings({
  api,
  canSettings,
  onSaved,
}: {
  api: ApiClient;
  canSettings: boolean;
  onSaved: () => void;
}) {
  const { t } = useI18n();
  return (
    <SettingsSurface bar={<PageBar title={t("settings.sections.modeling")} />}>
      <div className="settings-surface-body">
        <ModelingGuidanceSettings
          api={api}
          isAdmin={canSettings}
          onSaved={onSaved}
        />
        <ResponsibilityModeSettings
          api={api}
          isAdmin={canSettings}
          onSaved={onSaved}
        />
      </div>
    </SettingsSurface>
  );
}

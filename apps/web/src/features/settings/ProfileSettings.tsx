import { useState } from "react";
import { Sun, Moon, Monitor, KeyRound, Check, Palette } from "lucide-react";
import { identitySessionSchema, preferencesSchema } from "@scalengi/contracts";
import type { Workspace, Preferences } from "@scalengi/contracts";
import type { ApiClient } from "../../shared/api.js";
import { useMutation } from "../../shared/use-resource.js";
import { Panel, Form, Field, Button, Modal } from "../../shared/ui.js";
import { localeNames, useI18n } from "../../shared/i18n/public.js";
import { SsoAccountLink } from "./SsoAccountLink.js";
import { AccountSessions } from "./AccountSessions.js";
import { AccountSecondFactor } from "./SecondFactorSettings.js";
const colors = [
  "zinc",
  "red",
  "orange",
  "green",
  "blue",
  "yellow",
  "violet",
] as const;
export function ProfileSettings({
  api,
  workspace,
  onSaved,
}: {
  api: ApiClient;
  workspace: Workspace;
  onSaved: () => void;
}) {
  const { t } = useI18n();
  // The display name is managed in Settings › Users.
  const preferences = useMutation(onSaved);
  const organization = workspace.organizations.find(
    (item) => item.id === api.organizationId,
  );
  const [locale, setLocale] = useState(workspace.preferences.locale);
  // A stored choice stays listed even when the organization stops offering it.
  const locales = [
    ...new Set([
      ...(organization?.languages.available ?? []),
      ...(locale === "organization" ? [] : [locale]),
    ]),
  ];
  const [passwordOpen, setPasswordOpen] = useState(false);
  const [theme, setTheme] = useState(workspace.preferences.theme);
  const [motion, setMotion] = useState(workspace.preferences.motion);
  const [color, setColor] = useState(workspace.preferences.themeColor);
  return (
    <div className="profile-settings">
      <div className="profile-identity">
        <span className="avatar avatar-large">
          {workspace.user.displayName
            .split(" ")
            .map((w) => w[0])
            .slice(0, 2)
            .join("")}
        </span>
        <strong>{workspace.user.displayName}</strong>
        <small>{workspace.user.email}</small>
        <Button className="ghost" onClick={() => setPasswordOpen(true)}>
          <KeyRound size={14} />
          {t("account.changePassword")}
        </Button>
      </div>
      <Panel title={t("account.appearance")}>
        <Form
          busy={preferences.busy}
          error={preferences.error}
          onSubmit={(e) => {
            e.preventDefault();
            const form = new FormData(e.currentTarget);
            const showMinimap = form.get("showMinimap") === "on";
            const alignmentGuides = form.get("alignmentGuides") === "on";
            // Favourites are saved from the diagram palette: leaving them out
            // keeps the stored list (the server retains omitted keys).
            const current: Partial<typeof workspace.preferences> = {
              ...workspace.preferences,
            };
            delete current.favoriteShapeIds;
            void preferences.run(() =>
              api.request("/api/v1/preferences", preferencesSchema, {
                method: "PUT",
                body: {
                  ...current,
                  theme,
                  density: "comfortable",
                  themeColor: color,
                  showMinimap,
                  alignmentGuides,
                  motion,
                  locale,
                },
              }),
            );
          }}
        >
          <fieldset className="theme-choices">
            <legend className="sr-only">{t("account.theme")}</legend>
            {(
              [
                { id: "light", icon: Sun },
                { id: "dark", icon: Moon },
                { id: "system", icon: Monitor },
              ] as const
            ).map((choice) => (
              <Button
                key={choice.id}
                aria-pressed={theme === choice.id}
                onClick={() => setTheme(choice.id)}
              >
                <choice.icon size={24} />
                {t(`account.${choice.id}`)}
              </Button>
            ))}
          </fieldset>
          <fieldset className="color-choices">
            <legend>
              <Palette size={15} />
              {t("account.colorTheme")}
            </legend>
            <div>
              {colors.map((choice) => (
                <Button
                  key={choice}
                  className={`color-choice color-${choice}`}
                  aria-label={t("account.color", {
                    color: t(`account.colors.${choice}`),
                  })}
                  title={t(`account.colors.${choice}`)}
                  aria-pressed={color === choice}
                  onClick={() => setColor(choice)}
                >
                  <span>{color === choice && <Check size={13} />}</span>
                </Button>
              ))}
            </div>
          </fieldset>
          <Field label={t("account.language")} hint={t("account.languageHint")}>
            <select
              name="locale"
              value={locale}
              onChange={(event) =>
                setLocale(event.target.value as Preferences["locale"])
              }
            >
              <option value="organization">
                {t("account.organizationLanguage", {
                  language:
                    localeNames[organization?.languages.default ?? "fr"],
                })}
              </option>
              {locales.map((item) => (
                <option key={item} value={item} lang={item}>
                  {localeNames[item]}
                </option>
              ))}
            </select>
          </Field>
          <Field label={t("account.motion")} hint={t("account.motionHint")}>
            <select
              name="motion"
              value={motion}
              onChange={(event) =>
                setMotion(event.target.value as Preferences["motion"])
              }
            >
              <option value="full">{t("account.motionFull")}</option>
              <option value="system">{t("account.motionSystem")}</option>
              <option value="reduced">{t("account.motionReduced")}</option>
            </select>
          </Field>
          <label className="module-settings-row minimap-preference">
            <span>
              <strong>{t("account.minimap")}</strong>
              <small>{t("account.minimapHint")}</small>
            </span>
            <input
              type="checkbox"
              role="switch"
              name="showMinimap"
              defaultChecked={workspace.preferences.showMinimap}
            />
          </label>
          <label className="module-settings-row minimap-preference">
            <span>
              <strong>{t("account.alignmentGuides")}</strong>
              <small>{t("account.alignmentGuidesHint")}</small>
            </span>
            <input
              type="checkbox"
              role="switch"
              name="alignmentGuides"
              defaultChecked={workspace.preferences.alignmentGuides}
            />
          </label>
        </Form>
      </Panel>
      <SsoAccountLink api={api} />
      <AccountSecondFactor api={api} />
      <AccountSessions api={api} />
      {passwordOpen && (
        <PasswordSettings
          api={api}
          onSaved={onSaved}
          onClose={() => setPasswordOpen(false)}
        />
      )}
    </div>
  );
}
function PasswordSettings({
  api,
  onSaved,
  onClose,
}: {
  api: ApiClient;
  onSaved: () => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const mutation = useMutation(onSaved);
  return (
    <Modal title={t("account.changePassword")} onClose={onClose}>
      <Form
        busy={mutation.busy}
        error={mutation.error}
        label={t("account.changePassword")}
        onCancel={onClose}
        onSubmit={(e) => {
          e.preventDefault();
          const values = new FormData(e.currentTarget);
          void mutation.run(() =>
            api.request("/api/auth/password", identitySessionSchema, {
              method: "POST",
              body: {
                currentPassword: String(values.get("current") ?? ""),
                newPassword: String(values.get("new") ?? ""),
              },
            }),
          );
        }}
      >
        <Field label={t("account.currentPassword")}>
          <input
            type="password"
            name="current"
            autoComplete="current-password"
            required
          />
        </Field>
        <Field
          label={t("account.newPassword")}
          hint={t("account.newPasswordHint")}
        >
          <input
            type="password"
            name="new"
            autoComplete="new-password"
            required
            minLength={12}
            maxLength={1024}
          />
        </Field>
      </Form>
    </Modal>
  );
}

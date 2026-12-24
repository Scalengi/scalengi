import { useCallback, useState } from "react";
import {
  adminOidcSettingsSchema,
  type OidcSettings,
} from "@scalengi/contracts";
import type { ApiClient } from "../../shared/api.js";
import { useMutation, useResource } from "../../shared/use-resource.js";
import { ErrorNotice, Field, Loading } from "../../shared/ui.js";
import { useI18n } from "../../shared/i18n/public.js";
import {
  PageBar,
  SettingsCard,
  SettingsForm,
  SettingsSurface,
} from "../../shared/settings-page/SettingsPage.js";
import { SsoAccountLink } from "./SsoAccountLink.js";
import { SecondFactorRequirement } from "./SecondFactorSettings.js";
import { InstanceAdmins, SsoProvisioning } from "./InstanceAccessSettings.js";

/**
 * Authentication: the sign-in provider, then linking one's own account; then
 * the instance administrators and the role of new single sign-on accounts.
 */
export function AuthenticationSettings({
  api,
  userId,
}: {
  api: ApiClient;
  userId: string;
}) {
  const { t } = useI18n();
  const load = useCallback(
    (signal: AbortSignal) =>
      api.request("/api/admin/settings/oidc", adminOidcSettingsSchema, {
        signal,
      }),
    [api],
  );
  const { state, reload } = useResource(load);
  /** Bumped by cancel: the form starts again from the saved settings. */
  const [resets, setResets] = useState(0);
  return (
    <SettingsSurface
      bar={<PageBar title={t("settings.admin.sections.authentication")} />}
    >
      <div className="settings-surface-body">
        {state.status === "loading" ? (
          <Loading />
        ) : state.status === "error" ? (
          <ErrorNotice error={state.error} retry={reload} />
        ) : (
          <>
            <OidcForm
              key={`${JSON.stringify(state.data)}:${resets}`}
              api={api}
              initial={state.data}
              onSaved={reload}
              onReset={() => setResets((count) => count + 1)}
            />
            {state.data.enabled && <SsoAccountLink api={api} />}
            <SecondFactorRequirement api={api} />
            <InstanceAdmins api={api} userId={userId} />
            <SsoProvisioning api={api} />
          </>
        )}
      </div>
    </SettingsSurface>
  );
}

function OidcForm({
  api,
  initial,
  onSaved,
  onReset,
}: {
  api: ApiClient;
  initial: OidcSettings & { clientSecretConfigured: boolean };
  onSaved: () => void;
  onReset: () => void;
}) {
  const { t } = useI18n();
  const callback = `${location.origin}/api/auth/oidc/callback`;
  const existingTenant = initial.issuerUrl.match(
    /^https:\/\/login\.microsoftonline\.com\/([0-9a-f-]{36})\/v2\.0$/i,
  )?.[1];
  const [provider, setProvider] = useState<"entra" | "generic">(
    existingTenant || !initial.issuerUrl ? "entra" : "generic",
  );
  const [tenant, setTenant] = useState(existingTenant ?? "");
  const [settings, setSettings] = useState<OidcSettings>({
    enabled: initial.enabled,
    providerName:
      initial.providerName ||
      (existingTenant || !initial.issuerUrl ? "Microsoft Entra ID" : ""),
    issuerUrl: initial.issuerUrl,
    clientId: initial.clientId,
    redirectUrl: callback,
    allowedDomains: initial.allowedDomains,
    allowAnyDomain: initial.allowAnyDomain,
    jitProvisioning: initial.jitProvisioning,
    localLoginEnabled: initial.localLoginEnabled,
    requireVerifiedEmail: initial.requireVerifiedEmail,
    bootstrapAdminEmail: initial.bootstrapAdminEmail,
    endSessionUrl: initial.endSessionUrl,
  });
  const [domains, setDomains] = useState(settings.allowedDomains.join(", "));
  const [saved, setSaved] = useState(false);
  const mutation = useMutation(() => {
    setSaved(true);
    onSaved();
  });
  const toggle = (
    key: "enabled" | "jitProvisioning" | "localLoginEnabled",
    value: boolean,
  ) => setSettings((previous) => ({ ...previous, [key]: value }));
  return (
    <SettingsCard
      title={t("authentication.title")}
      description={t("authentication.scope")}
    >
      <p>
        {initial.clientSecretConfigured
          ? t("authentication.secretReady")
          : t("authentication.secretMissing")}
      </p>
      {saved && <p role="status">{t("authentication.saved")}</p>}
      <SettingsForm
        busy={mutation.busy}
        error={mutation.error}
        onReset={onReset}
        onSubmit={(event) => {
          event.preventDefault();
          void mutation.run(() =>
            api.request("/api/admin/settings/oidc", adminOidcSettingsSchema, {
              method: "PATCH",
              timeoutMs: 45000,
              body: {
                ...settings,
                allowedDomains: domains.split(/[,\s]+/).filter(Boolean),
              },
            }),
          );
        }}
      >
        <Field label={t("authentication.providerType")}>
          <select
            name="providerKind"
            value={provider}
            onChange={(event) => {
              const next = event.target.value === "entra" ? "entra" : "generic";
              setProvider(next);
              setSettings({
                ...settings,
                providerName:
                  next === "entra"
                    ? "Microsoft Entra ID"
                    : settings.providerName,
                issuerUrl:
                  next === "entra" && tenant
                    ? `https://login.microsoftonline.com/${tenant.toLowerCase()}/v2.0`
                    : "",
                requireVerifiedEmail: next !== "entra",
              });
            }}
          >
            <option value="entra">{t("authentication.entra")}</option>
            <option value="generic">{t("authentication.generic")}</option>
          </select>
        </Field>
        {provider === "entra" && (
          <Field label={t("authentication.tenant")}>
            <input
              name="tenantId"
              value={tenant}
              required={settings.enabled}
              pattern="[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}"
              maxLength={36}
              onChange={(event) => {
                const value = event.target.value.trim();
                setTenant(value);
                setSettings({
                  ...settings,
                  issuerUrl: value
                    ? `https://login.microsoftonline.com/${value.toLowerCase()}/v2.0`
                    : "",
                  requireVerifiedEmail: false,
                  providerName:
                    settings.providerName === initial.providerName &&
                    !initial.enabled
                      ? "Microsoft Entra ID"
                      : settings.providerName,
                });
              }}
            />
          </Field>
        )}
        {provider === "entra" && (
          <p className="muted small">{t("authentication.entraHint")}</p>
        )}
        <label className="check-field">
          <input
            type="checkbox"
            name="ssoEnabled"
            checked={settings.enabled}
            disabled={!initial.clientSecretConfigured}
            onChange={(event) => toggle("enabled", event.target.checked)}
          />
          <span>{t("authentication.enabled")}</span>
        </label>
        <div className="authentication-fields">
          {provider === "generic" && (
            <Field label={t("authentication.providerName")}>
              <input
                name="providerName"
                value={settings.providerName}
                required
                maxLength={100}
                onChange={(event) =>
                  setSettings({ ...settings, providerName: event.target.value })
                }
              />
            </Field>
          )}
          {provider === "generic" && (
            <Field label={t("authentication.issuer")}>
              <input
                name="issuerUrl"
                type="url"
                value={settings.issuerUrl}
                required={settings.enabled}
                maxLength={2048}
                onChange={(event) =>
                  setSettings({ ...settings, issuerUrl: event.target.value })
                }
              />
            </Field>
          )}
          <Field label={t("authentication.clientId")}>
            <input
              name="clientId"
              value={settings.clientId}
              required={settings.enabled}
              maxLength={512}
              onChange={(event) =>
                setSettings({ ...settings, clientId: event.target.value })
              }
            />
          </Field>
          <Field label={t("authentication.callback")}>
            <input name="redirectUrl" value={callback} readOnly />
          </Field>
        </div>
        {provider === "entra" && settings.issuerUrl && (
          <p className="muted small" data-derived-issuer>
            {t("authentication.issuerDerived", { issuer: settings.issuerUrl })}
          </p>
        )}
        <p className="muted small">{t("authentication.callbackHint")}</p>
        <details
          className="authentication-advanced"
          open={
            initial.allowedDomains.length > 0 ||
            Boolean(initial.bootstrapAdminEmail) ||
            !initial.localLoginEnabled
          }
        >
          <summary>{t("authentication.advanced")}</summary>
          <div className="authentication-fields">
            <Field label={t("authentication.domains")}>
              <input
                name="allowedDomains"
                value={domains}
                maxLength={25500}
                onChange={(event) => setDomains(event.target.value)}
              />
            </Field>
            <Field label={t("authentication.bootstrapAdmin")}>
              <input
                name="bootstrapAdminEmail"
                type="email"
                value={settings.bootstrapAdminEmail ?? ""}
                maxLength={254}
                onChange={(event) =>
                  setSettings({
                    ...settings,
                    bootstrapAdminEmail: event.target.value || null,
                  })
                }
              />
            </Field>
          </div>
          <p className="muted small">
            {provider === "entra"
              ? t("authentication.entraIdentity")
              : t("authentication.verifiedEmail")}
          </p>
          <label className="check-field">
            <input
              type="checkbox"
              name="jitProvisioning"
              checked={settings.jitProvisioning}
              onChange={(event) =>
                toggle("jitProvisioning", event.target.checked)
              }
            />
            <span>{t("authentication.jit")}</span>
          </label>
          <p className="muted small">{t("authentication.jitHint")}</p>
          <label className="check-field">
            <input
              type="checkbox"
              name="localLoginEnabled"
              checked={settings.localLoginEnabled}
              onChange={(event) =>
                toggle("localLoginEnabled", event.target.checked)
              }
            />
            <span>{t("authentication.localLogin")}</span>
          </label>
          <p className="muted small">{t("authentication.localHint")}</p>
        </details>
      </SettingsForm>
    </SettingsCard>
  );
}

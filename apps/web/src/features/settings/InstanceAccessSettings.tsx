import { useCallback, useState } from "react";
import {
  accessRolesResponseSchema,
  instanceAdminSchema,
  instanceAdminsSchema,
  ssoProvisioningSchema,
} from "@scalengi/contracts";
import type { ApiClient } from "../../shared/api.js";
import { useMutation, useResource } from "../../shared/use-resource.js";
import { Button, ErrorNotice, Field } from "../../shared/ui.js";
import { useI18n } from "../../shared/i18n/public.js";
import {
  SettingsCard,
  SettingsForm,
} from "../../shared/settings-page/SettingsPage.js";
import { useAccessRoleName } from "./AccessRolesSettings.js";

/**
 * Instance administrators, named from the members of this
 * organization. Only an instance administrator sees and changes the list; nobody removes
 * themself, and the last one stays.
 */
export function InstanceAdmins({
  api,
  userId,
}: {
  api: ApiClient;
  userId: string;
}) {
  const { t } = useI18n();
  const load = useCallback(
    (signal: AbortSignal) =>
      api.request("/api/v1/instance/admins", instanceAdminsSchema, { signal }),
    [api],
  );
  const { state, reload } = useResource(load);
  const mutation = useMutation(reload);
  const [candidate, setCandidate] = useState("");
  if (state.status !== "ready" || !state.data.canManage) return null;
  const change = (id: string, admin: boolean) =>
    void mutation.run(() =>
      api.request(`/api/v1/instance/admins/${id}`, instanceAdminSchema, {
        method: "PUT",
        body: { admin },
      }),
    );
  return (
    <SettingsCard
      id="instance-admins"
      title={t("authentication.instanceAdmins.title")}
      description={t("authentication.instanceAdmins.hint")}
    >
      <ul className="instance-admins">
        {state.data.admins.map((account) => (
          <li key={account.id}>
            <span>
              <strong>{account.displayName}</strong>
              <small className="muted">{account.email}</small>
            </span>
            {account.id === userId ? (
              <small className="muted">
                {t("authentication.instanceAdmins.you")}
              </small>
            ) : (
              <Button
                className="ghost"
                disabled={mutation.busy || state.data.admins.length < 2}
                onClick={() => change(account.id, false)}
              >
                {t("authentication.instanceAdmins.revoke")}
              </Button>
            )}
          </li>
        ))}
      </ul>
      {state.data.candidates.length > 0 && (
        // An immediate action, not a setting saved with the page.
        <div className="instance-admin-grant">
          <Field label={t("authentication.instanceAdmins.candidate")}>
            <select
              name="instanceAdminCandidate"
              value={candidate}
              onChange={(event) => setCandidate(event.target.value)}
            >
              <option value="">
                {t("authentication.instanceAdmins.choose")}
              </option>
              {state.data.candidates.map((account) => (
                <option key={account.id} value={account.id}>
                  {account.displayName} ({account.email})
                </option>
              ))}
            </select>
          </Field>
          <Button
            disabled={mutation.busy || !candidate}
            onClick={() => {
              change(candidate, true);
              setCandidate("");
            }}
          >
            {t("authentication.instanceAdmins.grant")}
          </Button>
        </div>
      )}
      {mutation.error !== null && <ErrorNotice error={mutation.error} />}
    </SettingsCard>
  );
}

/**
 * The access role given to an account created by its first single
 * sign-on, in this organization. Lecteur unless an instance administrator chooses
 * another; never the administrator role.
 */
export function SsoProvisioning({ api }: { api: ApiClient }) {
  const { t } = useI18n();
  const roleName = useAccessRoleName();
  const load = useCallback(
    async (signal: AbortSignal) => {
      const settings = await api.request(
        "/api/v1/instance/sso-provisioning",
        ssoProvisioningSchema,
        { signal },
      );
      const roles = settings.canManage
        ? await api.request("/api/v1/access-roles", accessRolesResponseSchema, {
            signal,
          })
        : null;
      return { settings, roles: roles?.roles ?? [] };
    },
    [api],
  );
  const { state, reload } = useResource(load);
  const mutation = useMutation(reload);
  const [choice, setChoice] = useState<string | null>(null);
  if (state.status !== "ready" || !state.data.settings.canManage) return null;
  const { settings, roles } = state.data;
  const viewer = roles.find((role) => role.systemKey === "viewer");
  const saved =
    (settings.current ? settings.accessRoleId : null) ?? viewer?.id ?? "";
  const value = choice ?? saved;
  const choose = (role: string) =>
    mutation.run(async () => {
      await api.request(
        "/api/v1/instance/sso-provisioning",
        ssoProvisioningSchema,
        {
          method: "PUT",
          body: { accessRoleId: role === viewer?.id ? null : role },
        },
      );
      setChoice(null);
    });
  // Choosing this organization is a deliberate action: the page's shared Save never
  // moves where new accounts land.
  return (
    <SettingsCard
      id="sso-provisioning"
      title={t("authentication.ssoProvisioning.title")}
      description={t("authentication.ssoProvisioning.hint")}
    >
      {!settings.current && (
        <p className="muted">
          {settings.organizationId !== null &&
            `${t("authentication.ssoProvisioning.elsewhere")} `}
          <Button disabled={mutation.busy} onClick={() => void choose(value)}>
            {t("authentication.ssoProvisioning.choose")}
          </Button>
        </p>
      )}
      <SettingsForm
        busy={mutation.busy}
        error={mutation.error}
        dirty={value !== saved}
        onReset={() => setChoice(null)}
        label={t("authentication.ssoProvisioning.save")}
        onSubmit={(event) => {
          event.preventDefault();
          void choose(value);
        }}
      >
        <Field label={t("authentication.ssoProvisioning.role")}>
          <select
            name="ssoAccessRole"
            value={value}
            onChange={(event) => setChoice(event.target.value)}
          >
            {roles
              .filter((role) => role.systemKey !== "admin")
              .map((role) => (
                <option key={role.id} value={role.id}>
                  {roleName(role)}
                </option>
              ))}
          </select>
        </Field>
      </SettingsForm>
    </SettingsCard>
  );
}

import { useCallback, useState } from "react";
import {
  authorizationRedirectSchema,
  identityAdministrationSchema,
} from "@scalengi/contracts";
import type { ApiClient } from "../../shared/api.js";
import { useMutation, useResource } from "../../shared/use-resource.js";
import { Field } from "../../shared/ui.js";
import {
  SettingsCard,
  SettingsForm,
} from "../../shared/settings-page/SettingsPage.js";
import { useI18n } from "../../shared/i18n/public.js";

/** Link only the current account, after local reauthentication and a full IdP flow. */
export function SsoAccountLink({ api }: { api: ApiClient }) {
  const { t } = useI18n();
  const [password, setPassword] = useState("");
  const load = useCallback(
    (signal: AbortSignal) =>
      api.request("/api/auth/administration", identityAdministrationSchema, {
        signal,
      }),
    [api],
  );
  const { state } = useResource(load);
  const mutation = useMutation(() => {});
  if (state.status !== "ready" || !state.data.canLinkSso) return null;
  return (
    <SettingsCard
      title={t("authentication.linkTitle")}
      description={t("authentication.linkHint")}
    >
      <SettingsForm
        busy={mutation.busy}
        error={mutation.error}
        dirty={password !== ""}
        onReset={() => setPassword("")}
        label={t("authentication.linkAction")}
        onSubmit={(event) => {
          event.preventDefault();
          void mutation.run(async () => {
            const target = await api.request(
              "/api/auth/oidc/link",
              authorizationRedirectSchema,
              {
                method: "POST",
                body: { currentPassword: password },
              },
            );
            setPassword("");
            location.assign(target.authorizationUrl);
          });
        }}
      >
        <Field label={t("authentication.currentPassword")}>
          <input
            type="password"
            name="ssoCurrentPassword"
            value={password}
            autoComplete="current-password"
            required
            maxLength={128}
            onChange={(event) => setPassword(event.target.value)}
          />
        </Field>
      </SettingsForm>
    </SettingsCard>
  );
}

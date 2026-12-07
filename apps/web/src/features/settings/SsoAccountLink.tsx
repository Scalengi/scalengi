import { useCallback, useState } from "react";
import {
  authorizationRedirectSchema,
  identityAdministrationSchema,
} from "@scalengi/contracts";
import type { ApiClient } from "../../shared/api.js";
import { useMutation, useResource } from "../../shared/use-resource.js";
import { Button, ErrorNotice, Field } from "../../shared/ui.js";
import { SettingsCard } from "../../shared/settings-page/SettingsPage.js";
import { useI18n } from "../../shared/i18n/public.js";

/**
 * Link only the current account, after local reauthentication and a full IdP flow.
 * Linking is an action, not a setting: it has its own button and stays out of the
 * page's shared save bar.
 */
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
      <form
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
        <fieldset disabled={mutation.busy}>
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
        </fieldset>
        {mutation.error != null && <ErrorNotice error={mutation.error} />}
        <div className="save-bar">
          <Button
            type="submit"
            className="primary"
            disabled={mutation.busy || password === ""}
          >
            {t("authentication.linkAction")}
          </Button>
        </div>
      </form>
    </SettingsCard>
  );
}

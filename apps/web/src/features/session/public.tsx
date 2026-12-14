import { useCallback, useId, useState } from "react";
import {
  authenticationConfigSchema,
  identityAdministrationSchema,
  identitySessionSchema,
  idResponseSchema,
} from "@scalengi/contracts";
import type { ApiClient } from "../../shared/api.js";
import { useMutation, useResource } from "../../shared/use-resource.js";
import { ErrorNotice, Form, Field, Loading, Panel } from "../../shared/ui.js";
import { useI18n } from "../../shared/i18n/public.js";
/**
 * Sign-in is refused at any address but the configured one. Say so before the
 * person types a password, with both addresses.
 */
export function AddressNotice({
  opened,
  configured,
}: {
  opened: string;
  configured: string | null;
}) {
  const { t } = useI18n();
  if (!configured || configured === opened) return null;
  return (
    <div role="alert" className="notice error">
      <p>{t("session.addressMismatch", { opened, configured })}</p>
      <a href={configured}>{t("session.openAddress", { configured })}</a>
    </div>
  );
}
export function Login({
  api,
  onSuccess,
  publicOrigin,
}: {
  api: ApiClient;
  onSuccess: () => void;
  publicOrigin: string | null;
}) {
  const { t } = useI18n();
  const mutation = useMutation(onSuccess);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const load = useCallback(
    (signal: AbortSignal) =>
      api.request("/api/auth/oidc/config", authenticationConfigSchema, {
        signal,
      }),
    [api],
  );
  const { state, reload } = useResource(load);
  if (state.status === "loading") return <Loading />;
  if (state.status === "error")
    return <ErrorNotice error={state.error} retry={reload} />;
  return (
    <div className="login">
      <Panel title={t("session.title")}>
        <AddressNotice opened={location.origin} configured={publicOrigin} />
        {new URLSearchParams(location.search).has("ssoError") && (
          <p role="alert">{t("authentication.ssoError")}</p>
        )}
        {state.data.enabled && (
          <a className="button primary login-sso" href="/api/auth/oidc/start">
            {t("authentication.signIn", {
              provider: state.data.providerName ?? "",
            })}
          </a>
        )}
        {state.data.localLoginEnabled && (
          <Form
            busy={mutation.busy}
            error={mutation.error}
            label={t("session.submit")}
            onSubmit={(e) => {
              e.preventDefault();
              void mutation.run(async () => {
                await api.request("/api/auth/login", identitySessionSchema, {
                  method: "POST",
                  body: { email, password },
                });
                setPassword("");
              });
            }}
          >
            <Field label={t("session.email")}>
              <input
                autoComplete="username"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
              />
            </Field>
            <Field label={t("session.password")}>
              <input
                autoComplete="current-password"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
              />
            </Field>
          </Form>
        )}
      </Panel>
      <p className="muted small">{t("session.operatorAccounts")}</p>
    </div>
  );
}
/**
 * Screen of a signed-in account with no organization. Only an instance administrator
 * creates organizations; anyone else waits to be added.
 */
export function NoOrganization({
  api,
  onSuccess,
}: {
  api: ApiClient;
  onSuccess: () => void;
}) {
  const { t } = useI18n();
  const load = useCallback(
    (signal: AbortSignal) =>
      api.request("/api/auth/administration", identityAdministrationSchema, {
        signal,
      }),
    [api],
  );
  const access = useResource(load);
  if (access.state.status === "loading") return <Loading />;
  if (access.state.status === "ready" && access.state.data.canManageIdentity)
    return <CreateOrganization api={api} onSuccess={onSuccess} />;
  return <p className="muted">{t("session.noOrganization")}</p>;
}
/** Starting content of a new organization: empty by default. */
const startingContents = ["empty", "enterprise", "demo"] as const;
type StartingContent = (typeof startingContents)[number];
export function CreateOrganization({
  api,
  onSuccess,
  framed = true,
}: {
  api: ApiClient;
  onSuccess: () => void;
  /** False inside a settings card, which gives the title and the sentence. */
  framed?: boolean;
}) {
  const { t, locale } = useI18n();
  const [name, setName] = useState("");
  const [start, setStart] = useState<StartingContent>("empty");
  const mutation = useMutation(onSuccess);
  const choiceName = useId();
  const form = (
    <Form
      busy={mutation.busy}
      error={mutation.error}
      label={t("session.createSubmit")}
      onSubmit={(e) => {
        e.preventDefault();
        void mutation.run(() =>
          api.request("/api/v1/organizations", idResponseSchema, {
            method: "POST",
            // The organization starts in the creator's language, its initial data too.
            // Demo data always comes with the enterprise metamodel.
            body: {
              name,
              locale,
              metamodel: start === "empty" ? "empty" : "enterprise",
              demo: start === "demo",
            },
          }),
        );
      }}
    >
      <Field label={t("session.organizationName")}>
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          required
          maxLength={120}
        />
      </Field>
      <fieldset className="choice-cards">
        <legend>{t("session.start.legend")}</legend>
        {startingContents.map((option) => (
          <label key={option} className="choice-card">
            <input
              type="radio"
              name={choiceName}
              value={option}
              checked={start === option}
              onChange={() => setStart(option)}
            />
            <span>
              <strong>{t(`session.start.${option}`)}</strong>
              <small>{t(`session.start.${option}Hint`)}</small>
            </span>
          </label>
        ))}
      </fieldset>
    </Form>
  );
  if (!framed) return form;
  return (
    <Panel title={t("session.createTitle")}>
      <p>{t("session.createDescription")}</p>
      {form}
    </Panel>
  );
}
/**
 * An account whose password an administrator set changes
 * it before anything else. The core API refuses every other request until then.
 */
export function ForcedPasswordChange({
  api,
  name,
  onSuccess,
}: {
  api: ApiClient;
  name: string;
  onSuccess: () => void;
}) {
  const { t } = useI18n();
  const mutation = useMutation(onSuccess);
  const [mismatch, setMismatch] = useState(false);
  return (
    <div className="login">
      <Panel title={t("session.forcedTitle")}>
        <p>{t("session.forcedIntro", { name })}</p>
        <Form
          busy={mutation.busy}
          error={mutation.error}
          label={t("session.forcedSubmit")}
          onSubmit={(e) => {
            e.preventDefault();
            const values = new FormData(e.currentTarget);
            const next = String(values.get("new") ?? "");
            const confirmed = next === String(values.get("confirm") ?? "");
            setMismatch(!confirmed);
            if (!confirmed) return;
            void mutation.run(() =>
              api.request("/api/auth/password", identitySessionSchema, {
                method: "POST",
                body: {
                  currentPassword: String(values.get("current") ?? ""),
                  newPassword: next,
                },
              }),
            );
          }}
        >
          <Field label={t("session.forcedCurrent")}>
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
              maxLength={128}
            />
          </Field>
          <Field label={t("session.forcedConfirm")}>
            <input
              type="password"
              name="confirm"
              autoComplete="new-password"
              required
              minLength={12}
              maxLength={128}
            />
          </Field>
          {mismatch && <p role="alert">{t("session.forcedMismatch")}</p>}
        </Form>
      </Panel>
      <form
        className="login-signout"
        onSubmit={(e) => {
          e.preventDefault();
          void api
            .request(
              "/api/auth/logout",
              { parse: () => null },
              { method: "POST", body: {} },
            )
            .finally(onSuccess);
        }}
      >
        <button type="submit" className="ghost">
          {t("session.forcedSignOut")}
        </button>
      </form>
    </div>
  );
}

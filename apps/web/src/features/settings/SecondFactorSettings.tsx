import { useCallback, useState } from "react";
import { RefreshCw, ShieldCheck, ShieldOff, Smartphone } from "lucide-react";
import {
  recoveryCodesSchema,
  secondFactorRequirements,
  secondFactorSettingSchema,
  secondFactorStatusSchema,
  type SecondFactorSetting,
} from "@scalengi/contracts";
import type { ApiClient } from "../../shared/api.js";
import { useMutation, useResource } from "../../shared/use-resource.js";
import {
  Button,
  ErrorNotice,
  Field,
  Form,
  InlineConfirm,
  Loading,
  Modal,
} from "../../shared/ui.js";
import {
  SettingsCard,
  SettingsForm,
} from "../../shared/settings-page/SettingsPage.js";
import { useI18n } from "../../shared/i18n/public.js";
import {
  ConfirmationFields,
  confirmationOf,
  RecoveryCodes,
  SecondFactorSetup,
} from "../session/public.js";

const settingPath = "/api/admin/settings/second-factor";

/** The second factor of one's own account, in Mon compte (ADR 0063). */
export function AccountSecondFactor({ api }: { api: ApiClient }) {
  const { t, formatDate } = useI18n();
  const load = useCallback(
    (signal: AbortSignal) =>
      api.request("/api/auth/second-factor", secondFactorStatusSchema, {
        signal,
      }),
    [api],
  );
  const { state, reload } = useResource(load, true);
  const [open, setOpen] = useState<"setup" | "renew" | "disable" | null>(null);
  const [codes, setCodes] = useState<readonly string[] | null>(null);
  const mutation = useMutation(reload);
  const close = () => {
    setOpen(null);
    setCodes(null);
    reload();
  };
  // Single sign-on keeps the second factor of its provider.
  if (state.status === "ready" && !state.data.applicable) return null;
  const status = state.status === "ready" ? state.data : null;
  return (
    <SettingsCard
      id="account-second-factor"
      title={t("secondFactor.title")}
      description={t("secondFactor.hint")}
    >
      {state.status === "loading" ? (
        <Loading />
      ) : state.status === "error" ? (
        <ErrorNotice error={state.error} retry={reload} />
      ) : (
        status && (
          <>
            <p role="status">
              {status.enabled && status.enabledAt
                ? t("secondFactor.on", {
                    date: formatDate(status.enabledAt, { dateStyle: "long" }),
                  })
                : status.available
                  ? t("secondFactor.off")
                  : t("secondFactor.unavailable")}
            </p>
            {status.enabled && (
              <p className={status.recoveryCodesLeft < 3 ? "" : "muted"}>
                {t("secondFactor.recovery.left", {
                  count: status.recoveryCodesLeft,
                })}
              </p>
            )}
            {status.required && (
              <p className="muted small">{t("secondFactor.required")}</p>
            )}
            <div className="save-bar">
              {status.enabled ? (
                <>
                  <Button onClick={() => setOpen("setup")}>
                    <Smartphone size={14} />
                    {t("secondFactor.replace")}
                  </Button>
                  <Button onClick={() => setOpen("renew")}>
                    <RefreshCw size={14} />
                    {t("secondFactor.recovery.renew")}
                  </Button>
                  {!status.required && (
                    <Button onClick={() => setOpen("disable")}>
                      <ShieldOff size={14} />
                      {t("secondFactor.disable")}
                    </Button>
                  )}
                </>
              ) : (
                <Button
                  disabled={!status.available}
                  onClick={() => setOpen("setup")}
                >
                  <ShieldCheck size={14} />
                  {t("secondFactor.enable")}
                </Button>
              )}
            </div>
            {open === "setup" && (
              <Modal
                title={t(
                  status.enabled
                    ? "secondFactor.replace"
                    : "secondFactor.enable",
                )}
                onClose={close}
              >
                <SecondFactorSetup
                  api={api}
                  replacing={status.enabled}
                  onDone={close}
                  onCancel={close}
                />
              </Modal>
            )}
            {(open === "renew" || open === "disable") && (
              <Modal
                title={t(
                  open === "renew"
                    ? "secondFactor.recovery.renew"
                    : "secondFactor.disable",
                )}
                onClose={close}
              >
                {codes ? (
                  <RecoveryCodes codes={codes} onDone={close} />
                ) : (
                  <Form
                    className="second-factor"
                    busy={mutation.busy}
                    error={mutation.error}
                    label={t(
                      open === "renew"
                        ? "secondFactor.recovery.renew"
                        : "secondFactor.disable",
                    )}
                    onCancel={close}
                    onSubmit={(event) => {
                      event.preventDefault();
                      const body = confirmationOf(event.currentTarget);
                      void mutation.run(async () => {
                        if (open === "renew") {
                          const result = await api.request(
                            "/api/auth/second-factor/recovery-codes",
                            recoveryCodesSchema,
                            { method: "POST", body },
                          );
                          setCodes(result.recoveryCodes);
                        } else {
                          await api.request(
                            "/api/auth/second-factor/disable",
                            secondFactorStatusSchema,
                            { method: "POST", body },
                          );
                          setOpen(null);
                        }
                      });
                    }}
                  >
                    <p className="muted">
                      {t(
                        open === "renew"
                          ? "secondFactor.recovery.renewHint"
                          : "secondFactor.disableHint",
                      )}
                    </p>
                    <ConfirmationFields askCode />
                  </Form>
                )}
              </Modal>
            )}
          </>
        )
      )}
    </SettingsCard>
  );
}

/** An instance administrator resets the second factor of someone who lost their device. */
export function MemberSecondFactor({
  api,
  member,
}: {
  api: ApiClient;
  member: { id: string; name: string };
}) {
  const { t, formatDate } = useI18n();
  const path = `/api/admin/users/${encodeURIComponent(member.id)}/second-factor`;
  const load = useCallback(
    (signal: AbortSignal) =>
      api.request(path, secondFactorStatusSchema, { signal }),
    [api, path],
  );
  const { state, reload } = useResource(load, true);
  const [asked, setAsked] = useState(false);
  const [done, setDone] = useState(false);
  const mutation = useMutation(() => {
    setAsked(false);
    setDone(true);
    reload();
  });
  if (state.status !== "ready" || !state.data.applicable) return null;
  return (
    <section className="edit-panel-section">
      <h3>{t("secondFactor.title")}</h3>
      <p className="muted" role="status">
        {done
          ? t("secondFactor.member.done")
          : state.data.enabledAt
            ? t("secondFactor.on", {
                date: formatDate(state.data.enabledAt, { dateStyle: "long" }),
              })
            : t("secondFactor.member.off")}
      </p>
      {asked ? (
        <InlineConfirm
          title={t("secondFactor.member.resetTitle", { name: member.name })}
          description={t("secondFactor.member.resetHint")}
          confirmLabel={t("secondFactor.member.reset")}
          busy={mutation.busy}
          error={mutation.error}
          onCancel={() => setAsked(false)}
          onConfirm={() =>
            void mutation.run(() =>
              api.request(`${path}/reset`, secondFactorStatusSchema, {
                method: "POST",
                body: {},
              }),
            )
          }
        />
      ) : (
        state.data.enabled && (
          <Button onClick={() => setAsked(true)}>
            <ShieldOff size={15} /> {t("secondFactor.member.reset")}
          </Button>
        )
      )}
    </section>
  );
}

/** Who must have a second factor, in Administration › Authentication. */
export function SecondFactorRequirement({ api }: { api: ApiClient }) {
  const { t } = useI18n();
  const load = useCallback(
    (signal: AbortSignal) =>
      api.request(settingPath, secondFactorSettingSchema, { signal }),
    [api],
  );
  const { state, reload } = useResource(load, true);
  const [choice, setChoice] = useState<SecondFactorSetting["required"] | null>(
    null,
  );
  const [saved, setSaved] = useState(false);
  const mutation = useMutation(() => {
    setChoice(null);
    setSaved(true);
    reload();
  });
  if (state.status !== "ready") return null;
  const current = state.data.required;
  const value = choice ?? current;
  return (
    <SettingsCard
      id="second-factor-requirement"
      title={t("secondFactor.title")}
      description={t("secondFactor.requirement.description")}
    >
      {!state.data.available && <p>{t("secondFactor.requirement.noKey")}</p>}
      {saved && <p role="status">{t("secondFactor.requirement.saved")}</p>}
      <SettingsForm
        busy={mutation.busy}
        error={mutation.error}
        dirty={value !== current}
        onReset={() => setChoice(null)}
        onSubmit={(event) => {
          event.preventDefault();
          setSaved(false);
          void mutation.run(() =>
            api.request(settingPath, secondFactorSettingSchema, {
              method: "PATCH",
              body: { required: value },
            }),
          );
        }}
      >
        <Field
          label={t("secondFactor.requirement.label")}
          hint={t("secondFactor.requirement.hint")}
        >
          <select
            name="secondFactorRequired"
            value={value}
            disabled={!state.data.available && current === "off"}
            onChange={(event) =>
              setChoice(event.target.value as SecondFactorSetting["required"])
            }
          >
            {secondFactorRequirements.map((option) => (
              <option key={option} value={option}>
                {t(`secondFactor.requirement.${option}`)}
              </option>
            ))}
          </select>
        </Field>
      </SettingsForm>
    </SettingsCard>
  );
}

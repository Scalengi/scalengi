import { useState } from "react";
import { Copy, Download } from "lucide-react";
import {
  recoveryCodesSchema,
  secondFactorEnrolmentSchema,
  type SecondFactorEnrolment,
} from "@scalengi/contracts";
import type { ApiClient } from "../../shared/api.js";
import { useMutation } from "../../shared/use-resource.js";
import { Button, Field, Form } from "../../shared/ui.js";
import { useI18n } from "../../shared/i18n/public.js";

/** A code of the authenticator application, or one of the recovery codes. */
export function SecondFactorCodeField({
  autoFocus = false,
}: {
  autoFocus?: boolean;
}) {
  const { t } = useI18n();
  return (
    <Field label={t("secondFactor.code")} hint={t("secondFactor.codeHint")}>
      <input
        name="code"
        autoComplete="one-time-code"
        autoCapitalize="characters"
        spellCheck={false}
        required
        maxLength={64}
        autoFocus={autoFocus}
      />
    </Field>
  );
}

/** What proves again who is there: the password, then a code once there is one. */
export function confirmationOf(form: HTMLFormElement) {
  const values = new FormData(form);
  const code = String(values.get("code") ?? "").trim();
  return {
    currentPassword: String(values.get("currentPassword") ?? ""),
    ...(code ? { code } : {}),
  };
}

export function ConfirmationFields({ askCode }: { askCode: boolean }) {
  const { t } = useI18n();
  return (
    <>
      <Field label={t("account.currentPassword")}>
        <input
          type="password"
          name="currentPassword"
          autoComplete="current-password"
          required
          maxLength={1024}
        />
      </Field>
      {askCode && <SecondFactorCodeField />}
    </>
  );
}

/** Recovery codes, shown this once: copied or saved before going on. */
export function RecoveryCodes({
  codes,
  onDone,
}: {
  codes: readonly string[];
  onDone: () => void;
}) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  const text = () =>
    `${t("secondFactor.recovery.fileTitle", { address: location.host })}\n\n${codes.join("\n")}\n`;
  return (
    <div className="second-factor">
      <p>{t("secondFactor.recovery.intro")}</p>
      <ul
        className="recovery-codes"
        aria-label={t("secondFactor.recovery.title")}
      >
        {codes.map((code) => (
          <li key={code}>
            <code>{code}</code>
          </li>
        ))}
      </ul>
      <div className="second-factor-actions">
        <Button
          onClick={() =>
            void navigator.clipboard?.writeText(text()).then(() => {
              setCopied(true);
            })
          }
        >
          <Copy size={14} />
          {t("secondFactor.recovery.copy")}
        </Button>
        <Button
          onClick={() => {
            const url = URL.createObjectURL(
              new Blob([text()], { type: "text/plain;charset=utf-8" }),
            );
            const link = document.createElement("a");
            link.href = url;
            link.download = `${t("secondFactor.recovery.fileName")}.txt`;
            link.click();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
          }}
        >
          <Download size={14} />
          {t("secondFactor.recovery.download")}
        </Button>
      </div>
      {copied && (
        <p className="muted small" role="status">
          {t("secondFactor.recovery.copied")}
        </p>
      )}
      <div className="form-actions">
        <Button className="primary" onClick={onDone}>
          {t("secondFactor.recovery.done")}
        </Button>
      </div>
    </div>
  );
}

/** Dark on white whatever the theme: a camera reads nothing else reliably. */
function EnrolmentQrCode({ qr }: { qr: SecondFactorEnrolment["qr"] }) {
  const { t } = useI18n();
  const side = qr.size + 8;
  return (
    <svg
      className="second-factor-qr"
      viewBox={`-4 -4 ${side} ${side}`}
      role="img"
      aria-label={t("secondFactor.qr")}
      shapeRendering="crispEdges"
    >
      <rect x={-4} y={-4} width={side} height={side} fill="#fff" />
      <path d={qr.path} fill="#000" />
    </svg>
  );
}

/**
 * Sets up a second factor in three steps: the password, the code to scan and a first code,
 * then the recovery codes (ADR 0063). Nothing changes at sign-in before the second one.
 */
export function SecondFactorSetup({
  api,
  replacing = false,
  onDone,
  onCancel,
}: {
  api: ApiClient;
  /** The account already has one: a code of the former device is asked for. */
  replacing?: boolean;
  onDone: () => void;
  onCancel?: () => void;
}) {
  const { t } = useI18n();
  const [enrolment, setEnrolment] = useState<SecondFactorEnrolment | null>(
    null,
  );
  const [codes, setCodes] = useState<readonly string[] | null>(null);
  const mutation = useMutation(() => {});
  if (codes) return <RecoveryCodes codes={codes} onDone={onDone} />;
  if (enrolment)
    return (
      <Form
        key="confirm"
        className="second-factor"
        busy={mutation.busy}
        error={mutation.error}
        label={t("secondFactor.confirm")}
        {...(onCancel ? { onCancel } : {})}
        onSubmit={(event) => {
          event.preventDefault();
          const code = String(
            new FormData(event.currentTarget).get("firstCode") ?? "",
          );
          void mutation.run(async () => {
            const result = await api.request(
              "/api/auth/second-factor/confirm",
              recoveryCodesSchema,
              { method: "POST", body: { code } },
            );
            setCodes(result.recoveryCodes);
          });
        }}
      >
        <p>{t("secondFactor.scan")}</p>
        <EnrolmentQrCode qr={enrolment.qr} />
        <details>
          <summary>{t("secondFactor.manual")}</summary>
          <p className="muted small">{t("secondFactor.manualHint")}</p>
          <code className="second-factor-secret">{enrolment.secret}</code>
        </details>
        <Field
          label={t("secondFactor.firstCode")}
          hint={t("secondFactor.firstCodeHint")}
        >
          <input
            name="firstCode"
            inputMode="numeric"
            autoComplete="one-time-code"
            required
            autoFocus
            maxLength={10}
          />
        </Field>
      </Form>
    );
  return (
    <Form
      key="start"
      className="second-factor"
      busy={mutation.busy}
      error={mutation.error}
      label={t("secondFactor.continue")}
      {...(onCancel ? { onCancel } : {})}
      onSubmit={(event) => {
        event.preventDefault();
        const body = confirmationOf(event.currentTarget);
        void mutation.run(async () =>
          setEnrolment(
            await api.request(
              "/api/auth/second-factor/start",
              secondFactorEnrolmentSchema,
              { method: "POST", body },
            ),
          ),
        );
      }}
    >
      <p className="muted">{t("secondFactor.applicationHint")}</p>
      <ConfirmationFields askCode={replacing} />
    </Form>
  );
}

import { useCallback, useId, useMemo, useState } from "react";
import {
  accessRolesResponseSchema,
  rolesResponseSchema,
  viewAsSchema,
} from "@scalengi/contracts";
import type { ApiClient } from "../../shared/api.js";
import { useMutation, useResource } from "../../shared/use-resource.js";
import { Button, ErrorNotice, Field, Loading, Modal } from "../../shared/ui.js";
import { useI18n } from "../../shared/i18n/public.js";
import { roleName } from "./names.js";
import type { ViewChoice } from "./view.js";

/** Chooses the access role and the function to look through, each optional. */
export function ViewAsDialog({
  api,
  ownRole,
  initial,
  changing,
  onApply,
  onClose,
}: {
  /** The administrator's own client: a view never lists what it can offer. */
  api: ApiClient;
  ownRole: "owner" | "admin";
  initial: ViewChoice;
  changing: boolean;
  onApply: (choice: ViewChoice) => Promise<void>;
  onClose: () => void;
}) {
  const { t, locale } = useI18n();
  const summary = useId();
  const load = useCallback(
    async (signal: AbortSignal) => {
      const [access, functions] = await Promise.all([
        api.request("/api/v1/access-roles", accessRolesResponseSchema, {
          signal,
        }),
        api.request("/api/v1/roles", rolesResponseSchema, { signal }),
      ]);
      return { roles: access.roles, functions: functions.roles };
    },
    [api],
  );
  const { state, reload } = useResource(load);
  const [accessRoleId, setRole] = useState(initial.accessRoleId ?? "");
  const [functionId, setFunction] = useState(initial.functionId ?? "");
  const mutation = useMutation(onClose);
  const functions = useMemo(
    () =>
      state.status === "ready"
        ? [...state.data.functions].sort((a, b) =>
            a.name.localeCompare(b.name, locale),
          )
        : [],
    [state, locale],
  );
  const role =
    state.status === "ready"
      ? state.data.roles.find((item) => item.id === accessRoleId)
      : undefined;
  const chosen = functions.find((item) => item.id === functionId);
  const functionText = chosen
    ? chosen.name
    : functionId === "none"
      ? t("viewAs.noFunction")
      : t("viewAs.ownFunctions");
  return (
    <Modal
      title={t("viewAs.title")}
      description={t("viewAs.description")}
      className="view-as-dialog"
      onClose={onClose}
    >
      {state.status === "loading" ? (
        <Loading />
      ) : state.status === "error" ? (
        <ErrorNotice error={state.error} retry={reload} />
      ) : (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void mutation.run(() =>
              onApply({
                accessRoleId: accessRoleId || null,
                functionId: functionId || null,
              }),
            );
          }}
        >
          <Field label={t("viewAs.role")}>
            <select
              name="accessRole"
              value={accessRoleId}
              onChange={(event) => setRole(event.target.value)}
            >
              <option value="">
                {t("viewAs.keepRole", { role: t(`roles.${ownRole}`) })}
              </option>
              {state.data.roles.map((item) => (
                <option key={item.id} value={item.id}>
                  {roleName(t, item)}
                </option>
              ))}
            </select>
          </Field>
          <Field label={t("viewAs.function")}>
            <select
              name="function"
              value={functionId}
              onChange={(event) => setFunction(event.target.value)}
            >
              <option value="">{t("viewAs.keepFunctions")}</option>
              <option value="none">{t("viewAs.noFunction")}</option>
              {functions.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          </Field>
          <p id={summary} className="view-as-summary" aria-live="polite">
            {accessRoleId || functionId
              ? t("viewAs.summary", {
                  role: role ? roleName(t, role) : t(`roles.${ownRole}`),
                  function: functionText,
                })
              : t("viewAs.chooseOne")}
            {functionId && !accessRoleId && (
              <small>{t("viewAs.functionOnly")}</small>
            )}
          </p>
          <ul className="view-as-notes">
            <li>{t("viewAs.noteReadOnly")}</li>
            <li>{t("viewAs.notePersonal")}</li>
          </ul>
          {mutation.error != null && <ErrorNotice error={mutation.error} />}
          <div className="form-actions">
            <Button disabled={mutation.busy} onClick={onClose}>
              {t("common.cancel")}
            </Button>
            <button
              className="primary"
              disabled={mutation.busy || !(accessRoleId || functionId)}
              aria-describedby={summary}
            >
              {t(changing ? "viewAs.change" : "viewAs.start")}
            </button>
          </div>
        </form>
      )}
    </Modal>
  );
}

/** Announces the start, a change or the end; the server names what is seen. */
export const recordView = (
  api: ApiClient,
  event: "start" | "change" | "exit",
  choice: ViewChoice,
) =>
  api.request("/api/v1/view-as", viewAsSchema, {
    method: "POST",
    body: { event, ...choice },
  });

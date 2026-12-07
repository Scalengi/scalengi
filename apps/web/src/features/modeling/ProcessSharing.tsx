import {
  okSchema,
  permissionDirectorySchema,
  processPermissionsSchema,
} from "@scalengi/contracts";
import { useCallback, useState } from "react";
import type { ApiClient } from "../../shared/api.js";
import {
  Button,
  ErrorNotice,
  Field,
  Form,
  Loading,
  text,
} from "../../shared/ui.js";
import { useMutation, useResource } from "../../shared/use-resource.js";
import { PublicSharing } from "./PublicSharing.js";
import { useI18n } from "../../shared/i18n/public.js";
export function ProcessSharing({ api, id }: { api: ApiClient; id: string }) {
  const [copied, setCopied] = useState(false);
  const [tab, setTab] = useState<"internal" | "public">("internal");
  const { t } = useI18n();
  const load = useCallback(
    async (signal: AbortSignal) => {
      const [directory, grants] = await Promise.all([
        api.request(
          `/api/v1/processes/${id}/subjects`,
          permissionDirectorySchema,
          { signal },
        ),
        api.request(
          `/api/v1/processes/${id}/permissions`,
          processPermissionsSchema,
          { signal },
        ),
      ]);
      return { directory, ...grants };
    },
    [api, id],
  );
  const { state, reload } = useResource(load, true);
  const mutation = useMutation(reload);
  const link = new URL(
    `#modeling/${id}?organizationId=${api.organizationId}`,
    location.origin + location.pathname,
  ).href;
  return (
    <div className="sharing-content">
      <div
        className="tabs sharing-tabs"
        role="tablist"
        aria-label={t("modeling.sharing.type")}
      >
        <button
          type="button"
          role="tab"
          aria-selected={tab === "internal"}
          onClick={() => setTab("internal")}
        >
          {t("modeling.sharing.access")}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "public"}
          onClick={() => setTab("public")}
        >
          {t("modeling.sharing.public")}
        </button>
      </div>
      {tab === "public" ? (
        <PublicSharing api={api} id={id} />
      ) : (
        <div role="tabpanel" aria-label={t("modeling.sharing.accessPanel")}>
          <Field
            label={t("modeling.sharing.link")}
            hint={t("modeling.sharing.linkHint")}
          >
            <input
              readOnly
              value={link}
              onFocus={(e) => e.currentTarget.select()}
            />
          </Field>
          <Button
            onClick={() =>
              void navigator.clipboard
                .writeText(link)
                .then(() => setCopied(true))
                .catch(() => setCopied(false))
            }
          >
            {copied ? t("modeling.sharing.copied") : t("modeling.sharing.copy")}
          </Button>
          <p className="muted small">{t("modeling.sharing.inherited")}</p>
          {state.status === "loading" ? (
            <Loading />
          ) : state.status === "error" ? (
            <ErrorNotice error={state.error} retry={reload} />
          ) : (
            <>
              <Form
                className="modeling-access-form"
                busy={mutation.busy}
                error={mutation.error}
                label={t("modeling.sharing.grant")}
                onSubmit={(event) => {
                  event.preventDefault();
                  const form = event.currentTarget;
                  const [kind, subject] = text(form, "subject").split(":");
                  void mutation.run(() =>
                    api.request(
                      `/api/v1/processes/${id}/permissions`,
                      okSchema,
                      {
                        method: "POST",
                        body: {
                          userId: kind === "user" ? subject : null,
                          roleId: kind === "role" ? subject : null,
                          permission: text(form, "permission"),
                        },
                      },
                    ),
                  );
                }}
              >
                <Field label={t("modeling.sharing.subject")}>
                  <select required name="subject" defaultValue="">
                    <option value="" disabled>
                      {t("modeling.sharing.chooseSubject")}
                    </option>
                    <optgroup label={t("modeling.sharing.people")}>
                      {state.data.directory.members.map((member) => (
                        <option key={member.id} value={`user:${member.id}`}>
                          {member.name}
                        </option>
                      ))}
                    </optgroup>
                    <optgroup label={t("modeling.sharing.functions")}>
                      {state.data.directory.roles.map((role) => (
                        <option key={role.id} value={`role:${role.id}`}>
                          {role.name}
                        </option>
                      ))}
                    </optgroup>
                  </select>
                </Field>
                <Field label={t("modeling.sharing.permission")}>
                  <select name="permission">
                    <option value="view">{t("modeling.sharing.view")}</option>
                    <option value="edit">{t("modeling.sharing.edit")}</option>
                  </select>
                </Field>
              </Form>
              {state.data.owner && (
                <p className="muted" role="note">
                  {t(
                    state.data.owner.canRead
                      ? "modeling.sharing.owner"
                      : "modeling.sharing.ownerWithoutAccess",
                    { name: state.data.owner.label },
                  )}
                </p>
              )}
              <ul className="modeling-grants">
                {state.data.permissions.map((grant) => (
                  <li key={grant.id}>
                    <span>
                      {grant.label || t("catalog.settings.accessRemoved")} ·{" "}
                      {grant.permission === "edit"
                        ? t("modeling.sharing.edit")
                        : t("modeling.sharing.view")}
                    </span>
                    <Button
                      disabled={mutation.busy}
                      onClick={() =>
                        void mutation.run(() =>
                          api.request(
                            `/api/v1/processes/${id}/permissions/${grant.id}`,
                            okSchema,
                            { method: "DELETE" },
                          ),
                        )
                      }
                    >
                      {t("modeling.sharing.remove")}
                    </Button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
    </div>
  );
}

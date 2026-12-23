import { useCallback, useState } from "react";
import { inventoryAccessSchema, okSchema } from "@scalengi/contracts";
import { Trash2 } from "lucide-react";
import type { ApiClient } from "../../shared/api.js";
import { ApiError } from "../../shared/api.js";
import {
  Button,
  ErrorNotice,
  Field,
  Form,
  Loading,
  text,
} from "../../shared/ui.js";
import { useMutation, useResource } from "../../shared/use-resource.js";
import { useI18n } from "../../shared/i18n/public.js";

/** By access role, only where a diagram links to its objects, or shared with chosen people. */
const modes = ["open", "links", "restricted"] as const;
type Mode = (typeof modes)[number];

/**
 * Who sees one inventory. Open to every inventory reader, seen only through links, or
 * restricted; then shared with members or functions, read-only or editing.
 */
export function InventoryAccess({
  api,
  inventoryId,
  name,
  onChanged,
}: {
  api: ApiClient;
  inventoryId: string;
  name: string;
  onChanged?: () => void;
}) {
  const { t } = useI18n();
  const path = `/api/v1/inventories/${inventoryId}`;
  const load = useCallback(
    (signal: AbortSignal) =>
      api.request(`${path}/access`, inventoryAccessSchema, { signal }),
    [api, path],
  );
  const { state, reload } = useResource(load, true);
  /** The choice follows the click at once; the server answer then confirms it. */
  const [asked, setAsked] = useState<Mode | null>(null);
  const mutation = useMutation(() => {
    setAsked(null);
    reload();
    onChanged?.();
  });
  if (state.status === "loading") return <Loading />;
  if (state.status === "error")
    return <ErrorNotice error={state.error} retry={reload} />;
  const data = state.data;
  const saved: Mode = data.restricted
    ? "restricted"
    : data.linksOnly
      ? "links"
      : "open";
  const current = mutation.error != null ? saved : (asked ?? saved);
  const lockout =
    mutation.error instanceof ApiError &&
    mutation.error.code === "INVENTORY_ACCESS_LOCKOUT";
  return (
    <section
      className="inventory-access"
      aria-label={t("inventory.access.title", { name })}
    >
      <fieldset className="level-presets">
        <legend>{t("inventory.access.mode")}</legend>
        {modes.map((mode) => (
          <label key={mode} className="level-preset">
            <input
              type="radio"
              name={`access-${inventoryId}`}
              checked={current === mode}
              // Only administrators enter or leave "links only".
              disabled={
                !data.manageable ||
                mutation.busy ||
                (!data.administrator && (mode === "links" || data.linksOnly))
              }
              onChange={() => {
                setAsked(mode);
                void mutation.run(() =>
                  api.request(`${path}/access`, inventoryAccessSchema, {
                    method: "PUT",
                    body: {
                      restricted: mode === "restricted",
                      linksOnly: mode === "links",
                    },
                  }),
                );
              }}
            />
            <span>
              <strong>{t(`inventory.access.modes.${mode}`)}</strong>
              <small>{t(`inventory.access.modes.${mode}Hint`)}</small>
            </span>
          </label>
        ))}
      </fieldset>
      {lockout ? (
        <p className="error small" role="alert">
          {t("inventory.access.lockout")}
        </p>
      ) : (
        mutation.error != null && <ErrorNotice error={mutation.error} />
      )}
      {data.manageable && (
        <Form
          guard
          className="modeling-access-form"
          busy={mutation.busy}
          error={null}
          label={t("inventory.access.grant")}
          onSubmit={(event) => {
            event.preventDefault();
            const form = event.currentTarget;
            const [kind, subject] = text(form, "subject").split(":");
            void mutation.run(() =>
              api.request(`${path}/permissions`, okSchema, {
                method: "POST",
                body: {
                  userId: kind === "user" ? subject : null,
                  roleId: kind === "role" ? subject : null,
                  permission: text(form, "permission"),
                },
              }),
            );
          }}
        >
          <Field label={t("inventory.access.subject")}>
            <select required name="subject" defaultValue="">
              <option value="" disabled>
                {t("inventory.access.chooseSubject")}
              </option>
              <optgroup label={t("inventory.access.people")}>
                {data.directory.members.map((member) => (
                  <option key={member.id} value={`user:${member.id}`}>
                    {member.name}
                  </option>
                ))}
              </optgroup>
              <optgroup label={t("inventory.access.functions")}>
                {data.directory.roles.map((role) => (
                  <option key={role.id} value={`role:${role.id}`}>
                    {role.name}
                  </option>
                ))}
              </optgroup>
            </select>
          </Field>
          <Field label={t("inventory.access.permission")}>
            <select name="permission">
              <option value="view">{t("inventory.access.view")}</option>
              <option value="edit">{t("inventory.access.edit")}</option>
            </select>
          </Field>
        </Form>
      )}
      {/* Shares wait, without effect, until the inventory is restricted. */}
      {!data.restricted && data.permissions.length > 0 && (
        <p className="muted small">{t("inventory.access.inactive")}</p>
      )}
      {data.permissions.length ? (
        <ul
          className={
            data.restricted ? "modeling-grants" : "modeling-grants inactive"
          }
        >
          {data.permissions.map((grant) => (
            <li key={grant.id}>
              <span>
                {grant.label} ·{" "}
                {grant.permission === "edit"
                  ? t("inventory.access.edit")
                  : t("inventory.access.view")}
              </span>
              {data.manageable && (
                <Button
                  className="ghost icon-button"
                  disabled={mutation.busy}
                  aria-label={t("inventory.access.remove", {
                    name: grant.label,
                  })}
                  title={t("inventory.access.remove", { name: grant.label })}
                  onClick={() =>
                    void mutation.run(() =>
                      api.request(`${path}/permissions/${grant.id}`, okSchema, {
                        method: "DELETE",
                      }),
                    )
                  }
                >
                  <Trash2 size={14} />
                </Button>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted small">{t("inventory.access.none")}</p>
      )}
      {!data.manageable && (
        <p className="muted small">{t("inventory.access.readOnly")}</p>
      )}
    </section>
  );
}

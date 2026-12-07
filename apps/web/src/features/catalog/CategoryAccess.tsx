import { okSchema } from "@scalengi/contracts";
import type { CatalogDetail } from "@scalengi/contracts";
import type { ApiClient } from "../../shared/api.js";
import { useI18n } from "../../shared/i18n/public.js";
import { useMutation } from "../../shared/use-resource.js";
import { Button, Field, Form, text } from "../../shared/ui.js";
import { useState } from "react";
import { CeilingNote, categoryPermissionLabels } from "./ceiling.js";

type Directory = {
  members: { id: string; name: string; ceiling?: string[] | undefined }[];
  roles: { id: string; name: string }[];
};

/**
 * ADR 0041: who sees or edits one category of the catalogue, on top of the
 * catalogue rights. Shown in the catalogue's settings panel, like the catalogue rights.
 */
export function CategoryAccess({
  api,
  detail,
  category,
  directory,
  onRevoke,
  onClose,
  onSaved,
}: {
  api: ApiClient;
  detail: CatalogDetail;
  category: CatalogDetail["categories"][number];
  directory: Directory;
  onRevoke: (
    path: string,
    label: string,
    grant: { userId?: string | null; permission: string },
  ) => void;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t } = useI18n();
  const mutation = useMutation(onSaved);
  const base = `/api/v1/catalogs/${detail.catalog.id}`;
  const grants = detail.categoryPermissions.filter(
    (p) => p.categoryId === category.id,
  );
  const [choice, setChoice] = useState({ target: "", permission: "view" });
  const member = (target: string) =>
    directory.members.find((m) => `user:${m.id}` === target);
  return (
    <section
      className="category-access"
      aria-label={t("catalog.settings.categoryAccessOf", {
        name: category.name,
      })}
    >
      <header className="row">
        <strong>
          {t("catalog.settings.categoryAccessOf", { name: category.name })}
        </strong>
        <Button className="ghost" onClick={onClose}>
          {t("catalog.settings.newCategory")}
        </Button>
      </header>
      <ul className="resource-list">
        {grants.map((p) => (
          <li className="row" key={p.id}>
            <div>
              <strong>{p.label || t("catalog.settings.accessRemoved")}</strong>
              <small>
                {p.userId
                  ? t("catalog.settings.member")
                  : t("catalog.settings.function")}{" "}
                · {t(categoryPermissionLabels[p.permission])}
              </small>
              {p.userId && (
                <CeilingNote
                  kind="category"
                  level={p.permission}
                  member={member(`user:${p.userId}`)}
                />
              )}
            </div>
            <Button
              onClick={() =>
                onRevoke(
                  `${base}/category-permissions/${p.id}`,
                  t("catalog.settings.accessOf", {
                    name: p.label || t("catalog.settings.accessRemoved"),
                  }),
                  p,
                )
              }
            >
              {t("catalog.settings.revoke")}
            </Button>
          </li>
        ))}
      </ul>
      <Form
        key={category.id}
        guard
        busy={mutation.busy}
        error={mutation.error}
        label={t("catalog.settings.grant")}
        onSubmit={(e) => {
          e.preventDefault();
          const form = e.currentTarget;
          const [kind, id] = text(form, "target").split(":");
          void mutation.run(() =>
            api.request(`${base}/category-permissions`, okSchema, {
              method: "POST",
              body: {
                categoryId: category.id,
                userId: kind === "user" ? id : null,
                roleId: kind === "role" ? id : null,
                permission: text(form, "permission"),
              },
            }),
          );
        }}
      >
        <Field label={t("catalog.settings.subject")}>
          <select
            name="target"
            required
            defaultValue=""
            onChange={(e) => {
              const value = e.currentTarget.value;
              setChoice((c) => ({ ...c, target: value }));
            }}
          >
            <option value="" disabled>
              {t("catalog.settings.choose")}
            </option>
            {directory.members.map((m) => (
              <option key={m.id} value={`user:${m.id}`}>
                {m.name}
              </option>
            ))}
            {directory.roles.map((r) => (
              <option key={r.id} value={`role:${r.id}`}>
                {t("catalog.settings.functionNamed", { name: r.name })}
              </option>
            ))}
          </select>
        </Field>
        <Field label={t("catalog.settings.permission")}>
          <select
            name="permission"
            onChange={(e) => {
              const value = e.currentTarget.value;
              setChoice((c) => ({ ...c, permission: value }));
            }}
          >
            {Object.entries(categoryPermissionLabels).map(([id, label]) => (
              <option value={id} key={id}>
                {t(label)}
              </option>
            ))}
          </select>
        </Field>
        <CeilingNote
          kind="category"
          level={choice.permission}
          member={member(choice.target)}
        />
      </Form>
    </section>
  );
}

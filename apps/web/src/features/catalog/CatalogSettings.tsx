import { Suspense, lazy, useCallback, useState } from "react";
import { ArrowDown, ArrowUp, KeyRound, Pencil, Trash2 } from "lucide-react";
import {
  idResponseSchema,
  okSchema,
  permissionDirectorySchema,
} from "@scalengi/contracts";
import type { CatalogDetail } from "@scalengi/contracts";
import type { ApiClient } from "../../shared/api.js";
import { useMutation, useResource } from "../../shared/use-resource.js";
import {
  Form,
  Field,
  Navigation,
  Button,
  ErrorNotice,
  Loading,
  text,
  InlineConfirm,
} from "../../shared/ui.js";
import { permissionLabels } from "../../shared/labels.js";
import { CatalogFields } from "./CatalogForm.js";
import { FeedAddress } from "../../shared/odata-feed.js";
import { useI18n } from "../../shared/i18n/public.js";
import { useCan, useUserId } from "../../shared/access.js";
import { useOrganizationModules } from "../../shared/modules.js";
import { CatalogInventories } from "./CatalogInventories.js";
import { CategoryAccess } from "./CategoryAccess.js";
import { CeilingNote } from "./ceiling.js";
import {
  CatalogValidation,
  CategoryWorkflow,
  WithCategoryWorkflows,
} from "./CatalogValidation.js";
import { confirmLeave, useUnsavedScope } from "../../shared/unsaved-changes.js";
const ImportHierarchy = lazy(() =>
  import("../modeling/public.js").then((module) => ({
    default: module.ImportHierarchy,
  })),
);
export type CatalogSettingsTab =
  | "general"
  | "categories"
  | "levels"
  | "permissions"
  | "validation"
  | "libraries"
  | "inventories"
  | "import";
type Tab = CatalogSettingsTab;
/** Settings of a catalog, in the catalog's panel of the administration page. */
export function CatalogSettings({
  api,
  detail,
  onSaved,
  tab: shownTab,
  onTabChange,
  accessCategory,
  onAccessCategoryChange,
}: {
  api: ApiClient;
  detail: CatalogDetail;
  onSaved: () => void;
  /** The tab may be kept by the caller, so a save that reloads stays on it. */
  tab?: Tab;
  onTabChange?: (tab: Tab) => void;
  /** The category whose rights are open, kept by the caller like the tab. */
  accessCategory?: string | null;
  onAccessCategoryChange?: (id: string | null) => void;
}) {
  const [ownTab, setOwnTab] = useState<Tab>("general");
  const tab = shownTab ?? ownTab;
  const setTab = onTabChange ?? setOwnTab;
  const [edit, setEdit] = useState<CatalogDetail["categories"][number] | null>(
    null,
  );
  // The category whose rights are shown in place of the category form.
  const [ownAccess, setOwnAccess] = useState<string | null>(null);
  const access = accessCategory === undefined ? ownAccess : accessCategory;
  const setAccess = onAccessCategoryChange ?? setOwnAccess;
  const [deletion, setDeletion] = useState<{
    path: string;
    label: string;
    /** A revoked access, and whose. */
    revoke?: { self: boolean; manager: boolean };
  } | null>(null);
  const userId = useUserId();
  const [choice, setChoice] = useState({ target: "", permission: "view" });
  const mutation = useMutation(onSaved);
  const removal = useMutation(() => {
    setDeletion(null);
    onSaved();
  });
  const { t } = useI18n();
  const scope = useUnsavedScope();
  // The hierarchy import left the catalog page for the catalog's settings.
  const canImport = useCan()("catalog.import");
  // Which inventories the catalogue's diagrams may use.
  const inventoryModule = useOrganizationModules().inventory;
  const [imported, setImported] = useState(0);
  const load = useCallback(
    (signal: AbortSignal) =>
      api.request(
        `/api/v1/catalogs/${detail.catalog.id}/subjects`,
        permissionDirectorySchema,
        { signal },
      ),
    [api, detail.catalog.id],
  );
  const directory = useResource(load);
  const base = `/api/v1/catalogs/${detail.catalog.id}`;
  const accessed = detail.categories.find((c) => c.id === access) ?? null;
  // Categories are the rows of the catalog page, in this order.
  const move = (index: number, step: -1 | 1) => {
    const ids = detail.categories.map((c) => c.id);
    [ids[index], ids[index + step]] = [ids[index + step]!, ids[index]!];
    return mutation.run(() =>
      api.request(`${base}/category-order`, okSchema, {
        method: "PUT",
        body: { ids },
      }),
    );
  };
  return (
    <>
      <Navigation
        label={t("catalog.settings.label")}
        items={[
          { id: "general", label: t("catalog.settings.general") },
          { id: "permissions", label: t("catalog.settings.permissions") },
          { id: "validation", label: t("catalog.settings.validation") },
          { id: "categories", label: t("catalog.settings.categories") },
          { id: "levels", label: t("catalog.settings.levels") },
          { id: "libraries", label: t("catalog.settings.libraries") },
          ...(inventoryModule
            ? [
                {
                  id: "inventories" as const,
                  label: t("catalog.settings.inventories"),
                },
              ]
            : []),
          ...(canImport
            ? [{ id: "import" as const, label: t("catalog.settings.import") }]
            : []),
        ]}
        value={tab}
        onChange={(next) => {
          // Another tab drops the changes of this one, so ask first.
          void confirmLeave(scope?.id).then((leave) => {
            if (!leave) return;
            setDeletion(null);
            setTab(next);
          });
        }}
      />
      {/* Deletions are confirmed in place, above the tab's list. */}
      {deletion && (
        <InlineConfirm
          title={t(
            deletion.revoke
              ? "catalog.settings.revokeTitle"
              : "catalog.settings.deleteTitle",
            { name: deletion.label },
          )}
          description={
            deletion.revoke
              ? [
                  t("catalog.settings.revokeDescription"),
                  ...(deletion.revoke.self
                    ? [t("catalog.settings.revokeSelf")]
                    : deletion.revoke.manager
                      ? [t("catalog.settings.revokeManager")]
                      : []),
                ].join(" ")
              : t("catalog.settings.deleteDescription")
          }
          {...(deletion.revoke
            ? { confirmLabel: t("catalog.settings.revokeConfirm") }
            : {})}
          onCancel={() => setDeletion(null)}
          onConfirm={() =>
            void removal.run(() =>
              api.request(deletion.path, okSchema, { method: "DELETE" }),
            )
          }
          busy={removal.busy}
          error={removal.error}
        />
      )}
      {(tab === "general" || tab === "libraries" || tab === "levels") && (
        <CatalogFields
          // A saved catalog comes back with a new version: its fields start clean.
          key={`${tab}:${detail.catalog.version}`}
          api={api}
          catalog={detail.catalog}
          onSaved={onSaved}
          mode={tab}
        />
      )}
      {tab === "general" && (
        <FeedAddress
          label={t("odata.catalogUrl")}
          hint={t("odata.catalogHint")}
          catalogId={detail.catalog.id}
        />
      )}
      {tab === "categories" && (
        <WithCategoryWorkflows api={api} catalog={detail.catalog.id}>
          {(workflows) => (
            <>
              <p className="muted">{t("catalog.settings.rowsOrder")}</p>
              <ul className="resource-list">
                {detail.categories.map((c, index) => (
                  <li key={c.id} className="row">
                    <span className="order-buttons">
                      <Button
                        className="ghost"
                        aria-label={t("catalog.settings.moveUp", {
                          name: c.name,
                        })}
                        disabled={index === 0 || mutation.busy}
                        onClick={() => void move(index, -1)}
                      >
                        <ArrowUp size={14} />
                      </Button>
                      <Button
                        className="ghost"
                        aria-label={t("catalog.settings.moveDown", {
                          name: c.name,
                        })}
                        disabled={
                          index === detail.categories.length - 1 ||
                          mutation.busy
                        }
                        onClick={() => void move(index, 1)}
                      >
                        <ArrowDown size={14} />
                      </Button>
                    </span>
                    <div>
                      <strong>{c.name}</strong>
                      <small>
                        {t("catalog.processCount", { count: c.processCount })} ·{" "}
                        {c.description}
                      </small>
                    </div>
                    <span className="row-actions">
                      <CategoryWorkflow
                        name={c.name}
                        categoryId={c.id}
                        workflows={workflows}
                      />
                      <Button
                        className="ghost icon-button"
                        aria-label={t("catalog.settings.categoryAccessOf", {
                          name: c.name,
                        })}
                        title={t("catalog.settings.categoryAccess")}
                        aria-pressed={access === c.id}
                        onClick={() => {
                          setEdit(null);
                          setAccess(c.id);
                        }}
                      >
                        <KeyRound size={14} />
                      </Button>
                      <Button
                        className="ghost icon-button"
                        aria-label={t("catalog.settings.editCategoryOf", {
                          name: c.name,
                        })}
                        title={t("catalog.settings.edit")}
                        onClick={() => {
                          setAccess(null);
                          setEdit(c);
                        }}
                      >
                        <Pencil size={14} />
                      </Button>
                      <Button
                        className="ghost icon-button"
                        aria-label={t("catalog.settings.deleteCategoryOf", {
                          name: c.name,
                        })}
                        title={t("catalog.settings.delete")}
                        onClick={() =>
                          setDeletion({
                            path: `${base}/categories/${c.id}`,
                            label: c.name,
                          })
                        }
                      >
                        <Trash2 size={14} />
                      </Button>
                    </span>
                  </li>
                ))}
              </ul>
              {accessed ? (
                directory.state.status === "ready" ? (
                  <CategoryAccess
                    api={api}
                    detail={detail}
                    category={accessed}
                    directory={directory.state.data}
                    onRevoke={(path, label, grant) =>
                      setDeletion({
                        path,
                        label,
                        revoke: {
                          self: grant.userId === userId,
                          manager: grant.permission === "manage",
                        },
                      })
                    }
                    onClose={() => setAccess(null)}
                    onSaved={onSaved}
                  />
                ) : directory.state.status === "error" ? (
                  <ErrorNotice
                    error={directory.state.error}
                    retry={directory.reload}
                  />
                ) : (
                  <Loading />
                )
              ) : (
                <Form
                  key={edit?.id ?? "new"}
                  guard
                  busy={mutation.busy}
                  error={mutation.error}
                  label={
                    edit
                      ? t("catalog.settings.editCategory")
                      : t("catalog.settings.addCategory")
                  }
                  onSubmit={(e) => {
                    e.preventDefault();
                    const form = e.currentTarget;
                    void mutation.run(() =>
                      api.request(
                        `${base}/categories${edit ? `/${edit.id}` : ""}`,
                        idResponseSchema,
                        {
                          method: edit ? "PUT" : "POST",
                          body: {
                            name: text(form, "name"),
                            description: text(form, "description"),
                          },
                        },
                      ),
                    );
                  }}
                >
                  <Field label={t("catalog.settings.categoryName")}>
                    <input
                      name="name"
                      defaultValue={edit?.name}
                      required
                      maxLength={120}
                    />
                  </Field>
                  <Field label={t("catalog.form.descriptionLabel")}>
                    <textarea
                      name="description"
                      defaultValue={edit?.description}
                      maxLength={4000}
                    />
                  </Field>
                  {edit && (
                    <Button onClick={() => setEdit(null)}>
                      {t("catalog.settings.newCategory")}
                    </Button>
                  )}
                </Form>
              )}
            </>
          )}
        </WithCategoryWorkflows>
      )}
      {tab === "validation" && <CatalogValidation api={api} detail={detail} />}
      {tab === "inventories" && inventoryModule && (
        <CatalogInventories
          key={detail.catalog.version}
          api={api}
          catalog={detail.catalog}
          onSaved={onSaved}
        />
      )}
      {tab === "import" && canImport && (
        <>
          {imported > 0 && (
            <p className="notice" role="status">
              {t("catalog.settings.imported")}
            </p>
          )}
          <Suspense fallback={<Loading />}>
            <ImportHierarchy
              key={imported}
              api={api}
              detail={detail}
              onClose={() => setTab("general")}
              onSaved={() => {
                setImported((count) => count + 1);
                onSaved();
              }}
            />
          </Suspense>
        </>
      )}
      {tab === "permissions" && (
        <>
          <p className="muted">{t("catalog.settings.implicit")}</p>
          <ul className="resource-list">
            {detail.permissions.map((p) => (
              <li className="row" key={p.id}>
                <div>
                  <strong>
                    {p.label || t("catalog.settings.accessRemoved")}
                  </strong>
                  <small>
                    {p.userId
                      ? t("catalog.settings.member")
                      : t("catalog.settings.function")}{" "}
                    · {t(permissionLabels[p.permission])}
                  </small>
                  {p.userId && directory.state.status === "ready" && (
                    <CeilingNote
                      kind="catalog"
                      level={p.permission}
                      member={directory.state.data.members.find(
                        (m) => m.id === p.userId,
                      )}
                    />
                  )}
                </div>
                <Button
                  onClick={() =>
                    setDeletion({
                      path: `${base}/permissions/${p.id}`,
                      label: t("catalog.settings.accessOf", {
                        name: p.label || t("catalog.settings.accessRemoved"),
                      }),
                      revoke: {
                        self: p.userId === userId,
                        manager: p.permission === "manage",
                      },
                    })
                  }
                >
                  {t("catalog.settings.revoke")}
                </Button>
              </li>
            ))}
          </ul>
          {directory.state.status === "loading" ? (
            <Loading />
          ) : directory.state.status === "error" ? (
            <ErrorNotice
              error={directory.state.error}
              retry={directory.reload}
            />
          ) : (
            <Form
              guard
              busy={mutation.busy}
              error={mutation.error}
              label={t("catalog.settings.grant")}
              onSubmit={(e) => {
                e.preventDefault();
                const form = e.currentTarget;
                const target = text(form, "target");
                const [kind, id] = target.split(":");
                void mutation.run(() =>
                  api.request(`${base}/permissions`, okSchema, {
                    method: "POST",
                    body: {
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
                  {directory.state.data.members.map((m) => (
                    <option key={m.id} value={`user:${m.id}`}>
                      {m.name}
                    </option>
                  ))}
                  {directory.state.data.roles.map((r) => (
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
                  {Object.entries(permissionLabels).map(([id, label]) => (
                    <option value={id} key={id}>
                      {t(label)}
                    </option>
                  ))}
                </select>
              </Field>
              <CeilingNote
                kind="catalog"
                level={choice.permission}
                member={directory.state.data.members.find(
                  (m) => `user:${m.id}` === choice.target,
                )}
              />
            </Form>
          )}
        </>
      )}
    </>
  );
}

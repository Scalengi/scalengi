import { useCallback, useMemo, useState } from "react";
import type { ReactNode } from "react";
import {
  ChevronDown,
  ChevronRight,
  Columns3,
  Lock,
  Pencil,
  Plus,
  RotateCcw,
  Trash2,
} from "lucide-react";
import {
  accessRolesResponseSchema,
  idResponseSchema,
  okSchema,
} from "@scalengi/contracts";
import type { AccessRole } from "@scalengi/contracts";
import type { ApiClient } from "../../shared/api.js";
import {
  sameResource,
  useMutation,
  useResource,
} from "../../shared/use-resource.js";
import { Button, ErrorNotice, Field, Loading, text } from "../../shared/ui.js";
import {
  InlineConfirm,
  PageBar,
  SaveBar,
  SettingsSurface,
} from "../../shared/settings-page/SettingsPage.js";
import { useI18n } from "../../shared/i18n/public.js";
import { permissionContributions } from "../../extensions/public.js";
import {
  addDependencies,
  familyLevels,
  levelOf,
  permissionFamilies,
  samePermissions,
  type AccessLevel,
  type FamilyLevel,
  type PermissionFamily,
} from "./access-roles.js";

type Draft = Readonly<Record<string, readonly string[]>>;

/**
 * Display name: system roles follow the interface language, custom roles keep theirs,
 * and so does a Membre or Lecteur an administrator renamed.
 */
export function useAccessRoleName() {
  const { t } = useI18n();
  return useCallback(
    (role: Pick<AccessRole, "name" | "systemKey"> & { renamed?: boolean }) =>
      role.systemKey && !role.renamed
        ? t(`roles.${role.systemKey}`)
        : role.name,
    [t],
  );
}
/** Starting point "no permission" of a new role: an explicit empty list. */
const NO_PERMISSION = "none";

/**
 * Access roles (ADR 0032): the roles as a list, the selected role as a sheet
 * with one level per permission family (none, read, edit, manage) and the detail of
 * each family on demand. The matrix only remains to compare roles, read-only.
 * Changes stay a draft until saved; the server re-checks every grant. Creating,
 * renaming, deleting and comparing happen in the sheet's place, never in a
 * dialog.
 */
export function AccessRolesSettings({
  api,
  isAdmin,
  held,
}: {
  api: ApiClient;
  isAdmin: boolean;
  /** Permissions of the current account; the administrator holds them all. */
  held: readonly string[];
}) {
  const { t, locale } = useI18n();
  const roleName = useAccessRoleName();
  const load = useCallback(
    (signal: AbortSignal) =>
      api.request("/api/v1/access-roles", accessRolesResponseSchema, {
        signal,
      }),
    [api],
  );
  const { state, reload } = useResource(load, true, sameResource);
  const [draft, setDraft] = useState<Draft>({});
  const [selectedId, setSelectedId] = useState<string>();
  const [details, setDetails] = useState<ReadonlySet<string>>(new Set());
  const [saved, setSaved] = useState(false);
  /** What the right side shows instead of the selected role's sheet. */
  const [view, setView] = useState<"sheet" | "create" | "compare">("sheet");
  const [renaming, setRenaming] = useState(false);
  const [removing, setRemoving] = useState(false);
  /** Role a new one starts from. */
  const [fromId, setFromId] = useState(NO_PERMISSION);
  const can = (key: string) => isAdmin || held.includes(key);
  const families = useMemo(
    () =>
      state.status === "ready"
        ? permissionFamilies(
            state.data.available,
            t,
            permissionContributions(),
            locale,
          ).map((family) => ({ family, levels: familyLevels(family) }))
        : [],
    [state, t, locale],
  );
  const save = useMutation(() => setSaved(true));
  const creation = useMutation(() => {
    setView("sheet");
    reload();
  });
  const renamingMutation = useMutation(() => {
    setRenaming(false);
    reload();
  });
  const deletion = useMutation(() => {
    setRemoving(false);
    setSelectedId(undefined);
    reload();
  });
  const select = (id: string) => {
    setSelectedId(id);
    setView("sheet");
    setRenaming(false);
    setRemoving(false);
  };
  const surface = (
    children: ReactNode,
    count?: string,
    actions?: ReactNode,
  ) => (
    <SettingsSurface
      bar={
        <PageBar
          title={t("settings.accessRoles.title")}
          count={count}
          description={t("settings.accessRoles.description")}
        >
          {actions}
        </PageBar>
      }
    >
      <div className="settings-surface-body access-body">{children}</div>
    </SettingsSurface>
  );
  if (state.status === "loading") return surface(<Loading />);
  if (state.status === "error")
    return surface(<ErrorNotice error={state.error} retry={reload} />);
  const { roles, available, defaults } = state.data;
  const known = (keys: readonly string[]) =>
    keys.filter((key) => available.includes(key));
  const current = (role: AccessRole) =>
    role.systemKey === "admin"
      ? available
      : (draft[role.id] ?? role.permissions);
  // Membre and Lecteur are renamed by an administrator, like a custom role.
  const renamable = (role: AccessRole) =>
    role.systemKey === null ||
    (isAdmin && (role.systemKey === "member" || role.systemKey === "viewer"));
  const isChanged = (role: AccessRole) =>
    draft[role.id] !== undefined &&
    !samePermissions(known(draft[role.id] ?? []), known(role.permissions));
  const changed = roles.filter(isChanged);
  const selected =
    roles.find((role) => role.id === selectedId) ??
    roles.find((role) => role.systemKey === "member") ??
    roles[0];
  // Membre and Lecteur are an administrator's; on another role one
  // adds or takes away only what one could hand out, and keeps the rest as it is.
  const systemLocked = (role: AccessRole) =>
    role.systemKey === "admin" || (role.systemKey !== null && !isAdmin);
  const locked = (role: AccessRole, key: string) =>
    systemLocked(role) || !can(key);
  const edit = (role: AccessRole, change: (next: Set<string>) => void) => {
    setSaved(false);
    setDraft((previous) => {
      const next = new Set(previous[role.id] ?? role.permissions);
      change(next);
      addDependencies(next);
      return { ...previous, [role.id]: [...next] };
    });
  };
  const applyLevel = (
    role: AccessRole,
    family: PermissionFamily,
    level: FamilyLevel,
  ) =>
    edit(role, (next) => {
      for (const row of family.rows)
        if (level.keys.includes(row.key)) next.add(row.key);
        else next.delete(row.key);
    });
  // A level can be chosen when every permission it adds or takes away may be handed out.
  const levelAllowed = (
    role: AccessRole,
    family: PermissionFamily,
    level: FamilyLevel,
  ) =>
    !systemLocked(role) &&
    family.rows.every(
      ({ key }) =>
        level.keys.includes(key) === current(role).includes(key) || can(key),
    );
  // Defaults are a draft too: the administrator reviews them before saving.
  const reset = (role: AccessRole) => {
    const key = role.systemKey;
    if (key !== "member" && key !== "viewer") return;
    setSaved(false);
    setDraft((previous) => ({
      ...previous,
      [role.id]: [
        ...role.permissions.filter((key) => !available.includes(key)),
        ...defaults[key],
      ],
    }));
  };
  const levelLabel = (level: AccessLevel | "custom") =>
    t(`settings.accessRoles.levels.${level}`);
  const summary = (role: AccessRole) => {
    if (role.systemKey === "admin")
      return t("settings.accessRoles.adminLocked");
    const parts = families
      .map(({ family, levels }) => ({
        family,
        level: levelOf(levels, family, current(role)),
      }))
      .filter(({ level }) => level !== "none")
      .map(({ family, level }) =>
        t("settings.accessRoles.summary", {
          family: family.label,
          // German nouns keep their capital.
          level:
            locale === "de"
              ? levelLabel(level)
              : levelLabel(level).toLowerCase(),
        }),
      );
    return parts.length
      ? parts.join(" · ")
      : t("settings.accessRoles.noPermission");
  };
  const meta = (role: AccessRole) =>
    role.systemKey
      ? t("settings.accessRoles.memberCount", { count: role.memberCount })
      : `${t("settings.accessRoles.custom")} · ${t(
          "settings.accessRoles.memberCount",
          { count: role.memberCount },
        )}`;
  const toggleDetails = (id: string) =>
    setDetails((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  return surface(
    <>
      <p className="muted access-cap">{t("settings.accessRoles.cap")}</p>
      <div className="access-layout">
        <Field label={t("settings.accessRoles.chooseRole")}>
          <select
            className="access-role-select"
            value={selected?.id ?? ""}
            onChange={(e) => select(e.target.value)}
          >
            {roles.map((role) => (
              <option key={role.id} value={role.id}>
                {roleName(role)}
              </option>
            ))}
          </select>
        </Field>
        <ul
          className="access-role-list"
          aria-label={t("settings.accessRoles.roles")}
        >
          {roles.map((role) => (
            <li key={role.id}>
              <button
                type="button"
                aria-current={
                  view === "sheet" && role.id === selected?.id
                    ? "true"
                    : undefined
                }
                onClick={() => select(role.id)}
              >
                <span className="access-role-name">
                  {role.systemKey === "admin" && (
                    <Lock size={13} aria-hidden="true" />
                  )}
                  {roleName(role)}
                  {isChanged(role) && (
                    <span className="badge">
                      {t("settings.accessRoles.modified")}
                    </span>
                  )}
                </span>
                <small>{meta(role)}</small>
                <small className="access-role-summary">{summary(role)}</small>
              </button>
            </li>
          ))}
        </ul>
        {view === "compare" ? (
          <section
            className="access-sheet access-compare"
            aria-labelledby="access-compare-title"
          >
            <header>
              <h3 id="access-compare-title">
                {t("settings.accessRoles.compareTitle")}
              </h3>
            </header>
            <div className="settings-table-wrap">
              <table className="data-table access-matrix">
                <caption className="sr-only">
                  {t("settings.accessRoles.caption")}
                </caption>
                <thead>
                  <tr>
                    <th scope="col">{t("settings.accessRoles.domain")}</th>
                    {roles.map((role) => (
                      <th scope="col" key={role.id}>
                        {roleName(role)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {families.map(({ family, levels }) => (
                    <tr key={family.id}>
                      <th scope="row">{family.label}</th>
                      {roles.map((role) => {
                        const level = levelOf(levels, family, current(role));
                        return (
                          <td key={role.id} data-level={level}>
                            {levelLabel(level)}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        ) : view === "create" ? (
          <section
            className="access-sheet"
            aria-labelledby="access-create-title"
          >
            <header>
              <h3 id="access-create-title">
                {t("settings.accessRoles.createTitle")}
              </h3>
            </header>
            <form
              onSubmit={(event) => {
                event.preventDefault();
                const form = event.currentTarget;
                const source = roles.find((role) => role.id === fromId);
                const permissions = !source
                  ? []
                  : source.systemKey === "admin"
                    ? available
                    : known(source.permissions);
                void creation.run(async () => {
                  const created = await api.request(
                    "/api/v1/access-roles",
                    idResponseSchema,
                    {
                      method: "POST",
                      body: {
                        name: text(form, "name"),
                        permissions: permissions.filter(can),
                      },
                    },
                  );
                  setSelectedId(created.id);
                });
              }}
            >
              <Field label={t("common.name")}>
                <input autoFocus name="name" required maxLength={120} />
              </Field>
              <Field label={t("settings.accessRoles.startFrom")}>
                <select
                  name="from"
                  value={fromId}
                  onChange={(event) => setFromId(event.currentTarget.value)}
                >
                  <option value={NO_PERMISSION}>
                    {t("settings.accessRoles.noPermission")}
                  </option>
                  {roles.map((role) => (
                    <option key={role.id} value={role.id}>
                      {roleName(role)}
                    </option>
                  ))}
                </select>
              </Field>
              {((source) => {
                // What one does not hold is not copied, and is said so.
                const from = !source
                  ? []
                  : source.systemKey === "admin"
                    ? available
                    : known(source.permissions);
                const dropped = from.filter((key) => !can(key)).length;
                return dropped > 0 ? (
                  <p className="notice" role="status">
                    {t("settings.accessRoles.notCopied", { count: dropped })}
                  </p>
                ) : null;
              })(roles.find((role) => role.id === fromId))}
              {creation.error != null && <ErrorNotice error={creation.error} />}
              <SaveBar
                busy={creation.busy}
                label={t("settings.accessRoles.create")}
                onCancel={() => setView("sheet")}
              />
            </form>
          </section>
        ) : (
          selected && (
            <section
              className="access-sheet"
              aria-labelledby="access-sheet-title"
            >
              <header>
                {renaming && renamable(selected) ? (
                  <form
                    className="access-rename"
                    onSubmit={(event) => {
                      event.preventDefault();
                      const typed = text(event.currentTarget, "name");
                      // A system role left on its translated label keeps its
                      // stored default name, which brings the translation back.
                      const name =
                        selected.systemKey &&
                        !selected.renamed &&
                        typed === roleName(selected)
                          ? selected.name
                          : typed;
                      void renamingMutation.run(() =>
                        api.request(
                          `/api/v1/access-roles/${selected.id}`,
                          idResponseSchema,
                          {
                            method: "PUT",
                            body: {
                              name,
                              permissions: known(selected.permissions),
                            },
                          },
                        ),
                      );
                    }}
                  >
                    <input
                      autoFocus
                      name="name"
                      aria-label={t("settings.accessRoles.rename", {
                        name: roleName(selected),
                      })}
                      defaultValue={roleName(selected)}
                      required
                      maxLength={120}
                      disabled={renamingMutation.busy}
                    />
                    <Button
                      disabled={renamingMutation.busy}
                      onClick={() => setRenaming(false)}
                    >
                      {t("common.cancel")}
                    </Button>
                    <Button
                      type="submit"
                      className="primary"
                      disabled={renamingMutation.busy}
                    >
                      {renamingMutation.busy
                        ? t("common.saving")
                        : t("common.save")}
                    </Button>
                  </form>
                ) : (
                  <div>
                    <h3 id="access-sheet-title">
                      {selected.systemKey === "admin" && (
                        <Lock size={15} aria-hidden="true" />
                      )}
                      {roleName(selected)}
                    </h3>
                    <small className="muted">{meta(selected)}</small>
                  </div>
                )}
                {!renaming && (
                  <span className="actions">
                    {isAdmin &&
                      (selected.systemKey === "member" ||
                        selected.systemKey === "viewer") && (
                        <Button
                          className="ghost"
                          aria-label={t("settings.accessRoles.reset", {
                            name: roleName(selected),
                          })}
                          title={t("settings.accessRoles.reset", {
                            name: roleName(selected),
                          })}
                          onClick={() => reset(selected)}
                        >
                          <RotateCcw size={14} />{" "}
                          {t("settings.accessRoles.resetShort")}
                        </Button>
                      )}
                    {renamable(selected) && (
                      <Button
                        className="ghost icon-button"
                        aria-label={t("settings.accessRoles.rename", {
                          name: roleName(selected),
                        })}
                        title={t("settings.accessRoles.rename", {
                          name: roleName(selected),
                        })}
                        onClick={() => {
                          setRemoving(false);
                          setRenaming(true);
                        }}
                      >
                        <Pencil size={14} />
                      </Button>
                    )}
                    {selected.systemKey === null && (
                      <>
                        <Button
                          className="ghost icon-button"
                          aria-label={t("settings.accessRoles.delete", {
                            name: selected.name,
                          })}
                          title={
                            selected.memberCount
                              ? t("settings.accessRoles.inUse")
                              : t("settings.accessRoles.delete", {
                                  name: selected.name,
                                })
                          }
                          disabled={selected.memberCount > 0}
                          onClick={() => setRemoving(true)}
                        >
                          <Trash2 size={14} />
                        </Button>
                      </>
                    )}
                  </span>
                )}
              </header>
              {renamingMutation.error != null && renaming && (
                <ErrorNotice error={renamingMutation.error} />
              )}
              {removing && selected.systemKey === null && (
                <InlineConfirm
                  title={t("settings.accessRoles.deleteTitle", {
                    name: selected.name,
                  })}
                  description={t("settings.accessRoles.deleteDescription")}
                  busy={deletion.busy}
                  error={deletion.error}
                  onCancel={() => setRemoving(false)}
                  onConfirm={() =>
                    void deletion.run(async () => {
                      await api.request(
                        `/api/v1/access-roles/${selected.id}`,
                        okSchema,
                        { method: "DELETE" },
                      );
                      setDraft((previous) => {
                        const next = { ...previous };
                        delete next[selected.id];
                        return next;
                      });
                    })
                  }
                />
              )}
              {selected.systemKey === "admin" && (
                <p className="muted">{t("settings.accessRoles.adminDetail")}</p>
              )}
              {selected.systemKey !== null &&
                selected.systemKey !== "admin" &&
                !isAdmin && (
                  <p className="muted">
                    {t("settings.accessRoles.systemAdminOnly")}
                  </p>
                )}
              {renaming && selected.systemKey !== null && (
                <p className="muted small">
                  {t("settings.accessRoles.renameSystemHint", {
                    name: t(`roles.${selected.systemKey}`),
                  })}
                </p>
              )}
              <ul className="access-families">
                {families.map(({ family, levels }) => {
                  const level = levelOf(levels, family, current(selected));
                  const open = details.has(family.id);
                  const admin = selected.systemKey === "admin";
                  return (
                    <li key={family.id} className="access-family-item">
                      <div className="access-family-row">
                        <strong>{family.label}</strong>
                        <div
                          className="access-levels"
                          role="radiogroup"
                          aria-label={t("settings.accessRoles.family", {
                            family: family.label,
                            role: roleName(selected),
                          })}
                        >
                          {levels.map((option) => {
                            const allowed =
                              !admin && levelAllowed(selected, family, option);
                            return (
                              <button
                                key={option.level}
                                type="button"
                                role="radio"
                                aria-checked={level === option.level}
                                disabled={!allowed}
                                title={
                                  !admin && !allowed
                                    ? t("settings.accessRoles.notHeld")
                                    : undefined
                                }
                                onClick={() =>
                                  applyLevel(selected, family, option)
                                }
                              >
                                {levelLabel(option.level)}
                              </button>
                            );
                          })}
                        </div>
                        {level === "custom" && (
                          <span className="badge">{levelLabel("custom")}</span>
                        )}
                        <Button
                          className="ghost access-detail-toggle"
                          aria-expanded={open}
                          aria-label={t("settings.accessRoles.toggle", {
                            family: family.label,
                          })}
                          onClick={() => toggleDetails(family.id)}
                        >
                          {t("settings.accessRoles.details")}
                          {open ? (
                            <ChevronDown size={14} aria-hidden="true" />
                          ) : (
                            <ChevronRight size={14} aria-hidden="true" />
                          )}
                        </Button>
                      </div>
                      {open && (
                        <ul className="access-permissions">
                          {family.rows.map((row) => {
                            const blocked = locked(selected, row.key);
                            return (
                              <li key={row.key}>
                                <label>
                                  <input
                                    type="checkbox"
                                    aria-label={t("settings.accessRoles.cell", {
                                      permission: row.label,
                                      role: roleName(selected),
                                    })}
                                    title={
                                      blocked && !admin
                                        ? t("settings.accessRoles.notHeld")
                                        : undefined
                                    }
                                    checked={current(selected).includes(
                                      row.key,
                                    )}
                                    disabled={blocked}
                                    onChange={(event) => {
                                      const on = event.currentTarget.checked;
                                      edit(selected, (next) => {
                                        if (on) next.add(row.key);
                                        else next.delete(row.key);
                                      });
                                    }}
                                  />
                                  <span>
                                    {row.label}
                                    {row.hint && <small>{row.hint}</small>}
                                  </span>
                                </label>
                              </li>
                            );
                          })}
                        </ul>
                      )}
                    </li>
                  );
                })}
              </ul>
            </section>
          )
        )}
      </div>
      {save.error != null && <ErrorNotice error={save.error} />}
      {changed.length > 0 ? (
        <div className="access-save">
          <p role="status">
            {t("settings.accessRoles.pending", { count: changed.length })}
          </p>
          <Button disabled={save.busy} onClick={() => setDraft({})}>
            {t("settings.accessRoles.discard")}
          </Button>
          <Button
            className="primary"
            disabled={save.busy}
            onClick={() =>
              void save.run(async () => {
                try {
                  for (const role of changed) {
                    await api.request(
                      `/api/v1/access-roles/${role.id}`,
                      idResponseSchema,
                      {
                        method: "PUT",
                        body: {
                          name: role.name,
                          permissions: known(current(role)),
                        },
                      },
                    );
                    setDraft((previous) => {
                      const next = { ...previous };
                      delete next[role.id];
                      return next;
                    });
                  }
                } finally {
                  reload();
                }
              })
            }
          >
            {save.busy ? t("common.saving") : t("settings.accessRoles.save")}
          </Button>
        </div>
      ) : (
        saved && (
          <p role="status" className="notice">
            {t("settings.accessRoles.saved")}
          </p>
        )
      )}
    </>,
    t("settings.accessRoles.count", { count: roles.length }),
    <>
      <Button
        className="ghost"
        aria-pressed={view === "compare"}
        onClick={() => setView(view === "compare" ? "sheet" : "compare")}
      >
        <Columns3 size={15} /> {t("settings.accessRoles.compare")}
      </Button>
      <Button className="primary" onClick={() => setView("create")}>
        <Plus size={15} /> {t("settings.accessRoles.create")}
      </Button>
    </>,
  );
}

import { ChevronDown, ChevronRight, Pencil, Plus, Trash2 } from "lucide-react";
import { useCallback, useMemo, useState } from "react";
import {
  rolesResponseSchema,
  idResponseSchema,
  okSchema,
} from "@scalengi/contracts";
import type { BusinessRole } from "@scalengi/contracts";
import { errorMessage, type ApiClient } from "../../shared/api.js";
import {
  sameResource,
  useResource,
  useMutation,
} from "../../shared/use-resource.js";
import { Button, ErrorNotice, Field, text, Empty } from "../../shared/ui.js";
import {
  DataTable,
  type ColumnDef,
  type RowDragOptions,
} from "../../shared/data-table/DataTable.js";
import { ListWithDetail } from "../../shared/detail-panel/DetailPanel.js";
import {
  EditPanel,
  InlineConfirm,
  PageBar,
  SettingsSurface,
} from "../../shared/settings-page/SettingsPage.js";
import { useI18n } from "../../shared/i18n/public.js";
import {
  canMoveFunction,
  childCounts,
  functionRows,
  functionTree,
  initialExpansion,
  moveFunction,
  parentChoices,
  type FunctionRow,
} from "./function-tree.js";

const noRoles: BusinessRole[] = [];

/**
 * Business functions (hierarchy): the tree on the left, the selected
 * or new function edited on the right. A function is dragged onto another to become
 * its child, or onto the top-level strip; the panel's parent choice does the same from
 * the keyboard. Moves show at once and are undone if the server refuses them.
 */
export function RolesSettings({ api }: { api: ApiClient }) {
  const { t } = useI18n();
  // The whole hierarchy is read at once: an organization has at most 500 functions.
  const load = useCallback(
    async (signal: AbortSignal) =>
      (await api.request("/api/v1/roles", rolesResponseSchema, { signal }))
        .roles,
    [api],
  );
  const { state, reload } = useResource(load, true, sameResource);
  const server = state.status === "ready" ? state.data : noRoles;
  // Functions as shown: the server's, with the moves waiting for its answer.
  const [local, setLocal] = useState({ base: server, roles: server });
  if (local.base !== server) setLocal({ base: server, roles: server });
  const roles = local.base === server ? local.roles : server;

  const [expandedState, setExpanded] = useState<Set<string> | null>(null);
  const expanded = useMemo(
    () => expandedState ?? initialExpansion(roles, []),
    [expandedState, roles],
  );
  const toggle = useCallback(
    (id: string) =>
      setExpanded((previous) => {
        const next = new Set(previous ?? expanded);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      }),
    [expanded],
  );
  const [search, setSearch] = useState("");
  const tree = useMemo(() => functionTree(roles), [roles]);
  const rows = useMemo(
    () => functionRows(tree, expanded, search),
    [tree, expanded, search],
  );
  const counts = useMemo(() => childCounts(roles), [roles]);

  /** The function open in the panel: its id, "new" while creating one. */
  const [selectedId, setSelectedId] = useState<string | null>(null);
  /** Bumped by the row's delete action: the panel opens on its confirmation. */
  const [deleteRequest, setDeleteRequest] = useState(0);
  const [announce, setAnnounce] = useState("");
  const [moveError, setMoveError] = useState<{
    name: string;
    error: unknown;
  } | null>(null);
  const [rootZone, setRootZone] = useState<HTMLDivElement | null>(null);

  const move = useCallback(
    (role: BusinessRole, parentId: string | null) => {
      if (!canMoveFunction(roles, role.id, parentId)) return;
      const previous = role.parentId ?? null;
      const parent = roles.find((r) => r.id === parentId);
      setLocal((current) => ({
        ...current,
        roles: moveFunction(current.roles, role.id, parentId),
      }));
      if (parentId)
        setExpanded((open) => new Set(open ?? expanded).add(parentId));
      setMoveError(null);
      setAnnounce(
        parent
          ? t("settings.functions.moved", {
              name: role.name,
              parent: parent.name,
            })
          : t("settings.functions.movedRoot", { name: role.name }),
      );
      api
        .request(`/api/v1/roles/${role.id}`, idResponseSchema, {
          method: "PUT",
          body: { name: role.name, parentId },
        })
        .then(reload, (error: unknown) => {
          setLocal((current) => ({
            ...current,
            roles: moveFunction(current.roles, role.id, previous),
          }));
          setAnnounce("");
          setMoveError({ name: role.name, error });
        });
    },
    [api, roles, expanded, reload, t],
  );

  const rowDrag = useMemo<RowDragOptions<FunctionRow>>(
    () => ({
      canDrag: () => true,
      canDrop: (row, target) =>
        canMoveFunction(roles, row.role.id, target.role.id),
      onDrop: (row, target) => move(row.role, target?.role.id ?? null),
      rootZone,
      label: (row) => row.role.name,
    }),
    [roles, move, rootZone],
  );

  const columns = useMemo<ColumnDef<FunctionRow>[]>(
    () => [
      {
        id: "name",
        header: t("common.name"),
        accessorFn: (row) => row.role.name,
        size: 360,
        enableSorting: false,
        meta: { filter: false },
        cell: ({ row: { original: row } }) => (
          <span
            className="function-cell"
            style={{ paddingInlineStart: `${row.depth * 20}px` }}
          >
            {row.hasChildren ? (
              <button
                type="button"
                className="ghost icon-button function-fold"
                aria-expanded={row.expanded}
                aria-label={t(
                  row.expanded
                    ? "settings.functions.collapse"
                    : "settings.functions.expand",
                  { name: row.role.name },
                )}
                disabled={search.trim().length > 0}
                onClick={() => toggle(row.role.id)}
              >
                {row.expanded ? (
                  <ChevronDown size={14} aria-hidden="true" />
                ) : (
                  <ChevronRight size={14} aria-hidden="true" />
                )}
              </button>
            ) : (
              <span className="function-fold" aria-hidden="true" />
            )}
            <strong>{row.role.name}</strong>
            {row.role.aliases && row.role.aliases.length > 0 && (
              <span className="muted function-aliases">
                {row.role.aliases.join(", ")}
              </span>
            )}
          </span>
        ),
      },
      {
        id: "children",
        header: t("settings.functions.children"),
        accessorFn: (row) => counts.get(row.role.id) ?? 0,
        size: 140,
        enableSorting: false,
        meta: { filter: false },
      },
      {
        id: "actions",
        header: () => (
          <span className="sr-only">{t("settings.functions.actions")}</span>
        ),
        size: 110,
        meta: { title: t("settings.functions.actions") },
        cell: ({ row: { original: row } }) => {
          const children = counts.get(row.role.id) ?? 0;
          return (
            <span className="row-actions">
              <Button
                className="ghost icon-button"
                aria-label={t("settings.functions.edit", {
                  name: row.role.name,
                })}
                title={t("settings.functions.edit", { name: row.role.name })}
                onClick={() => setSelectedId(row.role.id)}
              >
                <Pencil size={14} aria-hidden="true" />
              </Button>
              <Button
                className="ghost icon-button danger-text"
                aria-label={t("settings.functions.delete", {
                  name: row.role.name,
                })}
                title={
                  children
                    ? t("settings.functions.hasChildren", { count: children })
                    : t("settings.functions.delete", { name: row.role.name })
                }
                disabled={children > 0}
                onClick={() => {
                  setSelectedId(row.role.id);
                  setDeleteRequest((n) => n + 1);
                }}
              >
                <Trash2 size={14} aria-hidden="true" />
              </Button>
            </span>
          );
        },
      },
    ],
    [t, counts, search, toggle],
  );
  const selected =
    selectedId === "new" ? null : roles.find((role) => role.id === selectedId);
  const create = (
    <Button className="primary" onClick={() => setSelectedId("new")}>
      <Plus size={15} /> {t("settings.functions.create")}
    </Button>
  );
  return (
    <SettingsSurface
      bar={
        <PageBar
          title={t("settings.functions.title")}
          count={t("settings.functions.count", { count: roles.length })}
          description={t("settings.functions.description")}
          search={{
            label: t("settings.functions.search"),
            value: search,
            onChange: setSearch,
          }}
        >
          {create}
        </PageBar>
      }
    >
      <ListWithDetail
        detail={
          selected !== undefined &&
          state.status === "ready" && (
            <FunctionPanel
              key={`${selected?.id ?? "new"}:${selected?.parentId ?? ""}:${deleteRequest}`}
              api={api}
              role={selected}
              roles={roles}
              childCount={selected ? (counts.get(selected.id) ?? 0) : 0}
              confirmFirst={deleteRequest > 0}
              onClose={() => {
                setSelectedId(null);
                setDeleteRequest(0);
              }}
              onSaved={(id) => {
                setSelectedId(id);
                setMoveError(null);
                setDeleteRequest(0);
                reload();
              }}
            />
          )
        }
      >
        <div className="settings-list function-list">
          <p className="sr-only" role="status">
            {announce}
          </p>
          {moveError && (
            <div role="alert" className="notice error">
              {t("settings.functions.moveFailed", { name: moveError.name })}{" "}
              {errorMessage(moveError.error)}
            </div>
          )}
          {state.status === "error" ? (
            <ErrorNotice error={state.error} retry={reload} />
          ) : (
            <>
              {roles.length > 0 && (
                <div
                  ref={setRootZone}
                  className="function-root-zone muted"
                  aria-hidden="true"
                >
                  {t("settings.functions.dropHint")}
                </div>
              )}
              <p className="sr-only">{t("settings.functions.keyboardHint")}</p>
              <DataTable
                caption={t("settings.functions.caption")}
                data={rows}
                columns={columns}
                getRowId={(row) => row.role.id}
                activeId={selected?.id}
                onOpen={(row) => setSelectedId(row.role.id)}
                hasMore={false}
                loading={state.status === "loading"}
                onLoadMore={() => undefined}
                density="compact"
                paginate={false}
                rowDrag={rowDrag}
                empty={
                  search.trim() ? (
                    <p className="muted">
                      {t("settings.members.noFunctionMatch")}
                    </p>
                  ) : (
                    <Empty title={t("settings.functions.empty")}>
                      {create}
                    </Empty>
                  )
                }
              />
            </>
          )}
        </div>
      </ListWithDetail>
    </SettingsSurface>
  );
}

/** A function created or edited in the panel; deleting asks first, in place. */
function FunctionPanel({
  api,
  role,
  roles,
  childCount,
  confirmFirst,
  onClose,
  onSaved,
}: {
  api: ApiClient;
  /** Null while creating. */
  role: BusinessRole | null;
  roles: readonly BusinessRole[];
  /** Direct sub-functions: a function that has some cannot be deleted. */
  childCount: number;
  /** Opened from the row's delete action: the confirmation shows at once. */
  confirmFirst: boolean;
  onClose: () => void;
  /** The function to keep open after saving, null once deleted. */
  onSaved: (id: string | null) => void;
}) {
  const { t } = useI18n();
  const [name, setName] = useState(role?.name ?? "");
  const [parentId, setParentId] = useState(role?.parentId ?? "");
  const [aliases, setAliases] = useState((role?.aliases ?? []).join(", "));
  const aliasList = splitAliases(aliases);
  const [confirm, setConfirm] = useState(confirmFirst && childCount === 0);
  const mutation = useMutation(() => undefined);
  const deletion = useMutation(() => onSaved(null));
  const choices = useMemo(
    () => parentChoices(roles, role?.id ?? null),
    [roles, role],
  );
  const title = role
    ? t("settings.functions.editTitle", { name: role.name })
    : t("settings.functions.create");
  const dirty = role
    ? name.trim() !== role.name ||
      parentId !== (role.parentId ?? "") ||
      aliasList.join("\n") !== (role.aliases ?? []).join("\n")
    : name.trim() !== "";
  return (
    <EditPanel
      title={title}
      onClose={onClose}
      busy={mutation.busy || deletion.busy}
      error={mutation.error}
      dirty={dirty}
      submitLabel={role ? undefined : t("settings.functions.create")}
      footerStart={
        role &&
        !confirm &&
        childCount === 0 && (
          <Button
            className="ghost danger-text"
            onClick={() => setConfirm(true)}
          >
            <Trash2 size={15} />{" "}
            {t("settings.functions.delete", { name: role.name })}
          </Button>
        )
      }
      onSubmit={(event) => {
        event.preventDefault();
        const form = event.currentTarget;
        void mutation.run(async () => {
          const saved = await api.request(
            `/api/v1/roles${role ? `/${role.id}` : ""}`,
            idResponseSchema,
            {
              method: role ? "PUT" : "POST",
              body: {
                name: text(form, "name"),
                parentId: text(form, "parentId") || null,
                aliases: aliasList,
              },
            },
          );
          onSaved(saved.id);
        });
      }}
    >
      <p className="muted edit-panel-intro">
        {t("settings.functions.description")}
      </p>
      <Field label={t("common.name")}>
        <input
          autoFocus={!confirm}
          name="name"
          value={name}
          onChange={(event) => setName(event.target.value)}
          required
          maxLength={120}
        />
      </Field>
      <Field
        label={t("settings.functions.aliases")}
        hint={t("settings.functions.aliasesHint")}
      >
        <input
          name="aliases"
          value={aliases}
          onChange={(event) => setAliases(event.target.value)}
          maxLength={320}
          aria-invalid={aliasList.length > 5 || undefined}
        />
      </Field>
      <Field label={t("settings.functions.parent")}>
        <select
          name="parentId"
          value={parentId}
          onChange={(event) => setParentId(event.target.value)}
        >
          <option value="">{t("settings.functions.topLevel")}</option>
          {choices.map(({ role: r, depth }) => (
            <option key={r.id} value={r.id}>
              {`${"   ".repeat(depth)}${r.name}`}
            </option>
          ))}
        </select>
      </Field>
      {role && childCount > 0 && (
        <p className="muted">
          {t("settings.functions.hasChildren", { count: childCount })}
        </p>
      )}
      {role && confirm && (
        <InlineConfirm
          title={t("settings.functions.deleteTitle", { name: role.name })}
          description={t("settings.functions.deleteDescription")}
          busy={deletion.busy}
          error={deletion.error}
          onCancel={() => setConfirm(false)}
          onConfirm={() =>
            void deletion.run(() =>
              api.request(`/api/v1/roles/${role.id}`, okSchema, {
                method: "DELETE",
              }),
            )
          }
        />
      )}
    </EditPanel>
  );
}

/** Aliases typed as a comma-separated list: trimmed, without blanks or repeats. */
export function splitAliases(value: string): string[] {
  const seen = new Set<string>();
  return value
    .split(",")
    .map((alias) => alias.trim().slice(0, 60))
    .filter((alias) => {
      const key = alias.toLocaleLowerCase("fr");
      if (!alias || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

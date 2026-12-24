import { useCallback, useMemo, useState } from "react";
import {
  accessRolesResponseSchema,
  authenticationConfigSchema,
  memberAddedSchema,
  memberAuthenticationSchema,
  memberAuthenticationsSchema,
  memberPageSchema,
  rolesResponseSchema,
  okSchema,
} from "@scalengi/contracts";
import type {
  AccessRole,
  BusinessRole,
  Member,
  MemberAuthProvider,
} from "@scalengi/contracts";
import type { ApiClient } from "../../shared/api.js";
import { useResource, useMutation } from "../../shared/use-resource.js";
import { Button, Empty, ErrorNotice, Field, text } from "../../shared/ui.js";
import { MemberSessions } from "./AccountSessions.js";
import { MemberSecondFactor } from "./SecondFactorSettings.js";
import { Copy, Eye, EyeOff, KeyRound, Plus, UserMinus } from "lucide-react";
import { useI18n } from "../../shared/i18n/public.js";
import { useAccessRoleName } from "./AccessRolesSettings.js";
import {
  DataTable,
  type ColumnDef,
} from "../../shared/data-table/DataTable.js";
import { usePagedList } from "../../shared/data-table/use-paged-list.js";
import { ListWithDetail } from "../../shared/detail-panel/DetailPanel.js";
import {
  EditPanel,
  InlineConfirm,
  PageBar,
  SettingRow,
  SettingsSurface,
} from "../../shared/settings-page/SettingsPage.js";
import { FunctionTreePicker } from "./FunctionTreePicker.js";

/** Value of the access selector for the owner, who is an administrator with governance. */
const OWNER = "owner";
const AUTH_PROVIDERS: readonly MemberAuthProvider[] = ["local", "oidc", "both"];
/** A password the identity service accepts, for "Générer": shown to the administrator. */
export function generatedPassword(): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
  for (;;) {
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    // The low six bits of each byte, kept only under the alphabet length (rejection
    // sampling): every letter is equally likely.
    const letters = [...bytes]
      .map((b) => b & 63)
      .filter((v) => v < alphabet.length)
      .slice(0, 16)
      .map((v) => alphabet[v]);
    if (letters.length < 16) continue;
    const value = [0, 4, 8, 12]
      .map((i) => letters.slice(i, i + 4).join(""))
      .join("-");
    if (/[A-Z]/.test(value) && /[a-z]/.test(value) && /\d/.test(value))
      return value;
  }
}
/** Value of the access selector of a member: owner, administrator or an access role. */
function accessKey(
  access: readonly { id: string; systemKey?: string | null }[],
  m: Pick<Member, "role" | "accessRoleId">,
): string {
  if (m.role === "owner") return OWNER;
  if (m.role === "admin")
    return access.find((r) => r.systemKey === "admin")?.id ?? "";
  return (
    m.accessRoleId ?? access.find((r) => r.systemKey === "member")?.id ?? ""
  );
}
/** Governance and access role chosen in the access selector. */
function accessOf(
  access: readonly AccessRole[],
  key: string,
): Pick<Member, "role" | "accessRoleId"> {
  if (key === OWNER) return { role: "owner", accessRoleId: null };
  if (access.find((r) => r.id === key)?.systemKey === "admin")
    return { role: "admin", accessRoleId: null };
  return { role: "member", accessRoleId: key };
}
/**
 * The administration permissions. A manager of the members hands
 * out any role without one of these that it lacks; business permissions do not count.
 * Same list as ADMINISTRATION_PERMISSIONS in the core API.
 */
const ADMINISTRATION = [
  "members.manage",
  "roles.manage",
  "audit.read",
  "auth.manage",
  "org.settings",
];
export function withinAdministration(
  permissions: readonly string[],
  held: readonly string[],
): boolean {
  return permissions.every(
    (key) => !ADMINISTRATION.includes(key) || held.includes(key),
  );
}
const sameIds = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((id) => b.includes(id));

type Directory = {
  roles: readonly BusinessRole[];
  access: readonly AccessRole[];
  /** Sign-in modes, read and changed by instance administrators only. */
  canManageAccounts: boolean;
  ssoReady: boolean;
};

/**
 * Users: the members as a list; the selected member, or a new one,
 * in the panel on the right with explicit saving. Removing asks first, in the
 * panel. A deactivated member keeps their membership but loses all access
 * (enforced by the database); a generated password is shown once, above the list.
 */
export function MembersSettings({
  api,
  isOwner,
  isAdmin,
  held,
  onSaved,
}: {
  api: ApiClient;
  isOwner: boolean;
  isAdmin: boolean;
  /** Permissions of the current account, to offer only roles it may assign. */
  held: readonly string[];
  onSaved: () => void;
}) {
  const { t } = useI18n();
  const roleName = useAccessRoleName();
  // Roles and access roles name the members; the members themselves are paged.
  const load = useCallback(
    async (signal: AbortSignal) => ({
      roles: (
        await api.request("/api/v1/roles", rolesResponseSchema, { signal })
      ).roles,
      access: (
        await api.request("/api/v1/access-roles", accessRolesResponseSchema, {
          signal,
        })
      ).roles,
      // Sign-in modes come from the identity service: when it does not
      // answer, the members are still listed and edited, without them.
      auth: await api
        .request(
          "/api/v1/members/authentication",
          memberAuthenticationsSchema,
          {
            signal,
          },
        )
        .catch(() => null),
      sso: await api
        .request("/api/auth/oidc/config", authenticationConfigSchema, {
          signal,
        })
        .catch(() => null),
    }),
    [api],
  );
  const fetchMembers = useCallback(
    async (query: URLSearchParams, signal?: AbortSignal) => {
      const page = await api.request(
        `/api/v1/members/search?${query.toString()}`,
        memberPageSchema,
        signal ? { signal } : {},
      );
      return { items: page.members, total: page.total };
    },
    [api],
  );
  const members = usePagedList<Member>(fetchMembers);
  const { state, reload: reloadDirectory } = useResource(load);
  const reload = () => {
    reloadDirectory();
    void members.reload();
  };
  /** The member open in the panel: an id, "new" while adding one. */
  const [selectedId, setSelectedId] = useState<string | null>(null);
  /** A generated password, shown once after it was set. */
  const [revealed, setRevealed] = useState<{
    name: string;
    password: string;
  } | null>(null);
  const data = state.status === "ready" ? state.data : null;
  const directory = useMemo<Directory | null>(
    () =>
      data && {
        roles: data.roles,
        access: data.access,
        canManageAccounts: data.auth?.canManage ?? false,
        ssoReady: data.sso?.enabled ?? false,
      },
    [data],
  );
  const modeOf = useCallback(
    (m: Member): MemberAuthProvider | undefined =>
      data?.auth?.accounts.find((account) => account.id === m.id)?.authProvider,
    [data],
  );
  const accessName = useCallback(
    (key: string) =>
      key === OWNER
        ? t("settings.members.ownerOption")
        : ((role) => (role ? roleName(role) : ""))(
            data?.access.find((r) => r.id === key),
          ),
    [data, roleName, t],
  );
  const functionName = useCallback(
    (id: string) => data?.roles.find((r) => r.id === id)?.name ?? "",
    [data],
  );
  const modeName = useCallback(
    (mode: string) =>
      t(`settings.members.authModes.${mode as MemberAuthProvider}`),
    [t],
  );
  const columns = useMemo<ColumnDef<Member>[]>(
    () => [
      {
        id: "user",
        header: t("settings.members.user"),
        // Sorted by name, filtered on name and email.
        accessorFn: (m) => `${m.name} ${m.email}`,
        size: 280,
        cell: ({ row: { original: m } }) => (
          <span className="cell-person">
            <strong>{m.name}</strong>
            <small className="table-secondary">{m.email}</small>
          </span>
        ),
      },
      {
        id: "role",
        header: t("settings.members.role"),
        accessorFn: (m) => (data ? accessKey(data.access, m) : null),
        meta: { filter: "select", label: accessName },
        size: 220,
        cell: ({ row: { original: m } }) =>
          data ? accessName(accessKey(data.access, m)) : "",
      },
      {
        id: "functions",
        header: t("settings.members.functions"),
        accessorFn: (m) => m.roleIds,
        meta: { filter: "select", label: functionName },
        size: 260,
        cell: ({ row: { original: m } }) =>
          m.roleIds.length ? (
            m.roleIds.map(functionName).filter(Boolean).join(", ")
          ) : (
            <span className="cell-empty">
              {t("settings.members.noFunction")}
            </span>
          ),
      },
      ...(data?.auth?.canManage
        ? [
            {
              id: "authentication",
              header: t("settings.members.authMode"),
              accessorFn: (m: Member) => modeOf(m) ?? null,
              meta: { filter: "select", label: modeName },
              size: 160,
              cell: ({
                row: { original: m },
              }: {
                row: { original: Member };
              }) => {
                const mode = modeOf(m);
                return mode ? modeName(mode) : "—";
              },
            } satisfies ColumnDef<Member>,
          ]
        : []),
      {
        id: "active",
        header: t("settings.members.active"),
        accessorFn: (m) => m.active,
        size: 120,
        cell: ({ row: { original: m } }) =>
          m.active ? (
            <span className="badge status-active">
              {t("settings.members.active")}
            </span>
          ) : (
            <span className="badge">{t("settings.members.inactive")}</span>
          ),
      },
    ],
    [t, data, accessName, functionName, modeOf, modeName],
  );
  const selected =
    selectedId === "new"
      ? null
      : members.items.find((m) => m.id === selectedId);
  const add = (
    <Button className="primary" onClick={() => setSelectedId("new")}>
      <Plus size={15} /> {t("settings.members.add")}
    </Button>
  );
  return (
    <SettingsSurface
      bar={
        <PageBar
          title={t("settings.members.title")}
          count={t("settings.members.count", { count: members.total })}
          description={t("settings.members.description")}
          search={{
            label: t("settings.members.search"),
            value: members.search,
            onChange: members.setSearch,
          }}
        >
          {add}
        </PageBar>
      }
    >
      <ListWithDetail
        detail={
          directory &&
          selected !== undefined && (
            <MemberPanel
              key={selected?.id ?? "new"}
              api={api}
              member={selected}
              mode={selected ? modeOf(selected) : undefined}
              directory={directory}
              isOwner={isOwner}
              assignable={(role) =>
                role.systemKey === "admin"
                  ? isOwner
                  : isAdmin || withinAdministration(role.permissions, held)
              }
              manageable={(m) =>
                isAdmin ||
                withinAdministration(
                  directory.access.find(
                    (role) => role.id === accessKey(directory.access, m),
                  )?.permissions ?? [],
                  held,
                )
              }
              onClose={() => setSelectedId(null)}
              onRevealed={setRevealed}
              onSaved={(keep) => {
                if (!keep) setSelectedId(null);
                reload();
                onSaved();
              }}
            />
          )
        }
      >
        <div className="settings-list">
          {revealed && (
            <div className="notice temporary-password-notice" role="status">
              <strong>
                {t("settings.members.temporaryTitle", { name: revealed.name })}
              </strong>
              <p className="muted">
                {t("settings.members.temporaryDescription")}
              </p>
              <div className="temporary-password">
                <input
                  readOnly
                  aria-label={t("settings.members.password")}
                  value={revealed.password}
                  onFocus={(e) => e.currentTarget.select()}
                />
                <Button
                  onClick={() =>
                    void navigator.clipboard?.writeText(revealed.password)
                  }
                >
                  {t("settings.members.copy")}
                </Button>
                <Button onClick={() => setRevealed(null)}>
                  {t("common.close")}
                </Button>
              </div>
            </div>
          )}
          {state.status === "error" ? (
            <ErrorNotice error={state.error} retry={reload} />
          ) : members.error !== null ? (
            <ErrorNotice error={members.error} retry={reload} />
          ) : (
            <DataTable
              caption={t("settings.members.caption")}
              data={members.items}
              columns={columns}
              getRowId={(m) => m.id}
              activeId={selected?.id}
              onOpen={(m) => setSelectedId(m.id)}
              rowClassName={(m) => (m.active ? "" : "row-inactive")}
              hasMore={members.hasMore}
              loading={members.loading}
              onLoadMore={() => void members.loadMore()}
              density="compact"
              empty={<Empty title={t("settings.members.empty")} />}
            />
          )}
        </div>
      </ListWithDetail>
    </SettingsSurface>
  );
}

/**
 * A member in the panel: access role, functions, sign-in mode and activity,
 * saved together; a password chosen by an instance administrator and the
 * removal from the organization apart. `member` null adds a member.
 */
function MemberPanel({
  api,
  member,
  mode,
  directory,
  isOwner,
  assignable,
  manageable,
  onClose,
  onRevealed,
  onSaved,
}: {
  api: ApiClient;
  member: Member | null;
  mode: MemberAuthProvider | undefined;
  directory: Directory;
  isOwner: boolean;
  /** A delegated manager assigns only roles within its own permissions. */
  assignable: (role: AccessRole) => boolean;
  /** And changes, removes or deactivates only members within them. */
  manageable: (member: Member) => boolean;
  onClose: () => void;
  onRevealed: (revealed: { name: string; password: string }) => void;
  /** After saving; `keep` leaves the member open. */
  onSaved: (keep: boolean) => void;
}) {
  const { t } = useI18n();
  const roleName = useAccessRoleName();
  const { access, roles, canManageAccounts, ssoReady } = directory;
  // A new member starts with Membre when it may be assigned, else the first role that
  // may: the form never preselects a role that would be refused.
  const memberRole = access.find((role) => role.systemKey === "member");
  const initialAccess = member
    ? accessKey(access, member)
    : ((memberRole && assignable(memberRole)
        ? memberRole
        : access.find((role) => role.systemKey !== "admin" && assignable(role))
      )?.id ?? "");
  const [accessValue, setAccessValue] = useState(initialAccess);
  const [roleIds, setRoleIds] = useState<readonly string[]>(
    member?.roleIds ?? [],
  );
  const [active, setActive] = useState(member?.active ?? true);
  const [authMode, setAuthMode] = useState<MemberAuthProvider>(mode ?? "local");
  const [password, setPassword] = useState("");
  const [passwordOpen, setPasswordOpen] = useState(false);
  const [passwordSaved, setPasswordSaved] = useState(false);
  const [removing, setRemoving] = useState(false);
  const mutation = useMutation(() => onSaved(member !== null));
  const passwordChange = useMutation(() => {
    setPasswordOpen(false);
    setPassword("");
    setPasswordSaved(true);
  });
  const deletion = useMutation(() => onSaved(false));
  const self = member?.id === api.userId;
  // Only an owner changes an administrator or another owner; a delegated manager only
  // members whose role holds no administration permission it lacks.
  const canChange =
    !member || isOwner || (member.role === "member" && manageable(member));
  const options = access.filter(
    (role) => assignable(role) || role.id === initialAccess,
  );
  const ownerOption = isOwner || member?.role === "owner";
  const dirty = member
    ? accessValue !== initialAccess ||
      !sameIds(roleIds, member.roleIds) ||
      active !== member.active ||
      (mode !== undefined && authMode !== mode)
    : true;
  const title = member?.name ?? t("settings.members.add");
  const modeChoices = AUTH_PROVIDERS.map((provider) => (
    <option
      key={provider}
      value={provider}
      disabled={provider !== "local" && provider !== mode && !ssoReady}
    >
      {t(`settings.members.authModes.${provider}`)}
    </option>
  ));
  return (
    <EditPanel
      title={title}
      onClose={onClose}
      busy={mutation.busy || deletion.busy}
      error={mutation.error}
      dirty={dirty}
      readOnly={!canChange}
      submitLabel={member ? undefined : t("settings.members.add")}
      footerStart={
        member &&
        canChange &&
        !self &&
        !removing && (
          // Any manager of the members removes a member; owners and
          // administrators are removed by an owner only, which canChange says.
          <Button
            className="ghost danger-text"
            onClick={() => setRemoving(true)}
          >
            <UserMinus size={15} />{" "}
            {t("settings.members.remove", { name: member.name })}
          </Button>
        )
      }
      onSubmit={(event) => {
        event.preventDefault();
        const form = event.currentTarget;
        const next = accessOf(access, accessValue);
        if (!member) {
          const email = text(form, "email");
          const chosen = text(form, "password");
          const body = {
            email,
            role: next.role === "admin" ? "admin" : "member",
            accessRoleId: next.accessRoleId,
            roleIds,
            // An unknown address gets its sign-in account.
            ...(canManageAccounts
              ? {
                  account: {
                    displayName:
                      text(form, "displayName") || defaultName(email),
                    authProvider: authMode,
                    ...(chosen && authMode !== "oidc"
                      ? { password: chosen }
                      : {}),
                  },
                }
              : {}),
          };
          void mutation.run(async () => {
            const result = await api.request(
              "/api/v1/members",
              memberAddedSchema,
              { method: "POST", body },
            );
            if (result.temporaryPassword)
              onRevealed({
                name: body.account?.displayName ?? email,
                password: result.temporaryPassword,
              });
          });
          return;
        }
        void mutation.run(async () => {
          if (
            next.role !== member.role ||
            next.accessRoleId !== member.accessRoleId ||
            !sameIds(roleIds, member.roleIds)
          )
            await api.request(`/api/v1/members/${member.id}`, okSchema, {
              method: "PUT",
              body: { ...next, roleIds },
            });
          if (active !== member.active)
            await api.request(`/api/v1/members/${member.id}/active`, okSchema, {
              method: "PUT",
              body: { active },
            });
          if (mode !== undefined && authMode !== mode) {
            const result = await api.request(
              `/api/v1/members/${member.id}/authentication`,
              memberAuthenticationSchema,
              { method: "PUT", body: { authProvider: authMode } },
            );
            if (result.temporaryPassword)
              onRevealed({
                name: member.name,
                password: result.temporaryPassword,
              });
          }
        });
      }}
    >
      {member ? (
        <>
          <p className="muted edit-panel-intro">{member.email}</p>
          {!canChange && (
            <p className="muted small">{t("settings.members.notManageable")}</p>
          )}
          {self && (
            <p className="muted small">{t("settings.members.selfAuthMode")}</p>
          )}
        </>
      ) : (
        <>
          <p className="muted edit-panel-intro">
            {t("settings.members.description")}
          </p>
          <Field label={t("settings.members.email")}>
            <input autoFocus type="email" name="email" required />
          </Field>
          {canManageAccounts && (
            <fieldset className="account-fields">
              <legend>{t("settings.members.account")}</legend>
              <p className="muted">{t("settings.members.accountHint")}</p>
              <Field
                label={t("settings.members.displayName")}
                hint={t("settings.members.displayNameHint")}
              >
                <input name="displayName" minLength={2} maxLength={100} />
              </Field>
              <div className="choices" role="radiogroup">
                <span>{t("settings.members.authMode")}</span>
                {AUTH_PROVIDERS.map((provider) => (
                  <label key={provider}>
                    <input
                      type="radio"
                      name="authProvider"
                      value={provider}
                      checked={authMode === provider}
                      disabled={provider !== "local" && !ssoReady}
                      onChange={() => setAuthMode(provider)}
                    />
                    {t(`settings.members.authModes.${provider}`)}
                  </label>
                ))}
                {!ssoReady && (
                  <small className="muted">
                    {t("settings.members.ssoUnavailable")}
                  </small>
                )}
              </div>
              {authMode !== "oidc" && (
                <PasswordField
                  value={password}
                  onChange={setPassword}
                  optional
                />
              )}
            </fieldset>
          )}
        </>
      )}
      <Field label={t("settings.members.securityRole")}>
        <select
          name="accessRoleId"
          aria-label={
            member
              ? t("settings.members.roleOf", { name: member.name })
              : undefined
          }
          value={accessValue}
          onChange={(event) => setAccessValue(event.currentTarget.value)}
        >
          {options.map((role) => (
            <option key={role.id} value={role.id}>
              {roleName(role)}
            </option>
          ))}
          {member && ownerOption && (
            <option value={OWNER}>{t("settings.members.ownerOption")}</option>
          )}
        </select>
      </Field>
      <fieldset className="choices">
        <legend>{t("settings.members.businessFunctions")}</legend>
        <FunctionTreePicker
          roles={roles}
          selected={roleIds}
          onChange={setRoleIds}
          label={
            member
              ? t("settings.members.functionsOf", { name: member.name })
              : t("settings.members.businessFunctions")
          }
        />
      </fieldset>
      {member && (
        <section className="edit-panel-section">
          {canManageAccounts && mode !== undefined && (
            <Field
              label={t("settings.members.authMode")}
              {...(self ? { hint: t("settings.members.selfAuthMode") } : {})}
            >
              <select
                aria-label={t("settings.members.authModeOf", {
                  name: member.name,
                })}
                value={authMode}
                disabled={self}
                onChange={(event) =>
                  setAuthMode(event.currentTarget.value as MemberAuthProvider)
                }
              >
                {modeChoices}
              </select>
            </Field>
          )}
          <SettingRow
            label={t("settings.members.active")}
            hint={
              self
                ? t("settings.members.selfActive")
                : member.role === "owner"
                  ? t("settings.members.ownerActive")
                  : undefined
            }
            control={
              <input
                type="checkbox"
                role="switch"
                aria-label={t("settings.members.activeOf", {
                  name: member.name,
                })}
                checked={active}
                disabled={self || member.role === "owner"}
                onChange={(event) => setActive(event.currentTarget.checked)}
              />
            }
          />
        </section>
      )}
      {member &&
        canManageAccounts &&
        canChange &&
        mode !== undefined &&
        mode !== "oidc" && (
          <section className="edit-panel-section">
            <h3>{t("settings.members.password")}</h3>
            {passwordSaved && (
              <p role="status" className="muted">
                {t("settings.members.passwordSaved")}
              </p>
            )}
            {passwordOpen ? (
              <>
                <p className="muted small">
                  {t("settings.members.setPasswordDescription")}
                </p>
                <PasswordField value={password} onChange={setPassword} />
                {passwordChange.error != null && (
                  <ErrorNotice error={passwordChange.error} />
                )}
                <div className="inline-confirm-actions">
                  <Button
                    disabled={passwordChange.busy}
                    onClick={() => {
                      setPasswordOpen(false);
                      setPassword("");
                    }}
                  >
                    {t("common.cancel")}
                  </Button>
                  <Button
                    className="primary"
                    disabled={passwordChange.busy || password.length < 12}
                    onClick={() =>
                      void passwordChange.run(() =>
                        api.request(
                          `/api/v1/members/${member.id}/authentication`,
                          memberAuthenticationSchema,
                          {
                            method: "PUT",
                            body: { authProvider: mode, password },
                          },
                        ),
                      )
                    }
                  >
                    {passwordChange.busy
                      ? t("common.saving")
                      : t("settings.members.savePassword")}
                  </Button>
                </div>
              </>
            ) : (
              <Button
                onClick={() => {
                  setPasswordSaved(false);
                  setPasswordOpen(true);
                }}
              >
                <KeyRound size={15} /> {t("settings.members.setPassword")}
              </Button>
            )}
          </section>
        )}
      {member && canManageAccounts && !self && (
        <>
          <MemberSecondFactor api={api} member={member} />
          <MemberSessions api={api} member={member} />
        </>
      )}
      {member && removing && (
        <InlineConfirm
          title={t("settings.members.removeTitle", { name: member.name })}
          description={t("settings.members.removeDescription")}
          confirmLabel={t("settings.members.remove", { name: member.name })}
          busy={deletion.busy}
          error={deletion.error}
          onCancel={() => setRemoving(false)}
          onConfirm={() =>
            void deletion.run(() =>
              api.request(`/api/v1/members/${member.id}`, okSchema, {
                method: "DELETE",
              }),
            )
          }
        />
      )}
    </EditPanel>
  );
}

/** Name of a created account when none is typed: the start of the address. */
export function defaultName(email: string): string {
  const local = email.split("@")[0] ?? "";
  const words = local.replace(/[._+-]+/g, " ").trim();
  const name = words.replace(/\b\p{L}/gu, (c) => c.toLocaleUpperCase());
  return name.length >= 2 ? name.slice(0, 100) : email.slice(0, 100);
}

/** Password chosen by the administrator, or generated and shown before saving. */
function PasswordField({
  value,
  onChange,
  optional = false,
}: {
  value: string;
  onChange: (value: string) => void;
  /** Empty lets the server generate a temporary password, shown once. */
  optional?: boolean;
}) {
  const { t } = useI18n();
  // Hidden as it is typed; shown on demand, copied in one click.
  const [shown, setShown] = useState(false);
  return (
    <Field
      label={t("settings.members.password")}
      hint={t(
        optional
          ? "settings.members.passwordOptionalHint"
          : "settings.members.passwordHint",
      )}
    >
      <span className="password-entry">
        <input
          type={shown ? "text" : "password"}
          name="password"
          autoComplete="new-password"
          spellCheck={false}
          minLength={12}
          maxLength={128}
          value={value}
          onChange={(e) => onChange(e.currentTarget.value)}
        />
        <Button
          className="ghost icon-only"
          aria-pressed={shown}
          aria-label={t(
            shown
              ? "settings.members.hidePassword"
              : "settings.members.showPassword",
          )}
          title={t(
            shown
              ? "settings.members.hidePassword"
              : "settings.members.showPassword",
          )}
          onClick={() => setShown(!shown)}
        >
          {shown ? <EyeOff size={15} /> : <Eye size={15} />}
        </Button>
        <Button
          className="ghost icon-only"
          aria-label={t("settings.members.copyPassword")}
          title={t("settings.members.copyPassword")}
          disabled={!value}
          onClick={() => void navigator.clipboard?.writeText(value)}
        >
          <Copy size={15} />
        </Button>
        <Button
          onClick={() => {
            onChange(generatedPassword());
            setShown(true);
          }}
        >
          {t("settings.members.generate")}
        </Button>
      </span>
    </Field>
  );
}

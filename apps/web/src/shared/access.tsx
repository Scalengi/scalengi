import { createContext, useCallback, useContext } from "react";
import type { Workspace } from "@scalengi/contracts";
import { useI18n } from "./i18n/public.js";

type Organization = Workspace["organizations"][number];

/**
 * Access of the current account in the open organization (ADR 0032), for display only:
 * hiding or explaining an action never protects it, the server re-checks every request.
 */
export type Access = {
  /** System administrator (owner or admin governance): holds every permission. */
  readonly administrator: boolean;
  readonly permissions: readonly string[];
  /** The signed-in account, to warn before someone removes their own access. */
  readonly userId?: string;
};
const none: Access = { administrator: false, permissions: [] };
export const AccessContext = createContext<Access>(none);

export function accessOf(
  organization: Pick<Organization, "role" | "permissions"> | undefined,
  userId?: string,
): Access {
  if (!organization) return none;
  return {
    administrator: organization.role !== "member",
    permissions: organization.permissions ?? [],
    ...(userId ? { userId } : {}),
  };
}

/** True for the organization's administrators (and its owner). */
export function useAdministrator() {
  return useContext(AccessContext).administrator;
}
/** The signed-in account's id, when the workspace is loaded. */
export function useUserId() {
  return useContext(AccessContext).userId;
}
export const canWith = (access: Access, permission: string) =>
  access.administrator || access.permissions.includes(permission);

/** True when the role holds at least one of the permissions. */
export const canAnyWith = (access: Access, permissions: readonly string[]) =>
  permissions.some((permission) => canWith(access, permission));

/**
 * Administration permissions (ADR 0039), grouped as the settings show them:
 * a page or a group is shown when the role holds one of its permissions.
 */
export const toolSettingsPermissions = [
  "org.settings",
  "catalog.configure",
  "metamodel.manage",
  "odata.manage",
] as const;
export const administrationPermissions = [
  "members.manage",
  "roles.manage",
  "functions.manage",
  "audit.read",
  "auth.manage",
] as const;

/** `can(permission)`: does the current role allow this kind of action? */
export function useCan() {
  const access = useContext(AccessContext);
  return useCallback(
    (permission: string) => canWith(access, permission),
    [access],
  );
}

/** `canAny(permissions)`: does the current role allow one of these actions? */
export function useCanAny() {
  const access = useContext(AccessContext);
  return useCallback(
    (permissions: readonly string[]) => canAnyWith(access, permissions),
    [access],
  );
}

/** A page the current role cannot open: explains why instead of failing on the API. */
export function AccessDenied() {
  const { t } = useI18n();
  return (
    <div className="settings-page" role="status">
      <h1>{t("access.pageTitle")}</h1>
      <p>{t("access.pageBody")}</p>
    </div>
  );
}

import { viewAsSchema, type ViewAs, type Workspace } from "@scalengi/contracts";

/** What an administrator looks through: a part left null stays their own. */
export type ViewChoice = {
  readonly accessRoleId: string | null;
  /** `none`: someone who holds no function. */
  readonly functionId: string | null;
};
export const noChoice: ViewChoice = { accessRoleId: null, functionId: null };
export type OpenView = ViewChoice & {
  readonly userId: string;
  readonly organizationId: string;
  /** The names, as the server confirmed them. */
  readonly names: ViewAs;
};

/** The choice, as every request of the preview carries it (ADR 0054). */
export function viewHeader({ accessRoleId, functionId }: ViewChoice): string {
  return [
    ...(accessRoleId ? [`role=${accessRoleId}`] : []),
    ...(functionId ? [`function=${functionId}`] : []),
  ].join(";");
}

// The tab's own storage: a refresh keeps the view, another tab never gets it.
const KEY = "scalengi.view-as";
const uuid = /^[0-9a-f-]{36}$/;

export function readView(userId: string): OpenView | null {
  try {
    const value: unknown = JSON.parse(sessionStorage.getItem(KEY) ?? "null");
    if (typeof value !== "object" || value === null) return null;
    const saved = value as Record<string, unknown>;
    const id = (key: string) => {
      const found = saved[key];
      return typeof found === "string" && uuid.test(found) ? found : null;
    };
    const organizationId = id("organizationId");
    const accessRoleId = id("accessRoleId");
    const functionId =
      saved["functionId"] === "none" ? "none" : id("functionId");
    if (saved["userId"] !== userId || !organizationId) return null;
    if (!accessRoleId && !functionId) return null;
    return {
      userId,
      organizationId,
      accessRoleId,
      functionId,
      names: viewAsSchema.parse(saved["names"]),
    };
  } catch {
    return null;
  }
}

export function keepView(view: OpenView | null) {
  try {
    if (view) sessionStorage.setItem(KEY, JSON.stringify(view));
    else sessionStorage.removeItem(KEY);
  } catch {
    /* Without storage, a refresh ends the view. */
  }
}

/** Only administrators of the open organization may look as someone else. */
export const mayViewAs = (
  organization: Workspace["organizations"][number] | undefined,
) => organization !== undefined && organization.role !== "member";

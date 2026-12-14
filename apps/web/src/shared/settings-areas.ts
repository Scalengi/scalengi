/**
 * The two settings areas (docs/ux/settings-audit.md): the tool
 * settings, `#settings/<section>`, and the administration, `#admin/<section>`,
 * shown only to roles holding one of its permissions. Display only: the API
 * re-checks every request (ADR 0032).
 */
export const toolSections = [
  "organization",
  "modeling",
  "modules",
  "catalogs",
  "odata",
] as const;
export type ToolSection = (typeof toolSections)[number];
export const adminSections = [
  "members",
  "access-roles",
  "functions",
  "audit",
  "security",
  "authentication",
] as const;
export type AdminSection = (typeof adminSections)[number];
export const isAdminSection = (id: string): id is AdminSection =>
  (adminSections as readonly string[]).includes(id);

type Can = (permission: string) => boolean;

/**
 * Whether an administration tab is shown. Authentication and the security log concern
 * the whole installation: the identity service says who may open them.
 */
export function adminSectionVisible(
  id: AdminSection,
  can: Can,
  identityAdministrator: boolean,
): boolean {
  switch (id) {
    case "members":
      return can("members.manage");
    case "access-roles":
      return can("roles.manage");
    case "functions":
      return can("functions.manage");
    case "audit":
      return can("audit.read");
    case "security":
    case "authentication":
      return identityAdministrator;
  }
}

/** The Administration entry of the account menu: one visible tab is enough. */
export const canAdminister = (can: Can, identityAdministrator = false) =>
  adminSections.some((id) =>
    adminSectionVisible(id, can, identityAdministrator),
  );

/** Sections of the single settings page (before the split into areas) that now live elsewhere. */
const moved: Readonly<Record<string, string>> = {
  members: "#admin/members",
  roles: "#admin/access-roles",
  audit: "#admin/audit",
  authentication: "#admin/authentication",
  bpmn: "#settings/modeling",
  guidance: "#settings/modeling",
  responsibilities: "#settings/modeling",
};

/** Where an old settings link leads now, or null when it is still valid. */
export function movedSettingsLink(hash: string): string | null {
  const match = /^#settings\/([a-z-]+)(?:[/?].*)?$/.exec(hash);
  return (match && moved[match[1] ?? ""]) ?? null;
}

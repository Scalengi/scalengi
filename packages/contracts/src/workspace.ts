import { z } from "zod";
export const idSchema = z.uuid();
export const nameSchema = z.string().trim().min(1).max(120);
export const descriptionSchema = z.string().trim().max(4000).default("");
export const securityRoleSchema = z.enum(["owner", "admin", "member"]);
/**
 * Core permissions of an access role (ADR 0032), grouped by the family before the dot.
 * Extensions declare their own keys; the Core accepts only keys known to its registries.
 */
export const corePermissions = [
  "process.read",
  "process.edit",
  "process.export",
  "process.share",
  "process.versions",
  "process.comment",
  "catalog.create_process",
  "catalog.configure",
  "catalog.create",
  "catalog.import",
  "inventory.read",
  "inventory.browse",
  "inventory.edit",
  "inventory.configure",
  "org.settings",
  "metamodel.manage",
  "odata.manage",
  "members.manage",
  "roles.manage",
  "functions.manage",
  "audit.read",
  "auth.manage",
  "updates.read",
] as const;
export type CorePermission = (typeof corePermissions)[number];
export const permissionKeySchema = z
  .string()
  .regex(/^[a-z][a-z0-9-]{0,39}\.[a-z][a-z_]{0,39}$/);
export const accessRoleSystemKeySchema = z.enum(["admin", "member", "viewer"]);
export const permissionLevelSchema = z.enum([
  "view",
  "create_process",
  "manage",
]);
export const libraryKeys = [
  "diagram",
  "bpmn",
  "archimate",
  "organization",
  "capabilities",
  "sipoc",
  "c4",
  "grafcet",
  "uml",
  "pid",
  "code-architecture",
  "frontend-structure",
  "display",
] as const;
export const catalogIconNames = [
  "List",
  "Book",
  "Library",
  "Box",
  "Layers",
  "Archive",
  "Star",
  "Heart",
  "Zap",
  "FileText",
  "Briefcase",
  "Users",
  "Settings",
  "Folder",
  "ClipboardList",
  "Target",
  "Flag",
  "Map",
  "Globe",
  "Rocket",
  "Award",
  "Database",
  "Cpu",
  "Server",
  "Code",
  "Terminal",
  "Bot",
  "Building",
  "BarChart",
  "PieChart",
  "TrendingUp",
  "ClipboardCheck",
  "CircuitBoard",
] as const;
/**
 * Diagrams sit at most five levels deep (level = depth, never stored),
 * as the five levels of a process classification (category, process group, process,
 * activity, task).
 */
export const maxDiagramDepth = 5;
/** An empty name keeps the default "Niveau n" for that level. */
export const levelLabelSchema = z.string().trim().max(60);
export const childrenTitleSchema = z.string().trim().min(1).max(120);
/** What a catalog lets through of one inventory. */
export const catalogInventoryScopeSchema = z.strictObject({
  inventoryId: idSchema,
  /** A list view shared with the organization: only its objects. Null: every object. */
  listViewId: idSchema.nullable().default(null),
  /** The members of the catalog may list these objects from the catalog. */
  browsable: z.boolean().default(false),
});
export type CatalogInventoryScope = z.infer<typeof catalogInventoryScopeSchema>;
export const catalogInputSchema = z
  .strictObject({
    name: nameSchema,
    description: descriptionSchema,
    icon: z
      .enum([...catalogIconNames, "folder", "layers", "briefcase", "globe"])
      .default("Book"),
    libraryKeys: z
      .array(z.enum(libraryKeys))
      .max(libraryKeys.length)
      .default([]),
    /** Names of diagram levels 1 to 5 in this catalog; empty shows "Niveau n". */
    levelLabels: z.array(levelLabelSchema).max(5).default([]),
    /** Title of an unfolded band of sub-diagrams; {parent} is the parent's name. */
    childrenTitle: childrenTitleSchema.nullable().default(null),
    /** Show hierarchy numbers (1.0, 1.1, 1.1.1...) on cards, lists and diagrams. */
    showNumbering: z.boolean().default(false),
    /**
     * Inventories this catalogue's diagrams may link to and show; null allows
     * every inventory. Left out on save, the current choice is kept.
     */
    inventoryIds: z.array(idSchema).max(500).nullable().optional(),
    /**
     * The same inventories with their scope; it wins over `inventoryIds`, which only adds
     * or removes inventories and keeps the scope of those that stay.
     */
    inventoryScopes: z
      .array(catalogInventoryScopeSchema)
      .max(500)
      .nullable()
      .optional(),
  })
  .refine((v) => new Set(v.libraryKeys).size === v.libraryKeys.length);
export const catalogSchema = catalogInputSchema.safeExtend({
  inventoryIds: z.array(idSchema).max(500).nullable(),
  inventoryScopes: z.array(catalogInventoryScopeSchema).max(500).nullable(),
  id: idSchema,
  ownerId: idSchema,
  version: z.number().int().positive(),
  permission: permissionLevelSchema,
  processCount: z.number().int().nonnegative(),
  /**
   * Categories where a category right "edit" lets the person create entries,
   * within their access role. A catalogue level "create" or above covers every category.
   */
  creatableCategoryIds: z.array(idSchema).max(500),
  /** The highest category right, within the access role. */
  categoryLevel: z.enum(["create", "edit"]).nullable().default(null),
});
export const categoryInputSchema = z.strictObject({
  name: nameSchema,
  description: descriptionSchema,
});
export const categorySchema = categoryInputSchema.extend({
  id: idSchema,
  processCount: z.number().int().nonnegative(),
  /** Order of the category rows on the catalog page. */
  position: z.number().int().min(0).max(10000),
});
/** New order of a catalog's categories: every listed id gets its index. */
export const categoryOrderInputSchema = z
  .strictObject({ ids: z.array(idSchema).max(500) })
  .refine((v) => new Set(v.ids).size === v.ids.length);
/** Where a diagram sits: its parent in the same catalog and the title of its sub-diagram band. */
export const processPlacementInputSchema = z.strictObject({
  parentId: idSchema.nullable(),
  childrenTitle: childrenTitleSchema.nullable(),
});
/** Interface languages shipped with this version (ADR 0033); French is the source. */
export const supportedLocales = ["fr", "en", "es", "de"] as const;
/** Texts of a diagram in one more language (ADR 0057); an empty text is not kept. */
export const processTranslationsSchema = z.partialRecord(
  z.enum(supportedLocales),
  z.strictObject({
    name: z.string().trim().max(120).optional(),
    description: descriptionSchema.optional(),
  }),
);
export type ProcessTranslations = z.infer<typeof processTranslationsSchema>;
export const processInputSchema = z.strictObject({
  name: nameSchema,
  description: descriptionSchema,
  /**
   * Name and description per language offered by the organization. Those sent replace the
   * stored ones; left out, they stay. Absent from the answers while the option is off.
   */
  translations: processTranslationsSchema.optional(),
  categoryId: idSchema.nullable().default(null),
  status: z.enum(["draft", "active", "review", "archived"]).default("draft"),
});
/** A new diagram may be created directly under a parent of the same catalog. */
export const processCreationInputSchema = processInputSchema.extend({
  parentId: idSchema.nullable().default(null),
  /**
   * False creates a catalogue entry without a diagram (a level that only
   * groups its children); its diagram can be created later from its record.
   */
  diagram: z.boolean().default(true),
});
/** New rank of a diagram among its siblings, as the person sees them. */
export const processPositionInputSchema = z.strictObject({
  index: z.number().int().min(0).max(1000),
});
export const processUpdateSchema = processInputSchema.extend({
  version: z.number().int().positive().max(2147483646),
});
/** The texts as entered, when `name` and `description` are in the language asked for. */
export const processReferenceSchema = z.strictObject({
  name: z.string(),
  description: z.string(),
});
export const processSchema = processInputSchema.extend({
  reference: processReferenceSchema.optional(),
  version: z.number().int().positive(),
  id: idSchema,
  catalogId: idSchema,
  ownerId: idSchema,
  updatedAt: z.string(),
  favorite: z.boolean(),
  /** Parent diagram (same catalog) and custom title of its sub-diagram band. */
  parentId: idSchema.nullable(),
  childrenTitle: childrenTitleSchema.nullable(),
  /** Order among its siblings, from which the hierarchy number is computed. */
  position: z.number().int().min(0).max(10000),
  /** False for a catalogue entry that has no diagram yet. */
  hasDiagram: z.boolean(),
});
export const permissionInputSchema = z
  .strictObject({
    userId: idSchema.nullable().default(null),
    roleId: idSchema.nullable().default(null),
    permission: permissionLevelSchema,
  })
  .refine((v) => (v.userId === null) !== (v.roleId === null));
export const permissionSchema = permissionInputSchema.extend({
  id: idSchema,
  label: z.string(),
});
/** ADR 0041: level of a right on one category of a catalogue. */
export const categoryPermissionLevelSchema = z.enum(["view", "create", "edit"]);
export const categoryPermissionInputSchema = z
  .strictObject({
    categoryId: idSchema,
    userId: idSchema.nullable().default(null),
    roleId: idSchema.nullable().default(null),
    permission: categoryPermissionLevelSchema,
  })
  .refine((v) => (v.userId === null) !== (v.roleId === null));
export const categoryPermissionSchema = categoryPermissionInputSchema.extend({
  id: idSchema,
  label: z.string(),
});
export const localeSchema = z.enum(supportedLocales);
export type Locale = z.infer<typeof localeSchema>;
/** Languages an organization offers; the default must be one of them (checked in Rust and SQL too). */
export const languageSettingsSchema = z
  .strictObject({
    available: z.array(localeSchema).min(1).max(supportedLocales.length),
    default: localeSchema,
  })
  .refine(
    (value) =>
      new Set(value.available).size === value.available.length &&
      value.available.includes(value.default),
    { message: "Default language must be one of the available languages" },
  );
/**
 * Texts of diagrams and inventory objects in several languages (ADR 0057). `reference` is
 * the language of the texts already entered; `languages` are those people translate into.
 */
export const contentLanguagesSchema = z
  .strictObject({
    enabled: z.boolean(),
    reference: localeSchema,
    languages: z.array(localeSchema).max(supportedLocales.length - 1),
  })
  .refine(
    (value) =>
      new Set(value.languages).size === value.languages.length &&
      !value.languages.includes(value.reference) &&
      (!value.enabled || value.languages.length > 0),
    { message: "Languages must be distinct and differ from the reference" },
  );
export type ContentLanguages = z.infer<typeof contentLanguagesSchema>;
export const noContentLanguages: ContentLanguages = {
  enabled: false,
  reference: "fr",
  languages: [],
};
export type LanguageSettings = z.infer<typeof languageSettingsSchema>;
/** Only for servers older than the languages field: French, and the languages of that time. */
export const defaultLanguageSettings = {
  available: ["fr", "en", "es"],
  default: "fr",
} as const satisfies LanguageSettings;
export const preferencesSchema = z.strictObject({
  /** "organization" follows the active organization's default language. */
  locale: z.enum(["organization", ...supportedLocales]).default("organization"),
  motion: z.enum(["full", "system", "reduced"]).default("full"),
  showMinimap: z.boolean().default(false),
  /** Centre alignment guides while shapes move in a diagram (Modeling alpha.24). */
  alignmentGuides: z.boolean().default(true),
  /** Shapes starred in the diagram palette, in the order they were added. */
  favoriteShapeIds: z.array(z.string().min(1).max(120)).max(200).default([]),
  theme: z.enum(["system", "light", "dark"]).default("system"),
  density: z.enum(["comfortable", "compact"]).default("comfortable"),
  /** Catalog page as cards in category rows or as a grouped list. */
  catalogView: z.enum(["cards", "list"]).default("cards"),
  themeColor: z
    .enum(["zinc", "red", "orange", "green", "blue", "yellow", "violet"])
    .default("blue"),
});
/** Core modules are named; a separately distributed extension uses its own identifier. */
export const optionalModuleSchema = z.string().regex(/^[a-z][a-z-]{0,39}$/);
export const organizationModulesSchema = z
  .looseObject({
    inventory: z.boolean(),
    feedback: z.boolean(),
  })
  .catchall(z.boolean());
export const defaultOrganizationModules = {
  inventory: true,
  feedback: true,
} as const;
export type OrganizationModules = z.infer<typeof organizationModulesSchema>;
export const organizationModuleInputSchema = z.strictObject({
  module: optionalModuleSchema,
  enabled: z.boolean(),
});
export const organizationSchema = z.strictObject({
  modules: organizationModulesSchema.default(defaultOrganizationModules),
  languages: languageSettingsSchema.default(defaultLanguageSettings),
  contentLanguages: contentLanguagesSchema.default(noContentLanguages),
  /** Access role of the current account; null from servers before ADR 0032. */
  accessRoleId: idSchema.nullable().default(null),
  /** Its name, shown in the organization switcher; null when the organization has none. */
  accessRole: z
    .strictObject({
      name: nameSchema,
      systemKey: accessRoleSystemKeySchema.nullable(),
      /** A renamed Membre or Lecteur shows its name, not the default. */
      renamed: z.boolean().default(false),
    })
    .nullable()
    .default(null),
  /** Effective permissions for display only; null when the server does not report them. */
  permissions: z.array(permissionKeySchema).nullable().default(null),
  id: idSchema,
  name: nameSchema,
  role: securityRoleSchema,
});
export const memberSchema = z.strictObject({
  id: idSchema,
  email: z.email(),
  name: nameSchema,
  role: securityRoleSchema,
  accessRoleId: idSchema.nullable().default(null),
  /** False while the member is deactivated: no access to the organization. */
  active: z.boolean().default(true),
  roleIds: z.array(idSchema),
});
/**
 * "View as" (ADR 0054): an administrator looks at the organization through an access
 * role, a function, or both. Null keeps their own; at least one is chosen. This records
 * the start, a change or the exit; each read then carries the choice in a header.
 */
export const viewAsInputSchema = z
  .strictObject({
    event: z.enum(["start", "change", "exit"]),
    accessRoleId: idSchema.nullable().default(null),
    /** `none`: someone who holds no function. */
    functionId: z
      .union([idSchema, z.literal("none")])
      .nullable()
      .default(null),
  })
  .refine((v) => v.accessRoleId !== null || v.functionId !== null);
/** What is looked through, by name; null once deleted (exit only). */
export const viewAsSchema = z.strictObject({
  accessRole: z
    .strictObject({
      id: idSchema,
      name: nameSchema,
      systemKey: accessRoleSystemKeySchema.nullable(),
      renamed: z.boolean().default(false),
    })
    .nullable(),
  functions: z
    .array(z.strictObject({ id: idSchema, name: nameSchema }))
    .nullable(),
});
export type ViewAs = z.infer<typeof viewAsSchema>;
export const memberActiveSchema = z.strictObject({ active: z.boolean() });
/** How an account signs in: password only, single sign-on only, or both. */
export const memberAuthProviderSchema = z.enum(["local", "oidc", "both"]);
export type MemberAuthProvider = z.infer<typeof memberAuthProviderSchema>;
/**
 * `accessRoleId` picks Membre, Lecteur or a custom role when `role` is "member".
 * `account` lets an instance administrator create the sign-in account when the
 * address is not known yet; without it such an address is refused.
 */
export const memberInputSchema = z.strictObject({
  email: z.email().max(254),
  role: z.enum(["admin", "member"]),
  accessRoleId: idSchema.nullable().default(null),
  roleIds: z.array(idSchema).max(50).default([]),
  account: z
    .strictObject({
      displayName: z.string().trim().min(2).max(100),
      authProvider: memberAuthProviderSchema,
      /** Chosen by the administrator (technical accounts); generated when omitted. */
      password: z.string().min(12).max(128).optional(),
    })
    .optional(),
});
/**
 * A generated temporary password is returned once, when a password account was created
 * or a single sign-on account received a password without the administrator choosing
 * one; it is never stored by the Core.
 */
export const memberAddedSchema = z.strictObject({
  ok: z.literal(true),
  accountCreated: z.boolean().default(false),
  temporaryPassword: z.string().min(12).max(128).nullable().default(null),
});
/** `password` sets a new password for password sign-in, chosen by the administrator. */
export const memberAuthenticationInputSchema = z.strictObject({
  authProvider: memberAuthProviderSchema,
  password: z.string().min(12).max(128).optional(),
});
export const memberAuthenticationSchema = z.strictObject({
  authProvider: memberAuthProviderSchema,
  temporaryPassword: z.string().min(12).max(128).nullable().default(null),
});
/** Sign-in mode of the members, readable by instance administrators only. */
export const memberAuthenticationsSchema = z.strictObject({
  canManage: z.boolean(),
  accounts: z
    .array(
      z.strictObject({ id: idSchema, authProvider: memberAuthProviderSchema }),
    )
    .max(1000),
});
/** Administrators of the instance, for an instance administrator. */
const instanceAccountSchema = z.strictObject({
  id: idSchema,
  email: z.string().max(254),
  displayName: z.string().max(120),
});
export const instanceAdminsSchema = z.strictObject({
  canManage: z.boolean(),
  admins: z.array(instanceAccountSchema).max(1000),
  /** Active members of this organization who could become one. */
  candidates: z.array(instanceAccountSchema).max(1000),
});
export const instanceAdminInputSchema = z.strictObject({ admin: z.boolean() });
export const instanceAdminSchema = z.strictObject({ admin: z.boolean() });
/**
 * Organization and default access role of the accounts created by
 * their first single sign-on. `organizationId` null: no organization chosen nor designated.
 */
export const ssoProvisioningSchema = z.strictObject({
  canManage: z.boolean(),
  organizationId: idSchema.nullable(),
  /** Null: the organization's Lecteur role. */
  accessRoleId: idSchema.nullable(),
  /** Whether the organization is the open one. */
  current: z.boolean(),
});
export const ssoProvisioningInputSchema = z.strictObject({
  accessRoleId: idSchema.nullable().default(null),
});
export type InstanceAdmins = z.infer<typeof instanceAdminsSchema>;
export type SsoProvisioning = z.infer<typeof ssoProvisioningSchema>;
export const memberUpdateSchema = z.strictObject({
  role: securityRoleSchema,
  accessRoleId: idSchema.nullable().default(null),
  roleIds: z.array(idSchema).max(50).default([]),
});
export const accessRoleInputSchema = z.strictObject({
  name: nameSchema,
  permissions: z.array(permissionKeySchema).max(200),
});
export const accessRoleSchema = z.strictObject({
  id: idSchema,
  name: nameSchema,
  systemKey: accessRoleSystemKeySchema.nullable(),
  /** A renamed Membre or Lecteur shows its name, not the default. */
  renamed: z.boolean().default(false),
  /** Empty for the system administrator, who implicitly holds every permission. */
  permissions: z.array(permissionKeySchema),
  memberCount: z.number().int().min(0),
});
export const accessRolesResponseSchema = z.strictObject({
  roles: z.array(accessRoleSchema),
  /** Every permission this installation knows: Core first, then installed extensions. */
  available: z.array(permissionKeySchema),
  /** Default permissions restored by "reset" on the system Membre and Lecteur roles. */
  defaults: z.strictObject({
    member: z.array(permissionKeySchema),
    viewer: z.array(permissionKeySchema),
  }),
});
export type AccessRole = z.infer<typeof accessRoleSchema>;
export const businessRoleInputSchema = z.strictObject({
  name: nameSchema,
  parentId: idSchema.nullable().default(null),
  /** Other names of the function (acronym, short or former name), up to five. */
  aliases: z.array(z.string().trim().min(1).max(60)).max(5).optional(),
});
export const businessRoleSchema = businessRoleInputSchema.extend({
  id: idSchema,
});
export const userSchema = z.object({
  id: idSchema,
  email: z.email(),
  displayName: nameSchema,
  isActive: z.literal(true),
  /** A password set by an administrator is changed first. */
  mustChangePassword: z.boolean().default(false),
  /** The instance requires a second factor this account sets up first (ADR 0063). */
  mustEnrolSecondFactor: z.boolean().default(false),
  /** How the account signs in. */
  authProvider: z.enum(["local", "oidc", "both"]).default("local"),
});
export const identitySessionSchema = z.object({
  user: userSchema,
  csrfToken: z.string().min(16).max(512),
  installationProfile: z.enum(["standard", "demo"]),
});
export const workspaceSchema = z.strictObject({
  user: userSchema,
  csrfToken: z.string(),
  organizations: z.array(organizationSchema),
  preferences: preferencesSchema,
});
export const catalogDetailSchema = z.strictObject({
  catalog: catalogSchema,
  categories: z.array(categorySchema),
  processes: z.array(processSchema),
  /** Hierarchy numbers computed on the whole hierarchy, by entry id. */
  numbers: z.record(z.string(), z.string()).default({}),
  permissions: z.array(permissionSchema),
  /** Rights on the categories, listed for the catalogue managers only. */
  categoryPermissions: z.array(categoryPermissionSchema),
});
export type Catalog = z.infer<typeof catalogSchema>;
export type CatalogInput = z.infer<typeof catalogInputSchema>;
export type CategoryInput = z.infer<typeof categoryInputSchema>;
export type ProcessPlacementInput = z.infer<typeof processPlacementInputSchema>;
export type ProcessInput = z.infer<typeof processInputSchema>;
export type ProcessCreationInput = z.input<typeof processCreationInputSchema>;
export type PermissionInput = z.infer<typeof permissionInputSchema>;
export type CategoryPermissionInput = z.input<
  typeof categoryPermissionInputSchema
>;
export type CategoryPermission = z.infer<typeof categoryPermissionSchema>;
export type Preferences = z.infer<typeof preferencesSchema>;
export type Workspace = z.infer<typeof workspaceSchema>;
export type IdentitySession = z.infer<typeof identitySessionSchema>;
/** What an identity service may send: the account fields default. */
export type IdentitySessionInput = z.input<typeof identitySessionSchema>;
export type Member = z.infer<typeof memberSchema>;
export type BusinessRole = z.infer<typeof businessRoleSchema>;
export type CatalogDetail = z.infer<typeof catalogDetailSchema>;
export type Process = z.infer<typeof processSchema>;

export const catalogsResponseSchema = z.strictObject({
  catalogs: z.array(catalogSchema),
});
export const membersResponseSchema = z.strictObject({
  members: z.array(memberSchema),
});
export const rolesResponseSchema = z.strictObject({
  roles: z.array(businessRoleSchema),
});
export const idResponseSchema = z.strictObject({ id: idSchema });
export const okSchema = z.strictObject({ ok: z.literal(true) });
export const capabilitiesSchema = z.strictObject({
  workspace: z.boolean(),
  /** Language of the screens before sign-in (`SCALENGI_DEFAULT_LANGUAGE`, English unless set). */
  defaultLocale: localeSchema.default("en"),
  /** The one address sign-in works at (`PUBLIC_ORIGIN`); null when any address does. */
  publicOrigin: z.string().nullable().default(null),
});
export const overviewSchema = z.strictObject({
  catalogCount: z.number().int().nonnegative(),
  processCount: z.number().int().nonnegative(),
  draftCount: z.number().int().nonnegative(),
  reviewCount: z.number().int().nonnegative(),
  activeCount: z.number().int().nonnegative(),
  archivedCount: z.number().int().nonnegative(),
  modifiedCount: z.number().int().nonnegative(),
  ownedCount: z.number().int().nonnegative(),
  favoriteCount: z.number().int().nonnegative(),
  recent: z.array(processSchema),
  favorites: z.array(processSchema),
  /** Entries with a version waiting for the reader's decision. */
  pendingCount: z.number().int().nonnegative().default(0),
  pending: z.array(processSchema).default([]),
});
export type Overview = z.infer<typeof overviewSchema>;

/**
 * Modeling guidance per library. On: links that break the notation
 * are refused with advice. Off (the default): links are free. Structural
 * validation and access checks always apply.
 */
export const modelingGuidanceLibraries = [
  "bpmn",
  "archimate",
  "grafcet",
  "uml",
] as const;
export type ModelingGuidanceLibrary =
  (typeof modelingGuidanceLibraries)[number];
export const modelingGuidanceSchema = z.strictObject({
  bpmn: z.boolean(),
  archimate: z.boolean(),
  grafcet: z.boolean(),
  uml: z.boolean(),
});
export type ModelingGuidance = z.infer<typeof modelingGuidanceSchema>;
export const noModelingGuidance: ModelingGuidance = {
  bpmn: false,
  archimate: false,
  grafcet: false,
  uml: false,
};
/**
 * Responsibility mode: who may be named responsible on diagram
 * elements. Assignments of a type turned off stay readable and removable; no
 * new one is accepted. Default "both", as before the setting existed.
 */
export const responsibilityModes = ["functions", "users", "both"] as const;
export type ResponsibilityMode = (typeof responsibilityModes)[number];
export const responsibilityModeSchema = z.strictObject({
  mode: z.enum(responsibilityModes),
});
/** Subject types a mode offers for new assignments. */
export function responsibilitySubjectTypes(
  mode: ResponsibilityMode,
): readonly ("user" | "role")[] {
  return mode === "functions"
    ? ["role"]
    : mode === "users"
      ? ["user"]
      : ["user", "role"];
}
/**
 * Organization branding: tool name, browser icon and menu logo chosen by an
 * administrator. `null` keeps Scalengi's own. Images travel as base64 data URLs; the
 * server checks their size, signature and, for SVG, the absence of scripts.
 */
export const DEFAULT_TOOL_NAME = "Scalengi";
export const brandingIconTypes = [
  "image/png",
  "image/svg+xml",
  "image/x-icon",
] as const;
export const brandingLogoTypes = [
  "image/png",
  "image/svg+xml",
  "image/jpeg",
  "image/webp",
] as const;
/** Decoded size limits, repeated by the server and the database. */
export const BRANDING_ICON_MAX_BYTES = 102_400;
export const BRANDING_LOGO_MAX_BYTES = 307_200;
const brandingImage = (types: readonly string[], maxBytes: number) =>
  z
    .string()
    .max(Math.ceil(maxBytes / 3) * 4 + 40)
    .regex(
      new RegExp(
        `^data:(?:${types.map((type) => type.replace(/[.*+?^$(){}|[\]\\/]/g, "\\$&")).join("|")});base64,[A-Za-z0-9+/]+={0,2}$`,
      ),
    );
export const brandingToolNameSchema = z.string().trim().min(1).max(60);
export const organizationBrandingSchema = z.strictObject({
  toolName: brandingToolNameSchema.nullable(),
  icon: brandingImage(brandingIconTypes, BRANDING_ICON_MAX_BYTES).nullable(),
  logo: brandingImage(brandingLogoTypes, BRANDING_LOGO_MAX_BYTES).nullable(),
});
export type OrganizationBranding = z.infer<typeof organizationBrandingSchema>;
export const noBranding: OrganizationBranding = {
  toolName: null,
  icon: null,
  logo: null,
};
/** Branding of the pages served before sign-in: name and image addresses. */
export const publicBrandingSchema = z.strictObject({
  name: z.string().min(1).max(60),
  icon: z.string().max(200).nullable(),
  logo: z.string().max(200).nullable(),
});
export type PublicBranding = z.infer<typeof publicBrandingSchema>;
export const organizationInputSchema = z.strictObject({ name: nameSchema });
export const organizationCreateInputSchema = organizationInputSchema.extend({
  /**
   * Starting metamodel: empty by default, so the organization builds its own
   * inventory lists. Demo data always brings the enterprise metamodel: the server
   * installs it whenever `demo` is true, whatever this field says.
   */
  metamodel: z.enum(["enterprise", "empty"]).default("empty"),
  /**
   * Default language of the new organization, and of its initial data: the creator's.
   * Absent, the instance default language (`SCALENGI_DEFAULT_LANGUAGE`, English unless set).
   */
  locale: localeSchema.optional(),
  /** Fills the new organization with a fictitious industrial group (catalogs, diagrams, inventory). */
  demo: z.boolean().default(false),
});
export const favoriteInputSchema = z.strictObject({ enabled: z.boolean() });
export const loginInputSchema = z.strictObject({
  email: z.email(),
  password: z.string().min(1).max(1024),
  /**
   * Second factor of an account that has one: a code of the authenticator application or
   * a recovery code. Without it, the answer is 401 `SECOND_FACTOR_REQUIRED`.
   */
  code: z.string().min(1).max(64).optional(),
});
export const profileInputSchema = z.strictObject({ displayName: nameSchema });
export const passwordInputSchema = z.strictObject({
  currentPassword: z.string().max(1024),
  newPassword: z.string().min(12).max(1024),
});
export const logoutInputSchema = z.strictObject({});

export const catalogUpdateSchema = catalogInputSchema.safeExtend({
  version: z.number().int().positive(),
});

export const permissionDirectorySchema = z.strictObject({
  members: z.array(
    z.strictObject({
      id: idSchema,
      name: nameSchema,
      /** Catalogue permissions of the member's access role. */
      ceiling: z.array(z.string().max(60)).max(10).optional(),
    }),
  ),
  roles: z.array(
    z.strictObject({
      id: idSchema,
      name: nameSchema,
      aliases: z.array(z.string().max(60)).max(5).default([]),
    }),
  ),
});

export const processSearchInputSchema = z.strictObject({
  catalogId: idSchema.optional(),
  categoryId: idSchema.optional(),
  status: z.enum(["draft", "active", "review", "archived"]).optional(),
  search: z.string().trim().max(120).default(""),
  favorites: z.enum(["true", "false"]).default("false"),
  mine: z.enum(["true", "false"]).default("false"),
  /** Versions waiting for the reader's decision. */
  pending: z.enum(["true", "false"]).default("false"),
  modified: z.enum(["true", "false"]).default("false"),
  page: z.coerce.number().int().min(1).max(10000).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(24),
});
export type ProcessSearch = z.infer<typeof processSearchInputSchema>;
export const processSearchResponseSchema = z.strictObject({
  categories: z.array(categorySchema.pick({ id: true, name: true })),
  processes: z.array(
    processSchema.extend({
      catalogName: z.string(),
      categoryName: z.string().nullable(),
      parentName: z.string().nullable(),
    }),
  ),
  total: z.number().int().nonnegative(),
  page: z.number().int().positive(),
  limit: z.number().int().positive(),
});

export const listSearchInputSchema = z.strictObject({
  search: z.string().trim().max(120).default(""),
  page: z.number().int().min(1).max(10000).default(1),
  limit: z.number().int().min(1).max(50).default(24),
});
const pageFields = {
  total: z.number().int().nonnegative(),
  page: z.number().int().positive(),
  limit: z.number().int().min(1).max(50),
};
export const catalogPageSchema = catalogsResponseSchema.extend(pageFields);
export const memberPageSchema = membersResponseSchema.extend(pageFields);
export const rolePageSchema = rolesResponseSchema.extend(pageFields);

// Only families supplied by the exact published Modeling artifact are selectable.
export const modelingLibraryFamilies: Record<
  (typeof libraryKeys)[number],
  readonly string[]
> = {
  diagram: ["core", "flowchart"],
  bpmn: ["bpmn"],
  archimate: ["archimate"],
  organization: ["organization"],
  capabilities: ["capabilities"],
  sipoc: ["sipoc"],
  c4: ["c4"],
  grafcet: ["grafcet"],
  uml: ["uml"],
  pid: [],
  "code-architecture": [],
  "frontend-structure": [],
  display: [],
};
export const processContextSchema = z.strictObject({
  modelingGuidance: modelingGuidanceSchema.default(noModelingGuidance),
  responsibilityMode: z.enum(responsibilityModes).default("both"),
  process: processSchema,
  catalog: catalogSchema,
  editable: z.boolean(),
  manageable: z.boolean(),
  /** Diagram owner, administrator or catalog "manage" level (same rule as DELETE). */
  deletable: z.boolean(),
  /** Why someone allowed to delete cannot, here saved versions. */
  deleteBlocked: z.enum(["versions"]).nullable().default(null),
  versionCount: z.number().int().min(0).max(1000).default(0),
  /** Versions and history for writers, managers and pending validators. */
  history: z.boolean().default(false),
  /** With the catalogue's circuit on, the status follows the versions. */
  circuit: z.boolean().default(false),
  /** Voir, Créer (own entry), Modifier or Gérer. */
  level: z.enum(["view", "create", "edit", "manage"]).default("view"),
  /** Whether the actor owns the entry (archiving someone else's needs Gérer). */
  owned: z.boolean().default(false),
  /**
   * "published" when the actor reads the frozen published version
   * (or, for a validator, the version to decide); "current" for the work in progress.
   */
  reading: z.enum(["current", "published"]).default("current"),
  /** The published version, or the copy a reader reads. */
  published: z
    .strictObject({
      id: idSchema,
      number: z.number().int().positive(),
      status: z.enum(["draft", "review", "approved", "published", "archived"]),
      publishedAt: z.string(),
    })
    .nullable()
    .default(null),
  /** For a writer: the work in progress changed since the published version. */
  changed: z.boolean().default(false),
  paletteLibraryIds: z.array(z.string()).max(100),
});
export const processPermissionInputSchema = z
  .strictObject({
    userId: idSchema.nullable().default(null),
    roleId: idSchema.nullable().default(null),
    permission: z.enum(["view", "edit"]),
  })
  .refine((v) => (v.userId === null) !== (v.roleId === null));
export const processPermissionsSchema = z.strictObject({
  permissions: z
    .array(
      processPermissionInputSchema.extend({ id: idSchema, label: z.string() }),
    )
    .max(1500),
  /** The owner, and whether their rights still let them read. */
  owner: z
    .strictObject({ id: idSchema, label: z.string(), canRead: z.boolean() })
    .nullable()
    .default(null),
});
export const processImportInputSchema = z.strictObject({
  requestId: idSchema,
  name: nameSchema,
  document: z.unknown(),
  /** Imported as a sub-diagram of this entry of the same catalogue. */
  parentId: idSchema.nullable().optional(),
  /** The category of a first-level entry (a sub-diagram follows its parent). */
  categoryId: idSchema.nullable().optional(),
});
/** The diagram of an entry that had none, read from a file. */
export const diagramImportInputSchema = z.strictObject({
  document: z.unknown(),
});
/**
 * A whole hierarchy created at once from a spreadsheet. Categories and
 * diagrams are listed in order, a parent always before its children; `existingId`
 * reuses what the catalog already holds instead of creating it again.
 */
export const maxHierarchyImportNodes = 1000;
export const hierarchyImportInputSchema = z.strictObject({
  requestId: idSchema,
  categories: z
    .array(
      z.strictObject({
        name: nameSchema,
        existingId: idSchema.nullable().default(null),
      }),
    )
    .max(500),
  nodes: z
    .array(
      z.strictObject({
        name: nameSchema,
        description: descriptionSchema,
        /** Index in `categories`, for a top diagram only. */
        category: z.number().int().min(0).max(499).nullable().default(null),
        /** Index of the parent in `nodes`, always lower than the node's own. */
        parent: z
          .number()
          .int()
          .min(0)
          .max(maxHierarchyImportNodes - 1)
          .nullable()
          .default(null),
        existingId: idSchema.nullable().default(null),
        /** A diagram read from a file (BPMN…), for a new diagram only. */
        document: z.unknown().optional(),
      }),
    )
    .max(maxHierarchyImportNodes),
});
export const hierarchyImportResultSchema = z.strictObject({
  categories: z.number().int().nonnegative(),
  diagrams: z.number().int().nonnegative(),
  documents: z.number().int().nonnegative(),
});
export type HierarchyImportInput = z.input<typeof hierarchyImportInputSchema>;
export type ProcessContext = z.infer<typeof processContextSchema>;

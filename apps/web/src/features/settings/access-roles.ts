import { corePermissions } from "@scalengi/contracts";
import type { CorePermission } from "@scalengi/contracts";
import type { PermissionFamilyContribution } from "../../extensions/public.js";
import type { MessageKey, MessageParams } from "../../shared/i18n/catalog.js";
import { localize } from "../../shared/i18n/localized.js";

export type PermissionRow = {
  readonly key: string;
  readonly label: string;
  readonly hint: string;
};
export type PermissionFamily = {
  readonly id: string;
  readonly label: string;
  readonly rows: readonly PermissionRow[];
};
type Translate = (key: MessageKey, params?: MessageParams) => string;

const coreFamilies = {
  process: "process",
  catalog: "catalog",
  inventory: "inventory",
  org: "administration",
  metamodel: "administration",
  odata: "administration",
  members: "administration",
  roles: "administration",
  functions: "administration",
  audit: "administration",
  auth: "administration",
  updates: "updates",
} as const;
const isCore = (key: string): key is CorePermission =>
  (corePermissions as readonly string[]).includes(key);

/**
 * Families of the access role matrix, in the order of `available` (Core first, then
 * extensions). Core labels come from the catalogs, extension labels from the extension;
 * a permission without label keeps its key so that it can still be granted or removed.
 */
export function permissionFamilies(
  available: readonly string[],
  t: Translate,
  contributions: readonly PermissionFamilyContribution[],
  locale = "fr",
): readonly PermissionFamily[] {
  const families = new Map<string, { label: string; rows: PermissionRow[] }>();
  for (const key of available) {
    let id: string;
    let label: string;
    let row: PermissionRow;
    if (isCore(key)) {
      const family =
        coreFamilies[key.split(".")[0] as keyof typeof coreFamilies];
      id = family;
      label = t(`permissions.families.${family}`);
      row = {
        key,
        label: t(`permissions.${key}.label`),
        hint: t(`permissions.${key}.hint`),
      };
    } else {
      const contribution = contributions.find((family) =>
        family.items.some((item) => item.key === key),
      );
      const item = contribution?.items.find((entry) => entry.key === key);
      const prefix = key.split(".")[0] ?? key;
      // The family id stays the same in every language.
      id = `extension:${contribution ? localize(contribution.label, "fr") : prefix}`;
      label = t("settings.accessRoles.extension", {
        name: contribution ? localize(contribution.label, locale) : prefix,
      });
      row = {
        key,
        label: item ? localize(item.label, locale) : key,
        hint: item?.hint ? localize(item.hint, locale) : "",
      };
    }
    const family = families.get(id) ?? { label, rows: [] };
    family.rows.push(row);
    families.set(id, family);
  }
  return [...families].map(([id, family]) => ({ id, ...family }));
}

/** Set equality of two permission lists, ignoring order. */
export function samePermissions(a: readonly string[], b: readonly string[]) {
  const left = new Set(a);
  return left.size === new Set(b).size && b.every((key) => left.has(key));
}

/**
 * Access levels of a family: each level is a ready-made set of the family's
 * permissions, cumulative from none to manage. They only group the stored permissions
 * on screen; a set matching no level shows as custom.
 */
export type AccessLevel = "none" | "linked" | "read" | "edit" | "manage";
export type FamilyLevel = {
  readonly level: AccessLevel;
  readonly keys: readonly string[];
};

const processRead = ["process.read", "process.export", "process.comment"];
const inventoryRead = ["inventory.read", "inventory.browse"];
/** Tool settings, with the audit trail that records their changes. */
const toolSettings = [
  "org.settings",
  "metamodel.manage",
  "odata.manage",
  "audit.read",
];
const coreLevels: Readonly<
  Record<string, Partial<Record<Exclude<AccessLevel, "none">, string[]>>>
> = {
  process: {
    read: processRead,
    edit: [...processRead, "process.edit", "process.versions"],
    manage: [
      ...processRead,
      "process.edit",
      "process.versions",
      "process.share",
    ],
  },
  // Levels match the default roles of the schema: Membre edits, Lecteur reads.
  catalog: {
    edit: ["catalog.create_process", "catalog.import", "catalog.configure"],
    manage: [
      "catalog.create_process",
      "catalog.import",
      "catalog.configure",
      "catalog.create",
    ],
  },
  // "linked" sees only the objects linked in diagrams, without the
  // Inventories area; reading opens the area (browse).
  inventory: {
    linked: ["inventory.read"],
    read: inventoryRead,
    edit: [...inventoryRead, "inventory.edit"],
    manage: [...inventoryRead, "inventory.edit", "inventory.configure"],
  },
  // Reading the audit trail, then the tool settings, then every
  // administration permission. Any other set stays possible item by item (custom).
  administration: {
    read: ["audit.read"],
    edit: toolSettings,
    manage: [
      ...toolSettings,
      "members.manage",
      "roles.manage",
      "functions.manage",
      "auth.manage",
    ],
  },
  // One permission, granted to administrators implicitly, to any role on demand.
  updates: {
    read: ["updates.read"],
  },
};

/** Levels offered for a family, from none to the widest; never two levels with the same set. */
export function familyLevels(family: PermissionFamily): readonly FamilyLevel[] {
  const keys = family.rows.map((row) => row.key);
  const present = (list: readonly string[]) =>
    list.filter((key) => keys.includes(key));
  const levels: FamilyLevel[] = [{ level: "none", keys: [] }];
  const table = coreLevels[family.id];
  const candidates: [Exclude<AccessLevel, "none">, string[]][] = table
    ? (Object.entries(table) as [Exclude<AccessLevel, "none">, string[]][])
    : [
        // An extension: read keeps its `.read` permissions, manage grants them all.
        ["read", keys.filter((key) => key.endsWith(".read"))],
        ["manage", keys],
      ];
  for (const [level, list] of candidates) {
    const set = present(list);
    if (
      set.length &&
      !levels.some((existing) => samePermissions(existing.keys, set))
    )
      levels.push({ level, keys: set });
  }
  // A core family whose permissions are not all in a level still offers them all.
  const widest = levels[levels.length - 1]!;
  if (!samePermissions(widest.keys, keys))
    levels.push({ level: "manage", keys });
  return levels;
}

/** The level a role holds in a family, or `custom` when its set matches none. */
export function levelOf(
  levels: readonly FamilyLevel[],
  family: PermissionFamily,
  granted: readonly string[],
): AccessLevel | "custom" {
  const held = family.rows
    .map((row) => row.key)
    .filter((key) => granted.includes(key));
  return (
    levels.find((level) => samePermissions(level.keys, held))?.level ?? "custom"
  );
}

/**
 * The reading a permission needs to be used, added with it, as the
 * server does when it saves the role.
 */
const dependencies: Readonly<Record<string, readonly string[]>> = {
  "inventory.browse": ["inventory.read"],
  "inventory.edit": inventoryRead,
  "inventory.configure": inventoryRead,
  "metamodel.manage": inventoryRead,
  "odata.manage": inventoryRead,
};
export function addDependencies(keys: Set<string>) {
  for (const [key, needs] of Object.entries(dependencies))
    if (keys.has(key)) for (const need of needs) keys.add(need);
  return keys;
}

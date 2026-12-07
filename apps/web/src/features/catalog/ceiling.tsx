import { useI18n } from "../../shared/i18n/public.js";
import { permissionLabels } from "../../shared/labels.js";
import type { MessageKey } from "../../shared/i18n/public.js";

/**
 * The access role caps a grant (ADR 0032, D4). The screen says so
 * when a right is given, and shows the level the person actually gets. The server
 * applies the same ceiling on every request; this is for display only.
 */
export const categoryPermissionLabels = {
  view: "catalog.settings.categoryView",
  create: "catalog.settings.categoryCreate",
  edit: "catalog.settings.categoryEdit",
} as const satisfies Record<string, MessageKey>;

export type CatalogLevel = "view" | "create_process" | "manage";
export type CategoryLevel = "view" | "create" | "edit";

/** The catalogue level a member gets, or "none" when they cannot read processes. */
export function catalogCeiling(
  level: CatalogLevel,
  ceiling: readonly string[],
): CatalogLevel | "none" {
  if (!ceiling.includes("process.read")) return "none";
  if (level === "manage" && ceiling.includes("catalog.configure"))
    return "manage";
  if (level !== "view" && ceiling.includes("catalog.create_process"))
    return "create_process";
  return "view";
}

/** The category level a member gets, or "none" when they cannot read processes. */
export function categoryCeiling(
  level: CategoryLevel,
  ceiling: readonly string[],
): CategoryLevel | "none" {
  if (!ceiling.includes("process.read")) return "none";
  if (level === "edit" && ceiling.includes("process.edit")) return "edit";
  if (level !== "view" && ceiling.includes("catalog.create_process"))
    return "create";
  return "view";
}

type Member = {
  readonly name: string;
  readonly ceiling?: readonly string[] | undefined;
};

/** The capped level, when the access role gives less than the grant. */
export function capped(
  kind: "catalog" | "category",
  level: string,
  member: Member | undefined,
): string | null {
  if (!member?.ceiling) return null;
  const effective =
    kind === "catalog"
      ? catalogCeiling(level as CatalogLevel, member.ceiling)
      : categoryCeiling(level as CategoryLevel, member.ceiling);
  return effective === level ? null : effective;
}

/** "X's access role limits this right to View", under a grant form or a grant row. */
export function CeilingNote({
  kind,
  level,
  member,
}: {
  kind: "catalog" | "category";
  level: string;
  member: Member | undefined;
}) {
  const { t } = useI18n();
  const effective = capped(kind, level, member);
  if (!member || !effective) return null;
  return (
    <p className="field-hint ceiling-note" role="note">
      {effective === "none"
        ? t("catalog.settings.ceilingNone", { name: member.name })
        : t("catalog.settings.ceiling", {
            name: member.name,
            level: t(
              kind === "catalog"
                ? permissionLabels[effective as CatalogLevel]
                : categoryPermissionLabels[effective as CategoryLevel],
            ),
          })}
    </p>
  );
}

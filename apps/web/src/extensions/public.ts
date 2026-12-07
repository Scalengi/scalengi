import { installedExtensions } from "#scalengi/installed-extensions";
import { runtimeDescriptions, runtimeExtensions } from "./runtime.js";
import type { OrganizationModules } from "@scalengi/contracts";
import type {
  ExtensionId,
  InventoryObjectContribution,
  InventoryObjectHost,
  NavigationContribution,
  PageContribution,
  PermissionFamilyContribution,
  SettingsContribution,
  WebExtension,
} from "./contract.js";

export type * from "./contract.js";

/** Validated once at startup: duplicate ids or pages are build errors, not runtime choices. */
export function validateExtensions(
  extensions: readonly WebExtension[],
): readonly WebExtension[] {
  const ids = new Set<ExtensionId>();
  const pages = new Set<string>(["home", "processes", "catalogs", "settings"]);
  const sections = new Set<string>([
    "organization",
    "profile",
    "modules",
    "catalogs",
    "members",
    "roles",
  ]);
  for (const extension of extensions) {
    if (ids.has(extension.id))
      throw new Error(`Duplicate extension ${extension.id}`);
    ids.add(extension.id);
    for (const page of extension.pages ?? []) {
      if (pages.has(page.page))
        throw new Error(`Duplicate extension page ${page.page}`);
      pages.add(page.page);
    }
    for (const setting of extension.settings ?? []) {
      if (sections.has(setting.section))
        throw new Error(`Duplicate settings section ${setting.section}`);
      sections.add(setting.section);
    }
  }
  return extensions;
}

/** Modules of the Core, then the extensions loaded before the first render. */
export const extensions = validateExtensions([
  ...installedExtensions,
  ...runtimeExtensions(),
]);

/** Installed extensions, independently of organization switches. */
export const installedExtensionIds: ReadonlySet<ExtensionId> = new Set([
  ...extensions.map((extension) => extension.id),
  // Installed on the platform even when its interface could not be loaded.
  ...runtimeDescriptions().map((extension) => extension.id),
]);

/** Title and description of the separately distributed extensions, for their switch. */
export const describedExtensions = () => runtimeDescriptions();

const available = (modules: OrganizationModules) =>
  extensions.filter((extension) => modules[extension.id]);

/** Display filter for contributions that name an access role permission. */
type Can = (permission: string) => boolean;
const allowed =
  (can: Can) =>
  ({ permission }: { readonly permission?: string | undefined }) =>
    !permission || can(permission);

export function navigationEntries(
  modules: OrganizationModules,
  can: Can,
): readonly NavigationContribution[] {
  return available(modules)
    .flatMap((extension) => extension.navigation ?? [])
    .filter(allowed(can))
    .sort((a, b) => a.order - b.order);
}

/** A page known by a compiled extension, with the switch that governs it. */
export function extensionPage(
  page: string,
): { readonly id: ExtensionId; readonly page: PageContribution } | null {
  for (const extension of extensions)
    for (const contribution of extension.pages ?? [])
      if (contribution.page === page)
        return { id: extension.id, page: contribution };
  return null;
}

export function dashboardPanels(modules: OrganizationModules, can: Can) {
  return available(modules)
    .flatMap((extension) => extension.dashboard ?? [])
    .filter(allowed(can));
}

export function settingsSections(
  modules: OrganizationModules,
): readonly SettingsContribution[] {
  return available(modules).flatMap((extension) => extension.settings ?? []);
}

/** A settings section of a compiled extension, even when its module is disabled. */
export function extensionSettings(section: string) {
  for (const extension of extensions)
    for (const contribution of extension.settings ?? [])
      if (contribution.section === section)
        return { id: extension.id, settings: contribution };
  return null;
}

/** Contributions to an Inventory object form, in installation order. */
export function useInventoryObjectContributions(
  host: InventoryObjectHost,
): readonly InventoryObjectContribution[] {
  return extensions.flatMap((extension) =>
    extension.useInventoryObject ? [extension.useInventoryObject(host)] : [],
  );
}

/** Permission labels of every loaded extension, whatever the organization switches. */
export function permissionContributions(): readonly PermissionFamilyContribution[] {
  return extensions.flatMap((extension) =>
    extension.permissions ? [extension.permissions] : [],
  );
}

/** Localized name and description a loaded extension gives its module switch. */
export function moduleTexts(id: ExtensionId) {
  return extensions.find((extension) => extension.id === id)?.module ?? null;
}

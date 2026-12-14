import { useCallback, useEffect } from "react";
import { identityAdministrationSchema } from "@scalengi/contracts";
import type { Workspace } from "@scalengi/contracts";
import type { ApiClient } from "../../shared/api.js";
import { useResource } from "../../shared/use-resource.js";
import { AuthenticationSettings } from "./AuthenticationSettings.js";
import { Navigation, Loading, ErrorNotice } from "../../shared/ui.js";
import { ModuleUnavailable } from "../../shared/modules.js";
import { ModulesSettings } from "./ModulesSettings.js";
import { GeneralSettings, generalCards } from "./GeneralSettings.js";
import { ModelingSettings } from "./ModelingSettings.js";
import { AuditSettings } from "./AuditSettings.js";
import { SecuritySettings } from "./SecuritySettings.js";
import { OdataFeedSettings } from "./OdataFeedSettings.js";
import { AccountPopover } from "./AccountPopover.js";
import { ProfileSettings } from "./ProfileSettings.js";
import { MembersSettings } from "./MembersSettings.js";
import { RolesSettings } from "./RolesSettings.js";
import { AccessRolesSettings } from "./AccessRolesSettings.js";
import { Catalogs } from "../catalog/public.js";
import {
  extensionSettings,
  installedExtensionIds,
  settingsSections,
} from "../../extensions/public.js";
import { useI18n, useLocalize } from "../../shared/i18n/public.js";
import { useCan } from "../../shared/access.js";
import {
  adminSections,
  adminSectionVisible,
  isAdminSection,
  toolSections,
  type AdminSection,
  type ToolSection,
} from "../../shared/settings-areas.js";
import "./style.css";

const isToolSection = (id: string): id is ToolSection =>
  (toolSections as readonly string[]).includes(id);
const adminLabels = {
  members: "settings.admin.sections.members",
  "access-roles": "settings.admin.sections.accessRoles",
  functions: "settings.admin.sections.functions",
  audit: "settings.admin.sections.audit",
  security: "settings.admin.sections.security",
  authentication: "settings.admin.sections.authentication",
} as const satisfies Record<AdminSection, string>;

/**
 * The tool settings (`#settings/…`) and the administration (`#admin/…`):
 * one line of title, the tabs of the area, then the page of the chosen tab.
 */
export function Settings({
  api,
  workspace,
  onSaved,
  area = "settings",
  initialSection,
  selectedCatalog = null,
  selectedType = null,
}: {
  api: ApiClient;
  workspace: Workspace;
  onSaved: () => void;
  area?: "settings" | "admin";
  initialSection?: string;
  selectedCatalog?: string | null;
  selectedType?: string | null;
}) {
  const { t } = useI18n();
  const localize = useLocalize();
  const can = useCan();
  const loadIdentityAccess = useCallback(
    (signal: AbortSignal) =>
      api.request("/api/auth/administration", identityAdministrationSchema, {
        signal,
      }),
    [api],
  );
  const identityAccess = useResource(loadIdentityAccess);
  const identityAdministrator =
    identityAccess.state.status === "ready" &&
    identityAccess.state.data.canManageIdentity;
  const organization = workspace.organizations.find(
    (o) => o.id === api.organizationId,
  );
  const isAdmin =
    organization?.role === "owner" || organization?.role === "admin";
  // Display only (ADR 0032): the server re-checks each permission on every request.
  const held = organization?.permissions ?? [];
  const canSettings = can("org.settings");
  // A module section names the permission that opens it; otherwise administrators only.
  const opens = (entry: { readonly permission?: string | undefined }) =>
    entry.permission ? can(entry.permission) : isAdmin;
  const contributed = organization
    ? settingsSections(organization.modules)
    : [];
  // A tab opens for those who can change something in it; the
  // feed tokens stay with whoever reads processes.
  const toolVisible = (id: ToolSection) =>
    (id === "organization" &&
      (canSettings || can("updates.read") || identityAdministrator)) ||
    (id === "modeling" && canSettings) ||
    (id === "modules" && canSettings && installedExtensionIds.size > 0) ||
    // catalog.configure belongs to the members' default "Modification" level: the
    // list of every catalog stays with administrators (docs/ux/settings-audit.md).
    (id === "catalogs" && isAdmin) ||
    // Feed tokens are personal: every member who can read processes
    // manages their own, as the API allows.
    (id === "odata" && can("process.read"));
  const adminVisible = (id: AdminSection) =>
    adminSectionVisible(id, can, identityAdministrator);
  const contribution = (entry: (typeof contributed)[number]) => ({
    id: entry.section,
    label: localize(entry.label),
  });
  const items: { id: string; label: string }[] =
    area === "admin"
      ? adminSections
          .filter(adminVisible)
          .map((id) => ({ id, label: t(adminLabels[id]) }))
      : [
          ...toolSections.flatMap((id) => [
            ...(toolVisible(id)
              ? [{ id, label: t(`settings.sections.${id}`) }]
              : []),
            ...contributed
              .filter((entry) => entry.after === id && opens(entry))
              .map(contribution),
          ]),
          // "roles" left the tool settings: such contributions come last.
          ...contributed
            .filter((entry) => entry.after === "roles" && opens(entry))
            .map(contribution),
        ];
  // A section of a compiled extension stays addressable when its module is
  // disabled, so that a direct link explains the situation (ADR 0029).
  const extension =
    area === "settings" ? extensionSettings(initialSection ?? "") : null;
  const card =
    area === "settings" ? generalCards[initialSection ?? ""] : undefined;
  const section: string =
    area === "admin"
      ? initialSection && isAdminSection(initialSection)
        ? initialSection
        : (items[0]?.id ?? "members")
      : initialSection && (isToolSection(initialSection) || extension)
        ? initialSection
        : (items[0]?.id ?? "organization");
  useEffect(() => {
    if (card) document.getElementById(card)?.scrollIntoView();
  }, [card]);
  const restricted =
    area === "admin"
      ? !isAdminSection(section) || !adminVisible(section)
      : isToolSection(section)
        ? !toolVisible(section)
        : !extension || !opens(extension.settings);
  const title =
    area === "admin" ? t("settings.admin.title") : t("settings.title");
  return (
    <div className="settings-page tool-settings">
      <header className="settings-area-heading">
        <h1>{title}</h1>
        <span className="muted">
          {organization?.name ?? t("settings.fallbackDescription")}
        </span>
      </header>
      {items.length > 1 && (
        <Navigation
          label={title}
          items={items}
          value={section}
          onChange={(id) => {
            location.hash = `${area}/${id}`;
          }}
        />
      )}
      <div className="settings-content">
        {area === "admin" &&
        (section === "authentication" || section === "security") &&
        identityAccess.state.status !== "ready" ? (
          identityAccess.state.status === "error" ? (
            <ErrorNotice
              error={identityAccess.state.error}
              retry={identityAccess.reload}
            />
          ) : (
            <Loading />
          )
        ) : restricted ? (
          <p role="status">
            {t(area === "admin" ? "settings.adminOnly" : "settings.notOpened")}
          </p>
        ) : area === "admin" ? (
          <>
            {section === "members" && (
              <MembersSettings
                api={api}
                isOwner={organization?.role === "owner"}
                isAdmin={isAdmin}
                held={held}
                onSaved={onSaved}
              />
            )}
            {section === "access-roles" && (
              <AccessRolesSettings api={api} isAdmin={isAdmin} held={held} />
            )}
            {section === "functions" && <RolesSettings api={api} />}
            {section === "audit" && (
              <AuditSettings api={api} canChangeRetention={isAdmin} />
            )}
            {section === "security" && <SecuritySettings api={api} />}
            {section === "authentication" && (
              <AuthenticationSettings api={api} userId={workspace.user.id} />
            )}
          </>
        ) : (
          <>
            {section === "organization" && organization && (
              <GeneralSettings
                api={api}
                organization={organization}
                canSettings={canSettings}
                canReadUpdates={can("updates.read")}
                canCreateOrganization={identityAdministrator}
                onSaved={onSaved}
              />
            )}
            {section === "modeling" && (
              <ModelingSettings
                api={api}
                canSettings={canSettings}
                onSaved={onSaved}
              />
            )}
            {section === "modules" && organization && (
              <ModulesSettings
                api={api}
                value={organization.modules}
                onSaved={onSaved}
              />
            )}
            {section === "catalogs" && (
              <Catalogs
                api={api}
                selected={selectedCatalog}
                onSelect={(id) => {
                  location.hash = id
                    ? `#settings/catalogs/${id}`
                    : "#settings/catalogs";
                }}
                isAdmin={isAdmin}
              />
            )}
            {section === "odata" && <OdataFeedSettings api={api} />}
            {extension &&
              (organization?.modules[extension.id] ? (
                extension.settings.render({ api, selectedType })
              ) : (
                <ModuleUnavailable />
              ))}
          </>
        )}
      </div>
    </div>
  );
}

export function AccountSettings({
  api,
  workspace,
  onSaved,
  onClose,
}: {
  api: ApiClient;
  workspace: Workspace;
  onSaved: () => void;
  onClose: () => void;
}) {
  return (
    <AccountPopover onClose={onClose}>
      <ProfileSettings api={api} workspace={workspace} onSaved={onSaved} />
    </AccountPopover>
  );
}

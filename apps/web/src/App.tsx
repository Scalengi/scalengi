import {
  OrganizationModulesContext,
  ModuleUnavailable,
} from "./shared/modules.js";
import { defaultOrganizationModules } from "@scalengi/contracts";
import {
  AccessContext,
  AccessDenied,
  accessOf,
  canWith,
} from "./shared/access.js";
import { extensionPage } from "./extensions/public.js";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  lazy,
  Suspense,
} from "react";
import {
  capabilitiesSchema,
  preferencesSchema,
  workspaceSchema,
} from "@scalengi/contracts";
import type { Workspace } from "@scalengi/contracts";
import { ApiClient, ApiError } from "./shared/api.js";
import { useResource, type Resource } from "./shared/use-resource.js";
import { Loading, ErrorNotice, Empty } from "./shared/ui.js";
import { LoadBoundary } from "./shared/LoadBoundary.js";
import {
  I18nProvider,
  browserLocale,
  setInstanceLocale,
  resolveLocale,
  useI18n,
} from "./shared/i18n/public.js";
import {
  ForcedPasswordChange,
  Login,
  NoOrganization,
} from "./features/session/public.js";
import { Dashboard } from "./features/dashboard/public.js";
import { Catalogs } from "./features/catalog/public.js";
import { Settings } from "./features/settings/public.js";
import { movedSettingsLink } from "./shared/settings-areas.js";
import { Brand, AppShell } from "./shared/AppShell.js";
import {
  OrganizationBrandingProvider,
  PublicBrandingProvider,
} from "./shared/branding.js";
import { runtimeModelingReady } from "./extensions/runtime.js";
import { AccountSettings } from "./features/settings/public.js";
import { UnsavedChangesHost } from "./shared/UnsavedChangesDialog.js";
const Modeling = lazy(() =>
  runtimeModelingReady()
    .then(() => import("./features/modeling/public.js"))
    .then((module) => ({ default: module.Modeling })),
);
function initialOrganization() {
  try {
    return localStorage.getItem("scalengi.organization");
  } catch {
    return null;
  }
}
export function App() {
  const [hash, setHash] = useState(() => location.hash);
  useEffect(() => {
    const changed = () => setHash(location.hash);
    window.addEventListener("hashchange", changed);
    return () => window.removeEventListener("hashchange", changed);
  }, []);
  const token = hash.match(/^#shared\/([0-9a-f]{64})$/)?.[1];
  const publicApi = useMemo(() => new ApiClient(), []);
  // A public link has no account: it follows the browser language (ADR 0033).
  return token ? (
    <I18nProvider locale={browserLocale()}>
      <PublicBrandingProvider api={publicApi}>
        <LoadBoundary>
          <Suspense fallback={<Loading />}>
            <PublicProcess key={token} token={token} />
          </Suspense>
        </LoadBoundary>
      </PublicBrandingProvider>
    </I18nProvider>
  ) : (
    <AuthenticatedApp />
  );
}
const PublicProcess = lazy(() =>
  import("./features/modeling/PublicProcess.js").then((module) => ({
    default: module.PublicProcess,
  })),
);
function AuthenticatedApp() {
  const connection = useMemo(() => new ApiClient(), []);
  const load = useCallback(
    async (signal: AbortSignal) => {
      const capabilities = await connection.request(
        "/api/v1/capabilities",
        capabilitiesSchema,
        { signal },
      );
      setInstanceLocale(capabilities.defaultLocale);
      const { publicOrigin } = capabilities;
      if (!capabilities.workspace)
        return { configured: false, workspace: null, publicOrigin };
      try {
        return {
          configured: true,
          publicOrigin,
          workspace: await connection.request(
            "/api/v1/workspace",
            workspaceSchema,
            { signal },
          ),
        };
      } catch (error) {
        if (error instanceof ApiError && error.status === 401)
          return { configured: true, workspace: null, publicOrigin };
        throw error;
      }
    },
    [connection],
  );
  const { state, reload } = useResource(load, true);
  // Screens before an organization exists follow the browser; the application follows
  // the organization and the account (ADR 0033). Providers are siblings, never nested.
  const workspace = state.status === "ready" ? state.data.workspace : null;
  // A password set by an administrator is changed first.
  if (workspace?.user.mustChangePassword)
    return (
      <I18nProvider locale={browserLocale()}>
        <PublicBrandingProvider api={connection}>
          <div className="standalone login-shell">
            <Brand />
            <ForcedPasswordChange
              api={
                new ApiClient(
                  workspace.csrfToken,
                  null,
                  workspace.user.id,
                  reload,
                )
              }
              name={workspace.user.displayName}
              onSuccess={reload}
            />
          </div>
        </PublicBrandingProvider>
      </I18nProvider>
    );
  return state.status === "ready" && state.data.workspace ? (
    <Application
      key={state.data.workspace.user.id}
      workspace={state.data.workspace}
      onRefresh={reload}
    />
  ) : (
    <I18nProvider locale={browserLocale()}>
      <PublicBrandingProvider api={connection}>
        <Standalone state={state} reload={reload} api={connection} />
      </PublicBrandingProvider>
    </I18nProvider>
  );
}
function Standalone({
  state,
  reload,
  api,
}: {
  state: Resource<{
    configured: boolean;
    workspace: Workspace | null;
    publicOrigin: string | null;
  }>;
  reload: () => void;
  api: ApiClient;
}) {
  const { t } = useI18n();
  return (
    <>
      {state.status === "loading" ? (
        <div className="standalone">
          <Brand />
          <Loading />
        </div>
      ) : state.status === "error" ? (
        <div className="standalone">
          <Brand />
          <ErrorNotice error={state.error} retry={reload} />
        </div>
      ) : !state.data.configured ? (
        <div className="standalone">
          <Brand />
          <Empty title={t("shell.notConfiguredTitle")}>
            <p>{t("shell.notConfiguredBody")}</p>
          </Empty>
        </div>
      ) : (
        <div className="standalone login-shell">
          <Brand />
          <Login
            api={api}
            onSuccess={reload}
            publicOrigin={state.data.publicOrigin}
          />
        </div>
      )}
    </>
  );
}
function Application({
  workspace,
  onRefresh,
}: {
  workspace: Workspace;
  onRefresh: () => void;
}) {
  const [requestedOrg, setRequestedOrg] = useState(initialOrganization);
  const [hash, setHash] = useState(() => location.hash || "#home");
  const [accountOpen, setAccountOpen] = useState(false);
  const [logoutError, setLogoutError] = useState<unknown>(null);
  // Starred palette shapes change from the editor: kept here at once and saved
  // in the background, without reloading the workspace under the canvas.
  const [favorites, setFavorites] = useState<readonly string[] | null>(null);
  const favoriteShapeIds = favorites ?? workspace.preferences.favoriteShapeIds;
  // Cards or list on the catalog page, kept at once and saved in the background.
  const [catalogView, setCatalogView] = useState(
    workspace.preferences.catalogView,
  );
  const organization =
    workspace.organizations.find(
      (o) =>
        o.id === new URLSearchParams(hash.split("?")[1]).get("organizationId"),
    ) ??
    workspace.organizations.find((o) => o.id === requestedOrg) ??
    workspace.organizations[0];
  const access = useMemo(
    () => accessOf(organization, workspace.user.id),
    [organization, workspace.user.id],
  );
  useEffect(() => {
    const linkedId = new URLSearchParams(hash.split("?")[1]).get(
      "organizationId",
    );
    if (
      linkedId &&
      linkedId !== requestedOrg &&
      workspace.organizations.some((org) => org.id === linkedId)
    ) {
      setRequestedOrg(linkedId);
      try {
        localStorage.setItem("scalengi.organization", linkedId);
      } catch {
        /* Selection remains valid for this page. */
      }
    }
  }, [hash, requestedOrg, workspace.organizations]);
  const api = useMemo(() => {
    return new ApiClient(
      workspace.csrfToken,
      organization?.id ?? null,
      workspace.user.id,
      onRefresh,
    );
  }, [workspace.csrfToken, workspace.user.id, organization?.id, onRefresh]);
  useEffect(() => {
    const listener = () => setHash(location.hash || "#home");
    window.addEventListener("hashchange", listener);
    return () => window.removeEventListener("hashchange", listener);
  }, []);
  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => {
      document.documentElement.dataset["theme"] =
        workspace.preferences.theme === "system"
          ? media.matches
            ? "dark"
            : "light"
          : workspace.preferences.theme;
      document.documentElement.dataset["color"] =
        workspace.preferences.themeColor;
    };
    apply();
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, [workspace.preferences]);
  useLayoutEffect(() => {
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const apply = () => {
      document.documentElement.dataset["motion"] =
        workspace.preferences.motion === "system"
          ? media.matches
            ? "reduced"
            : "full"
          : workspace.preferences.motion;
    };
    apply();
    media.addEventListener("change", apply);
    return () => {
      media.removeEventListener("change", apply);
      delete document.documentElement.dataset["motion"];
    };
  }, [workspace.preferences.motion]);
  const modelingId = hash.match(/^#modeling\/([0-9a-f-]{36})(?:\?.*)?$/)?.[1];
  const modelingParams = new URLSearchParams(hash.split("?")[1]);
  const requestedReturn = modelingParams.get("returnTo");
  // An element opened from an inventory object returns to that object.
  const focusElement =
    modelingParams.get("element")?.slice(0, 120) || undefined;
  // Entered from a linked diagram during a presentation.
  const presentOnArrival = modelingParams.get("present") === "1";
  // A diagram just created opens ready to draw; every other one opens for reading.
  const editOnArrival = modelingParams.get("mode") === "edit";
  const arrival = modelingParams.get("via") === "up" ? "emerge" : undefined;
  const fromProcess = modelingParams.get("from");
  const fromElement = modelingParams.get("fromElement")?.slice(0, 120);
  const cameFrom =
    fromProcess && /^[0-9a-f-]{36}$/.test(fromProcess) && fromElement
      ? { processId: fromProcess, elementId: fromElement }
      : undefined;
  const returnTo =
    requestedReturn &&
    /^#(?:processes(?:\?.*)?|catalogs(?:\/[0-9a-f-]{36})?|inventory\/[0-9a-f-]{36}\/[0-9a-f-]{36})$/.test(
      requestedReturn,
    )
      ? requestedReturn
      : "#processes";
  const prefix = hash.slice(1).split(/[/?]/)[0] ?? "";
  const extension = extensionPage(prefix);
  const page = extension
    ? prefix
    : prefix === "catalogs" || prefix === "settings" || prefix === "admin"
      ? prefix
      : "home";
  // Without a section, the page opens the first one the role opens.
  const section = hash.split("/")[1]?.split("?")[0] ?? "";
  const selected = hash.match(/^#catalogs\/([0-9a-f-]{36})$/)?.[1] ?? null;
  // Links of the former single settings page lead to their new area.
  const moved = movedSettingsLink(hash);
  useEffect(() => {
    if (moved) location.replace(moved);
  }, [moved]);
  useEffect(() => {
    if (
      page === "catalogs" &&
      (organization?.role === "owner" || organization?.role === "admin")
    ) {
      location.replace(
        selected ? `#settings/catalogs/${selected}` : "#settings/catalogs",
      );
    }
  }, [page, selected, organization?.role]);
  function changeOrg(id: string) {
    setRequestedOrg(id);
    try {
      localStorage.setItem("scalengi.organization", id);
    } catch {
      /* Storage is optional; authorization always comes from the server. */
    }
    location.hash = "#home";
  }
  async function logout() {
    setLogoutError(null);
    try {
      await api.request(
        "/api/auth/logout",
        { parse: () => null },
        { method: "POST", body: {} },
      );
      onRefresh();
    } catch (error) {
      setLogoutError(error);
    }
  }
  return (
    <I18nProvider
      locale={resolveLocale(
        workspace.preferences.locale,
        organization?.languages,
      )}
    >
      <OrganizationModulesContext
        value={organization?.modules ?? defaultOrganizationModules}
      >
        <AccessContext value={access}>
          <OrganizationBrandingProvider api={api}>
            <AppShell
              workspace={workspace}
              organizationId={organization?.id ?? null}
              page={page}
              immersive={Boolean(modelingId)}
              accountOpen={accountOpen}
              onOrganization={changeOrg}
              onAccount={() => setAccountOpen(true)}
              onLogout={() => void logout()}
              api={organization ? api : undefined}
            >
              <LoadBoundary route={hash}>
                {logoutError != null && <ErrorNotice error={logoutError} />}
                {moved ? null : !organization &&
                  page === "admin" &&
                  section === "authentication" ? (
                  <Settings
                    api={api}
                    workspace={workspace}
                    area="admin"
                    initialSection="authentication"
                    onSaved={onRefresh}
                  />
                ) : !organization ? (
                  <div className="settings-page">
                    <Welcome />
                    <NoOrganization api={api} onSuccess={onRefresh} />
                  </div>
                ) : extension && !organization.modules[extension.id] ? (
                  <ModuleUnavailable />
                ) : extension?.page.permission &&
                  !canWith(access, extension.page.permission) ? (
                  <AccessDenied />
                ) : modelingId ? (
                  <Suspense fallback={<Loading />}>
                    <Modeling
                      // One route for every diagram: the editor below is keyed by
                      // diagram, the route keeps presentation transitions seamless.
                      key={organization.id}
                      api={api}
                      id={modelingId}
                      returnTo={returnTo}
                      focusElement={focusElement}
                      present={presentOnArrival}
                      edit={editOnArrival}
                      arrival={arrival}
                      cameFrom={cameFrom}
                      showMinimap={workspace.preferences.showMinimap}
                      alignmentGuides={workspace.preferences.alignmentGuides}
                      favoriteShapeIds={favoriteShapeIds}
                      onFavoriteShapeIdsChange={(ids) => {
                        setFavorites(ids);
                        void api
                          .request("/api/v1/preferences", preferencesSchema, {
                            method: "PUT",
                            body: {
                              ...workspace.preferences,
                              favoriteShapeIds: [...ids],
                            },
                          })
                          .catch(() => {
                            /* The palette keeps the choice for this session. */
                          });
                      }}
                    />
                  </Suspense>
                ) : extension ? (
                  extension.page.render({
                    api,
                    organizationId: organization.id,
                    hash,
                  })
                ) : page === "home" ? (
                  <Dashboard
                    key={organization.id}
                    api={api}
                    name={workspace.user.displayName}
                    isAdmin={organization.role !== "member"}
                    catalogView={catalogView}
                    onCatalogViewChange={(view) => {
                      setCatalogView(view);
                      void api
                        .request("/api/v1/preferences", preferencesSchema, {
                          method: "PUT",
                          body: { ...workspace.preferences, catalogView: view },
                        })
                        .catch(() => {
                          /* The page keeps the choice for this session. */
                        });
                    }}
                    onCatalog={(id) => {
                      location.hash = id
                        ? `#processes?catalogId=${id}`
                        : organization.role === "member"
                          ? "#catalogs"
                          : "#settings/catalogs";
                    }}
                  />
                ) : page === "catalogs" ? (
                  <Catalogs
                    key={organization.id}
                    api={api}
                    selected={selected}
                    onSelect={(id) => {
                      location.hash = id ? `#catalogs/${id}` : "#catalogs";
                    }}
                    isAdmin={canWith(access, "catalog.create")}
                  />
                ) : (
                  <Settings
                    key={`${organization.id}:${page}`}
                    api={api}
                    workspace={workspace}
                    area={page === "admin" ? "admin" : "settings"}
                    initialSection={section}
                    selectedCatalog={hash.split("/")[2]?.split("?")[0] ?? null}
                    selectedType={new URLSearchParams(hash.split("?")[1]).get(
                      "typeId",
                    )}
                    onSaved={onRefresh}
                  />
                )}
                {accountOpen && (
                  <AccountSettings
                    api={api}
                    workspace={workspace}
                    onSaved={onRefresh}
                    onClose={() => setAccountOpen(false)}
                  />
                )}
              </LoadBoundary>
              {/* The one question before unsaved changes are lost. */}
              <UnsavedChangesHost />
            </AppShell>
          </OrganizationBrandingProvider>
        </AccessContext>
      </OrganizationModulesContext>
    </I18nProvider>
  );
}
function Welcome() {
  const { t } = useI18n();
  return <h1>{t("shell.welcome")}</h1>;
}

import {
  OrganizationModulesContext,
  ModuleUnavailable,
} from "./shared/modules.js";
import {
  defaultOrganizationModules,
  noContentLanguages,
} from "@scalengi/contracts";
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
  type ReactNode,
} from "react";
import {
  capabilitiesSchema,
  preferencesSchema,
  workspaceSchema,
} from "@scalengi/contracts";
import type { Workspace } from "@scalengi/contracts";
import {
  ApiClient,
  ApiError,
  errorMessage,
  type Viewing,
} from "./shared/api.js";
import { useResource, type Resource } from "./shared/use-resource.js";
import { Button, Loading, ErrorNotice, Empty } from "./shared/ui.js";
import { LoadBoundary } from "./shared/LoadBoundary.js";
import {
  ContentLanguagesContext,
  contentLocale,
} from "./shared/content-languages.js";
import {
  I18nProvider,
  browserLocale,
  setInstanceLocale,
  resolveLocale,
  useI18n,
} from "./shared/i18n/public.js";
import {
  ForcedPasswordChange,
  ForcedSecondFactor,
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
import {
  ViewAsBar,
  ViewAsDialog,
  keepView,
  mayViewAs,
  noChoice,
  readView,
  recordView,
  viewHeader,
  viewNames,
  type OpenView,
  type ViewChoice,
} from "./features/view-as/public.js";
import { confirmLeave, discardUnsaved } from "./shared/unsaved-changes.js";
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
  // A password set by an administrator is changed first, then a required second factor is
  // set up.
  if (
    workspace?.user.mustChangePassword ||
    workspace?.user.mustEnrolSecondFactor
  ) {
    const api = new ApiClient(
      workspace.csrfToken,
      null,
      workspace.user.id,
      reload,
    );
    return (
      <I18nProvider locale={browserLocale()}>
        <PublicBrandingProvider api={connection}>
          <div className="standalone login-shell">
            <Brand />
            {workspace.user.mustChangePassword ? (
              <ForcedPasswordChange
                api={api}
                name={workspace.user.displayName}
                onSuccess={reload}
              />
            ) : (
              <ForcedSecondFactor api={api} onSuccess={reload} />
            )}
          </div>
        </PublicBrandingProvider>
      </I18nProvider>
    );
  }
  return state.status === "ready" && state.data.workspace ? (
    <ViewableApplication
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
/** What the screens need to show a view, change it and leave it. */
type ViewControl = {
  /** The administrator's own client for an organization, never seen through a view. */
  readonly ownApi: (organizationId: string) => ApiClient;
  /** The administrator's own rights in an organization. */
  readonly own: (
    organizationId: string | undefined,
  ) => Workspace["organizations"][number] | undefined;
  readonly view: OpenView | null;
  readonly viewing: Viewing | undefined;
  readonly open: (organizationId: string, choice: ViewChoice) => Promise<void>;
  readonly exit: () => Promise<void>;
  readonly exiting: boolean;
};
/**
 * The application, as the account itself or, for an administrator who asked for it, as
 * a role and/or a function sees it (ADR 0054). A view reloads the workspace with the
 * simulated rights and mounts every screen again: no data of one side reaches the other.
 */
function ViewableApplication({
  workspace,
  onRefresh,
}: {
  workspace: Workspace;
  onRefresh: () => void;
}) {
  const { csrfToken, user } = workspace;
  const [view, setView] = useState(() => readView(user.id));
  const [lost, setLost] = useState<ApiError | null>(null);
  const [exiting, setExiting] = useState(false);
  useEffect(() => keepView(view), [view]);
  const viewing = useMemo<Viewing | undefined>(
    () => (view ? { header: viewHeader(view), onLost: setLost } : undefined),
    [view],
  );
  const load = useCallback(
    (signal: AbortSignal) =>
      view && viewing
        ? new ApiClient(
            csrfToken,
            view.organizationId,
            user.id,
            onRefresh,
            false,
            viewing,
          ).request("/api/v1/workspace", workspaceSchema, { signal })
        : Promise.resolve(null),
    [view, viewing, csrfToken, user.id, onRefresh],
  );
  const { state, reload } = useResource(load, true);
  const refresh = useCallback(() => {
    onRefresh();
    reload();
  }, [onRefresh, reload]);
  const ownApi = useCallback(
    (organizationId: string) =>
      new ApiClient(csrfToken, organizationId, user.id, onRefresh),
    [csrfToken, user.id, onRefresh],
  );
  const control: ViewControl = {
    ownApi,
    own: (id) => workspace.organizations.find((item) => item.id === id),
    view,
    viewing,
    exiting,
    async open(organizationId, choice) {
      if (!(await confirmLeave())) return;
      const names = await recordView(
        ownApi(organizationId),
        view ? "change" : "start",
        choice,
      );
      setLost(null);
      setView({ ...choice, userId: user.id, organizationId, names });
    },
    async exit() {
      if (!view || exiting) return;
      setExiting(true);
      // Nothing typed in a view could be saved. Leaving never waits for the log.
      discardUnsaved();
      await recordView(ownApi(view.organizationId), "exit", {
        accessRoleId: view.accessRoleId,
        functionId: view.functionId,
      }).catch(() => {});
      setExiting(false);
      setLost(null);
      setView(null);
    },
  };
  if (!view)
    return (
      <Application
        key="own"
        workspace={workspace}
        onRefresh={onRefresh}
        control={control}
      />
    );
  const error = lost ?? (state.status === "error" ? state.error : null);
  if (error || state.status !== "ready" || !state.data)
    return (
      <I18nProvider
        locale={resolveLocale(
          workspace.preferences.locale,
          control.own(view.organizationId)?.languages,
        )}
      >
        <div className="standalone view-as-lost">
          <Brand />
          {error ? (
            <LostView
              error={error}
              retry={lost ? undefined : reload}
              onExit={() => void control.exit()}
            />
          ) : (
            <Loading />
          )}
        </div>
      </I18nProvider>
    );
  return (
    <Application
      key={viewHeader(view)}
      workspace={state.data}
      onRefresh={refresh}
      control={control}
    />
  );
}
/** The view ended on the server: never shown as the administrator's own instead. */
function LostView({
  error,
  retry,
  onExit,
}: {
  error: unknown;
  retry: (() => void) | undefined;
  onExit: () => void;
}) {
  const { t } = useI18n();
  return (
    <>
      <h1>{t("viewAs.lostTitle")}</h1>
      <p role="alert">{errorMessage(error)}</p>
      <div className="form-actions">
        {retry && <Button onClick={retry}>{t("common.retry")}</Button>}
        <Button className="primary" onClick={onExit}>
          {t("viewAs.exitView")}
        </Button>
      </div>
    </>
  );
}
function Application({
  workspace,
  onRefresh,
  control,
}: {
  /** As the view sees it, when there is one. */
  workspace: Workspace;
  onRefresh: () => void;
  control: ViewControl;
}) {
  const { view, viewing } = control;
  const [choosing, setChoosing] = useState(false);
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
    // A view belongs to one organization; opening another one ends it.
    workspace.organizations.find((o) => o.id === view?.organizationId) ??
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
      if (view && view.organizationId !== linkedId) void control.exit();
    }
    // `control` is new at each render; only the link matters here.
  }, [hash, requestedOrg, workspace.organizations]);
  const locale = resolveLocale(
    workspace.preferences.locale,
    organization?.languages,
  );
  // Another language of the page reads the names and texts again (ADR 0057).
  const contentLanguage = contentLocale(organization?.contentLanguages, locale);
  const api = useMemo(() => {
    return new ApiClient(
      workspace.csrfToken,
      organization?.id ?? null,
      workspace.user.id,
      onRefresh,
      false,
      viewing,
      contentLanguage,
    );
  }, [
    workspace.csrfToken,
    workspace.user.id,
    organization?.id,
    onRefresh,
    viewing,
    contentLanguage,
  ]);
  const { ownApi } = control;
  const own = control.own(organization?.id);
  const organizationId = organization?.id;
  const choiceApi = useMemo(
    () => (organizationId ? ownApi(organizationId) : null),
    [ownApi, organizationId],
  );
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
  async function changeOrg(id: string) {
    // Another organization closes the open page at once: ask first.
    if (!(await confirmLeave())) return;
    if (view && view.organizationId !== id) void control.exit();
    setRequestedOrg(id);
    try {
      localStorage.setItem("scalengi.organization", id);
    } catch {
      /* Storage is optional; authorization always comes from the server. */
    }
    location.hash = "#home";
    // With the choice: the address still names the former organization until the
    // browser reports its change, and would win over it.
    setHash("#home");
  }
  async function logout() {
    setLogoutError(null);
    // Once signed out, nothing can be saved any more.
    if (!(await confirmLeave())) return;
    try {
      await control.exit();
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
  const ownRole = own?.role === "owner" ? "owner" : "admin";
  return (
    <I18nProvider locale={locale}>
      <OrganizationModulesContext
        value={organization?.modules ?? defaultOrganizationModules}
      >
        <ContentLanguagesContext
          value={organization?.contentLanguages ?? noContentLanguages}
        >
          <AccessContext value={access}>
            <ViewedBranding api={api} view={view}>
              <AppShell
                workspace={workspace}
                organizationId={organization?.id ?? null}
                page={page}
                immersive={Boolean(modelingId)}
                accountOpen={accountOpen}
                onOrganization={(id) => void changeOrg(id)}
                onAccount={() => setAccountOpen(true)}
                onLogout={() => void logout()}
                onViewAs={mayViewAs(own) ? () => setChoosing(true) : undefined}
                viewing={
                  view && (
                    <ViewAsBar
                      view={view}
                      exiting={control.exiting}
                      onChange={() => setChoosing(true)}
                      onExit={() => void control.exit()}
                    />
                  )
                }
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
                            body: {
                              ...workspace.preferences,
                              catalogView: view,
                            },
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
                      selectedCatalog={
                        hash.split("/")[2]?.split("?")[0] ?? null
                      }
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
                {choosing && organization && choiceApi && (
                  <ViewAsDialog
                    api={choiceApi}
                    ownRole={ownRole}
                    initial={view ?? noChoice}
                    changing={view !== null}
                    onApply={(choice) => control.open(organization.id, choice)}
                    onClose={() => setChoosing(false)}
                  />
                )}
                {/* The one question before unsaved changes are lost. */}
                <UnsavedChangesHost />
              </AppShell>
            </ViewedBranding>
          </AccessContext>
        </ContentLanguagesContext>
      </OrganizationModulesContext>
    </I18nProvider>
  );
}
/** The organization's branding; a view comes first in the tab title. */
function ViewedBranding({
  api,
  view,
  children,
}: {
  api: ApiClient;
  view: OpenView | null;
  children: ReactNode;
}) {
  const { t } = useI18n();
  const names = view && viewNames(t, view);
  return (
    <OrganizationBrandingProvider
      api={api}
      viewing={
        names
          ? t("viewAs.tabTitle", {
              role: names.role.text,
              function: names.function.text,
            })
          : undefined
      }
    >
      {children}
    </OrganizationBrandingProvider>
  );
}
function Welcome() {
  const { t } = useI18n();
  return <h1>{t("shell.welcome")}</h1>;
}

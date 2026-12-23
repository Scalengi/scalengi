import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  LayoutDashboard,
  BookCopy,
  Settings,
  ShieldCheck,
  ChevronsUpDown,
  UserRound,
  LogOut,
  Eye,
} from "lucide-react";
import { OrganizationSwitcher } from "./OrganizationSwitcher.js";
import type { ReactNode } from "react";
import {
  identityAdministrationSchema,
  type Workspace,
} from "@scalengi/contracts";
import { navigationEntries } from "../extensions/public.js";
import { useBranding } from "./branding.js";
import { AnimatedMenu } from "@scalengi/modeling/react";
import "@scalengi/modeling/style.css";
import { PackageMount, HostSlot } from "./package-ui.js";
import { Button } from "./ui.js";
import { useI18n, useLocalize } from "./i18n/public.js";
import { useCan } from "./access.js";
import { canAdminister } from "./settings-areas.js";
import type { ApiClient } from "./api.js";
import { useResource } from "./use-resource.js";
import { NotificationBell } from "./notifications/public.js";
import {
  ShellNavigationContext,
  readNavigationMode,
  writeNavigationMode,
  type NavigationMode,
} from "./shell-navigation.js";
export function Brand() {
  const { t } = useI18n();
  const branding = useBranding();
  return (
    <a className="brand" href="#home" aria-label={t("shell.home")}>
      <img src={branding.logo} alt="" />
      <span>{branding.name}</span>
    </a>
  );
}
export function AppShell({
  workspace,
  organizationId,
  page,
  immersive = false,
  accountOpen = false,
  onOrganization,
  onAccount,
  onLogout,
  onViewAs,
  viewing,
  api,
  children,
}: {
  workspace: Workspace;
  organizationId: string | null;
  page: string;
  /** The page may hide the navigation completely (revealed from the left edge). */
  immersive?: boolean;
  accountOpen?: boolean;
  onOrganization: (id: string) => void;
  onAccount: () => void;
  onLogout: () => void;
  /** Chooses a role or a function to look through; administrators only. */
  onViewAs?: (() => void) | undefined;
  /** The strip of the current view, on top of every page. */
  viewing?: ReactNode;
  /** Client of the open organization, for the notification center. */
  api?: ApiClient | undefined;
  children: ReactNode;
}) {
  const can = useCan();
  // A reader browses; "Management" is for those who change things.
  const managing = [
    "process.edit",
    "catalog.create_process",
    "catalog.configure",
    "catalog.create",
    "inventory.edit",
  ].some((permission) => can(permission));
  const { t } = useI18n();
  const localize = useLocalize();
  // The instance administrator configures sign-in from Administration even without an
  // administration permission in the open organization.
  const loadIdentityAccess = useCallback(
    (signal: AbortSignal) =>
      // No role or function administers the installation: a view does not ask.
      api && !api.viewing
        ? api.request(
            "/api/auth/administration",
            identityAdministrationSchema,
            {
              signal,
            },
          )
        : Promise.resolve(null),
    [api],
  );
  const identityAccess = useResource(loadIdentityAccess);
  const identityAdministrator =
    identityAccess.state.status === "ready" &&
    Boolean(identityAccess.state.data?.canManageIdentity);
  const [compact, setCompact] = useState(
    () => window.matchMedia("(max-width: 650px)").matches,
  );
  const [modes, setModes] = useState(() => ({
    pages: readNavigationMode(workspace.user.id, "pages"),
    canvas: readNavigationMode(workspace.user.id, "canvas"),
  }));
  const [mobileMode, setMobileMode] = useState<NavigationMode | null>(null);
  const [peek, setPeek] = useState(false);
  const [focused, setFocused] = useState(false);
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const accountMenu = useRef<HTMLDetailsElement>(null);
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const context = immersive ? "canvas" : "pages";
  const preferred = modes[context];
  const mode = compact
    ? (mobileMode ?? (immersive ? "hidden" : "icons"))
    : preferred;
  const hidden = mode === "hidden";
  const revealed =
    hidden && (peek || focused || accountOpen || accountMenuOpen);
  const rail = mode !== "expanded";
  // Where the mouse last was: a hover peek opens only while it still rests on the
  // edge, and closes once it is clearly away from the navigation.
  const pointerX = useRef(Number.POSITIVE_INFINITY);
  const sidebar = useRef<HTMLElement>(null);
  const cancelHover = useCallback(() => {
    if (hoverTimer.current !== null) clearTimeout(hoverTimer.current);
    hoverTimer.current = null;
  }, []);
  const choose = useCallback(
    (next: NavigationMode) => {
      cancelHover();
      setPeek(false);
      if (compact) setMobileMode(next);
      else {
        setModes((previous) => ({ ...previous, [context]: next }));
        writeNavigationMode(workspace.user.id, context, next);
      }
    },
    [compact, context, workspace.user.id, cancelHover],
  );
  useEffect(() => {
    if (!hidden) return;
    const moved = (event: PointerEvent) => {
      if (event.pointerType !== "mouse") return;
      pointerX.current = event.clientX;
      const edge = sidebar.current?.getBoundingClientRect().right ?? 0;
      if (event.clientX > edge + 24) {
        cancelHover();
        setPeek(false);
      }
    };
    document.addEventListener("pointermove", moved);
    return () => document.removeEventListener("pointermove", moved);
  }, [hidden, cancelHover]);
  useEffect(() => {
    const media = window.matchMedia("(max-width: 650px)");
    const resize = () => {
      setCompact(media.matches);
      setMobileMode(null);
    };
    media.addEventListener("change", resize);
    return () => {
      media.removeEventListener("change", resize);
      cancelHover();
    };
  }, [cancelHover]);
  useEffect(() => {
    cancelHover();
    setMobileMode(null);
    setPeek(false);
    setFocused(false);
    if (accountMenu.current) accountMenu.current.open = false;
  }, [immersive, cancelHover]);
  useEffect(() => {
    const outside = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        !accountMenu.current?.contains(event.target) &&
        !accountOpen
      ) {
        if (accountMenu.current) accountMenu.current.open = false;
      }
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [accountOpen]);
  const navigation = useMemo(
    () => ({
      available: immersive,
      hidden,
      toggle: () => choose(hidden ? "icons" : "hidden"),
    }),
    [immersive, hidden, choose],
  );
  function closeMobileNavigation() {
    setPeek(false);
    if (compact) setMobileMode(immersive ? "hidden" : "icons");
  }
  const organization = workspace.organizations.find(
    (o) => o.id === organizationId,
  );
  const name = workspace.user.displayName;
  function closeMenu(
    event: React.MouseEvent<HTMLAnchorElement | HTMLButtonElement>,
  ) {
    event.currentTarget.closest("details")?.removeAttribute("open");
  }
  return (
    <div
      className={`workspace-shell${rail ? " sidebar-collapsed" : ""}${hidden ? " sidebar-hidden" : ""}${revealed ? " sidebar-peek" : ""}${viewing ? " viewing-as" : ""}`}
      data-navigation-mode={mode}
    >
      {viewing}
      {hidden && (
        <div
          className="sidebar-reveal"
          aria-hidden="true"
          onPointerEnter={(event) => {
            if (event.pointerType !== "mouse" || event.buttons !== 0) return;
            cancelHover();
            pointerX.current = event.clientX;
            const edge = event.currentTarget.getBoundingClientRect().right;
            hoverTimer.current = setTimeout(() => {
              if (pointerX.current <= edge) setPeek(true);
            }, 140);
          }}
          onPointerLeave={cancelHover}
        />
      )}
      <aside
        ref={sidebar}
        id="scalengi-navigation"
        className="sidebar"
        aria-label={t("shell.navigation")}
        onPointerLeave={() => {
          cancelHover();
          setPeek(false);
        }}
        onFocusCapture={() => setFocused(true)}
        onBlurCapture={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget))
            setFocused(false);
        }}
      >
        <OrganizationSwitcher
          organizations={workspace.organizations}
          id={organizationId}
          rail={rail}
          onChange={onOrganization}
        />
        <PackageMount fill={false}>
          <AnimatedMenu>
            <HostSlot>
              <div className={rail ? "navigation-collapsed" : undefined}>
                <nav
                  aria-label={t("shell.mainNavigation")}
                  className="main-navigation"
                >
                  <a
                    href="#home"
                    data-menu-item=""
                    onClick={closeMobileNavigation}
                    aria-current={
                      page === "home" && !location.hash.startsWith("#processes")
                        ? "page"
                        : undefined
                    }
                    title={t("shell.overview")}
                    aria-label={t("shell.overview")}
                  >
                    <LayoutDashboard />
                    <span>{t("shell.overview")}</span>
                  </a>
                </nav>
                <nav
                  aria-label={t("shell.management")}
                  className="main-navigation"
                >
                  <p className="sidebar-group-label">
                    {t(managing ? "shell.management" : "shell.consultation")}
                  </p>
                  {can("process.read") && (
                    <a
                      href="#processes"
                      data-menu-item=""
                      onClick={closeMobileNavigation}
                      aria-current={
                        page === "home" &&
                        location.hash.startsWith("#processes")
                          ? "page"
                          : undefined
                      }
                      title={t("shell.catalogs")}
                      aria-label={t("shell.catalogs")}
                    >
                      <BookCopy />
                      <span>{t("shell.catalogs")}</span>
                    </a>
                  )}
                  {organization &&
                    navigationEntries(organization.modules, can).map(
                      ({ page: target, label, icon: Icon }) => (
                        <a
                          key={target}
                          href={`#${target}`}
                          data-menu-item=""
                          onClick={closeMobileNavigation}
                          aria-current={page === target ? "page" : undefined}
                          title={localize(label)}
                          aria-label={localize(label)}
                        >
                          <Icon />
                          <span>{localize(label)}</span>
                        </a>
                      ),
                    )}
                </nav>
              </div>
            </HostSlot>
          </AnimatedMenu>
        </PackageMount>
        <div className="sidebar-bottom">
          {api?.organizationId && (
            <NotificationBell key={api.organizationId} api={api} />
          )}
          <details
            className="account-menu"
            ref={accountMenu}
            onToggle={(event) => setAccountMenuOpen(event.currentTarget.open)}
          >
            <summary
              title={t("shell.accountAndSettings")}
              aria-label={t("shell.accountAndSettings")}
              data-account-anchor=""
            >
              <span className="avatar">
                {name
                  .split(" ")
                  .map((w) => w[0])
                  .slice(0, 2)
                  .join("")}
              </span>
              <span className="account-label">
                <strong>{name}</strong>
                <small>{workspace.user.email}</small>
              </span>
              <ChevronsUpDown size={16} />
            </summary>
            <div className="account-dropdown">
              <p>
                <strong>{name}</strong>
                <small>{workspace.user.email}</small>
              </p>
              {/* The account stays the administrator's own: not part of a view. */}
              {!viewing && (
                <Button
                  onClick={(e) => {
                    closeMenu(e);
                    onAccount();
                  }}
                >
                  <UserRound />
                  {t("shell.myAccount")}
                </Button>
              )}
              <a href="#settings" onClick={closeMenu}>
                <Settings />
                {t("shell.toolSettings")}
              </a>
              {canAdminister(can, identityAdministrator) && (
                <a href="#admin" onClick={closeMenu}>
                  <ShieldCheck />
                  {t("shell.administration")}
                </a>
              )}
              {onViewAs && (
                <Button
                  onClick={(e) => {
                    closeMenu(e);
                    onViewAs();
                  }}
                >
                  <Eye />
                  {t(viewing ? "viewAs.changeView" : "viewAs.menu")}
                </Button>
              )}
              <hr />
              <Button
                onClick={(e) => {
                  closeMenu(e);
                  onLogout();
                }}
              >
                <LogOut />
                {t("shell.logout")}
              </Button>
            </div>
          </details>
        </div>
        <Button
          className="sidebar-rail"
          data-navigation-control=""
          aria-controls="scalengi-navigation"
          aria-label={
            rail ? t("shell.expandNavigation") : t("shell.collapseNavigation")
          }
          aria-expanded={!rail}
          onClick={() => choose(rail ? "expanded" : "icons")}
        >
          <span aria-hidden="true" />
        </Button>
      </aside>
      <div className="workspace-main">
        <ShellNavigationContext value={navigation}>
          <main>{children}</main>
        </ShellNavigationContext>
      </div>
    </div>
  );
}

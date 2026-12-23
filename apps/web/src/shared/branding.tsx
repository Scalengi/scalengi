/**
 * Organization branding: tool name, browser icon and menu logo. The menu,
 * the tab title and the icon read it here; the Modeling canvas keeps Scalengi's logo.
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  type ReactNode,
} from "react";
import {
  DEFAULT_TOOL_NAME,
  noBranding,
  organizationBrandingSchema,
  publicBrandingSchema,
  type OrganizationBranding,
} from "@scalengi/contracts";
import scalengiLogo from "../assets/logo-scalengi.png";
import type { ApiClient } from "./api.js";
import { useResource } from "./use-resource.js";
export const BRANDING_PATH = "/api/v1/organization/branding";
/** Scalengi's own browser icon, served next to the page. */
export const DEFAULT_ICON = "/favicon.png";
export interface ResolvedBranding {
  readonly name: string;
  readonly logo: string;
  readonly icon: string;
  /** Reloads the branding after an administrator saved it. */
  readonly refresh: () => void;
}
const fallback: ResolvedBranding = {
  name: DEFAULT_TOOL_NAME,
  logo: scalengiLogo,
  icon: DEFAULT_ICON,
  refresh: () => {},
};
const BrandingContext = createContext<ResolvedBranding>(fallback);
export const useBranding = () => useContext(BrandingContext);
/** The values shown for a saved (or previewed) branding, Scalengi's where null. */
export function resolveBranding(branding: OrganizationBranding) {
  return {
    name: branding.toolName ?? DEFAULT_TOOL_NAME,
    logo: branding.logo ?? scalengiLogo,
    icon: branding.icon ?? DEFAULT_ICON,
  };
}
/** Tab title and icon of the document. */
function useDocumentBranding(name: string, icon: string) {
  useEffect(() => {
    document.title = name;
    let link = document.querySelector<HTMLLinkElement>("link[rel~='icon']");
    if (!link) {
      link = document.createElement("link");
      link.rel = "icon";
      document.head.append(link);
    }
    link.removeAttribute("type");
    link.href = icon;
  }, [name, icon]);
}
/** Branding of the current organization, for its members. */
export function OrganizationBrandingProvider({
  api,
  viewing,
  children,
}: {
  api: ApiClient;
  /** Whose eyes the application is seen through: first in the tab title. */
  viewing?: string | undefined;
  children: ReactNode;
}) {
  const load = useCallback(
    (signal: AbortSignal) =>
      api.organizationId
        ? api.request(BRANDING_PATH, organizationBrandingSchema, { signal })
        : Promise.resolve(noBranding),
    [api],
  );
  const { state, reload } = useResource(load, true);
  // Until it is known (or if it cannot be read), Scalengi's own: never a blank menu.
  const saved = state.status === "ready" ? state.data : noBranding;
  const value = useMemo(
    () => ({ ...resolveBranding(saved), refresh: reload }),
    [saved, reload],
  );
  useDocumentBranding(
    viewing ? `${viewing} - ${value.name}` : value.name,
    value.icon,
  );
  return <BrandingContext value={value}>{children}</BrandingContext>;
}
/** Branding of the instance, for pages shown before sign-in and public links. */
export function PublicBrandingProvider({
  api,
  children,
}: {
  api: ApiClient;
  children: ReactNode;
}) {
  const load = useCallback(
    (signal: AbortSignal) =>
      api.request("/api/v1/branding", publicBrandingSchema, { signal }),
    [api],
  );
  const { state } = useResource(load, true);
  const data = state.status === "ready" ? state.data : null;
  const name = data?.name ?? DEFAULT_TOOL_NAME;
  const icon = data?.icon ?? DEFAULT_ICON;
  const logo = data?.logo ?? scalengiLogo;
  useDocumentBranding(name, icon);
  const value = useMemo(
    () => ({ name, icon, logo, refresh: () => {} }),
    [name, icon, logo],
  );
  return <BrandingContext value={value}>{children}</BrandingContext>;
}

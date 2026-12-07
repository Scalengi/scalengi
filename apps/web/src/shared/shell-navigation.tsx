import { createContext, useContext } from "react";

export type NavigationMode = "expanded" | "icons" | "hidden";
export type NavigationContext = "pages" | "canvas";
export type ShellNavigation = {
  available: boolean;
  hidden: boolean;
  toggle: () => void;
};
export const ShellNavigationContext = createContext<ShellNavigation>({
  available: false,
  hidden: false,
  toggle: () => {},
});
export function useShellNavigation() {
  return useContext(ShellNavigationContext);
}

function storageKey(userId: string, context: NavigationContext) {
  return `scalengi:navigation:v2:${userId}:${context}`;
}
/** Only deliberate choices are stored; a hover or mobile resize is temporary. */
export function readNavigationMode(
  userId: string,
  context: NavigationContext,
): NavigationMode {
  try {
    const saved = window.localStorage.getItem(storageKey(userId, context));
    if (
      saved === "expanded" ||
      saved === "icons" ||
      (context === "canvas" && saved === "hidden")
    )
      return saved;
  } catch {
    /* Local storage is optional. */
  }
  return context === "canvas" ? "hidden" : "expanded";
}
export function writeNavigationMode(
  userId: string,
  context: NavigationContext,
  mode: NavigationMode,
) {
  try {
    window.localStorage.setItem(storageKey(userId, context), mode);
  } catch {
    /* The choice remains valid until this page is closed. */
  }
}

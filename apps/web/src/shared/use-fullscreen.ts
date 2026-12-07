import { useCallback, useEffect, useState } from "react";
import type { RefObject } from "react";
import { useI18n } from "./i18n/public.js";
/** Fullscreen is a local browser action, with explicit errors and cleanup for this surface only. */
export function useFullscreen(
  target: RefObject<HTMLElement | null>,
  {
    keepOnUnmount = false,
  }: {
    /** The target outlives the caller (a route kept across pages): leave fullscreen on. */
    keepOnUnmount?: boolean;
  } = {},
) {
  const { t } = useI18n();
  const [active, setActive] = useState(false),
    [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const ownedElement = target.current;
    const update = () =>
      setActive(document.fullscreenElement === target.current);
    document.addEventListener("fullscreenchange", update);
    // A caller mounted while its surface is already fullscreen starts active.
    update();
    return () => {
      document.removeEventListener("fullscreenchange", update);
      if (
        !keepOnUnmount &&
        ownedElement &&
        document.fullscreenElement === ownedElement
      )
        void document
          .exitFullscreen()
          .catch(() => console.warn("Fullscreen cleanup failed"));
    };
  }, [target, keepOnUnmount]);
  const exit = useCallback(() => {
    if (document.fullscreenElement === target.current)
      void document
        .exitFullscreen()
        .catch(() => setError(t("controls.fullscreenExit")));
  }, [target, t]);
  const toggle = useCallback(async () => {
    setError(null);
    try {
      if (document.fullscreenElement === target.current) {
        await document.exitFullscreen();
      } else {
        if (!target.current?.requestFullscreen) throw new Error("Unavailable");
        await target.current.requestFullscreen();
      }
    } catch {
      setError(t("controls.fullscreenUnavailable"));
    }
  }, [target, t]);
  return { active, error, toggle, exit };
}

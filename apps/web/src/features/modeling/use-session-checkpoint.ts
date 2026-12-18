import type { DiagramSession } from "@scalengi/modeling/core";
import { useEffect, useState, type RefObject } from "react";

/**
 * Keeps a checkpoint of the session in the tab's storage after each change, so
 * a reload resumes the unsaved operations, and warns before leaving while
 * something is still unsaved. Returns true when the browser refuses storage.
 */
export function useSessionCheckpoint(
  session: DiagramSession,
  storageKey: string,
  /** Unsaved record of the process, if any. */
  unsaved: RefObject<unknown>,
) {
  const [storageFailed, setStorageFailed] = useState(false);
  useEffect(() => {
    const save = () => {
      try {
        sessionStorage.setItem(
          storageKey,
          JSON.stringify(session.checkpoint()),
        );
        setStorageFailed(false);
      } catch {
        setStorageFailed(true);
      }
    };
    save();
    return session.subscribe(save);
  }, [session, storageKey]);
  useEffect(() => {
    const preventLoss = (event: BeforeUnloadEvent) => {
      if (session.getSnapshot().pending.length || unsaved.current) {
        event.preventDefault();
        event.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", preventLoss);
    return () => window.removeEventListener("beforeunload", preventLoss);
  }, [session, unsaved]);
  return storageFailed;
}

/** True on a phone-sized window, kept up to date. */
export function useCompactLayout() {
  const [compact, setCompact] = useState(
    () => matchMedia("(max-width: 650px)").matches,
  );
  useEffect(() => {
    const query = matchMedia("(max-width: 650px)");
    const changed = () => setCompact(query.matches);
    query.addEventListener("change", changed);
    return () => query.removeEventListener("change", changed);
  }, []);
  return compact;
}

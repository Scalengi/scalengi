import type { DiagramSession } from "@scalengi/modeling/core";
import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
} from "react";
import {
  registerUnsaved,
  type UnsavedChanges,
} from "../../shared/unsaved-changes.js";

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

/** Long enough for an ordinary save, short enough not to look like a dead link. */
const SETTLE_MS = 3_000;
const SAVE_MS = 15_000;

/** What the editor still has to save, for whoever is about to leave it. */
export function unsavedDiagram(
  session: DiagramSession,
  storageKey: string,
  onUnsaved: () => void,
): UnsavedChanges {
  const pending = () => session.getSnapshot().pending.length > 0;
  /** Until nothing is pending or `limit`; "refused" if the server refused a change. */
  const settled = (limit: number) =>
    new Promise<"saved" | "refused" | "pending">((resolve) => {
      const refusals = session.getSnapshot().conflicts.length;
      const finish = (result: "saved" | "refused" | "pending") => {
        clearTimeout(timer);
        unsubscribe();
        resolve(result);
      };
      const check = () => {
        if (session.getSnapshot().conflicts.length > refusals)
          finish("refused");
        else if (!pending()) finish("saved");
      };
      const timer = setTimeout(() => finish("pending"), limit);
      const unsubscribe = session.subscribe(check);
      check();
    });
  return {
    dirty: pending(),
    settle: async () => (await settled(SETTLE_MS)) !== "refused",
    save: async () => {
      const result = await settled(SAVE_MS);
      if (result === "pending") onUnsaved();
      return result === "saved";
    },
    discard: () => {
      try {
        sessionStorage.removeItem(storageKey);
      } catch {
        /* Nothing was kept in this tab. */
      }
    },
  };
}

/**
 * The editor saves by itself, one change after the other: leaving it inside the
 * application waits for the last ones, and asks when the server does not answer.
 * `onUnsaved` tells that saving, asked for by the user, did not finish.
 */
export function useSaveBeforeLeaving(
  session: DiagramSession,
  storageKey: string,
  onUnsaved: () => void,
) {
  const unsaved = useRef(onUnsaved);
  unsaved.current = onUnsaved;
  useEffect(() => {
    const changes = () =>
      unsavedDiagram(session, storageKey, () => unsaved.current());
    const entry = registerUnsaved(changes());
    // At once, not at the next render: a click can both end a text and leave.
    const unsubscribe = session.subscribe(() => entry.update(changes()));
    return () => {
      unsubscribe();
      entry.remove();
    };
  }, [session, storageKey]);
}

const COMPACT_QUERY = "(max-width: 650px)";

/**
 * Phone-sized window, read from the media query itself rather than from a
 * copy kept in state: a resize between the first render and the subscription
 * is never missed.
 */
export const compactLayout = {
  subscribe(changed: () => void) {
    const query = matchMedia(COMPACT_QUERY);
    query.addEventListener("change", changed);
    return () => query.removeEventListener("change", changed);
  },
  current: () => matchMedia(COMPACT_QUERY).matches,
};

/** True on a phone-sized window, kept up to date. */
export function useCompactLayout() {
  return useSyncExternalStore(compactLayout.subscribe, compactLayout.current);
}

import type { DiagramSession } from "@scalengi/modeling/core";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { ApiClient } from "../../shared/api.js";
import { ModelingConnection } from "./collaboration.js";
export function useEditorConnection(api: ApiClient, session: DiagramSession) {
  const [error, setError] = useState<unknown>(null);
  const [denied, setDenied] = useState(false);
  const connection = useMemo(
    () => new ModelingConnection(api, session, setError, () => setDenied(true)),
    [api, session],
  );
  const live = useSyncExternalStore(
    connection.subscribe,
    connection.getSnapshot,
  );
  useEffect(() => {
    connection.start();
    const leave = () => connection.stop();
    const restore = (event: PageTransitionEvent) => {
      if (event.persisted) connection.start();
    };
    window.addEventListener("pagehide", leave);
    window.addEventListener("pageshow", restore);
    return () => {
      window.removeEventListener("pagehide", leave);
      window.removeEventListener("pageshow", restore);
      connection.stop();
    };
  }, [connection]);
  return { error, setError, denied, setDenied, connection, live };
}

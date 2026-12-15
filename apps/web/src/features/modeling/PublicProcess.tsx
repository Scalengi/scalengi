import { validateDocument } from "@scalengi/modeling/core";
import "@scalengi/modeling/style.css";
import { publicProcessSchema } from "@scalengi/contracts";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { ApiClient } from "../../shared/api.js";
import { Brand } from "../../shared/AppShell.js";
import { ErrorNotice, Loading } from "../../shared/ui.js";
import { useResource } from "../../shared/use-resource.js";
import { ReadOnlyDiagram } from "./ReadOnlyDiagram.js";
import { registry } from "./registry.js";
import { sameShare, watchShare } from "./share-check.js";
import "./style.css";
import { useI18n } from "../../shared/i18n/public.js";
export function PublicProcess({ token }: { token: string }) {
  const api = useMemo(() => new ApiClient(), []);
  const { t } = useI18n();
  const frozen = useRef<{
    key: string;
    document: ReturnType<typeof validateDocument>;
  } | null>(null);
  const load = useCallback(
    async (signal: AbortSignal) => {
      const value = await api.request(
        `/api/public/processes/${token}`,
        publicProcessSchema,
        { signal },
      );
      const key = `${token}/${value.versionNumber}`;
      if (frozen.current?.key !== key)
        frozen.current = {
          key,
          document: validateDocument(value.snapshot.document, registry),
        };
      return {
        ...value,
        document: frozen.current.document,
      };
    },
    [api, token],
  );
  const { state, reload } = useResource(load, true, sameShare);
  useEffect(() => watchShare(document, reload), [reload]);
  return (
    <main className="public-process">
      <Brand />
      {state.status === "loading" ? (
        <Loading />
      ) : state.status === "error" ? (
        <>
          <p>{t("modeling.public.unavailable")}</p>
          <ErrorNotice error={state.error} retry={reload} />
        </>
      ) : (
        <>
          <h1>{state.data.name}</h1>
          <p className="muted">
            {t("modeling.public.version", {
              number: state.data.versionNumber,
            })}
          </p>
          {state.data.description && <p>{state.data.description}</p>}
          <div className="public-process-canvas">
            <ReadOnlyDiagram document={state.data.document} />
          </div>
        </>
      )}
    </main>
  );
}

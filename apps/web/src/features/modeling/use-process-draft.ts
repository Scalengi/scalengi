import type { ProcessContext } from "@scalengi/contracts";
import { processDraftSchema } from "@scalengi/contracts";
import { useCallback, useState } from "react";
import type { ApiClient } from "../../shared/api.js";
import { useResource } from "../../shared/use-resource.js";

/**
 * The draft drives the Versions panel, the banner and the validator's review.
 * Readers get 403: none of them shows. A validator without writing rights reads
 * the draft only while it waits for them.
 */
export function useProcessDraft(
  api: ApiClient,
  context: ProcessContext,
  revision: number,
) {
  const [decidedOnly, setDecidedOnly] = useState(false);
  const load = useCallback(
    (signal: AbortSignal) => {
      void revision;
      void context.process.version;
      return context.history && !decidedOnly
        ? api
            .request(
              `/api/v1/processes/${context.process.id}/draft`,
              processDraftSchema,
              { signal },
            )
            .catch(() => null)
        : Promise.resolve(null);
    },
    [
      api,
      context.history,
      context.process.id,
      context.process.version,
      decidedOnly,
      revision,
    ],
  );
  const resource = useResource(load, true);
  const draft = resource.state.status === "ready" ? resource.state.data : null;
  const reviewable = draft?.progress?.canDecide === true;
  return {
    draft,
    reviewable,
    // The orange mark is for the people a step names, not for every administrator.
    awaitsMe: reviewable && draft?.progress?.asAdministrator !== true,
    reload: resource.reload,
    /** After a decision by a validator who may not write: stop reading the draft. */
    stopReading: useCallback(() => setDecidedOnly(true), []),
  };
}

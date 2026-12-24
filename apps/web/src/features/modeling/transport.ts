import { DiagramSession, validateDocument } from "@scalengi/modeling/core";
import {
  modelingResumeSchema,
  modelingSnapshotSchema,
} from "@scalengi/contracts";
import type { ApiClient } from "../../shared/api.js";
import { checkpointPrefix } from "../../shared/kept-changes.js";
import { freeRegistry, registry } from "./registry.js";
export const snapshotParser = {
  parse(raw: unknown) {
    const parsed = modelingSnapshotSchema.parse(raw);
    return { ...parsed, document: validateDocument(parsed.document, registry) };
  },
};
export async function openSession(
  api: ApiClient,
  id: string,
  signal: AbortSignal,
) {
  const path = `/api/v1/processes/${id}/document`;
  const snapshot = await api.request(path, snapshotParser, { signal });
  if (snapshot.document.id !== id) throw new Error("Unexpected document");
  // The published version and the draft keep separate checkpoints.
  const key = `${checkpointPrefix}${api.organizationId}:${api.userId}:${id}${snapshot.editable ? "" : ":published"}${api.viewing ? ":view-as" : ""}`;
  let checkpoint: string | null = null;
  try {
    // A view as someone else saves nothing: there is nothing to resume.
    if (!api.viewing) checkpoint = sessionStorage.getItem(key);
  } catch {
    /* Optional browser persistence. */
  }
  if (checkpoint) {
    let restored: DiagramSession;
    try {
      restored = DiagramSession.restore(JSON.parse(checkpoint), freeRegistry, {
        bpmnRules: false,
      });
    } catch {
      return {
        session: new DiagramSession(snapshot, freeRegistry, {
          bpmnRules: false,
        }),
        editable: snapshot.editable,
        key,
      };
    }
    if (restored.getSnapshot().document.id !== id)
      throw new Error("Unexpected checkpoint");
    const resume = await api.request(`${path}/resume`, modelingResumeSchema, {
      method: "POST",
      body: { ids: restored.getSnapshot().pending.map((t) => t.id) },
      signal,
    });
    try {
      restored.synchronize(
        snapshotParser.parse(resume.snapshot),
        resume.resolutions,
      );
      return { session: restored, editable: resume.snapshot.editable, key };
    } catch {
      // A stale checkpoint (older or newer than the server) is dropped.
      try {
        sessionStorage.removeItem(key);
      } catch {
        /* Optional browser persistence. */
      }
    }
  }
  return {
    session: new DiagramSession(snapshot, freeRegistry, { bpmnRules: false }),
    editable: snapshot.editable,
    key,
  };
}

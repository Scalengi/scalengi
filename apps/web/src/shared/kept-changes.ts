/** Checkpoints of the diagram editor in the tab's storage, one per opened diagram. */
export const checkpointPrefix = "scalengi.modeling.v1:";

/** Whether this tab keeps diagram changes that the server has not received. */
export function hasKeptChanges(): boolean {
  try {
    for (let index = 0; index < sessionStorage.length; index++) {
      const key = sessionStorage.key(index);
      if (!key?.startsWith(checkpointPrefix)) continue;
      try {
        const kept: unknown = JSON.parse(sessionStorage.getItem(key) ?? "null");
        if (
          kept &&
          typeof kept === "object" &&
          "pending" in kept &&
          Array.isArray(kept.pending) &&
          kept.pending.length > 0
        )
          return true;
      } catch {
        /* Not a checkpoint of the editor, or a damaged one. */
      }
    }
  } catch {
    /* The browser refuses storage: nothing was kept. */
  }
  return false;
}

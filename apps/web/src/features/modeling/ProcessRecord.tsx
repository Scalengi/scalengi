import type { ProcessContext } from "@scalengi/contracts";
import type { ApiClient } from "../../shared/api.js";
import { ProcessDeletion } from "./ProcessDeletion.js";
import {
  ProcessChildren,
  ProcessOrder,
  type useHierarchy,
} from "./ProcessHierarchy.js";
import { ProcessMetadata } from "./ProcessMetadata.js";
import { ProcessPlacement } from "./ProcessPlacement.js";
import type { useMetadataDraft } from "./use-metadata-draft.js";

/**
 * The record of a diagram, in edit mode: its fields, its place in the catalog,
 * its order among siblings, its sub-diagrams and its deletion.
 */
export function ProcessRecord({
  api,
  context,
  metadata,
  hierarchy,
  linkedParentIds,
  returnTo,
  onClose,
  onContextChanged,
  onHierarchyChanged,
}: {
  api: ApiClient;
  context: ProcessContext;
  metadata: ReturnType<typeof useMetadataDraft>;
  hierarchy: ReturnType<typeof useHierarchy>["hierarchy"];
  /** Diagrams that link to this one: never offered as its parent. */
  linkedParentIds: readonly string[];
  returnTo: string;
  onClose: () => void;
  onContextChanged: () => void;
  onHierarchyChanged: () => void;
}) {
  return (
    <>
      <ProcessMetadata
        api={api}
        context={context}
        draft={metadata.draft}
        values={metadata.values}
        onChange={metadata.update}
        onDiscard={metadata.discard}
        storageFailed={metadata.storageFailed}
        onClose={onClose}
        onSaved={() => {
          onClose();
          onContextChanged();
        }}
      />
      <ProcessPlacement
        api={api}
        context={context}
        hierarchy={hierarchy}
        linkedParentIds={linkedParentIds}
        onSaved={() => {
          onHierarchyChanged();
          onContextChanged();
        }}
      />
      <ProcessOrder
        api={api}
        context={context}
        hierarchy={hierarchy}
        onChanged={onHierarchyChanged}
      />
      <ProcessChildren
        api={api}
        context={context}
        hierarchy={hierarchy}
        returnTo={returnTo}
        onChanged={onHierarchyChanged}
      />
      <ProcessDeletion
        api={api}
        context={context}
        returnTo={returnTo}
        onDeleted={metadata.discard}
      />
    </>
  );
}

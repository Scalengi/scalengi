import type { DiagramEditorProps } from "@scalengi/modeling/react";
import { DiagramEditor } from "@scalengi/modeling/react";
import type { ReactNode } from "react";
import { PackageMount } from "../../shared/package-ui.js";
import { registry } from "./registry.js";
/** The same published renderer supplies navigation and geometry; the host only supplies business details. */
export function ReadOnlyDiagram({
  document,
  viewportRequest,
  presence,
  interactions,
  onPresenceChange,
  onSelectNode,
  onSelectEdge,
  inspector,
  decorations,
  toolbar,
  minimap,
}: Pick<
  DiagramEditorProps,
  | "viewportRequest"
  | "document"
  | "presence"
  | "interactions"
  | "onPresenceChange"
  | "onSelectNode"
  | "onSelectEdge"
  | "decorations"
  | "minimap"
> & { inspector?: ReactNode; toolbar?: ReactNode }) {
  return (
    <div className="modeling-viewer">
      <div className="modeling-viewer-canvas">
        <PackageMount>
          <DiagramEditor
            document={document}
            {...(decorations ? { decorations } : {})}
            {...(viewportRequest ? { viewportRequest } : {})}
            registry={registry}
            {...(minimap !== undefined ? { minimap } : {})}
            access={{ readOnly: true }}
            mode="pan"
            onChange={() => false}
            {...(presence ? { presence } : {})}
            {...(interactions ? { interactions } : {})}
            {...(onPresenceChange ? { onPresenceChange } : {})}
            {...(onSelectNode ? { onSelectNode } : {})}
            {...(onSelectEdge ? { onSelectEdge } : {})}
          />
        </PackageMount>
        {toolbar && <div className="modeling-read-dock">{toolbar}</div>}
      </div>
      {inspector}
    </div>
  );
}

import type { DiagramEdge, DiagramNode } from "@scalengi/modeling/core";
import type { ResponsibilityMode } from "@scalengi/contracts";
import { X } from "lucide-react";
import type { ReactNode } from "react";
import type { ApiClient } from "../../shared/api.js";
import { HostSlot } from "../../shared/package-ui.js";
import { Button } from "../../shared/ui.js";
import {
  ElementLinks,
  type InheritedLink,
  type ParentLink,
} from "./ElementLinks.js";
import { ElementResponsibilities } from "./ElementResponsibilities.js";
import {
  InventoryObjectStack,
  type InventoryObjectTarget,
} from "./InventoryObjectProperties.js";
import { shapeTitle } from "./shape-title.js";
import { useI18n } from "../../shared/i18n/public.js";
export function ElementInspector({
  api,
  documentId,
  element,
  revision,
  pending,
  readOnly,
  responsibilityMode,
  onClose,
  onSaved,
  sections,
  inheritedLinks,
  parentLinks,
  initialInventory,
  embedded = false,
}: {
  api: ApiClient;
  documentId: string;
  element: DiagramNode | DiagramEdge;
  revision: number;
  pending: boolean;
  readOnly: boolean;
  responsibilityMode?: ResponsibilityMode | undefined;
  onClose: () => void;
  onSaved: () => void;
  /** Sections contributed by installed extensions, already ordered. */
  sections?: ReactNode;
  /** Links held by the element's containers. */
  inheritedLinks?: readonly InheritedLink[];
  /** Parent diagrams of the element. */
  parentLinks?: readonly ParentLink[];
  /** The linked object a canvas badge opened, shown at once. */
  initialInventory?: InventoryObjectTarget | undefined;
  embedded?: boolean;
}) {
  const Container = embedded ? "div" : "aside";
  const { t, locale } = useI18n();
  return (
    <HostSlot>
      <Container
        className={
          embedded ? "modeling-inspector-content" : "modeling-inspector"
        }
        aria-label={
          readOnly
            ? t("modeling.inspector.details")
            : t("modeling.inspector.responsibilitiesOf", {
                name: element.label || t("modeling.inspector.theElement"),
              })
        }
      >
        {!embedded && (
          <div className="panel-heading">
            <h2>{element.label || t("modeling.unnamedElement")}</h2>
            <Button
              aria-label={
                readOnly
                  ? t("modeling.inspector.closeDetails")
                  : t("modeling.inspector.closeResponsibilities")
              }
              onClick={onClose}
            >
              <X size={16} />
            </Button>
          </div>
        )}
        <InventoryObjectStack
          key={`${element.id}:${initialInventory?.objectId ?? ""}`}
          api={api}
          initial={initialInventory}
          elementLabel={element.label || t("modeling.unnamedElement")}
        >
          {(openInventory) => (
            <>
              {readOnly && (
                <p className="muted">
                  {"shapeId" in element
                    ? shapeTitle(element.shapeId, locale)
                    : t("modeling.inspector.connection")}
                </p>
              )}
              {sections}
              <ElementResponsibilities
                key={element.id}
                api={api}
                documentId={documentId}
                elementId={element.id}
                revision={revision}
                pending={pending}
                readOnly={readOnly}
                responsibilityMode={responsibilityMode}
                onSaved={onSaved}
              />
              <ElementLinks
                onSaved={onSaved}
                readOnly={readOnly}
                api={api}
                documentId={documentId}
                elementId={element.id}
                revision={revision}
                pending={pending}
                {...(inheritedLinks ? { inherited: inheritedLinks } : {})}
                {...(parentLinks ? { parents: parentLinks } : {})}
                onOpenInventory={openInventory}
              />
            </>
          )}
        </InventoryObjectStack>
      </Container>
    </HostSlot>
  );
}

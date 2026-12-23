import { useState, type ReactNode } from "react";
import { Plus } from "lucide-react";
import type {
  InventoryDefinition,
  InventoryRelationInput,
} from "@scalengi/contracts";
import type { ApiClient } from "../../shared/api.js";
import { Button } from "../../shared/ui.js";
import { DetailPanel } from "../../shared/detail-panel/DetailPanel.js";
import { useI18n } from "../../shared/i18n/public.js";
import { confirmLeave } from "../../shared/unsaved-changes.js";
import { InventoryAccess } from "./InventoryAccess.js";
import { InventorySource } from "./InventorySource.js";
import type { MetamodelLayer } from "./metamodel-projection.js";
import { groupAttributes } from "./model/public.js";
import { relationsOf } from "./model/relations.js";
import { RelationSentence } from "./RelationPanel.js";

export type MetamodelType = Pick<
  InventoryDefinition,
  "id" | "name" | "description" | "color" | "attributes" | "attributeGroups"
>;

/** A type of the metamodel in the page's panel: general, attributes, relations. */
export function TypePanel({
  api,
  inventoryId,
  onAccessChanged,
  type,
  definitions,
  relations,
  groups,
  actions,
  notice,
  onOpenRelation,
  onAddRelation,
  onClose,
}: {
  api: ApiClient;
  /** The installed inventory behind the type, whose access can be managed. */
  inventoryId: string | null;
  onAccessChanged: () => void;
  type: MetamodelType;
  definitions: readonly MetamodelType[];
  relations: readonly InventoryRelationInput[];
  groups: readonly MetamodelLayer[];
  actions?: ReactNode;
  /** The confirmation of a deletion, at the top of the panel. */
  notice?: ReactNode;
  onOpenRelation: (id: string) => void;
  /** Absent when the reader cannot add a relation. */
  onAddRelation?: (() => void) | undefined;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const [tab, setTab] = useState<
    "general" | "attributes" | "relations" | "access" | "odata"
  >("general");
  const fields = type.attributes.filter((a) => a.type !== "relation");
  const sides = relationsOf(type.id, relations);
  const nameOf = (id: string | null | undefined) =>
    definitions.find((d) => d.id === id)?.name ??
    t("inventory.metamodel.typeUnavailable");
  const layer = groups.find((g) => g.typeIds.includes(type.id))?.label;
  const tabs = inventoryId
    ? (["general", "attributes", "relations", "access", "odata"] as const)
    : (["general", "attributes", "relations"] as const);
  return (
    <DetailPanel
      title={t("inventory.metamodel.typeDetail", { name: type.name })}
      heading={
        <>
          <i
            className="metamodel-type-color"
            style={{ background: type.color }}
            aria-hidden="true"
          />
          {type.name}
        </>
      }
      actions={actions}
      onClose={onClose}
      className="metamodel-panel"
    >
      {notice}
      <div className="tabs metamodel-panel-tabs">
        {tabs.map((id) => (
          <Button
            key={id}
            aria-pressed={tab === id}
            onClick={() =>
              void confirmLeave().then((leave) => {
                if (leave) setTab(id);
              })
            }
          >
            {t(`inventory.metamodel.tabs.${id}`)}
            <small>
              {id === "attributes"
                ? fields.length
                : id === "relations"
                  ? sides.length
                  : ""}
            </small>
          </Button>
        ))}
      </div>
      {tab === "general" && (
        <dl className="metamodel-facts">
          <dt>{t("catalog.form.descriptionLabel")}</dt>
          <dd>{type.description || t("inventory.metamodel.noDescription")}</dd>
          {layer && (
            <>
              <dt>{t("inventory.metamodel.layer")}</dt>
              <dd>{layer}</dd>
            </>
          )}
          <dt>{t("inventory.definition.attributes")}</dt>
          <dd>{fields.length}</dd>
          <dt>{t("inventory.metamodel.relations")}</dt>
          <dd>{sides.length}</dd>
        </dl>
      )}
      {tab === "attributes" &&
        (fields.length ? (
          // One table per attribute group, the default section last.
          groupAttributes(type, fields).map((section, index, all) => (
            <section key={section.id ?? "default"} className="metamodel-group">
              {all.length > 1 || section.id ? (
                <h4>
                  {section.label ?? t("inventory.fields.otherAttributes")}
                </h4>
              ) : null}
              <table className="data-table metamodel-panel-table">
                <thead>
                  <tr>
                    <th>{t("inventory.metamodel.attribute")}</th>
                    <th>{t("inventory.metamodel.fieldType")}</th>
                    <th>{t("inventory.definition.required")}</th>
                  </tr>
                </thead>
                <tbody>
                  {section.attributes.map((a) => (
                    <tr key={a.id}>
                      <td>{a.label}</td>
                      <td>
                        {t(`inventory.definition.types.${a.type}`)}
                        {a.type === "choice" && a.options && (
                          <small className="metamodel-options">
                            {a.options.map((o) => o.label).join(", ")}
                          </small>
                        )}
                      </td>
                      <td>{a.required ? t("inventory.metamodel.yes") : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          ))
        ) : (
          <p className="muted">{t("inventory.metamodel.noAttribute")}</p>
        ))}
      {tab === "access" && inventoryId && (
        <InventoryAccess
          api={api}
          inventoryId={inventoryId}
          name={type.name}
          onChanged={onAccessChanged}
        />
      )}
      {tab === "odata" && inventoryId && (
        <InventorySource
          api={api}
          inventoryId={inventoryId}
          name={type.name}
          attributes={type.attributes}
        />
      )}
      {tab === "relations" && (
        <>
          {sides.length ? (
            <ul className="metamodel-relation-list">
              {sides.map(({ relation, reverse, otherId }) => (
                <li key={`${relation.id}:${reverse}`}>
                  <button
                    type="button"
                    className="link-button"
                    onClick={() => onOpenRelation(relation.id)}
                  >
                    <RelationSentence
                      from={type.name}
                      label={
                        reverse ? relation.reverseLabel : relation.forwardLabel
                      }
                      to={nameOf(otherId)}
                    />
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">{t("inventory.metamodel.noRelation")}</p>
          )}
          {onAddRelation && (
            <Button onClick={onAddRelation}>
              <Plus size={14} /> {t("inventory.relations.add")}
            </Button>
          )}
        </>
      )}
    </DetailPanel>
  );
}

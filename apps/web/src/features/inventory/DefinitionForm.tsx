import { useState } from "react";
import {
  createInventory,
  createAttribute,
  uniqueAttributeKey,
} from "./model/public.js";
import type { inventoryDefinitionInputSchema } from "@scalengi/contracts";
import {
  inventoryAttributeGroupLimit,
  inventoryAttributeTypes,
  inventoryChoiceOptionLimit,
  inventoryConversionCheckSchema,
  inventorySaveInputSchema,
  inventoryDefinitionSchema,
  inventoryLayersSchema,
  type InventoryDefinition,
  type InventoryLayers,
} from "@scalengi/contracts";
import { ApiError, type ApiClient } from "../../shared/api.js";
import { Button, Field, Form } from "../../shared/ui.js";
import { useMutation } from "../../shared/use-resource.js";
import { useI18n } from "../../shared/i18n/public.js";
import { ArrowUp, Plus, Trash2, X } from "lucide-react";

export function DefinitionForm({
  api,
  definition,
  definitions,
  onSaved,
  onCancel,
  metamodel = false,
  layers,
}: {
  api: ApiClient;
  metamodel?: boolean;
  /** The organization's layers, to choose the type's own. */
  layers?: InventoryLayers | undefined;
  definition?: InventoryDefinition | undefined;
  definitions: InventoryDefinition[];
  onSaved: (id: string) => void;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState<
    ReturnType<typeof inventoryDefinitionInputSchema.parse>
  >(() => structuredClone(definition ?? createInventory()));
  const initialLayer =
    layers?.layers.find((l) => definition && l.typeIds.includes(definition.id))
      ?.id ?? "";
  const [layerId, setLayerId] = useState(initialLayer);
  const mutation = useMutation(() => onSaved(draft.id));
  /** The objects a refused type change could not convert. */
  const [blockers, setBlockers] = useState<
    ReturnType<typeof inventoryConversionCheckSchema.parse>["blockers"]
  >([]);
  // Save and cancel appear once the type differs from the saved one.
  const [initialDraft] = useState(() => JSON.stringify(draft));
  const dirty =
    JSON.stringify(draft) !== initialDraft || layerId !== initialLayer;
  const { t } = useI18n();
  const setAttribute = (
    index: number,
    update: Partial<(typeof draft.attributes)[number]>,
  ) =>
    setDraft((d) => ({
      ...d,
      attributes: d.attributes.map((a, i) =>
        i === index ? { ...a, ...update } : a,
      ),
    }));
  type Draft = typeof draft;
  type Attribute = Draft["attributes"][number];
  const groups = draft.attributeGroups ?? [];
  const setGroups = (next: NonNullable<Draft["attributeGroups"]>) =>
    setDraft((d) => {
      const known = new Set(next.map((g) => g.id));
      return {
        ...d,
        attributeGroups: next,
        // An attribute of a removed group goes back to the default section.
        attributes: d.attributes.map((a) =>
          a.groupId && !known.has(a.groupId) ? { ...a, groupId: null } : a,
        ),
      };
    });
  const setOptions = (
    index: number,
    options: NonNullable<Attribute["options"]>,
  ) => setAttribute(index, { options });
  const newId = () => crypto.randomUUID();
  return (
    // In the metamodel, the page's detail panel already carries the title.
    <section className={metamodel ? "definition-form" : "inventory-detail"}>
      {!metamodel && (
        <h2>
          {definition
            ? t("inventory.definition.structure")
            : t("inventory.definition.create")}
        </h2>
      )}
      <Form
        busy={mutation.busy}
        error={mutation.error}
        onCancel={onCancel}
        guard
        dirty={dirty}
        onSubmit={(e) => {
          e.preventDefault();
          void mutation.run(async () => {
            const body = inventorySaveInputSchema.parse({
              definition: {
                id: draft.id,
                name: draft.name,
                description: draft.description,
                icon: draft.icon,
                color: draft.color,
                attributes: draft.attributes,
                attributeGroups: groups,
              },
              expectedVersion: definition?.version ?? null,
            });
            setBlockers([]);
            try {
              await api.request(
                `/api/v1/inventories/${draft.id}`,
                inventoryDefinitionSchema,
                { method: "PUT", body },
              );
            } catch (error) {
              if (
                error instanceof ApiError &&
                error.code === "INVENTORY_VALUE_CONVERSION"
              ) {
                const check = await api
                  .request(
                    `/api/v1/inventories/${draft.id}/conversion-check`,
                    inventoryConversionCheckSchema,
                    { method: "POST", body },
                  )
                  .catch(() => null);
                setBlockers(check?.blockers ?? []);
              }
              throw error;
            }
            // The layer is set once the type exists, with the layers' own version.
            if (layers && layerId !== initialLayer)
              await api.request(
                `/api/v1/inventories/${draft.id}/layer`,
                inventoryLayersSchema,
                {
                  method: "PUT",
                  body: {
                    layerId: layerId || null,
                    expectedVersion: layers.version,
                  },
                },
              );
          });
        }}
      >
        <Field label={t("common.name")}>
          <input
            required
            maxLength={120}
            value={draft.name}
            onChange={(e) => setDraft({ ...draft, name: e.target.value })}
          />
        </Field>
        <Field label={t("catalog.form.descriptionLabel")}>
          <textarea
            aria-label={t("catalog.form.descriptionLabel")}
            maxLength={2000}
            value={draft.description}
            onChange={(e) =>
              setDraft({ ...draft, description: e.target.value })
            }
          />
        </Field>
        <Field label={t("inventory.definition.color")}>
          <input
            type="color"
            className="definition-color"
            value={draft.color}
            onChange={(e) => setDraft({ ...draft, color: e.target.value })}
          />
        </Field>
        {layers && (
          <Field label={t("inventory.metamodel.layer")}>
            <select
              value={layerId}
              onChange={(e) => setLayerId(e.target.value)}
            >
              <option value="">{t("inventory.metamodel.noLayerOption")}</option>
              {layers.layers.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.label}
                </option>
              ))}
            </select>
          </Field>
        )}
        <h3>{t("inventory.definition.groups")}</h3>
        <p className="muted small">{t("inventory.definition.groupsHint")}</p>
        {groups.length > 0 && (
          <ol className="attribute-groups">
            {groups.map((g, i) => (
              <li key={g.id} className="attribute-group-row">
                <input
                  aria-label={t("inventory.definition.groupName", {
                    number: i + 1,
                  })}
                  required
                  maxLength={120}
                  value={g.label}
                  onChange={(e) =>
                    setGroups(
                      groups.map((x) =>
                        x.id === g.id ? { ...x, label: e.target.value } : x,
                      ),
                    )
                  }
                />
                <Button
                  className="ghost icon-button"
                  disabled={i === 0}
                  aria-label={t("inventory.definition.moveGroupUp", {
                    name: g.label,
                  })}
                  title={t("inventory.definition.moveGroupUp", {
                    name: g.label,
                  })}
                  onClick={() => {
                    const next = [...groups];
                    [next[i - 1], next[i]] = [next[i]!, next[i - 1]!];
                    setGroups(next);
                  }}
                >
                  <ArrowUp size={14} />
                </Button>
                <Button
                  className="ghost icon-button"
                  aria-label={t("inventory.definition.removeGroup", {
                    name: g.label,
                  })}
                  title={t("inventory.definition.removeGroup", {
                    name: g.label,
                  })}
                  onClick={() => setGroups(groups.filter((x) => x.id !== g.id))}
                >
                  <Trash2 size={14} />
                </Button>
              </li>
            ))}
          </ol>
        )}
        <Button
          className="attribute-add-group"
          disabled={groups.length >= inventoryAttributeGroupLimit}
          onClick={() =>
            setGroups([
              ...groups,
              {
                id: newId(),
                label: t("inventory.definition.defaultGroupName"),
              },
            ])
          }
        >
          <Plus size={14} /> {t("inventory.definition.addGroup")}
        </Button>
        <h3>{t("inventory.definition.attributes")}</h3>
        <p className="muted small">{t("inventory.definition.stableIds")}</p>
        {/* One row per attribute under shared column headers. */}
        <div className="attribute-grid" role="list">
          <div className="attribute-grid-head" aria-hidden="true">
            <span>{t("inventory.metamodel.attribute")}</span>
            <span>{t("inventory.metamodel.fieldType")}</span>
            <span>{t("inventory.definition.required")}</span>
            <span />
          </div>
          {draft.attributes.map((a, i) => (
            <div className="attribute-row" role="listitem" key={a.id}>
              <input
                aria-label={t("inventory.definition.attributeName", {
                  number: i + 1,
                })}
                required
                maxLength={120}
                value={a.label}
                onChange={(e) => setAttribute(i, { label: e.target.value })}
              />
              <select
                aria-label={t("inventory.definition.attributeType", {
                  number: i + 1,
                })}
                value={a.type}
                onChange={(e) => {
                  const type = e.target.value as typeof a.type;
                  setAttribute(i, {
                    type,
                    relationInventoryId:
                      type === "relation"
                        ? (definitions[0]?.id ?? draft.id)
                        : undefined,
                    relationCardinality:
                      type === "relation" ? "single" : undefined,
                    options:
                      type === "choice"
                        ? (a.options ?? [
                            {
                              id: newId(),
                              label: `${t("inventory.definition.defaultOption")} 1`,
                            },
                          ])
                        : undefined,
                    choiceCardinality:
                      type === "choice"
                        ? (a.choiceCardinality ?? "single")
                        : undefined,
                  });
                }}
              >
                {inventoryAttributeTypes.map((v) => (
                  <option key={v} value={v}>
                    {t(`inventory.definition.types.${v}`)}
                  </option>
                ))}
              </select>
              <input
                type="checkbox"
                aria-label={`${t("inventory.definition.required")} · ${a.label}`}
                checked={a.required}
                onChange={(e) =>
                  setAttribute(i, { required: e.target.checked })
                }
              />
              <span className="attribute-row-actions">
                <Button
                  className="ghost icon-button"
                  disabled={i === 0}
                  aria-label={t("inventory.definition.moveUp", {
                    number: i + 1,
                  })}
                  title={t("inventory.definition.moveUp", { number: i + 1 })}
                  onClick={() =>
                    setDraft((d) => {
                      const attrs = [...d.attributes];
                      [attrs[i - 1], attrs[i]] = [attrs[i]!, attrs[i - 1]!];
                      return { ...d, attributes: attrs };
                    })
                  }
                >
                  <ArrowUp size={14} />
                </Button>
                <Button
                  className="ghost icon-button"
                  disabled={draft.attributes.length === 1}
                  aria-label={t("inventory.definition.removeAttribute", {
                    name: a.label,
                  })}
                  title={t("inventory.definition.removeAttribute", {
                    name: a.label,
                  })}
                  onClick={() =>
                    setDraft((d) => ({
                      ...d,
                      attributes: d.attributes.filter((x) => x.id !== a.id),
                    }))
                  }
                >
                  <Trash2 size={14} />
                </Button>
              </span>
              {a.type === "relation" && (
                <div className="attribute-relation">
                  <select
                    aria-label={t("inventory.definition.target", {
                      number: i + 1,
                    })}
                    value={a.relationInventoryId ?? ""}
                    onChange={(e) =>
                      setAttribute(i, { relationInventoryId: e.target.value })
                    }
                  >
                    {[
                      ...definitions.filter((d) => d.id !== draft.id),
                      draft,
                    ].map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.name}
                      </option>
                    ))}
                  </select>
                  <select
                    aria-label={t("inventory.definition.cardinality", {
                      number: i + 1,
                    })}
                    value={a.relationCardinality ?? "single"}
                    onChange={(e) =>
                      setAttribute(i, {
                        relationCardinality: e.target.value as
                          "single" | "multiple",
                      })
                    }
                  >
                    <option value="single">
                      {t("inventory.definition.single")}
                    </option>
                    <option value="multiple">
                      {t("inventory.definition.multiple")}
                    </option>
                  </select>
                </div>
              )}
              {a.type === "choice" && (
                <div className="attribute-relation attribute-choice">
                  <select
                    aria-label={t("inventory.definition.choiceCardinality", {
                      number: i + 1,
                    })}
                    value={a.choiceCardinality ?? "single"}
                    onChange={(e) =>
                      setAttribute(i, {
                        choiceCardinality: e.target.value as
                          "single" | "multiple",
                      })
                    }
                  >
                    <option value="single">
                      {t("inventory.definition.singleChoice")}
                    </option>
                    <option value="multiple">
                      {t("inventory.definition.multipleChoice")}
                    </option>
                  </select>
                  <ul
                    className="attribute-options"
                    aria-label={t("inventory.definition.options", {
                      name: a.label,
                    })}
                  >
                    {(a.options ?? []).map((o, oi, all) => (
                      <li key={o.id}>
                        <input
                          aria-label={t("inventory.definition.optionName", {
                            number: oi + 1,
                          })}
                          required
                          maxLength={120}
                          value={o.label}
                          onChange={(e) =>
                            setOptions(
                              i,
                              all.map((x) =>
                                x.id === o.id
                                  ? { ...x, label: e.target.value }
                                  : x,
                              ),
                            )
                          }
                        />
                        <Button
                          className="ghost icon-button"
                          disabled={all.length === 1}
                          aria-label={t("inventory.definition.removeOption", {
                            name: o.label,
                          })}
                          title={t("inventory.definition.removeOption", {
                            name: o.label,
                          })}
                          onClick={() =>
                            setOptions(
                              i,
                              all.filter((x) => x.id !== o.id),
                            )
                          }
                        >
                          <X size={14} />
                        </Button>
                      </li>
                    ))}
                  </ul>
                  <Button
                    className="ghost"
                    disabled={
                      (a.options?.length ?? 0) >= inventoryChoiceOptionLimit
                    }
                    onClick={() =>
                      setOptions(i, [
                        ...(a.options ?? []),
                        {
                          id: newId(),
                          label: `${t("inventory.definition.defaultOption")} ${(a.options?.length ?? 0) + 1}`,
                        },
                      ])
                    }
                  >
                    <Plus size={14} /> {t("inventory.definition.addOption")}
                  </Button>
                </div>
              )}
              {groups.length > 0 && (
                <div className="attribute-relation attribute-group-choice">
                  <label>
                    <span>{t("inventory.definition.group")}</span>
                    <select
                      aria-label={t("inventory.definition.attributeGroup", {
                        number: i + 1,
                      })}
                      value={a.groupId ?? ""}
                      onChange={(e) =>
                        setAttribute(i, { groupId: e.target.value || null })
                      }
                    >
                      <option value="">
                        {t("inventory.definition.noGroup")}
                      </option>
                      {groups.map((g) => (
                        <option key={g.id} value={g.id}>
                          {g.label}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
              )}
            </div>
          ))}
        </div>
        <Button
          disabled={draft.attributes.length >= 100}
          onClick={() =>
            setDraft((d) => {
              const attr = createAttribute(
                t("inventory.definition.defaultAttribute"),
                "text",
                d.attributes,
              );
              return {
                ...d,
                attributes: [
                  ...d.attributes,
                  {
                    ...attr,
                    key: uniqueAttributeKey(attr.label, d.attributes),
                  },
                ],
              };
            })
          }
        >
          <Plus size={14} /> {t("inventory.definition.addAttribute")}
        </Button>
        {blockers.length > 0 && (
          <ul className="conversion-blockers" role="alert">
            {blockers.map((blocker) => (
              <li key={blocker.attributeId}>
                {t("inventory.definition.conversionBlocked", {
                  attribute: blocker.attribute,
                  objects: blocker.objects
                    .map(
                      (item) => item.name || t("inventory.definition.unnamed"),
                    )
                    .join(", "),
                })}
                {blocker.count > blocker.objects.length &&
                  ` ${t("inventory.definition.conversionMore", {
                    count: blocker.count - blocker.objects.length,
                  })}`}
              </li>
            ))}
          </ul>
        )}
      </Form>
    </section>
  );
}

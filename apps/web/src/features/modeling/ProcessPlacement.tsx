// Where a diagram sits in its catalog (parent diagram, hence its level) and the
// title of the band that shows its sub-diagrams. Saved apart from the metadata draft.
import { useMemo, useState } from "react";
import type { ProcessContext } from "@scalengi/contracts";
import { okSchema } from "@scalengi/contracts";
import type { ApiClient } from "../../shared/api.js";
import { Field, Form } from "../../shared/ui.js";
import { useMutation } from "../../shared/use-resource.js";
import { useI18n } from "../../shared/i18n/public.js";
import { levelLabel, parentCandidates } from "../../shared/catalog-tree.js";
import { numberIn, type Hierarchy } from "./ProcessHierarchy.js";

export function ProcessPlacement({
  api,
  context,
  hierarchy,
  linkedParentIds,
  onSaved,
}: {
  api: ApiClient;
  context: ProcessContext;
  /** Catalog detail shared with the header path and the sub-diagrams. */
  hierarchy: Hierarchy | null;
  /** Diagrams whose elements already link here: suggested first. */
  linkedParentIds: readonly string[];
  onSaved: () => void;
}) {
  const { t } = useI18n();
  const process = context.process;
  const [parentId, setParentId] = useState(process.parentId ?? "");
  const [childrenTitle, setChildrenTitle] = useState(
    process.childrenTitle ?? "",
  );
  const mutation = useMutation(onSaved);
  const choices = useMemo(() => {
    if (!hierarchy) return null;
    const { tree } = hierarchy;
    const candidates = parentCandidates(tree, process.id);
    const linked = new Set(linkedParentIds);
    return {
      tree,
      labels: hierarchy.detail.catalog.levelLabels,
      linked: candidates.filter((p) => linked.has(p.id)),
      others: candidates.filter((p) => !linked.has(p.id)),
    };
  }, [hierarchy, process.id, linkedParentIds]);
  // Candidates read as in the catalog: "1.1 Gérer les commandes".
  const named = (id: string, name: string) => {
    const number = numberIn(hierarchy, id);
    return number ? `${number} ${name}` : name;
  };
  if (!choices || !context.editable) return null;
  const depth = parentId ? choices.tree.depthOf(parentId) + 1 : 1;
  const level =
    levelLabel(choices.labels, depth) ??
    t("catalog.rows.level", { level: depth });
  return (
    <Form
      className="process-placement"
      busy={mutation.busy}
      error={mutation.error}
      label={t("modeling.placement.save")}
      onSubmit={(event) => {
        event.preventDefault();
        void mutation.run(() =>
          api.request(
            `/api/v1/catalogs/${process.catalogId}/processes/${process.id}/placement`,
            okSchema,
            {
              method: "PUT",
              body: {
                parentId: parentId || null,
                childrenTitle: childrenTitle.trim() || null,
              },
            },
          ),
        );
      }}
    >
      <h3>{t("modeling.placement.title")}</h3>
      <Field
        label={t("modeling.placement.parent")}
        hint={`${t("modeling.placement.level", { level })}${
          parentId ? ` · ${t("modeling.placement.inheritedCategory")}` : ""
        }`}
      >
        <select
          name="parentId"
          value={parentId}
          onChange={(event) => setParentId(event.target.value)}
        >
          <option value="">{t("modeling.placement.none")}</option>
          {choices.linked.map((p) => (
            <option key={p.id} value={p.id}>
              {t("modeling.placement.linked", { name: named(p.id, p.name) })}
            </option>
          ))}
          {choices.others.map((p) => (
            <option key={p.id} value={p.id}>
              {named(p.id, p.name)}
            </option>
          ))}
        </select>
      </Field>
      <Field
        label={t("modeling.placement.childrenTitle")}
        hint={t("modeling.placement.childrenTitleHint")}
      >
        <input
          name="childrenTitle"
          maxLength={120}
          value={childrenTitle}
          onChange={(event) => setChildrenTitle(event.target.value)}
        />
      </Field>
    </Form>
  );
}

// Where a diagram sits in its catalog's hierarchy, on the diagram page.
// The header title carries the full path as its tooltip; the record lists the
// sub-diagrams in their numbering order, moves them and creates one directly.
import { useCallback, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowUp, Plus } from "lucide-react";
import {
  catalogDetailSchema,
  okSchema,
  type CatalogDetail,
  type ProcessContext,
} from "@scalengi/contracts";
import type { ApiClient } from "../../shared/api.js";
import { Button, ErrorNotice } from "../../shared/ui.js";
import { useMutation, useResource } from "../../shared/use-resource.js";
import { useI18n } from "../../shared/i18n/public.js";
import {
  buildTree,
  canHaveChildren,
  levelLabel,
  stepIndex,
  type Tree,
} from "../../shared/catalog-tree.js";
import { modelingHref, ProcessForm } from "../catalog/public.js";
import { mayCreateIn } from "../../shared/catalog-rights.js";

export type Hierarchy = {
  detail: CatalogDetail;
  tree: Tree;
};

/**
 * Catalog detail of the open diagram. A reload keeps the last answer on screen, so the
 * header number does not blink after a move; a person who cannot read the catalog gets null.
 */
export function useHierarchy(api: ApiClient, catalogId: string) {
  const load = useCallback(
    (signal: AbortSignal) =>
      api.request(`/api/v1/catalogs/${catalogId}`, catalogDetailSchema, {
        signal,
      }),
    [api, catalogId],
  );
  const { state, reload } = useResource(load);
  const last = useRef<Hierarchy | null>(null);
  const hierarchy = useMemo(() => {
    if (state.status === "ready")
      last.current = { detail: state.data, tree: buildTree(state.data) };
    else if (state.status === "error") last.current = null;
    return last.current;
  }, [state]);
  return { hierarchy, reload };
}

/** Hierarchy number of the diagram, when its catalog shows them. */
export function numberIn(
  hierarchy: Hierarchy | null,
  id: string,
): string | null {
  return hierarchy?.detail.catalog.showNumbering
    ? hierarchy.tree.numberOf(id) || null
    : null;
}

/**
 * Full place of the diagram in its catalog ("catalog › 1.0 parent › 1.1 name"),
 * shown as the tooltip of the header title, which keeps the name alone on one line.
 */
export function processPath(
  context: ProcessContext,
  hierarchy: Hierarchy | null,
): string {
  const ancestors = hierarchy?.tree.ancestorsOf(context.process.id) ?? [];
  const numbered = [...ancestors, context.process].map((p) => {
    const number = numberIn(hierarchy, p.id);
    return number ? `${number} ${p.name}` : p.name;
  });
  return [context.catalog.name, ...numbered].join(" › ");
}

/** Sub-diagrams of the open diagram, in their numbering order. */
export function ProcessChildren({
  api,
  context,
  hierarchy,
  returnTo,
  onChanged,
}: {
  api: ApiClient;
  context: ProcessContext;
  hierarchy: Hierarchy | null;
  returnTo: string;
  onChanged: () => void;
}) {
  const { t } = useI18n();
  const [creating, setCreating] = useState(false);
  const mutation = useMutation(onChanged);
  if (!hierarchy) return null;
  const { detail, tree } = hierarchy;
  const process = context.process;
  const children = tree.childrenOf(process.id);
  const depth = tree.depthOf(process.id);
  const roomLeft = canHaveChildren(tree, process.id);
  // A sub-entry joins its parent's category.
  const canCreate = mayCreateIn(detail.catalog, process.categoryId) && roomLeft;
  const childLevel =
    levelLabel(detail.catalog.levelLabels, depth + 1) ??
    t("catalog.rows.level", { level: depth + 1 });
  const move = (id: string, step: -1 | 1) => {
    const index = stepIndex(children, id, step);
    if (index === null) return;
    void mutation.run(() =>
      api.request(
        `/api/v1/catalogs/${process.catalogId}/processes/${id}/position`,
        okSchema,
        { method: "PUT", body: { index } },
      ),
    );
  };
  return (
    <section
      className="process-children"
      aria-labelledby="process-children-title"
    >
      <div className="process-children-heading">
        <h3 id="process-children-title">{t("modeling.children.title")}</h3>
        {children.length > 0 && (
          <span className="process-children-count">{children.length}</span>
        )}
      </div>
      {children.length ? (
        <ol>
          {children.map((child, i) => {
            const number = numberIn(hierarchy, child.id);
            return (
              <li key={child.id}>
                <a
                  href={modelingHref(child.id, returnTo)}
                  aria-label={t("modeling.children.open", {
                    name: number ? `${number} ${child.name}` : child.name,
                  })}
                >
                  {number && (
                    <>
                      <span className="process-number">{number}</span>{" "}
                    </>
                  )}
                  {child.name}
                </a>
                {context.editable && children.length > 1 && (
                  <span className="process-children-order">
                    <Button
                      className="ghost"
                      aria-label={t("modeling.children.moveUp", {
                        name: child.name,
                      })}
                      title={t("modeling.children.moveUp", {
                        name: child.name,
                      })}
                      disabled={i === 0 || mutation.busy}
                      onClick={() => move(child.id, -1)}
                    >
                      <ArrowUp size={14} />
                    </Button>
                    <Button
                      className="ghost"
                      aria-label={t("modeling.children.moveDown", {
                        name: child.name,
                      })}
                      title={t("modeling.children.moveDown", {
                        name: child.name,
                      })}
                      disabled={i === children.length - 1 || mutation.busy}
                      onClick={() => move(child.id, 1)}
                    >
                      <ArrowDown size={14} />
                    </Button>
                  </span>
                )}
              </li>
            );
          })}
        </ol>
      ) : (
        <p className="muted">
          {roomLeft
            ? t("modeling.children.empty")
            : t("modeling.children.full")}
        </p>
      )}
      {mutation.error ? <ErrorNotice error={mutation.error} /> : null}
      {canCreate && (
        <Button
          className="process-children-create"
          onClick={() => setCreating(true)}
        >
          <Plus size={14} />
          {t("modeling.children.create")}
        </Button>
      )}
      {creating && (
        <ProcessForm
          api={api}
          detail={detail}
          parent={{ id: process.id, name: process.name, level: childLevel }}
          onClose={() => setCreating(false)}
          onSaved={(id) => {
            setCreating(false);
            location.hash = modelingHref(id, returnTo);
          }}
        />
      )}
    </section>
  );
}

/**
 * Rank of the open diagram among its siblings (same parent, or same category row at the
 * top), moved one step at a time: this is how a top diagram changes its n.0 number.
 */
export function ProcessOrder({
  api,
  context,
  hierarchy,
  onChanged,
}: {
  api: ApiClient;
  context: ProcessContext;
  hierarchy: Hierarchy | null;
  onChanged: () => void;
}) {
  const { t } = useI18n();
  const mutation = useMutation(onChanged);
  if (!hierarchy || !context.editable) return null;
  const { tree } = hierarchy;
  const process = tree.byId.get(context.process.id);
  if (!process) return null;
  const parent = process.parentId && tree.byId.get(process.parentId);
  const siblings = parent
    ? tree.childrenOf(parent.id)
    : (tree.rows.find((row) => row.roots.some((p) => p.id === process.id))
        ?.roots ?? []);
  if (siblings.length < 2) return null;
  const index = siblings.findIndex((p) => p.id === process.id);
  const move = (step: -1 | 1) => {
    const next = stepIndex(siblings, process.id, step);
    if (next === null) return;
    void mutation.run(() =>
      api.request(
        `/api/v1/catalogs/${process.catalogId}/processes/${process.id}/position`,
        okSchema,
        { method: "PUT", body: { index: next } },
      ),
    );
  };
  return (
    <div className="process-order">
      <span>
        {t("modeling.children.rank", {
          rank: index + 1,
          count: siblings.length,
        })}
      </span>
      <span className="process-children-order">
        <Button
          className="ghost"
          aria-label={t("modeling.children.moveUp", { name: process.name })}
          title={t("modeling.children.moveUp", { name: process.name })}
          disabled={index === 0 || mutation.busy}
          onClick={() => move(-1)}
        >
          <ArrowUp size={14} />
        </Button>
        <Button
          className="ghost"
          aria-label={t("modeling.children.moveDown", { name: process.name })}
          title={t("modeling.children.moveDown", { name: process.name })}
          disabled={index === siblings.length - 1 || mutation.busy}
          onClick={() => move(1)}
        >
          <ArrowDown size={14} />
        </Button>
      </span>
      {mutation.error ? <ErrorNotice error={mutation.error} /> : null}
    </div>
  );
}

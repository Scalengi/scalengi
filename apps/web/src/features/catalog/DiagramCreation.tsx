import { lazy, Suspense, useCallback, useId, useState } from "react";
import { ChevronLeft, PenLine, SquareDashed, Upload } from "lucide-react";
import { catalogDetailSchema } from "@scalengi/contracts";
import type { Catalog } from "@scalengi/contracts";
import type { ApiClient } from "../../shared/api.js";
import { Button, ErrorNotice, Field, Loading } from "../../shared/ui.js";
import { useResource } from "../../shared/use-resource.js";
import { useCan } from "../../shared/access.js";
import { useI18n } from "../../shared/i18n/public.js";
import { ProcessCreationForm, type ProcessParent } from "./ProcessForm.js";
import { mayCreateSome } from "../../shared/catalog-rights.js";
const ImportProcess = lazy(() =>
  import("../modeling/public.js").then((module) => ({
    default: module.ImportProcess,
  })),
);

/**
 * Creating a diagram is a view of the catalog page, shown in place of the
 * list, never a popup. The person draws a new diagram or, with catalog.import, imports
 * one from a file. Back or cancel returns to the list as it was.
 * "Classement" creates a catalogue entry without a diagram and stays on the
 * catalogue; the diagram can be created later from the entry's record.
 */
export function DiagramCreation({
  api,
  catalogs,
  initialCatalogId,
  parent,
  onCancel,
  onSaved,
  onCreatedEntry,
}: {
  api: ApiClient;
  catalogs: Catalog[];
  initialCatalogId: string | undefined;
  /** A sub-diagram, created under this diagram of the open catalog. */
  parent?: ProcessParent | undefined;
  onCancel: () => void;
  onSaved: (id: string) => void;
  /** An entry without a diagram was created. */
  onCreatedEntry: (id: string) => void;
}) {
  const { t } = useI18n();
  const titleId = useId();
  const available = catalogs.filter(mayCreateSome);
  const [catalogId, setCatalogId] = useState(
    initialCatalogId ?? (available.length === 1 ? available[0]!.id : ""),
  );
  // The catalog is fixed by the page (or the parent); chosen here from the overview.
  const choosesCatalog = !parent && !initialCatalogId;
  // Under a parent the import takes the parent's category, which the server
  // checks. A top import chooses its category, so a category
  // contributor imports into theirs.
  const chosen = catalogs.find((catalog) => catalog.id === catalogId);
  const canImport =
    useCan()("catalog.import") &&
    (Boolean(parent) ||
      !chosen ||
      chosen.permission !== "view" ||
      chosen.creatableCategoryIds.length > 0);
  const [mode, setMode] = useState<"draw" | "import" | "empty">("draw");
  const load = useCallback(
    (signal: AbortSignal) =>
      catalogId
        ? api.request(`/api/v1/catalogs/${catalogId}`, catalogDetailSchema, {
            signal,
          })
        : Promise.resolve(null),
    [api, catalogId],
  );
  const { state, reload } = useResource(load);
  return (
    <section className="diagram-creation" aria-labelledby={titleId}>
      <header className="diagram-creation-header">
        <Button className="ghost" onClick={onCancel}>
          <ChevronLeft size={16} />
          {t("catalog.creation.back")}
        </Button>
        <h2 id={titleId}>
          {parent
            ? t("modeling.children.createTitle")
            : t("catalog.create.title")}
        </h2>
        <p className="muted">
          {parent
            ? t("modeling.children.under", {
                name: parent.name,
                level: parent.level,
              })
            : t("catalog.creation.description")}
        </p>
      </header>
      {choosesCatalog && (
        <Field label={t("catalog.create.catalog")}>
          <select
            aria-label={t("catalog.create.catalog")}
            required
            value={catalogId}
            onChange={(event) => setCatalogId(event.target.value)}
          >
            <option value="">{t("catalog.create.choose")}</option>
            {available.map((catalog) => (
              <option key={catalog.id} value={catalog.id}>
                {catalog.name}
              </option>
            ))}
          </select>
        </Field>
      )}
      <div
        className="creation-choices"
        data-count={canImport ? 3 : 2}
        role="group"
        aria-label={t("catalog.creation.how")}
      >
        <Button aria-pressed={mode === "draw"} onClick={() => setMode("draw")}>
          <PenLine size={18} aria-hidden="true" />
          <span>
            <strong>{t("catalog.creation.draw")}</strong>
            <small>{t("catalog.creation.drawHint")}</small>
          </span>
        </Button>
        {canImport && (
          <Button
            aria-pressed={mode === "import"}
            onClick={() => setMode("import")}
          >
            <Upload size={18} aria-hidden="true" />
            <span>
              <strong>{t("catalog.creation.import")}</strong>
              <small>{t("catalog.creation.importHint")}</small>
            </span>
          </Button>
        )}
        <Button
          aria-pressed={mode === "empty"}
          onClick={() => setMode("empty")}
        >
          <SquareDashed size={18} aria-hidden="true" />
          <span>
            <strong>{t("catalog.creation.empty")}</strong>
            <small>{t("catalog.creation.emptyHint")}</small>
          </span>
        </Button>
      </div>
      {!catalogId ? null : state.status === "loading" ? (
        <Loading />
      ) : state.status === "error" ? (
        <ErrorNotice error={state.error} retry={reload} />
      ) : !state.data ? null : mode === "import" && canImport ? (
        <Suspense fallback={<Loading />}>
          <ImportProcess
            api={api}
            catalogId={state.data.catalog.id}
            parentId={parent?.id}
            categories={
              state.data.catalog.permission !== "view"
                ? [{ id: "", name: "" }, ...state.data.categories]
                : state.data.categories.filter((c) =>
                    state.data!.catalog.creatableCategoryIds.includes(c.id),
                  )
            }
            onClose={onCancel}
            onSaved={() => {}}
          />
        </Suspense>
      ) : (
        <div className="diagram-creation-form">
          <ProcessCreationForm
            key={state.data.catalog.id}
            api={api}
            detail={state.data}
            parent={parent}
            diagram={mode !== "empty"}
            onCancel={onCancel}
            onSaved={mode === "empty" ? onCreatedEntry : onSaved}
          />
        </div>
      )}
    </section>
  );
}

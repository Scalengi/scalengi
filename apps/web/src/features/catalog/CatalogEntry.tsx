// Record of a catalogue entry, shown in place of the list. An entry may have
// no diagram yet (a level that only groups its children); its diagram is created here,
// blank or from a file, by people who may edit it. It keeps its place and children.
import {
  TranslationsSection,
  Untranslated,
  enteredTexts,
  filledTranslations,
  useContentLanguages,
  useProcessTranslations,
  type Translations,
} from "../../shared/content-languages.js";
import { lazy, Suspense, useCallback, useId, useMemo, useState } from "react";
import { ArrowRight, ChevronLeft, PenLine, Trash2, Upload } from "lucide-react";
import {
  catalogDetailSchema,
  idResponseSchema,
  okSchema,
  processContextSchema,
} from "@scalengi/contracts";
import type { CatalogDetail, ProcessContext } from "@scalengi/contracts";
import type { ApiClient } from "../../shared/api.js";
import {
  Button,
  ErrorNotice,
  Field,
  Form,
  InlineConfirm,
  Loading,
  text,
} from "../../shared/ui.js";
import { useMutation, useResource } from "../../shared/use-resource.js";
import { useCan } from "../../shared/access.js";
import { useI18n } from "../../shared/i18n/public.js";
import { buildTree } from "../../shared/catalog-tree.js";
import { NumberedName, useLevel } from "./CatalogShelves.js";
import { entryHref, modelingHref } from "./process-navigation.js";
const ImportProcess = lazy(() =>
  import("../modeling/public.js").then((module) => ({
    default: module.ImportProcess,
  })),
);

export function CatalogEntry({
  api,
  id,
  returnTo,
}: {
  api: ApiClient;
  id: string;
  /** The catalogue list this record was opened from. */
  returnTo: string;
}) {
  const load = useCallback(
    async (signal: AbortSignal) => {
      const context = await api.request(
        `/api/v1/processes/${id}/context`,
        processContextSchema,
        { signal },
      );
      const detail = await api.request(
        `/api/v1/catalogs/${context.process.catalogId}`,
        catalogDetailSchema,
        { signal },
      );
      return { context, detail };
    },
    [api, id],
  );
  const { state, reload } = useResource(load);
  if (state.status === "loading") return <Loading />;
  if (state.status === "error")
    return <ErrorNotice error={state.error} retry={reload} />;
  return (
    <EntryRecord
      key={state.data.context.process.version}
      api={api}
      returnTo={returnTo}
      data={state.data}
      onChanged={reload}
    />
  );
}

type Loaded = { context: ProcessContext; detail: CatalogDetail };

export function EntryRecord({
  api,
  returnTo,
  data: { context, detail },
  onChanged,
}: {
  api: ApiClient;
  returnTo: string;
  data: Loaded;
  onChanged: () => void;
}) {
  const { t } = useI18n();
  const titleId = useId();
  const process = context.process;
  const tree = useMemo(() => buildTree(detail), [detail]);
  const level = useLevel(detail.catalog.levelLabels);
  const children = tree.childrenOf(process.id);
  const number = detail.catalog.showNumbering
    ? tree.numberOf(process.id)
    : null;
  const category = detail.categories.find((c) => c.id === process.categoryId);
  const canImport = useCan()("catalog.import");
  const [importing, setImporting] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const save = useMutation(onChanged);
  const create = useMutation(() => {
    location.hash = modelingHref(process.id, returnTo, { edit: true });
  });
  const removal = useMutation(() => {
    location.hash = returnTo;
  });
  // The form edits the texts as entered, whatever the language of the page.
  const entered = enteredTexts(process);
  const content = useContentLanguages();
  const [translations, setTranslations] = useState<Translations | undefined>(
    process.translations,
  );
  const translated = useProcessTranslations(entered);
  const back = () => {
    location.hash = returnTo;
  };
  return (
    <section
      className="diagram-creation catalog-entry"
      aria-labelledby={titleId}
    >
      <header className="diagram-creation-header">
        <Button className="ghost" onClick={back}>
          <ChevronLeft size={16} />
          {t("catalog.creation.back")}
        </Button>
        <small className="process-card-level">
          {category
            ? `${level(tree.depthOf(process.id))} · ${category.name}`
            : level(tree.depthOf(process.id))}
        </small>
        <h2 id={titleId}>
          <NumberedName number={number}>{process.name}</NumberedName>
          <Untranslated of={process} field="name" text={process.name} />
        </h2>
      </header>
      {/* A diagram's record is a summary; only a Classement entry is edited here. */}
      {context.editable && !process.hasDiagram ? (
        <Form
          guard
          busy={save.busy}
          error={save.error}
          label={t("common.save")}
          onSubmit={(event) => {
            event.preventDefault();
            const form = event.currentTarget;
            void save.run(() =>
              api.request(
                `/api/v1/catalogs/${process.catalogId}/processes/${process.id}`,
                idResponseSchema,
                {
                  method: "PUT",
                  body: {
                    version: process.version,
                    name: text(form, "name"),
                    description: text(form, "description"),
                    ...(content.enabled
                      ? { translations: filledTranslations(translations) }
                      : {}),
                    status: process.status,
                    categoryId: process.parentId
                      ? process.categoryId
                      : text(form, "categoryId") || null,
                  },
                },
              ),
            );
          }}
        >
          <Field label={t("common.name")}>
            <input
              name="name"
              required
              maxLength={120}
              defaultValue={entered.name}
            />
          </Field>
          <Field label={t("catalog.form.descriptionLabel")}>
            <textarea
              name="description"
              maxLength={4000}
              defaultValue={entered.description}
            />
          </Field>
          {!process.parentId && detail.categories.length > 0 && (
            <Field label={t("catalog.process.category")}>
              <select name="categoryId" defaultValue={process.categoryId ?? ""}>
                {/* Only a catalogue right files an entry
                    outside every category. */}
                {(detail.catalog.permission !== "view" ||
                  !process.categoryId) && (
                  <option value="">{t("catalog.process.noCategory")}</option>
                )}
                {detail.categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </Field>
          )}
          <TranslationsSection
            fields={translated}
            value={translations}
            onChange={setTranslations}
          />
        </Form>
      ) : (
        process.description && <p className="muted">{process.description}</p>
      )}
      {!process.hasDiagram && children.length > 0 && (
        <section className="catalog-entry-children">
          <h3>{t("catalog.rows.children", { count: children.length })}</h3>
          <ul>
            {children.map((child) => (
              <li key={child.id}>
                <a
                  href={
                    child.hasDiagram
                      ? modelingHref(child.id, returnTo)
                      : entryHref(child.catalogId, child.id)
                  }
                >
                  <NumberedName
                    number={
                      detail.catalog.showNumbering
                        ? tree.numberOf(child.id)
                        : null
                    }
                  >
                    {child.name}
                  </NumberedName>
                </a>
              </li>
            ))}
          </ul>
        </section>
      )}
      {process.hasDiagram ? (
        <div className="form-actions">
          <a
            className="button primary"
            href={modelingHref(process.id, returnTo)}
          >
            {t("catalog.explorer.open")} <ArrowRight size={14} />
          </a>
        </div>
      ) : (
        context.editable && (
          <section
            className="catalog-entry-diagram"
            aria-labelledby={`${titleId}-diagram`}
          >
            <h3 id={`${titleId}-diagram`}>
              {t("catalog.entry.createDiagram")}
            </h3>
            <div
              className="creation-choices"
              role="group"
              aria-labelledby={`${titleId}-diagram`}
            >
              <Button
                disabled={create.busy}
                onClick={() =>
                  void create.run(() =>
                    api.request(
                      `/api/v1/processes/${process.id}/diagram`,
                      okSchema,
                      { method: "POST" },
                    ),
                  )
                }
              >
                <PenLine size={18} aria-hidden="true" />
                <span>
                  <strong>{t("catalog.entry.draw")}</strong>
                </span>
              </Button>
              {canImport && (
                <Button
                  aria-pressed={importing}
                  onClick={() => setImporting(!importing)}
                >
                  <Upload size={18} aria-hidden="true" />
                  <span>
                    <strong>{t("catalog.entry.import")}</strong>
                  </span>
                </Button>
              )}
            </div>
            {create.error != null && <ErrorNotice error={create.error} />}
            {importing && canImport && (
              <Suspense fallback={<Loading />}>
                <ImportProcess
                  api={api}
                  catalogId={process.catalogId}
                  entry={{ id: process.id, returnTo }}
                  onClose={() => setImporting(false)}
                  onSaved={() => {}}
                />
              </Suspense>
            )}
          </section>
        )
      )}
      {context.deletable &&
        !process.hasDiagram &&
        (deleting ? (
          <InlineConfirm
            title={t("catalog.entry.deleteTitle", { name: process.name })}
            description={t("catalog.entry.deleteDescription")}
            onCancel={() => setDeleting(false)}
            busy={removal.busy}
            error={removal.error}
            onConfirm={() =>
              void removal.run(() =>
                api.request(
                  `/api/v1/catalogs/${process.catalogId}/processes/${process.id}`,
                  okSchema,
                  { method: "DELETE" },
                ),
              )
            }
          />
        ) : (
          <div className="form-actions catalog-entry-delete">
            <Button className="ghost danger" onClick={() => setDeleting(true)}>
              <Trash2 size={14} />
              {t("catalog.entry.delete")}
            </Button>
          </div>
        ))}
    </section>
  );
}

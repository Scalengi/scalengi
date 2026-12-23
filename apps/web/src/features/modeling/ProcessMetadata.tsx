import { useCallback } from "react";
import type { ProcessContext } from "@scalengi/contracts";
import { catalogDetailSchema, idResponseSchema } from "@scalengi/contracts";
import type { ApiClient } from "../../shared/api.js";
import {
  TranslationsSection,
  filledTranslations,
  useContentLanguages,
  useProcessTranslations,
} from "../../shared/content-languages.js";
import { statusLabels } from "../../shared/labels.js";
import { Field, Form, text } from "../../shared/ui.js";
import { useMutation, useResource } from "../../shared/use-resource.js";
import type { MetadataDraft } from "./use-metadata-draft.js";
import { useI18n } from "../../shared/i18n/public.js";
export function ProcessMetadata({
  api,
  context,
  onSaved,
  onClose,
  draft,
  values,
  onChange,
  onDiscard,
  storageFailed,
}: {
  api: ApiClient;
  context: ProcessContext;
  onSaved: () => void;
  onClose: () => void;
  draft: MetadataDraft | null;
  values: MetadataDraft["values"];
  onChange: (values: MetadataDraft["values"]) => void;
  onDiscard: () => void;
  storageFailed: boolean;
}) {
  const process = context.process;
  const { t } = useI18n();
  const content = useContentLanguages();
  const translated = useProcessTranslations(values);
  // The category moved here from the catalog card's detail dialog.
  const loadCategories = useCallback(
    (signal: AbortSignal) =>
      api
        .request(`/api/v1/catalogs/${process.catalogId}`, catalogDetailSchema, {
          signal,
        })
        .then((detail) => detail.categories),
    [api, process.catalogId],
  );
  const categories = useResource(loadCategories).state;
  // With a circuit the status follows the versions and
  // only Gérer archives or restores; without one, Actif and À revoir need Modifier and
  // archiving someone else's entry needs Gérer.
  const manage = context.level === "manage";
  const allows = (status: string) => {
    if (status === process.status) return true;
    const archiving = status === "archived" || process.status === "archived";
    if (context.circuit) return archiving && manage;
    if (archiving) return manage || context.owned;
    if (status === "active" || status === "review")
      return manage || context.level === "edit";
    return true;
  };
  const mutation = useMutation(() => {
    onDiscard();
    onSaved();
  });
  return (
    <Form
      busy={mutation.busy}
      error={mutation.error}
      onCancel={() => {
        onDiscard();
        onClose();
      }}
      onSubmit={(event) => {
        event.preventDefault();
        const form = event.currentTarget;
        void mutation.run(() =>
          api.request(
            `/api/v1/catalogs/${process.catalogId}/processes/${process.id}`,
            idResponseSchema,
            {
              method: "PUT",
              body: {
                version: values.version,
                name: text(form, "name"),
                description: text(form, "description"),
                status: text(form, "status"),
                categoryId: values.categoryId,
                ...(content.enabled
                  ? { translations: filledTranslations(values.translations) }
                  : {}),
              },
            },
          ),
        );
      }}
    >
      {draft && (
        <p role="status" className="metadata-draft-notice">
          {storageFailed
            ? t("modeling.metadata.draftScreen")
            : t("modeling.metadata.draftTab")}
        </p>
      )}
      {draft && values.version !== process.version && (
        <p role="alert">{t("modeling.metadata.conflict")}</p>
      )}
      <Field label={t("modeling.metadata.name")}>
        <input
          autoFocus
          name="name"
          value={values.name}
          onChange={(event) =>
            onChange({ ...values, name: event.target.value })
          }
          required
          maxLength={120}
        />
      </Field>
      <Field
        label={t("modeling.metadata.status")}
        {...(context.circuit
          ? { hint: t("modeling.metadata.statusCircuit") }
          : {})}
      >
        <select
          name="status"
          value={values.status}
          onChange={(event) =>
            onChange({
              ...values,
              status: event.target.value as MetadataDraft["values"]["status"],
            })
          }
        >
          {Object.entries(statusLabels)
            .filter(
              ([id]) => !context.circuit || id === process.status || allows(id),
            )
            .map(([id, label]) => (
              <option key={id} value={id} disabled={!allows(id)}>
                {t(label)}
              </option>
            ))}
        </select>
      </Field>
      <Field label={t("modeling.metadata.description")}>
        <textarea
          name="description"
          value={values.description}
          onChange={(event) =>
            onChange({ ...values, description: event.target.value })
          }
          maxLength={4000}
        />
      </Field>
      <TranslationsSection
        fields={translated}
        value={values.translations}
        onChange={(translations) =>
          onChange({
            ...values,
            translations: filledTranslations(translations),
          })
        }
      />
      {categories.status === "ready" && (
        <Field label={t("catalog.process.category")}>
          <select
            name="categoryId"
            // A sub-diagram follows its parent's category.
            disabled={Boolean(process.parentId)}
            title={
              process.parentId
                ? t("modeling.placement.inheritedCategory")
                : undefined
            }
            value={values.categoryId ?? ""}
            onChange={(event) =>
              onChange({ ...values, categoryId: event.target.value || null })
            }
          >
            <option value="">{t("catalog.process.noCategory")}</option>
            {categories.data.map((category) => (
              <option key={category.id} value={category.id}>
                {category.name}
              </option>
            ))}
          </select>
        </Field>
      )}
      <small>{t("modeling.metadata.hint")}</small>
    </Form>
  );
}

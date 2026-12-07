import { idResponseSchema } from "@scalengi/contracts";
import type { CatalogDetail } from "@scalengi/contracts";
import type { ApiClient } from "../../shared/api.js";
import { Modal, Form, Field, text } from "../../shared/ui.js";
import { useMutation } from "../../shared/use-resource.js";
import { useI18n } from "../../shared/i18n/public.js";
import { mayCreateIn } from "../../shared/catalog-rights.js";

export type ProcessParent = { id: string; name: string; level: string };

/**
 * Fields and submission of a new diagram, without any frame: the catalog page shows it
 * in place, the diagram editor inside a modal.
 * With a `parent`, the diagram is created directly under it and takes its category.
 * A new diagram is always a draft; its status changes later in its record.
 * With `diagram` false, the entry is created without a diagram.
 */
export function ProcessCreationForm({
  api,
  detail,
  parent,
  diagram = true,
  onCancel,
  onSaved,
}: {
  api: ApiClient;
  detail: CatalogDetail;
  parent?: ProcessParent | undefined;
  diagram?: boolean;
  onCancel?: () => void;
  onSaved: (id: string) => void;
}) {
  const mutation = useMutation(() => {});
  const { t } = useI18n();
  // Through category rights only, the entry goes in one of those categories.
  const categories = detail.categories.filter((c) =>
    mayCreateIn(detail.catalog, c.id),
  );
  const uncategorized = mayCreateIn(detail.catalog, null);
  return (
    <Form
      busy={mutation.busy}
      error={mutation.error}
      {...(onCancel ? { onCancel } : {})}
      label={
        diagram ? t("catalog.process.createOpen") : t("catalog.form.create")
      }
      onSubmit={(e) => {
        e.preventDefault();
        const form = e.currentTarget;
        void mutation.run(async () => {
          const result = await api.request(
            `/api/v1/catalogs/${detail.catalog.id}/processes`,
            idResponseSchema,
            {
              method: "POST",
              body: {
                name: text(form, "name"),
                description: text(form, "description"),
                categoryId: parent ? null : text(form, "categoryId") || null,
                parentId: parent?.id ?? null,
                diagram,
              },
            },
          );
          onSaved(result.id);
        });
      }}
    >
      <Field label={t("common.name")}>
        <input autoFocus name="name" required maxLength={120} />
      </Field>
      <Field label={t("catalog.form.descriptionLabel")}>
        <textarea name="description" maxLength={4000} />
      </Field>
      {!parent && categories.length > 0 && (
        <Field label={t("catalog.process.category")}>
          <select
            name="categoryId"
            defaultValue={uncategorized ? "" : categories[0]!.id}
          >
            {uncategorized && (
              <option value="">{t("catalog.process.noCategory")}</option>
            )}
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </Field>
      )}
      {diagram && (
        <p className="muted small">{t("catalog.process.draftNote")}</p>
      )}
    </Form>
  );
}

/** The same creation in a modal, kept for the sub-diagrams of the diagram editor. */
export function ProcessForm({
  api,
  detail,
  parent,
  onClose,
  onSaved,
}: {
  api: ApiClient;
  detail: CatalogDetail;
  parent?: ProcessParent | undefined;
  onClose: () => void;
  onSaved: (id: string) => void;
}) {
  const { t } = useI18n();
  return (
    <Modal
      title={
        parent ? t("modeling.children.createTitle") : t("catalog.process.add")
      }
      description={
        parent
          ? t("modeling.children.under", {
              name: parent.name,
              level: parent.level,
            })
          : t("catalog.process.inCatalogOpen", {
              name: detail.catalog.name,
            })
      }
      onClose={onClose}
    >
      <ProcessCreationForm
        api={api}
        detail={detail}
        parent={parent}
        onCancel={onClose}
        onSaved={onSaved}
      />
    </Modal>
  );
}

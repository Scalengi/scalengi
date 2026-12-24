import { useState } from "react";
import { ArrowLeftRight, Spline, Trash2 } from "lucide-react";
import {
  inventoryRelationCheckSchema,
  inventoryRelationsSchema,
  type InventoryDefinition,
  type InventoryRelationCheck,
  type InventoryRelationInput,
} from "@scalengi/contracts";
import { ApiError, type ApiClient } from "../../shared/api.js";
import { Button, Field, Form, InlineConfirm } from "../../shared/ui.js";
import { DetailPanel } from "../../shared/detail-panel/DetailPanel.js";
import { useMutation } from "../../shared/use-resource.js";
import { useI18n } from "../../shared/i18n/public.js";
import { relationInput, swapDirection } from "./model/relations.js";

type RelationType = Pick<InventoryDefinition, "id" | "name" | "attributes">;

/** "Applications uses Components": a relation as a sentence, the text standing out. */
export function RelationSentence({
  from,
  label,
  to,
}: {
  from: string;
  label: string | null | undefined;
  to: string;
}) {
  const { t } = useI18n();
  return (
    <span className="relation-sentence">
      <span>{from}</span>{" "}
      {label ? (
        <strong>{label}</strong>
      ) : (
        <em className="muted">{t("inventory.relations.noText")}</em>
      )}{" "}
      <span>{to}</span>
    </span>
  );
}

/**
 * One relation of the metamodel in the page's panel: its two types, a text per reading
 * direction with both sentences shown as they are typed, and how many links each side
 * takes. Refused rules name the objects that do not fit.
 */
export function RelationPanel({
  api,
  relation,
  version,
  links,
  types,
  canEdit,
  onSaved,
  onDeleted,
  onClose,
}: {
  api: ApiClient;
  /** The relation shown; a new one has no version. */
  relation: InventoryRelationInput;
  version: number | null;
  /** Links in use; null when unknown. */
  links: number | null;
  types: readonly RelationType[];
  canEdit: boolean;
  onSaved: (id: string) => void;
  onDeleted: () => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const [initial] = useState(() => ({
    ...relation,
    reverseLabel: relation.reverseLabel ?? "",
  }));
  const [draft, setDraft] = useState<InventoryRelationInput>(initial);
  const [deleting, setDeleting] = useState(false);
  const [blockers, setBlockers] = useState<InventoryRelationCheck["blockers"]>(
    [],
  );
  const set = (update: Partial<InventoryRelationInput>) =>
    setDraft((d) => ({ ...d, ...update }));
  const save = useMutation(() => onSaved(draft.id));
  const removal = useMutation(onDeleted);
  const nameOf = (id: string) =>
    types.find((d) => d.id === id)?.name ??
    t("inventory.metamodel.typeUnavailable");
  const source = nameOf(draft.sourceTypeId);
  const target = nameOf(draft.targetTypeId);
  const own = draft.sourceTypeId === draft.targetTypeId;
  const symmetric = own && draft.symmetric;
  // The rules read as the relation does, so both ends of a same-type one stay distinct.
  const forward = draft.forwardLabel.trim() || "…";
  const reverse = draft.reverseLabel?.trim() || "…";
  const inUse = (links ?? 0) > 0;
  const path = `/api/v1/inventory/relations/${draft.id}`;
  const submit = () =>
    void save.run(async () => {
      const body = {
        relation: relationInput(draft, types),
        expectedVersion: version,
      };
      setBlockers([]);
      try {
        await api.request(path, inventoryRelationsSchema, {
          method: "PUT",
          body,
        });
      } catch (error) {
        if (
          error instanceof ApiError &&
          error.code === "INVENTORY_RELATION_CONFLICT"
        ) {
          const check = await api
            .request(`${path}/check`, inventoryRelationCheckSchema, {
              method: "POST",
              body,
            })
            .catch(() => null);
          setBlockers(check?.blockers ?? []);
        }
        throw error;
      }
    });
  const title =
    version === null && canEdit
      ? t("inventory.relations.new")
      : `${source} ${draft.forwardLabel} ${target}`;
  const howMany = (
    label: string,
    value: "single" | "multiple",
    change: (value: "single" | "multiple") => void,
  ) => (
    <Field label={label}>
      <select
        value={value}
        onChange={(event) =>
          change(event.target.value as "single" | "multiple")
        }
      >
        <option value="single">{t("inventory.relations.one")}</option>
        <option value="multiple">{t("inventory.relations.several")}</option>
      </select>
    </Field>
  );
  const check = (
    label: string,
    checked: boolean,
    change: (checked: boolean) => void,
  ) => (
    <label className="check-field">
      <input
        type="checkbox"
        checked={checked}
        onChange={(event) => change(event.currentTarget.checked)}
      />
      <span>{label}</span>
    </label>
  );
  return (
    <DetailPanel
      title={title}
      heading={
        <>
          <Spline size={16} aria-hidden="true" />
          {title}
        </>
      }
      actions={
        canEdit && version !== null ? (
          <Button
            className="ghost icon-button"
            aria-label={t("inventory.relations.delete")}
            title={
              inUse
                ? t("inventory.relations.deleteInUse")
                : t("inventory.relations.delete")
            }
            disabled={deleting || inUse || save.busy}
            onClick={() => setDeleting(true)}
          >
            <Trash2 size={14} />
          </Button>
        ) : undefined
      }
      onClose={onClose}
      className="metamodel-panel metamodel-form-panel"
    >
      {deleting && (
        <InlineConfirm
          title={t("inventory.relations.delete")}
          description={t("inventory.relations.deleteDescription")}
          busy={removal.busy}
          error={removal.error}
          onCancel={() => setDeleting(false)}
          onConfirm={() =>
            void removal.run(() =>
              api.request(path, inventoryRelationsSchema, {
                method: "DELETE",
                body: { expectedVersion: version },
              }),
            )
          }
        />
      )}
      <Form
        busy={save.busy}
        error={save.error}
        readOnly={!canEdit}
        label={
          version === null ? t("inventory.relations.create") : t("common.save")
        }
        onCancel={onClose}
        guard
        dirty={JSON.stringify(draft) !== JSON.stringify(initial)}
        className="relation-form"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <div className="relation-types">
          <Field label={t("inventory.relations.source")}>
            <select
              value={draft.sourceTypeId}
              disabled={inUse}
              onChange={(event) => set({ sourceTypeId: event.target.value })}
            >
              {types.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </select>
          </Field>
          {canEdit && !symmetric && (
            <Button
              className="ghost icon-button"
              aria-label={t("inventory.relations.swap")}
              title={
                inUse
                  ? t("inventory.relations.typesInUse")
                  : t("inventory.relations.swap")
              }
              disabled={inUse}
              onClick={() => setDraft(swapDirection)}
            >
              <ArrowLeftRight size={14} />
            </Button>
          )}
          <Field label={t("inventory.relations.target")}>
            <select
              value={draft.targetTypeId}
              disabled={inUse}
              onChange={(event) => set({ targetTypeId: event.target.value })}
            >
              {types.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </select>
          </Field>
        </div>
        {inUse && canEdit && (
          <p className="muted small">{t("inventory.relations.typesInUse")}</p>
        )}
        <Field
          label={t("inventory.relations.forward", { from: source, to: target })}
        >
          <input
            autoFocus={version === null}
            required
            maxLength={120}
            placeholder={t("inventory.relations.forwardExample")}
            value={draft.forwardLabel}
            onChange={(event) => set({ forwardLabel: event.target.value })}
          />
        </Field>
        {!symmetric && (
          <Field
            label={t("inventory.relations.reverse", {
              from: target,
              to: source,
            })}
          >
            <input
              required
              maxLength={120}
              placeholder={t("inventory.relations.reverseExample")}
              value={draft.reverseLabel ?? ""}
              onChange={(event) => set({ reverseLabel: event.target.value })}
            />
          </Field>
        )}
        <div className="relation-preview" role="status">
          <small>{t("inventory.relations.preview")}</small>
          <RelationSentence
            from={source}
            label={draft.forwardLabel.trim()}
            to={target}
          />
          <RelationSentence
            from={target}
            label={
              symmetric ? draft.forwardLabel.trim() : draft.reverseLabel?.trim()
            }
            to={source}
          />
        </div>
        {own && (
          <fieldset className="relation-rules">
            <legend>{t("inventory.relations.sameType")}</legend>
            {check(
              t("inventory.relations.symmetric"),
              draft.symmetric,
              (value) =>
                set({
                  symmetric: value,
                  ...(value ? { acyclic: false } : {}),
                }),
            )}
            {!symmetric &&
              check(t("inventory.relations.acyclic"), draft.acyclic, (value) =>
                set({ acyclic: value }),
              )}
          </fieldset>
        )}
        <fieldset className="relation-rules">
          <legend>{t("inventory.relations.allowed")}</legend>
          {howMany(
            t("inventory.relations.howMany", {
              from: source,
              to: target,
              label: forward,
            }),
            draft.targetsPerSource,
            (value) => set({ targetsPerSource: value }),
          )}
          {check(
            t("inventory.relations.targetRequired", {
              from: source,
              to: target,
              label: forward,
            }),
            draft.targetRequired,
            (value) => set({ targetRequired: value }),
          )}
          {!symmetric && (
            <>
              {howMany(
                t("inventory.relations.howMany", {
                  from: target,
                  to: source,
                  label: reverse,
                }),
                draft.sourcesPerTarget,
                (value) => set({ sourcesPerTarget: value }),
              )}
              {check(
                t("inventory.relations.sourceRequired", {
                  from: target,
                  to: source,
                  label: reverse,
                }),
                draft.sourceRequired,
                (value) => set({ sourceRequired: value }),
              )}
            </>
          )}
        </fieldset>
        <Field label={t("catalog.form.descriptionLabel")}>
          <textarea
            maxLength={2000}
            value={draft.description}
            onChange={(event) => set({ description: event.target.value })}
          />
        </Field>
        {blockers.length > 0 && (
          <ul className="conversion-blockers" role="alert">
            {blockers.map((blocker) => (
              <li key={blocker.reason}>
                {t(`inventory.relations.blockers.${blocker.reason}`, {
                  objects: blocker.objects
                    .map((o) => o.name || t("inventory.definition.unnamed"))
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
    </DetailPanel>
  );
}

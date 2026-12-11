import type { ResponsibilityAssignment } from "@scalengi/contracts";
import {
  permissionDirectorySchema,
  responsibilitiesSchema,
} from "@scalengi/contracts";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ApiClient } from "../../shared/api.js";
import { useI18n } from "../../shared/i18n/public.js";
import { Button, ErrorNotice, Loading } from "../../shared/ui.js";
import { useResource } from "../../shared/use-resource.js";

/**
 * A small picker opened from a RACI cell in edit mode: one list of functions and one
 * of people, as the organization's responsibility mode allows. Choosing one adds it
 * to the element's responsibilities with the same request as the properties panel.
 */
export function RaciCellEditor({
  api,
  documentId,
  elementId,
  type,
  subjectTypes,
  present,
  onClose,
  onSaved,
}: {
  api: ApiClient;
  documentId: string;
  elementId: string;
  type: ResponsibilityAssignment["type"];
  subjectTypes: readonly ("user" | "role")[];
  /** Subjects already named on this cell, as "subjectType:subjectId". */
  present: readonly string[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t } = useI18n();
  const box = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const load = useCallback(
    (signal: AbortSignal) =>
      api.request(
        `/api/v1/processes/${documentId}/responsibility-subjects`,
        permissionDirectorySchema,
        { signal },
      ),
    [api, documentId],
  );
  const { state } = useResource(load, true);
  useEffect(() => {
    box.current?.querySelector<HTMLElement>("select")?.focus();
  }, [state.status]);
  useEffect(() => {
    const away = (event: PointerEvent) => {
      if (!box.current?.contains(event.target as Node)) onClose();
    };
    document.addEventListener("pointerdown", away, true);
    return () => document.removeEventListener("pointerdown", away, true);
  }, [onClose]);
  async function add(subjectType: "user" | "role", subjectId: string) {
    if (busy || !subjectId) return;
    setBusy(true);
    setError(null);
    try {
      const path = `/api/v1/processes/${documentId}/document/elements/${encodeURIComponent(elementId)}/responsibilities`;
      const current = await api.request(path, responsibilitiesSchema);
      const direct = current.direct.map(
        ({ type: kind, subjectType: s, subjectId: id }) => ({
          type: kind,
          subjectType: s,
          subjectId: id,
        }),
      );
      if (
        !direct.some(
          (item) =>
            item.type === type &&
            item.subjectType === subjectType &&
            item.subjectId === subjectId,
        )
      )
        await api.request(path, responsibilitiesSchema, {
          method: "PUT",
          body: {
            revision: current.revision,
            assignments: [...direct, { type, subjectType, subjectId }],
          },
        });
      onSaved();
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
    }
  }
  const lists =
    state.status === "ready"
      ? subjectTypes.map((subjectType) => ({
          subjectType,
          items: (subjectType === "role"
            ? state.data.roles.map((role) => ({
                id: role.id,
                label: role.aliases[0]
                  ? `${role.name} (${role.aliases[0]})`
                  : role.name,
              }))
            : state.data.members.map((member) => ({
                id: member.id,
                label: member.name,
              }))
          ).filter((item) => !present.includes(`${subjectType}:${item.id}`)),
        }))
      : [];
  return (
    <div
      ref={box}
      className="raci-cell-editor"
      role="dialog"
      aria-label={t(`modeling.responsibilities.roles.${type}`)}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          onClose();
        }
      }}
    >
      {state.status === "loading" && <Loading />}
      {state.status === "error" && <ErrorNotice error={state.error} />}
      {lists.map(({ subjectType, items }) => (
        <label key={subjectType}>
          <span>
            {t(
              subjectType === "role"
                ? "modeling.raci.function"
                : "modeling.raci.user",
            )}
          </span>
          <select
            value=""
            disabled={busy || items.length === 0}
            onChange={(event) => void add(subjectType, event.target.value)}
          >
            <option value="">
              {items.length === 0
                ? t("modeling.raci.noneLeft")
                : t("modeling.raci.choose")}
            </option>
            {items.map((item) => (
              <option key={item.id} value={item.id}>
                {item.label}
              </option>
            ))}
          </select>
        </label>
      ))}
      {error != null && <ErrorNotice error={error} />}
      <Button className="ghost" onClick={onClose}>
        {t("common.cancel")}
      </Button>
    </div>
  );
}

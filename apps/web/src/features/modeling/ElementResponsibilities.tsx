import type {
  ResponsibilityAssignment,
  ResponsibilityMode,
} from "@scalengi/contracts";
import {
  permissionDirectorySchema,
  responsibilitiesSchema,
  responsibilitySubjectTypes,
} from "@scalengi/contracts";
import { useCallback, useEffect, useState } from "react";
import type { ApiClient } from "../../shared/api.js";
import type { ResponsibilitySubjectLoader } from "../../shared/responsibilities/public.js";
import { ResponsibilityEditor } from "../../shared/responsibilities/public.js";
import { ErrorNotice, Loading } from "../../shared/ui.js";
import { useResource } from "../../shared/use-resource.js";
import { useI18n } from "../../shared/i18n/public.js";

export function ElementResponsibilities({
  api,
  documentId,
  elementId,
  revision,
  pending,
  readOnly,
  responsibilityMode = "both",
  onSaved,
}: {
  api: ApiClient;
  documentId: string;
  elementId: string;
  revision: number;
  pending: boolean;
  readOnly: boolean;
  /** Organization setting: which subjects new assignments may name. */
  responsibilityMode?: ResponsibilityMode | undefined;
  onSaved?: () => void;
}) {
  const path = `/api/v1/processes/${documentId}/document/elements/${encodeURIComponent(elementId)}/responsibilities`;
  const [busy, setBusy] = useState(false);
  const { t } = useI18n();
  const load = useCallback(
    (signal: AbortSignal) => {
      void revision;
      return pending
        ? Promise.resolve(null)
        : api.request(path, responsibilitiesSchema, { signal });
    },
    [api, path, revision, pending],
  );
  const { state, reload } = useResource(load, true);
  useEffect(() => {
    const timer = setInterval(reload, 5000);
    return () => clearInterval(timer);
  }, [reload]);
  const loadSubjects = useCallback<ResponsibilitySubjectLoader>(
    async (type, search, signal) => {
      const data = await api.request(
        `/api/v1/processes/${documentId}/responsibility-subjects`,
        permissionDirectorySchema,
        { signal },
      );
      const query = search.toLocaleLowerCase("fr");
      // A function is also found by one of its aliases.
      const items: { id: string; name: string; aliases?: string[] }[] =
        type === "user" ? data.members : data.roles;
      return items
        .filter((item) =>
          [item.name, ...(item.aliases ?? [])].some((name) =>
            name.toLocaleLowerCase("fr").includes(query),
          ),
        )
        .slice(0, 20)
        .map((item) => ({ id: item.id, type, label: item.name }));
    },
    [api, documentId],
  );
  if (pending)
    return <p className="muted">{t("modeling.responsibilities.afterSave")}</p>;
  if (state.status === "loading") return <Loading />;
  if (state.status === "error")
    return <ErrorNotice error={state.error} retry={reload} />;
  const data = state.data;
  if (!data) return null;
  async function save(assignments: ResponsibilityAssignment[]) {
    if (busy || !data) return;
    setBusy(true);
    try {
      await api.request(path, responsibilitiesSchema, {
        method: "PUT",
        body: { revision: data.revision, assignments },
      });
      reload();
      onSaved?.();
    } catch (error) {
      reload();
      throw error;
    } finally {
      setBusy(false);
    }
  }
  const direct = data.direct.map(({ type, subjectType, subjectId }) => ({
    type,
    subjectType,
    subjectId,
  }));
  return (
    <section aria-label={t("modeling.responsibilities.title")}>
      <h3>{t("modeling.responsibilities.title")}</h3>
      <ResponsibilityEditor
        direct={data.direct}
        inherited={data.inherited}
        loadSubjects={loadSubjects}
        subjectTypes={responsibilitySubjectTypes(responsibilityMode)}
        readOnly={readOnly || !data.editable}
        busy={busy}
        onAdd={(assignment) => save([...direct, assignment])}
        onRemove={(assignment) =>
          save(
            direct.filter(
              (item) =>
                item.type !== assignment.type ||
                item.subjectType !== assignment.subjectType ||
                item.subjectId !== assignment.subjectId,
            ),
          )
        }
      />
      {data.truncated && (
        <p className="muted">{t("modeling.responsibilities.truncated")}</p>
      )}
    </section>
  );
}

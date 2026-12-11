import { processDraftSchema } from "@scalengi/contracts";
import { useCallback } from "react";
import type { ApiClient } from "../../shared/api.js";
import { useI18n } from "../../shared/i18n/public.js";
import { useResource } from "../../shared/use-resource.js";

/**
 * In the diagram properties, for its authors and the validators of its proposal: the
 * steps of the round in progress, who decided each one and when, who the current step
 * waits for (backlog item 35). The draft answers readers 403, so they see nothing.
 */
export function ApprovalTimeline({ api, id }: { api: ApiClient; id: string }) {
  const { t, formatDate } = useI18n();
  const load = useCallback(
    (signal: AbortSignal) =>
      api.request(`/api/v1/processes/${id}/draft`, processDraftSchema, {
        signal,
      }),
    [api, id],
  );
  const { state } = useResource(load);
  if (state.status !== "ready" || !state.data.circuit) return null;
  const draft = state.data;
  const progress = draft.progress;
  const when = (at: string) =>
    formatDate(at, { dateStyle: "short", timeStyle: "short" });
  const name = (key: string) => progress?.names[key] ?? "?";
  return (
    <section
      className="approval-timeline"
      aria-label={t("modeling.timeline.title")}
    >
      <h3>{t("modeling.timeline.title")}</h3>
      {draft.state !== "in_approval" || !progress ? (
        <p className="muted">
          {draft.refusal
            ? t("modeling.timeline.refused", {
                name: draft.refusal.actorName ?? "?",
                date: when(draft.refusal.createdAt),
                reason: draft.refusal.reason,
              })
            : t("modeling.timeline.none")}
        </p>
      ) : (
        <>
          {draft.proposal && (
            <p className="muted">
              {t("modeling.timeline.proposal", {
                number: draft.proposal.number,
                date: when(draft.proposal.createdAt),
              })}
            </p>
          )}
          <ol className="version-events">
            {progress.steps.map((step, index) => {
              const decision = progress.decisions.find(
                (d) => d.stage === index && d.action === "approve",
              );
              return (
                <li
                  key={index}
                  aria-current={progress.stage === index ? "step" : undefined}
                >
                  <strong>{step.name}</strong>
                  {" · "}
                  {decision
                    ? t("modeling.timeline.approved", {
                        name: name(decision.actorId),
                        date: when(decision.createdAt),
                      })
                    : index === progress.stage
                      ? t("modeling.timeline.waiting", {
                          names: step.validators
                            .map((v) => name(v.subjectId))
                            .join(", "),
                        })
                      : t("modeling.timeline.upcoming")}
                </li>
              );
            })}
          </ol>
          {progress.contributors.length > 0 && (
            <p className="muted">
              {t("modeling.versions.contributors", {
                names: progress.contributors.map(name).join(", "),
              })}
            </p>
          )}
        </>
      )}
    </section>
  );
}

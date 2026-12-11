import type { ProcessDraft, validationConfigSchema } from "@scalengi/contracts";
import { Check, ChevronRight } from "lucide-react";
import { useI18n } from "../../shared/i18n/public.js";

type Config = ReturnType<typeof validationConfigSchema.parse>;
type Progress = NonNullable<ProcessDraft["progress"]>;
type Bubble = {
  name: string;
  /** Who decides it: first names or functions, or who approved it. */
  who: string;
  /** The same people in full, one per line, for the tooltip. */
  people: string[];
  state: "approved" | "current" | "upcoming";
};

/**
 * The approval chain on one line: a small numbered bubble per step with its name,
 * an arrow between steps. Who decides it, or who approved it, shows in a tooltip
 * on hover or focus. The line wraps on a narrow screen.
 */
export function ApprovalChain({
  progress,
  config,
}: {
  /** The round in progress, when a proposal waits. */
  progress?: Progress | null;
  /** Otherwise the catalogue's workflow, every step to come. */
  config?: Config | null;
}) {
  const { t, formatDate } = useI18n();
  let bubbles: Bubble[] = [];
  if (progress && progress.steps.length > 0) {
    bubbles = progress.steps.map((step, index) => {
      const decision = progress.decisions.find(
        (d) => d.stage === index && d.action === "approve",
      );
      // In parallel every step not approved yet waits at the same time.
      const state = progress.parallel
        ? decision
          ? "approved"
          : "current"
        : index < progress.stage
          ? "approved"
          : index === progress.stage
            ? "current"
            : "upcoming";
      const approvedBy = decision
        ? t(
            decision.asAdministrator
              ? "modeling.chain.approvedByAdministrator"
              : "modeling.chain.approvedBy",
            {
              name: progress.names[decision.actorId] ?? "?",
              date: formatDate(decision.createdAt, { dateStyle: "short" }),
            },
          )
        : null;
      const who =
        approvedBy ??
        step.validators
          .map((v) => firstName(progress.names[v.subjectId] ?? "?", v))
          .join(", ");
      const people = approvedBy
        ? [approvedBy]
        : step.validators.map((v) => progress.names[v.subjectId] ?? "?");
      return { name: step.name, who, people, state };
    });
  } else if (config?.enabled) {
    const names = new Map(
      [...config.subjects.members, ...config.subjects.roles].map((s) => [
        s.id,
        s.name,
      ]),
    );
    bubbles = config.steps.map((step) => ({
      name: step.name,
      who: step.validators
        .map((v) => firstName(names.get(v.subjectId) ?? "?", v))
        .join(", "),
      people: step.validators.map((v) => names.get(v.subjectId) ?? "?"),
      state: "upcoming",
    }));
  }
  if (bubbles.length === 0) return null;
  const parallel = progress?.steps.length
    ? progress.parallel
    : (config?.parallel ?? false);
  return (
    <ol
      className="approval-chain"
      data-parallel={parallel || undefined}
      aria-label={t(
        parallel ? "modeling.chain.titleParallel" : "modeling.chain.title",
      )}
    >
      {bubbles.map((bubble, index) => {
        const status = t(`modeling.chain.state.${bubble.state}`);
        const full = `${bubble.name} · ${bubble.who} · ${status}`;
        return (
          <li
            key={index}
            data-state={bubble.state}
            tabIndex={0}
            aria-label={full}
            aria-current={bubble.state === "current" ? "step" : undefined}
          >
            {index > 0 && !parallel && (
              <ChevronRight
                className="approval-chain-arrow"
                size={14}
                aria-hidden="true"
              />
            )}
            <span className="approval-chain-step" aria-hidden="true">
              <span className="approval-chain-mark">
                {bubble.state === "approved" ? <Check size={11} /> : index + 1}
              </span>
              <strong>{bubble.name}</strong>
            </span>
            <span className="approval-chain-tip" aria-hidden="true">
              <strong>{bubble.name}</strong>
              <small>{status}</small>
              <ul>
                {bubble.people.map((person, i) => (
                  <li key={i}>{person}</li>
                ))}
              </ul>
            </span>
          </li>
        );
      })}
    </ol>
  );
}

/** A person by their first name; a function keeps its full name. */
function firstName(name: string, subject: { subjectType: string }) {
  return subject.subjectType === "user" ? (name.split(" ")[0] ?? name) : name;
}

import type { ProcessDraft, validationConfigSchema } from "@scalengi/contracts";
import { Check } from "lucide-react";
import { useI18n } from "../../shared/i18n/public.js";

type Config = ReturnType<typeof validationConfigSchema.parse>;
type Progress = NonNullable<ProcessDraft["progress"]>;
type Bubble = {
  name: string;
  /** Who decides it: first names or functions, or who approved it. */
  who: string;
  state: "approved" | "current" | "upcoming";
};

/**
 * The approval chain on one line: one bubble per step, with who decides it or who
 * approved it. A long name is cut; the full text shows on hover.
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
      const state =
        index < progress.stage
          ? "approved"
          : index === progress.stage
            ? "current"
            : "upcoming";
      const who = decision
        ? t("modeling.chain.approvedBy", {
            name: progress.names[decision.actorId] ?? "?",
            date: formatDate(decision.createdAt, { dateStyle: "short" }),
          })
        : step.validators
            .map((v) => firstName(progress.names[v.subjectId] ?? "?", v))
            .join(", ");
      return { name: step.name, who, state };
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
      state: "upcoming",
    }));
  }
  if (bubbles.length === 0) return null;
  return (
    <ol className="approval-chain" aria-label={t("modeling.chain.title")}>
      {bubbles.map((bubble, index) => {
        const status = t(`modeling.chain.state.${bubble.state}`);
        const full = `${bubble.name} · ${bubble.who} · ${status}`;
        return (
          <li
            key={index}
            data-state={bubble.state}
            title={full}
            aria-label={full}
            aria-current={bubble.state === "current" ? "step" : undefined}
          >
            <span className="approval-chain-mark" aria-hidden="true">
              {bubble.state === "approved" ? <Check size={12} /> : index + 1}
            </span>
            <span className="approval-chain-text" aria-hidden="true">
              <strong>{bubble.name}</strong>
              <small>{bubble.who}</small>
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

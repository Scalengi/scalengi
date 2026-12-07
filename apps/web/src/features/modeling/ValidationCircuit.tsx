import type { validationConfigSchema } from "@scalengi/contracts";
import { useI18n } from "../../shared/i18n/public.js";

type Config = ReturnType<typeof validationConfigSchema.parse>;
type Subject = Config["steps"][number]["validators"][number];

/**
 * The circuit of a diagram is set in its catalogue's settings (or
 * its category's, an advanced option). The versions panel only shows it: steps, named
 * validators, the separation rules, and a warning when a step has nobody to decide it.
 */
export function ValidationCircuit({ config }: { config: Config }) {
  const { t } = useI18n();
  const name = (s: Subject) =>
    s.subjectType === "role"
      ? t("catalog.settings.functionNamed", {
          name:
            config.subjects.roles.find((r) => r.id === s.subjectId)?.name ??
            "…",
        })
      : (config.subjects.members.find((m) => m.id === s.subjectId)?.name ??
        "…");
  if (!config.enabled)
    return (
      <section
        className="validation-circuit"
        aria-label={t("modeling.validation.title")}
      >
        <p className="muted">{t("modeling.validation.off")}</p>
      </section>
    );
  return (
    <section
      className="validation-circuit"
      aria-label={t("modeling.validation.title")}
    >
      <h3>{t("modeling.validation.title")}</h3>
      <p className="muted">
        {t(
          config.source === "category"
            ? "modeling.validation.category"
            : "modeling.validation.catalog",
        )}
      </p>
      <ol className="validation-summary">
        {config.steps.map((step, index) => (
          <li key={index}>
            {t("modeling.validation.step", {
              number: index + 1,
              name: step.name,
              validators: step.validators.map(name).join(", "),
            })}
            {step.backups.length > 0 && (
              <small>
                {" "}
                ·{" "}
                {t("modeling.validation.backups", {
                  names: step.backups.map(name).join(", "),
                })}
              </small>
            )}
          </li>
        ))}
      </ol>
      <p className="muted">
        {t(
          config.authorCanValidate
            ? "modeling.validation.authorAllowed"
            : "modeling.validation.author",
        )}{" "}
        {t(
          config.multiStepValidator
            ? "modeling.validation.multiAllowed"
            : "modeling.validation.multi",
        )}
      </p>
      {[...new Set(config.unavailable.map((u) => u.stage))].map((stage) => (
        <p className="notice error" role="alert" key={stage}>
          {t("modeling.validation.unavailable", {
            number: stage + 1,
            names: config.unavailable
              .filter((u) => u.stage === stage)
              .map(name)
              .join(", "),
          })}
        </p>
      ))}
    </section>
  );
}

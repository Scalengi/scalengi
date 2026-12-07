import { useCallback, useMemo, useState } from "react";
import { catalogValidationSchema } from "@scalengi/contracts";
import type { CatalogDetail } from "@scalengi/contracts";
import type { ApiClient } from "../../shared/api.js";
import { useMutation, useResource } from "../../shared/use-resource.js";
import { Button, ErrorNotice, Field, Form, Loading } from "../../shared/ui.js";
import { useI18n } from "../../shared/i18n/public.js";

type Config = ReturnType<typeof catalogValidationSchema.parse>;
type Step = Config["steps"][number];
type Subject = Step["validators"][number];
type Directory = Config["subjects"];
type CategoryCircuit = Config["categories"][number];

/**
 * One validation circuit for the whole catalogue, off by default.
 * One to three steps, each held by people or functions; one decision closes a step.
 * Separation of duties is on unless the options below allow it. Advanced options for
 * large teams: a category may replace the circuit, backups decide when nobody else can,
 * and a reminder goes out after some days without a decision.
 */
export function CatalogValidation({
  api,
  detail,
}: {
  api: ApiClient;
  detail: CatalogDetail;
}) {
  const path = `/api/v1/catalogs/${detail.catalog.id}/validation`;
  const load = useCallback(
    (signal: AbortSignal) =>
      api.request(path, catalogValidationSchema, { signal }),
    [api, path],
  );
  const { state, reload } = useResource(load);
  if (state.status === "loading") return <Loading />;
  if (state.status === "error")
    return <ErrorNotice error={state.error} retry={reload} />;
  return (
    <CircuitForm
      key={state.data.revision}
      api={api}
      path={path}
      detail={detail}
      config={state.data}
      onSaved={reload}
    />
  );
}

function CircuitForm({
  api,
  path,
  detail,
  config,
  onSaved,
}: {
  api: ApiClient;
  path: string;
  detail: CatalogDetail;
  config: Config;
  onSaved: () => void;
}) {
  const { t } = useI18n();
  const initial = useMemo(
    () => ({
      enabled: config.enabled,
      steps: config.steps,
      authorCanValidate: config.authorCanValidate,
      multiStepValidator: config.multiStepValidator,
      reminderDays: config.reminderDays,
      categories: config.categories,
    }),
    [config],
  );
  const [value, setValue] = useState(initial);
  const mutation = useMutation(onSaved);
  const dirty = JSON.stringify(value) !== JSON.stringify(initial);
  const set = (changes: Partial<typeof value>) =>
    setValue((current) => ({ ...current, ...changes }));
  const complete = (steps: Step[]) =>
    steps.every((s) => s.name.trim() && s.validators.length > 0);
  const valid =
    (!value.enabled || (value.steps.length > 0 && complete(value.steps))) &&
    value.categories.every((c) => c.steps.length > 0 && complete(c.steps));
  const advanced =
    value.reminderDays !== null ||
    value.categories.length > 0 ||
    value.steps.some((s) => s.backups.length > 0);
  return (
    <Form
      busy={mutation.busy}
      error={mutation.error}
      label={t("common.save")}
      guard
      dirty={dirty}
      onDiscard={() => setValue(initial)}
      className="catalog-fields catalog-validation"
      onSubmit={(e) => {
        e.preventDefault();
        if (!valid) return;
        void mutation.run(() =>
          api.request(path, catalogValidationSchema, {
            method: "PUT",
            body: { revision: config.revision, ...value },
          }),
        );
      }}
    >
      <p className="muted">{t("catalog.validation.intro")}</p>
      <label className="level-preset">
        <input
          type="checkbox"
          checked={value.enabled}
          onChange={(e) =>
            set({
              enabled: e.target.checked,
              steps:
                e.target.checked && !value.steps.length
                  ? [
                      newStep(
                        t("catalog.validation.defaultName", { number: 1 }),
                      ),
                    ]
                  : value.steps,
            })
          }
        />
        <span>
          <strong>{t("catalog.validation.enable")}</strong>
          <small>
            {t(
              value.enabled
                ? "catalog.validation.enabledHint"
                : "catalog.validation.disabledHint",
            )}
          </small>
        </span>
      </label>
      {value.enabled && (
        <>
          <StepsEditor
            steps={value.steps}
            directory={config.subjects}
            backups={false}
            onChange={(steps) => set({ steps })}
          />
          <fieldset className="level-presets">
            <legend>{t("catalog.validation.separation")}</legend>
            <Option
              checked={value.authorCanValidate}
              onChange={(authorCanValidate) => set({ authorCanValidate })}
              label={t("catalog.validation.authorCanValidate")}
              hint={t("catalog.validation.authorCanValidateHint")}
            />
            <Option
              checked={value.multiStepValidator}
              onChange={(multiStepValidator) => set({ multiStepValidator })}
              label={t("catalog.validation.multiStepValidator")}
              hint={t("catalog.validation.multiStepValidatorHint")}
            />
          </fieldset>
          {config.warnings.length > 0 && (
            <div className="notice" role="status">
              <strong>{t("catalog.validation.warningsTitle")}</strong>
              <ul>
                {config.warnings.map((w) => (
                  <li key={`${w.categoryId ?? ""}:${w.subjectId}`}>
                    {t(
                      w.categoryId
                        ? "catalog.validation.warningCategory"
                        : "catalog.validation.warning",
                      {
                        name:
                          w.subjectType === "role"
                            ? t("catalog.settings.functionNamed", {
                                name: w.name,
                              })
                            : w.name,
                        category:
                          detail.categories.find((c) => c.id === w.categoryId)
                            ?.name ?? "",
                      },
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}
          <details className="validation-advanced" open={advanced}>
            <summary>{t("catalog.validation.advanced")}</summary>
            <p className="muted">{t("catalog.validation.advancedIntro")}</p>
            <h4>{t("catalog.validation.backupsTitle")}</h4>
            <p className="muted">{t("catalog.validation.backupsHint")}</p>
            {value.steps.map((step, index) => (
              <SubjectPicker
                key={index}
                label={t("catalog.validation.backupsOf", {
                  name: step.name || String(index + 1),
                })}
                chosen={step.backups}
                directory={config.subjects}
                onChange={(backups) =>
                  set({
                    steps: value.steps.map((s, i) =>
                      i === index ? { ...s, backups } : s,
                    ),
                  })
                }
              />
            ))}
            <Field
              label={t("catalog.validation.reminder")}
              hint={t("catalog.validation.reminderHint")}
            >
              <input
                type="number"
                min={1}
                max={60}
                value={value.reminderDays ?? ""}
                onChange={(e) =>
                  set({
                    reminderDays:
                      e.target.value === ""
                        ? null
                        : Math.min(60, Math.max(1, Number(e.target.value))),
                  })
                }
              />
            </Field>
            <h4>{t("catalog.validation.categoriesTitle")}</h4>
            <p className="muted">{t("catalog.validation.categoriesHint")}</p>
            {detail.categories.length === 0 && (
              <p className="muted">{t("catalog.validation.noCategory")}</p>
            )}
            {detail.categories.map((category) => {
              const own = value.categories.find(
                (c) => c.categoryId === category.id,
              );
              const replace = (next: CategoryCircuit | null) =>
                set({
                  categories: [
                    ...value.categories.filter(
                      (c) => c.categoryId !== category.id,
                    ),
                    ...(next ? [next] : []),
                  ],
                });
              return (
                <div className="validation-category" key={category.id}>
                  <Option
                    checked={own !== undefined}
                    onChange={(checked) =>
                      replace(
                        checked
                          ? {
                              categoryId: category.id,
                              steps: [
                                newStep(
                                  t("catalog.validation.defaultName", {
                                    number: 1,
                                  }),
                                ),
                              ],
                              authorCanValidate: false,
                              multiStepValidator: false,
                            }
                          : null,
                      )
                    }
                    label={t("catalog.validation.categoryOwn", {
                      name: category.name,
                    })}
                    hint={t("catalog.validation.categoryOwnHint")}
                  />
                  {own && (
                    <>
                      <StepsEditor
                        steps={own.steps}
                        directory={config.subjects}
                        backups
                        onChange={(steps) => replace({ ...own, steps })}
                      />
                      <fieldset className="level-presets">
                        <legend>{t("catalog.validation.separation")}</legend>
                        <Option
                          checked={own.authorCanValidate}
                          onChange={(authorCanValidate) =>
                            replace({ ...own, authorCanValidate })
                          }
                          label={t("catalog.validation.authorCanValidate")}
                        />
                        <Option
                          checked={own.multiStepValidator}
                          onChange={(multiStepValidator) =>
                            replace({ ...own, multiStepValidator })
                          }
                          label={t("catalog.validation.multiStepValidator")}
                        />
                      </fieldset>
                    </>
                  )}
                </div>
              );
            })}
          </details>
        </>
      )}
      {!valid && dirty && (
        <p className="muted" role="status">
          {t("catalog.validation.incomplete")}
        </p>
      )}
    </Form>
  );
}

function newStep(name: string): Step {
  return { name, validators: [], backups: [] };
}

function Option({
  checked,
  onChange,
  label,
  hint,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  hint?: string;
}) {
  return (
    <label className="level-preset">
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span>
        <strong>{label}</strong>
        {hint && <small>{hint}</small>}
      </span>
    </label>
  );
}

function StepsEditor({
  steps,
  directory,
  backups,
  onChange,
}: {
  steps: Step[];
  directory: Directory;
  backups: boolean;
  onChange: (steps: Step[]) => void;
}) {
  const { t } = useI18n();
  const change = (index: number, next: Partial<Step>) =>
    onChange(steps.map((s, i) => (i === index ? { ...s, ...next } : s)));
  return (
    <ol className="validation-steps">
      {steps.map((step, index) => (
        <li key={index} className="validation-step">
          <Field
            label={t("catalog.validation.stepName", { number: index + 1 })}
          >
            <input
              value={step.name}
              maxLength={120}
              onChange={(e) => change(index, { name: e.target.value })}
            />
          </Field>
          <SubjectPicker
            label={t("catalog.validation.validators", { number: index + 1 })}
            chosen={step.validators}
            directory={directory}
            onChange={(validators) => change(index, { validators })}
          />
          {backups && (
            <SubjectPicker
              label={t("catalog.validation.backupsOf", {
                name: step.name || String(index + 1),
              })}
              chosen={step.backups}
              directory={directory}
              onChange={(next) => change(index, { backups: next })}
            />
          )}
          {steps.length > 1 && (
            <Button
              className="ghost"
              onClick={() => onChange(steps.filter((_, i) => i !== index))}
            >
              {t("catalog.validation.removeStep", { number: index + 1 })}
            </Button>
          )}
        </li>
      ))}
      {steps.length < 3 && (
        <li>
          <Button
            onClick={() =>
              onChange([
                ...steps,
                newStep(
                  t("catalog.validation.defaultName", {
                    number: steps.length + 1,
                  }),
                ),
              ])
            }
          >
            {t("catalog.validation.addStep")}
          </Button>
        </li>
      )}
    </ol>
  );
}

/** People and functions with a search box; a function reads « Fonction · name ». */
function SubjectPicker({
  label,
  chosen,
  directory,
  onChange,
}: {
  label: string;
  chosen: Subject[];
  directory: Directory;
  onChange: (subjects: Subject[]) => void;
}) {
  const { t } = useI18n();
  const [search, setSearch] = useState("");
  const all = [
    ...directory.members.map((m) => ({
      key: `user:${m.id}`,
      subject: { subjectType: "user" as const, subjectId: m.id },
      name: m.name,
    })),
    ...directory.roles.map((r) => ({
      key: `role:${r.id}`,
      subject: { subjectType: "role" as const, subjectId: r.id },
      name: t("catalog.settings.functionNamed", { name: r.name }),
    })),
  ];
  const isChosen = (key: string) =>
    chosen.some((c) => `${c.subjectType}:${c.subjectId}` === key);
  const query = search.trim().toLocaleLowerCase();
  const shown = all.filter(
    (s) =>
      isChosen(s.key) || (query && s.name.toLocaleLowerCase().includes(query)),
  );
  return (
    <fieldset className="subject-picker">
      <legend>{label}</legend>
      <input
        type="search"
        value={search}
        aria-label={t("catalog.validation.searchOf", { label })}
        placeholder={t("catalog.validation.search")}
        onChange={(e) => setSearch(e.target.value)}
      />
      {shown.length === 0 && (
        <small className="muted">
          {t(query ? "catalog.validation.noMatch" : "catalog.validation.none")}
        </small>
      )}
      <ul>
        {shown.slice(0, 30).map((s) => (
          <li key={s.key}>
            <label>
              <input
                type="checkbox"
                checked={isChosen(s.key)}
                onChange={(e) =>
                  onChange(
                    e.target.checked
                      ? [...chosen, s.subject]
                      : chosen.filter(
                          (c) => `${c.subjectType}:${c.subjectId}` !== s.key,
                        ),
                  )
                }
              />
              {s.name}
            </label>
          </li>
        ))}
      </ul>
    </fieldset>
  );
}

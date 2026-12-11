import { useCallback, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { catalogValidationSchema } from "@scalengi/contracts";
import type { CatalogDetail } from "@scalengi/contracts";
import type { ApiClient } from "../../shared/api.js";
import { useMutation, useResource } from "../../shared/use-resource.js";
import { Plus, Trash2 } from "lucide-react";
import { Button, ErrorNotice, Field, Form, Loading } from "../../shared/ui.js";
import { useI18n } from "../../shared/i18n/public.js";

type Config = ReturnType<typeof catalogValidationSchema.parse>;
type Workflow = Config["workflows"][number];
type Step = Workflow["steps"][number];
type Subject = Step["validators"][number];
type Directory = Config["subjects"];
type Value = Pick<Config, "defaultWorkflowId" | "workflows" | "categories">;

const path = (catalog: string) => `/api/v1/catalogs/${catalog}/validation`;

/**
 * Named validation workflows of a catalogue, none by default. One of them may be the
 * default; a category follows it, picks another or has none (chosen in its row).
 * Each workflow has one to three steps; one decision closes a step.
 */
export function CatalogValidation({
  api,
  detail,
}: {
  api: ApiClient;
  detail: CatalogDetail;
}) {
  const load = useCallback(
    (signal: AbortSignal) =>
      api.request(path(detail.catalog.id), catalogValidationSchema, {
        signal,
      }),
    [api, detail.catalog.id],
  );
  const { state, reload } = useResource(load);
  if (state.status === "loading") return <Loading />;
  if (state.status === "error")
    return <ErrorNotice error={state.error} retry={reload} />;
  return (
    <WorkflowsForm
      key={state.data.revision}
      api={api}
      detail={detail}
      config={state.data}
      onSaved={reload}
    />
  );
}

function WorkflowsForm({
  api,
  detail,
  config,
  onSaved,
}: {
  api: ApiClient;
  detail: CatalogDetail;
  config: Config;
  onSaved: () => void;
}) {
  const { t } = useI18n();
  const initial = useMemo<Value>(
    () => ({
      defaultWorkflowId: config.defaultWorkflowId,
      workflows: config.workflows,
      categories: config.categories,
    }),
    [config],
  );
  const [value, setValue] = useState(initial);
  const mutation = useMutation(onSaved);
  const dirty = JSON.stringify(value) !== JSON.stringify(initial);
  const valid = value.workflows.every(
    (w) =>
      w.name.trim() &&
      w.steps.length > 0 &&
      w.steps.every((s) => s.name.trim() && s.validators.length > 0),
  );
  const change = (id: string, next: Partial<Workflow>) =>
    setValue((v) => ({
      ...v,
      workflows: v.workflows.map((w) => (w.id === id ? { ...w, ...next } : w)),
    }));
  const add = () =>
    setValue((v) => {
      const workflow: Workflow = {
        id: crypto.randomUUID(),
        name: t("catalog.validation.newWorkflow", {
          number: v.workflows.length + 1,
        }),
        steps: [newStep(t("catalog.validation.defaultName", { number: 1 }))],
        authorCanValidate: false,
        multiStepValidator: false,
        parallel: false,
      };
      return {
        ...v,
        // The first workflow becomes the default: adding one turns validation on.
        defaultWorkflowId: v.workflows.length
          ? v.defaultWorkflowId
          : workflow.id,
        workflows: [...v.workflows, workflow],
      };
    });
  // Categories that used a deleted workflow follow the default again.
  const remove = (id: string) =>
    setValue((v) => ({
      defaultWorkflowId:
        v.defaultWorkflowId === id ? null : v.defaultWorkflowId,
      workflows: v.workflows.filter((w) => w.id !== id),
      categories: v.categories.filter((c) => c.workflowId !== id),
    }));
  const categoryName = (id: string | null) =>
    detail.categories.find((c) => c.id === id)?.name ?? "";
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
          api.request(path(detail.catalog.id), catalogValidationSchema, {
            method: "PUT",
            body: { revision: config.revision, ...value },
          }),
        );
      }}
    >
      <p className="muted">{t("catalog.validation.intro")}</p>
      <Field label={t("catalog.validation.default")}>
        <select
          value={value.defaultWorkflowId ?? ""}
          onChange={(e) =>
            setValue((v) => ({
              ...v,
              defaultWorkflowId: e.target.value || null,
            }))
          }
        >
          <option value="">{t("catalog.validation.noValidation")}</option>
          {value.workflows.map((w) => (
            <option key={w.id} value={w.id}>
              {w.name}
            </option>
          ))}
        </select>
      </Field>
      {value.workflows.map((workflow) => {
        const users = value.categories
          .filter((c) => c.workflowId === workflow.id)
          .map((c) => categoryName(c.categoryId))
          .filter(Boolean);
        return (
          <section
            key={workflow.id}
            className="validation-workflow"
            aria-label={t("catalog.validation.workflowOf", {
              name: workflow.name,
            })}
          >
            <div className="validation-workflow-head">
              <Field label={t("catalog.validation.workflowName")}>
                <input
                  value={workflow.name}
                  maxLength={120}
                  onChange={(e) =>
                    change(workflow.id, { name: e.target.value })
                  }
                />
              </Field>
              <Button
                className="ghost"
                onClick={() => remove(workflow.id)}
                aria-label={t("catalog.validation.removeWorkflow", {
                  name: workflow.name,
                })}
              >
                <Trash2 size={14} aria-hidden="true" />
              </Button>
            </div>
            {users.length > 0 && (
              <small className="muted">
                {t("catalog.validation.usedBy", { names: users.join(", ") })}
              </small>
            )}
            <StepsEditor
              steps={workflow.steps}
              directory={config.subjects}
              onChange={(steps) => change(workflow.id, { steps })}
            />
            {workflow.steps.length > 1 && (
              <Field label={t("catalog.validation.order")}>
                <select
                  value={workflow.parallel ? "parallel" : "sequence"}
                  onChange={(e) =>
                    change(workflow.id, {
                      parallel: e.target.value === "parallel",
                    })
                  }
                >
                  <option value="sequence">
                    {t("catalog.validation.orderSequence")}
                  </option>
                  <option value="parallel">
                    {t("catalog.validation.orderParallel")}
                  </option>
                </select>
              </Field>
            )}
            <Option
              checked={workflow.authorCanValidate}
              onChange={(authorCanValidate) =>
                change(workflow.id, { authorCanValidate })
              }
              label={t("catalog.validation.authorCanValidate")}
            />
            <Option
              checked={workflow.multiStepValidator}
              onChange={(multiStepValidator) =>
                change(workflow.id, { multiStepValidator })
              }
              label={t("catalog.validation.multiStepValidator")}
            />
          </section>
        );
      })}
      {value.workflows.length < 20 && (
        <div>
          <Button onClick={add}>
            <Plus size={14} aria-hidden="true" />{" "}
            {t("catalog.validation.addWorkflow")}
          </Button>
        </div>
      )}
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
                        ? t("catalog.settings.functionNamed", { name: w.name })
                        : w.name,
                    category: categoryName(w.categoryId),
                  },
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
      {!valid && dirty && (
        <p className="muted" role="status">
          {t("catalog.validation.incomplete")}
        </p>
      )}
    </Form>
  );
}

/**
 * A category's workflow, chosen in its row of the Categories tab: the default, another
 * workflow of the catalogue, or none. Saved at once.
 */
export function useCategoryWorkflows(api: ApiClient, catalog: string) {
  const load = useCallback(
    (signal: AbortSignal) =>
      api.request(path(catalog), catalogValidationSchema, { signal }),
    [api, catalog],
  );
  const { state, reload } = useResource(load);
  const mutation = useMutation(reload);
  const choose = (categoryId: string, choice: string) => {
    if (state.status !== "ready") return;
    const config = state.data;
    const others = config.categories.filter((c) => c.categoryId !== categoryId);
    void mutation.run(() =>
      api.request(path(catalog), catalogValidationSchema, {
        method: "PUT",
        body: {
          revision: config.revision,
          defaultWorkflowId: config.defaultWorkflowId,
          workflows: config.workflows,
          categories:
            choice === "default"
              ? others
              : [
                  ...others,
                  { categoryId, workflowId: choice === "none" ? null : choice },
                ],
        },
      }),
    );
  };
  return {
    config: state.status === "ready" ? state.data : null,
    busy: mutation.busy,
    error: mutation.error,
    choose,
  };
}

/** Loads the workflows once for the rows it renders, only where it is mounted. */
export function WithCategoryWorkflows({
  api,
  catalog,
  children,
}: {
  api: ApiClient;
  catalog: string;
  children: (workflows: ReturnType<typeof useCategoryWorkflows>) => ReactNode;
}) {
  const workflows = useCategoryWorkflows(api, catalog);
  return (
    <>
      {workflows.error !== null && <ErrorNotice error={workflows.error} />}
      {children(workflows)}
    </>
  );
}

export function CategoryWorkflow({
  name,
  categoryId,
  workflows,
}: {
  name: string;
  categoryId: string;
  workflows: ReturnType<typeof useCategoryWorkflows>;
}) {
  const { t } = useI18n();
  const config = workflows.config;
  if (!config || config.workflows.length === 0) return null;
  const own = config.categories.find((c) => c.categoryId === categoryId);
  const current = !own ? "default" : (own.workflowId ?? "none");
  const fallback = config.workflows.find(
    (w) => w.id === config.defaultWorkflowId,
  );
  return (
    <select
      className="category-workflow"
      aria-label={t("catalog.validation.category", { name })}
      value={current}
      disabled={workflows.busy}
      onChange={(e) => workflows.choose(categoryId, e.target.value)}
    >
      <option value="default">
        {t("catalog.validation.followDefault", {
          name: fallback?.name ?? t("catalog.validation.noValidation"),
        })}
      </option>
      {config.workflows.map((w) => (
        <option key={w.id} value={w.id}>
          {w.name}
        </option>
      ))}
      <option value="none">{t("catalog.validation.noValidation")}</option>
    </select>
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
  onChange,
}: {
  steps: Step[];
  directory: Directory;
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
          <SubjectPicker
            label={t("catalog.validation.backupsOf", {
              name: step.name || String(index + 1),
            })}
            chosen={step.backups}
            directory={directory}
            onChange={(next) => change(index, { backups: next })}
          />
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

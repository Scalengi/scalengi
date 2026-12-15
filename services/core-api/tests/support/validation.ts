import { randomUUID } from "node:crypto";

type Separation = {
  authorCanValidate?: boolean;
  multiStepValidator?: boolean;
  parallel?: boolean;
};
/** A circuit written step by step, as the tests read it. */
export type CircuitInput = Separation & {
  revision: number;
  enabled?: boolean;
  steps?: unknown[];
  categories?: (Separation & { categoryId: string; steps: unknown[] })[];
};

/**
 * The body of `PUT /catalogs/{id}/validation`: the steps become the default workflow,
 * each category circuit its own workflow. Disabled, the workflows stay without a default.
 */
export function circuitBody(input: CircuitInput) {
  const enabled = input.enabled ?? true;
  const workflows: Record<string, unknown>[] = [];
  let defaultWorkflowId: string | null = null;
  if (input.steps?.length) {
    defaultWorkflowId = randomUUID();
    workflows.push({
      id: defaultWorkflowId,
      name: "Circuit",
      steps: input.steps,
      authorCanValidate: input.authorCanValidate ?? false,
      multiStepValidator: input.multiStepValidator ?? false,
      parallel: input.parallel ?? false,
    });
  }
  const categories = (input.categories ?? []).map((category, index) => {
    const id = randomUUID();
    workflows.push({
      id,
      name: `Catégorie ${index + 1}`,
      steps: category.steps,
      authorCanValidate: category.authorCanValidate ?? false,
      multiStepValidator: category.multiStepValidator ?? false,
    });
    return { categoryId: category.categoryId, workflowId: id };
  });
  return {
    revision: input.revision,
    defaultWorkflowId: enabled ? defaultWorkflowId : null,
    workflows,
    categories: enabled ? categories : [],
  };
}

import { installedModelingExtensions } from "#scalengi/installed-modeling-extensions";
import { runtimeModelingExtensions } from "./runtime.js";
import type {
  ExtensionId,
  ModelingContribution,
  ModelingExtension,
  ModelingHost,
} from "./contract.js";

export function validateModelingExtensions(
  extensions: readonly ModelingExtension[],
): readonly ModelingExtension[] {
  const ids = new Set<ExtensionId>();
  for (const extension of extensions) {
    if (ids.has(extension.id))
      throw new Error(`Duplicate modeling extension ${extension.id}`);
    ids.add(extension.id);
  }
  return extensions;
}

// Run-time extensions first: the order Telemetry had when it was compiled in. This module
// is evaluated with the editor chunk, after `runtimeModelingReady()` has resolved.
const modeling = validateModelingExtensions([
  ...runtimeModelingExtensions(),
  ...installedModelingExtensions,
]);

export type ModelingContributionEntry = ModelingContribution & {
  readonly id: ExtensionId;
};

/**
 * Collect the editor contributions. The installed list is a module constant,
 * so hooks run in the same order on every render.
 */
export function useModelingContributions(
  host: ModelingHost,
): readonly ModelingContributionEntry[] {
  return modeling.map((extension) => ({
    id: extension.id,
    ...extension.useContribution(host),
  }));
}

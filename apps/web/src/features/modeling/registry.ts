import {
  createRegistryFromLibraries,
  type DiagramLibrary,
  type ShapeRegistry,
} from "@scalengi/modeling/core";
import { bundledLibraries } from "@scalengi/modeling/libraries";
import {
  modelingGuidanceLibraries,
  type ModelingGuidance,
} from "@scalengi/contracts";
export const registry = createRegistryFromLibraries(bundledLibraries);

const guided = new Set<string>(modelingGuidanceLibraries);
const cache = new Map<string, ShapeRegistry>();
/**
 * Registry whose notation rules follow the organization's modeling guidance
 *: a library whose guidance is off keeps its shapes, relation types
 * and structure, but its rules no longer refuse a link. The API applies the
 * same choice when it saves.
 */
export function guidedRegistry(guidance: ModelingGuidance): ShapeRegistry {
  const key = modelingGuidanceLibraries.map((id) => +guidance[id]).join("");
  let value = cache.get(key);
  if (!value) {
    value = createRegistryFromLibraries(
      bundledLibraries.map((library): DiagramLibrary => {
        if (!guided.has(library.id) || guidance[library.id as never])
          return library;
        return {
          ...library,
          shapes: library.shapes.map((shape) => {
            const free = { ...shape };
            delete free.validateSemantics;
            return free;
          }),
        };
      }),
    );
    cache.set(key, value);
  }
  return value;
}
/**
 * The optimistic session never refuses a local change on notation grounds:
 * the editor checks the guidance in force, the API stays the authority.
 */
export const freeRegistry = guidedRegistry({
  bpmn: false,
  archimate: false,
  grafcet: false,
  uml: false,
});

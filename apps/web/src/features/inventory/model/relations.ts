import type {
  InventoryDefinition,
  InventoryLinks,
  InventoryLinksInput,
  InventoryRelationInput,
} from "@scalengi/contracts";
import { uniqueAttributeKey } from "./public.js";

type Named = Pick<InventoryDefinition, "id" | "name">;
type Typed = Pick<InventoryDefinition, "id" | "name" | "attributes">;
export type LinkGroup = InventoryLinks["groups"][number];
export type LinkedObject = LinkGroup["links"][number];

/** A relation read from one of its two types. */
export type RelationSide = {
  relation: InventoryRelationInput;
  /** Read from the target: the opposite text applies. */
  reverse: boolean;
  /** The type at the other end. */
  otherId: string;
};

/**
 * The relations of a type, read from it: those that start from it, then those that reach
 * it. A relation from the type to itself shows in both directions, once when it reads the
 * same both ways.
 */
export function relationsOf(
  typeId: string,
  relations: readonly InventoryRelationInput[],
): RelationSide[] {
  return [
    ...relations
      .filter((r) => r.sourceTypeId === typeId)
      .map((relation) => ({
        relation,
        reverse: false,
        otherId: relation.targetTypeId,
      })),
    ...relations
      .filter((r) => r.targetTypeId === typeId && !r.symmetric)
      .map((relation) => ({
        relation,
        reverse: true,
        otherId: relation.sourceTypeId,
      })),
  ];
}

/** The opposite text is still to write: an upgraded relation has only its first one. */
export const incomplete = (relation: InventoryRelationInput) =>
  !relation.symmetric && !relation.reverseLabel;

/** A new relation; from a type to itself when there is only one. */
export function createRelation(
  types: readonly Named[],
  sourceTypeId = types[0]?.id ?? "",
): InventoryRelationInput {
  return {
    id: crypto.randomUUID(),
    key: "",
    sourceTypeId,
    targetTypeId: types.find((d) => d.id !== sourceTypeId)?.id ?? sourceTypeId,
    forwardLabel: "",
    reverseLabel: "",
    description: "",
    targetsPerSource: "multiple",
    sourcesPerTarget: "multiple",
    targetRequired: false,
    sourceRequired: false,
    symmetric: false,
    acyclic: false,
  };
}

/** The same relation told from its other end. */
export function swapDirection(
  relation: InventoryRelationInput,
): InventoryRelationInput {
  return {
    ...relation,
    sourceTypeId: relation.targetTypeId,
    targetTypeId: relation.sourceTypeId,
    forwardLabel: relation.reverseLabel ?? "",
    reverseLabel: relation.forwardLabel,
    targetsPerSource: relation.sourcesPerTarget,
    sourcesPerTarget: relation.targetsPerSource,
    targetRequired: relation.sourceRequired,
    sourceRequired: relation.targetRequired,
  };
}

/** What the API takes: options that no longer apply are dropped, a new key is chosen. */
export function relationInput(
  draft: InventoryRelationInput,
  types: readonly Typed[],
): InventoryRelationInput {
  const own = draft.sourceTypeId === draft.targetTypeId;
  const symmetric = own && draft.symmetric;
  const source = types.find((d) => d.id === draft.sourceTypeId);
  const target = types.find((d) => d.id === draft.targetTypeId);
  // Field by field: a stored relation also carries dates, a version and its links.
  return {
    id: draft.id,
    sourceTypeId: draft.sourceTypeId,
    targetTypeId: draft.targetTypeId,
    description: draft.description,
    targetsPerSource: draft.targetsPerSource,
    targetRequired: draft.targetRequired,
    key:
      draft.key ||
      uniqueAttributeKey(
        `${draft.forwardLabel} ${target?.name ?? ""}`,
        source?.attributes ?? [],
      ),
    forwardLabel: draft.forwardLabel.trim(),
    reverseLabel: symmetric ? null : (draft.reverseLabel ?? "").trim(),
    symmetric,
    acyclic: own && !symmetric && draft.acyclic,
    // One answer for both ends of a relation that reads the same both ways.
    sourcesPerTarget: symmetric
      ? draft.targetsPerSource
      : draft.sourcesPerTarget,
    sourceRequired: symmetric ? draft.targetRequired : draft.sourceRequired,
  };
}

export const groupKey = (group: Pick<LinkGroup, "relationId" | "direction">) =>
  `${group.relationId}:${group.direction}`;

/** Links added to and removed from an object, by group, since they were read. */
export function linkChanges(
  groups: readonly LinkGroup[],
  draft: Readonly<Record<string, readonly LinkedObject[]>>,
): InventoryLinksInput {
  const changes: InventoryLinksInput = { add: [], remove: [] };
  for (const group of groups) {
    const wanted = draft[groupKey(group)];
    if (!wanted) continue;
    const { relationId, direction } = group;
    const stored = new Set(group.links.map((l) => l.id));
    const kept = new Set(wanted.map((l) => l.id));
    for (const { id: objectId } of wanted)
      if (!stored.has(objectId))
        changes.add.push({ relationId, direction, objectId });
    for (const { id: objectId } of group.links)
      if (!kept.has(objectId))
        changes.remove.push({ relationId, direction, objectId });
  }
  return changes;
}

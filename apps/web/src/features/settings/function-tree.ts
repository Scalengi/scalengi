import type { BusinessRole } from "@scalengi/contracts";

/** Business functions as their hierarchy: each one under its parent. */
export type FunctionNode = {
  role: BusinessRole;
  children: FunctionNode[];
};
export type FunctionRow = {
  role: BusinessRole;
  depth: number;
  hasChildren: boolean;
  expanded: boolean;
};

const byName = (a: FunctionNode, b: FunctionNode) =>
  a.role.name.localeCompare(b.role.name, undefined, { sensitivity: "base" }) ||
  a.role.id.localeCompare(b.role.id);

/**
 * A function whose parent is unknown stays at the root, and a cycle (refused by the
 * server, ROLE_CYCLE) never loops: each function appears once.
 */
export function functionTree(roles: readonly BusinessRole[]): FunctionNode[] {
  const nodes = new Map(
    roles.map((role) => [role.id, { role, children: [] } as FunctionNode]),
  );
  const roots: FunctionNode[] = [];
  for (const node of nodes.values()) {
    const parent = node.role.parentId ? nodes.get(node.role.parentId) : null;
    if (parent && !descends(nodes, parent, node.role.id)) {
      parent.children.push(node);
    } else {
      roots.push(node);
    }
  }
  const sort = (list: FunctionNode[]) => {
    list.sort(byName);
    for (const node of list) sort(node.children);
  };
  sort(roots);
  return roots;
}

function descends(
  nodes: Map<string, FunctionNode>,
  from: FunctionNode,
  id: string,
): boolean {
  const seen = new Set<string>();
  let current: FunctionNode | undefined = from;
  while (current && !seen.has(current.role.id)) {
    if (current.role.id === id) return true;
    seen.add(current.role.id);
    current = current.role.parentId
      ? nodes.get(current.role.parentId)
      : undefined;
  }
  return false;
}

const fold = (value: string) =>
  value
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLocaleLowerCase();

/**
 * Rows to show. A search keeps the matching functions and every ancestor, all
 * unfolded, so that each match is read in its place; otherwise a function shows its
 * children only when unfolded.
 */
export function functionRows(
  tree: readonly FunctionNode[],
  expanded: ReadonlySet<string>,
  search = "",
): FunctionRow[] {
  const query = fold(search.trim());
  const rows: FunctionRow[] = [];
  const matches = (node: FunctionNode): boolean =>
    [node.role.name, ...(node.role.aliases ?? [])].some((name) =>
      fold(name).includes(query),
    ) || node.children.some(matches);
  const walk = (list: readonly FunctionNode[], depth: number) => {
    for (const node of list) {
      if (query && !matches(node)) continue;
      const open = query ? true : expanded.has(node.role.id);
      rows.push({
        role: node.role,
        depth,
        hasChildren: node.children.length > 0,
        expanded: open && node.children.length > 0,
      });
      if (open) walk(node.children, depth + 1);
    }
  };
  walk(tree, 0);
  return rows;
}

/**
 * Unfolded at first: everything for a short list, otherwise the path to each chosen
 * function, so that a choice is never hidden.
 */
export function initialExpansion(
  roles: readonly BusinessRole[],
  selected: readonly string[],
  limit = 40,
): Set<string> {
  const parents = new Set(
    roles.flatMap((role) => (role.parentId ? [role.parentId] : [])),
  );
  if (roles.length <= limit) return parents;
  const byId = new Map(roles.map((role) => [role.id, role]));
  const open = new Set<string>();
  for (const id of selected) {
    let parent = byId.get(id)?.parentId;
    while (parent && !open.has(parent)) {
      open.add(parent);
      parent = byId.get(parent)?.parentId;
    }
  }
  return open;
}

/** Every function under `id`, at any depth. */
export function descendantIds(
  roles: readonly BusinessRole[],
  id: string,
): Set<string> {
  const children = new Map<string, string[]>();
  for (const role of roles)
    if (role.parentId)
      children.set(role.parentId, [
        ...(children.get(role.parentId) ?? []),
        role.id,
      ]);
  const found = new Set<string>();
  const queue = [...(children.get(id) ?? [])];
  while (queue.length) {
    const next = queue.shift() as string;
    if (next === id || found.has(next)) continue;
    found.add(next);
    queue.push(...(children.get(next) ?? []));
  }
  return found;
}

/**
 * Whether `id` may be placed under `parentId` (null: the top level). Refused: a function
 * under itself or one of its descendants (the server's ROLE_CYCLE), an unknown target,
 * and a move that changes nothing.
 */
export function canMoveFunction(
  roles: readonly BusinessRole[],
  id: string,
  parentId: string | null,
): boolean {
  const role = roles.find((r) => r.id === id);
  if (!role) return false;
  if ((role.parentId ?? null) === parentId) return false;
  if (parentId === null) return true;
  if (parentId === id || !roles.some((r) => r.id === parentId)) return false;
  return !descendantIds(roles, id).has(parentId);
}

/** The functions once `id` is under `parentId`: the optimistic state of a move. */
export function moveFunction(
  roles: readonly BusinessRole[],
  id: string,
  parentId: string | null,
): BusinessRole[] {
  return roles.map((role) => (role.id === id ? { ...role, parentId } : role));
}

/** Possible parents of `id` for the panel's choice, in tree order with their depth. */
export function parentChoices(
  roles: readonly BusinessRole[],
  id: string | null,
): { role: BusinessRole; depth: number }[] {
  const excluded = id ? descendantIds(roles, id).add(id) : new Set<string>();
  const all = new Set(roles.map((role) => role.id));
  return functionRows(functionTree(roles), all)
    .filter((row) => !excluded.has(row.role.id))
    .map((row) => ({ role: row.role, depth: row.depth }));
}

/** Direct children of each function. */
export function childCounts(
  roles: readonly BusinessRole[],
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const role of roles)
    if (role.parentId)
      counts.set(role.parentId, (counts.get(role.parentId) ?? 0) + 1);
  return counts;
}

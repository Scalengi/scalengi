// Builds config/demo/industrial.<locale>.json from catalogs.mjs, inventory.mjs,
// organization.mjs (functions) and responsibilities.mjs (RACI, links between processes).
// Diagrams are drawn with the Modeling package itself, then checked against its rules.
// Usage: node tools/demo/generate.mjs [--check]
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  addNode,
  addPartition,
  connectNodes,
  createDocument,
  createRegistryFromLibraries,
  moveNode,
  partitions,
  renameNode,
  resizeContainer,
  resizeNode,
  resizePartition,
  semanticIssues,
  validateDocument,
} from "@scalengi/modeling/core";
import { bundledLibraries } from "@scalengi/modeling/libraries";
import { catalogs } from "./catalogs.mjs";
import { inventory } from "./inventory.mjs";
import { functions } from "./organization.mjs";
import { responsibilities } from "./responsibilities.mjs";
import {
  accessRoles,
  approval,
  attributeGroups,
  catalogInventories,
  favorites,
  feedback,
  grants,
  restrictedInventories,
  versions,
} from "./governance.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../../../..");
const output = resolve(root, "config/demo");
const metamodel = JSON.parse(
  readFileSync(resolve(root, "config/metamodels/enterprise-v4.json"), "utf8"),
);
const registry = createRegistryFromLibraries(bundledLibraries);
const locales = ["fr", "en", "es", "de"];

/** Stable RFC 4122 v5 identifiers, so regenerating gives the same files. */
const NAMESPACE = Buffer.from("6f1d3c52a0b94e8c9d2f7a41c3e5b812", "hex");
function uuid(name) {
  const hash = createHash("sha1").update(NAMESPACE).update(name).digest();
  hash[6] = (hash[6] & 0x0f) | 0x50;
  hash[8] = (hash[8] & 0x3f) | 0x80;
  const hex = hash.subarray(0, 16).toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
const text = (value, index) => (Array.isArray(value) ? value[index] : value);

const LANE = 170;
const COLUMN = 190;
function bpmn(spec, title, index) {
  let doc = createDocument(title);
  doc = addNode(
    doc,
    registry,
    "bpmn:pool",
    { x: 0, y: 0 },
    text(spec.pool, index),
  );
  const pool = doc.nodes[0].id;
  spec.lanes.forEach(() => {
    doc = addPartition(doc, registry, pool);
  });
  const columns = Math.max(...spec.nodes.map((n) => n[4])) + 1;
  doc = resizeContainer(doc, registry, pool, {
    width: 96 + 32 + 40 + columns * COLUMN,
    height: spec.lanes.length * LANE,
  });
  let lanes = partitions(doc, registry, pool);
  lanes.forEach((lane, i) => {
    doc = renameNode(doc, lane.id, text(spec.lanes[i], index));
    doc = resizePartition(doc, registry, lane.id, LANE);
  });
  lanes = partitions(doc, registry, pool);
  const ids = { pool };
  lanes.forEach((lane, i) => (ids[`lane:${i}`] = lane.id));
  for (const [key, shape, label, laneIndex, column, extra] of spec.nodes) {
    const lane = lanes[laneIndex];
    const x = lane.position.x + 32 + 40 + column * COLUMN;
    doc = addNode(
      doc,
      registry,
      shape,
      { x, y: lane.position.y + 20 },
      text(label, index),
    );
    const node = doc.nodes.at(-1);
    if (node.parentId !== lane.id)
      throw new Error(`${title}: ${key} outside its lane`);
    const width = 140;
    doc = moveNode(doc, node.id, {
      x: x + (width - node.size.width) / 2,
      y: lane.position.y + (LANE - node.size.height) / 2,
    });
    ids[key] = node.id;
    // Optional: move the text of an event or a gateway away from a flow, and give
    // a short documentation, shown in the element record and the presentation.
    if (extra)
      doc = {
        ...doc,
        nodes: doc.nodes.map((n) =>
          n.id !== node.id
            ? n
            : {
                ...n,
                ...(extra.labelOffset
                  ? { labelOffset: extra.labelOffset }
                  : {}),
                ...(extra.doc
                  ? {
                      properties: {
                        ...n.properties,
                        "bpmn:documentation": text(extra.doc, index),
                      },
                    }
                  : {}),
              },
        ),
      };
  }
  return {
    doc: connect(
      doc,
      ids,
      spec.flows.map(([a, b, label, ports]) => [a, b, null, label, ports]),
      index,
      title,
    ),
    ids,
  };
}

/** Flowchart symbols are drawn small by default: give them room for a sentence, centred on x. */
const FLOWCHART = {
  "flowchart:terminal": { width: 180, height: 56 },
  "flowchart:decision": { width: 180, height: 110 },
  "flowchart:process": { width: 180, height: 72 },
  "flowchart:document": { width: 180, height: 72 },
};
function graph(spec, title, index) {
  let doc = createDocument(title);
  const ids = {};
  for (const [key, shape, label, x, y] of spec.nodes) {
    const size = FLOWCHART[shape];
    doc = addNode(
      doc,
      registry,
      shape,
      { x: size ? x - size.width / 2 : x, y },
      text(label, index),
    );
    ids[key] = doc.nodes.at(-1).id;
    if (size) doc = resizeNode(doc, ids[key], size);
  }
  return { doc: connect(doc, ids, spec.edges, index, title, true), ids };
}

/** Same sides as the editor picks for associations: vertical links leave from the bottom. */
function sides(doc, a, b) {
  const find = (id) => doc.nodes.find((n) => n.id === id);
  const [p, q] = [find(a), find(b)];
  const dx =
    q.position.x + q.size.width / 2 - (p.position.x + p.size.width / 2);
  const dy =
    q.position.y + q.size.height / 2 - (p.position.y + p.size.height / 2);
  if (Math.abs(dy) >= Math.abs(dx))
    return dy >= 0 ? ["bottom", "top"] : ["top", "bottom"];
  return dx >= 0 ? ["right", "left"] : ["left", "right"];
}

function connect(doc, ids, edges, index, title, ports = false) {
  // A BPMN flow may name its sides ([source, target]) to keep the routes readable.
  for (const [a, b, properties, label, fixed] of edges) {
    if (!ids[a] || !ids[b])
      throw new Error(`${title}: unknown edge ${a} → ${b}`);
    doc = connectNodes(
      doc,
      ids[a],
      ids[b],
      ...(fixed ?? (ports ? sides(doc, ids[a], ids[b]) : [])),
    );
    const edge = doc.edges.at(-1);
    if (edge.sourceNodeId !== ids[a] || edge.targetNodeId !== ids[b])
      throw new Error(`${title}: edge ${a} → ${b} refused`);
    doc.edges[doc.edges.length - 1] = {
      ...edge,
      label: label ? text(label, index) : "",
      properties: { ...edge.properties, ...(properties ?? {}) },
    };
  }
  return doc;
}

/** Element ids made by the package are random: replace them with stable ones. */
function stable(doc, scope) {
  const map = new Map();
  [...doc.nodes, ...doc.edges].forEach((element, i) =>
    map.set(element.id, uuid(`${scope}#${i}`)),
  );
  const id = (value) => (value === undefined ? undefined : map.get(value));
  const document = {
    schemaVersion: 1,
    id: "demo",
    title: doc.title,
    nodes: doc.nodes.map((n) => ({
      ...n,
      id: id(n.id),
      ...(n.parentId ? { parentId: id(n.parentId) } : {}),
    })),
    edges: doc.edges.map((e) => ({
      ...e,
      id: id(e.id),
      sourceNodeId: id(e.sourceNodeId),
      targetNodeId: id(e.targetNodeId),
    })),
  };
  return { document, map };
}

function diagram(process, catalogKey, index) {
  if (!process.diagram) return null;
  const title = text(process.name, index);
  const draw = process.diagram.type === "bpmn" ? bpmn : graph;
  const drawn = draw(process.diagram, title, index);
  const { document: doc, map } = stable(
    drawn.doc,
    `${catalogKey}/${text(process.name, 0)}`,
  );
  validateDocument(doc, registry);
  const issues = [...(semanticIssues(doc, registry) ?? [])];
  if (issues.length) throw new Error(`${title}: ${JSON.stringify(issues)}`);
  const keys = Object.fromEntries(
    Object.entries(drawn.ids).map(([key, id]) => [key, map.get(id)]),
  );
  return { doc, keys };
}

const functionKeys = new Set();
for (const [key, , parent] of functions) {
  if (functionKeys.has(key)) throw new Error(`Duplicate function ${key}`);
  if (parent && !functionKeys.has(parent))
    throw new Error(`Function ${key}: parent ${parent} must come first`);
  functionKeys.add(key);
}
const processKeys = new Set(
  catalogs.flatMap((c) => c.processes.map((p) => `${c.key}/${p.name[0]}`)),
);
// A parent diagram is named by its French name in the same catalog and comes first.
for (const c of catalogs) {
  const seen = new Set();
  for (const p of c.processes) {
    if (p.parent && !seen.has(p.parent))
      throw new Error(
        `Process ${p.name[0]}: parent ${p.parent} must come first`,
      );
    seen.add(p.name[0]);
  }
}
for (const key of Object.keys(responsibilities))
  if (!processKeys.has(key)) throw new Error(`Unknown process ${key}`);
const RACI = ["executor", "supervisor", "improver", "viewer"];

/** Responsibilities and links of one process, on the stable ids of its diagram. */
function assignments(key, drawn) {
  const spec = responsibilities[key];
  if (!spec) return { responsibilities: [], links: [] };
  if (!drawn) throw new Error(`${key}: responsibilities without a diagram`);
  const rows = [];
  const seen = new Set();
  const element = (name) => {
    const id = drawn.keys[name];
    if (!id) throw new Error(`${key}: unknown element ${name}`);
    return id;
  };
  const add = (name, type, roles) => {
    if (!RACI.includes(type)) throw new Error(`${key}: unknown type ${type}`);
    for (const role of [roles].flat()) {
      if (!functionKeys.has(role))
        throw new Error(`${key}: unknown function ${role}`);
      const id = element(name);
      const unique = `${id}/${type}/${role}`;
      if (seen.has(unique)) throw new Error(`${key}: duplicate ${unique}`);
      seen.add(unique);
      rows.push({ elementId: id, type, function: role });
    }
  };
  (spec.lanes ?? []).forEach((role, i) => {
    if (role) add(`lane:${i}`, "executor", role);
  });
  for (const [type, roles] of Object.entries(spec.pool ?? {}))
    add("pool", type, roles);
  for (const [name, types] of Object.entries(spec.nodes ?? {}))
    for (const [type, roles] of Object.entries(types)) add(name, type, roles);
  const links = Object.entries(spec.links ?? {}).map(([name, target]) => {
    if (!processKeys.has(target))
      throw new Error(`${key}: unknown link target ${target}`);
    return { elementId: element(name), process: target };
  });
  for (const [name, targets] of Object.entries(spec.objects ?? {}))
    for (const target of [targets].flat()) {
      if (!known.has(target))
        throw new Error(`${key}: unknown inventory object ${target}`);
      const [inventoryName, object] = target.split("/");
      links.push({
        elementId: element(name),
        object: objectId(inventoryName, object),
      });
    }
  return { responsibilities: rows, links };
}

const definitions = Object.fromEntries(
  metamodel.definitions.map((d) => [
    {
      "e4627384-bf08-5011-81d0-8d5553ae7897": "objectives",
      "e2f3308e-88a6-5c76-87c0-45287f100f93": "platforms",
      "c4072f69-c46e-5d76-997f-39f0932748be": "initiatives",
      "ccbe185a-af41-510b-9fb6-ff91c3a142cd": "organizations",
      "c21e801f-9ef5-5cc1-9f63-abe48dc99290": "capabilities",
      "14c2555e-da3e-5da5-9151-d39f1c6bf2b5": "contexts",
      "ab0e5e56-0858-57b0-abd1-f4e571d94878": "data",
      "eb8b48f5-219a-5681-b58d-e1ccb869f2df": "applications",
      "7649f5e7-f589-5715-997a-28c99af7995e": "interfaces",
      "038f6e09-4b7e-510f-92a3-08c63c760567": "providers",
      "33c1f8ba-2a57-55cf-881f-8d47ef4bd52e": "components",
      "f6c5418f-8030-529a-a095-a05a552cb8fd": "categories",
    }[d.id],
    d,
  ]),
);
const inventoryOf = Object.fromEntries(
  Object.entries(definitions).map(([name, d]) => [d.id, name]),
);
const objectId = (inventoryName, key) =>
  uuid(`inventory/${inventoryName}/${key}`);
const known = new Set(inventory.map((item) => `${item.inventory}/${item.key}`));
if (known.size !== inventory.length) throw new Error("Duplicate inventory key");

/** The relations that start from a type: an object names its targets under their key. */
const relationsOf = (definition) =>
  metamodel.relations.filter((r) => r.sourceTypeId === definition.id);

function item(entry, index) {
  const definition = definitions[entry.inventory];
  if (!definition) throw new Error(`Unknown inventory ${entry.inventory}`);
  const values = {};
  for (const [key, raw] of Object.entries(entry.values)) {
    if (raw === undefined || raw === null) continue;
    const relation = relationsOf(definition).find((r) => r.key === key);
    const attribute = definition.attributes.find((a) => a.key === key);
    if (!relation && !attribute)
      throw new Error(
        `${entry.inventory}/${entry.key}: unknown attribute ${key}`,
      );
    if (relation && Array.isArray(raw) && raw.length === 0) continue;
    if (relation) {
      const target = inventoryOf[relation.targetTypeId];
      const ref = (k) => {
        if (!known.has(`${target}/${k}`))
          throw new Error(
            `${entry.inventory}/${entry.key}.${key}: unknown ${target}/${k}`,
          );
        return objectId(target, k);
      };
      if (relation.targetsPerSource === "single") {
        if (typeof raw !== "string")
          throw new Error(
            `${entry.inventory}/${entry.key}.${key}: single relation`,
          );
        values[key] = ref(raw);
      } else {
        if (!Array.isArray(raw))
          throw new Error(
            `${entry.inventory}/${entry.key}.${key}: multiple relation`,
          );
        values[key] = raw.map(ref);
      }
    } else if (attribute.type === "number") {
      values[key] = raw;
    } else if (attribute.type === "boolean") {
      values[key] = raw;
    } else if (attribute.type === "choice") {
      // The demo writes the French label; the stored value is the option id, same in every language.
      const label = text(raw, 0);
      const option = attribute.options.find((o) => o.label === label);
      if (!option || attribute.choiceCardinality !== "single")
        throw new Error(
          `${entry.inventory}/${entry.key}.${key}: unknown option ${label}`,
        );
      values[key] = option.id;
    } else if (attribute.type === "date") {
      if (typeof raw !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(raw))
        throw new Error(
          `${entry.inventory}/${entry.key}.${key}: date expected`,
        );
      values[key] = raw;
    } else if (attribute.type === "url") {
      if (typeof raw !== "string" || !/^https?:\/\/\S+$/.test(raw))
        throw new Error(`${entry.inventory}/${entry.key}.${key}: URL expected`);
      values[key] = raw;
    } else {
      const value = text(raw, index);
      if (typeof value !== "string")
        throw new Error(
          `${entry.inventory}/${entry.key}.${key}: text expected`,
        );
      values[key] = value;
    }
  }
  for (const attribute of definition.attributes)
    if (attribute.required && values[attribute.key] === undefined)
      throw new Error(
        `${entry.inventory}/${entry.key}: ${attribute.key} required`,
      );
  for (const relation of relationsOf(definition))
    if (relation.targetRequired && values[relation.key] === undefined)
      throw new Error(
        `${entry.inventory}/${entry.key}: ${relation.key} required`,
      );
  return {
    id: objectId(entry.inventory, entry.key),
    inventoryId: definition.id,
    values,
  };
}

// Governance: every key must name something the demo creates.
const catalogKeys = new Set(catalogs.map((c) => c.key));
// Core permissions, read from the Rust list the roles are checked against.
const PERMISSIONS = new Set(
  readFileSync(
    resolve(here, "../../rust/modules/authorization/repository.rs"),
    "utf8",
  )
    .match(/CORE_PERMISSIONS: &\[&str\] = &\[([^\]]*)\]/)[1]
    .match(/"[^"]+"/g)
    .map((value) => value.slice(1, -1)),
);
for (const role of accessRoles)
  for (const permission of role.permissions)
    if (!PERMISSIONS.has(permission))
      throw new Error(
        `Access role ${role.name[0]}: unknown permission ${permission}`,
      );
const must = (set, value, what) => {
  if (!set.has(value)) throw new Error(`Unknown ${what} ${value}`);
};
for (const [key, spec] of Object.entries(grants)) {
  must(catalogKeys, key, "catalog");
  const catalog = catalogs.find((c) => c.key === key);
  const categories = new Set(catalog.categories.map(([k]) => k));
  for (const [fn, level] of spec.catalog) {
    must(functionKeys, fn, "function");
    must(new Set(["view", "create_process", "manage"]), level, "catalog level");
  }
  for (const [category, fn, level] of spec.categories) {
    must(categories, category, `category of ${key}`);
    must(functionKeys, fn, "function");
    must(new Set(["view", "edit"]), level, "category level");
  }
  for (const [name, fn, level] of spec.processes) {
    must(processKeys, `${key}/${name}`, "process");
    must(functionKeys, fn, "function");
    must(new Set(["view", "edit"]), level, "diagram level");
  }
}
for (const [key, names] of Object.entries(catalogInventories)) {
  must(catalogKeys, key, "catalog");
  for (const name of names)
    must(new Set(Object.keys(definitions)), name, "inventory");
}
for (const [name, rows] of Object.entries(restrictedInventories)) {
  must(new Set(Object.keys(definitions)), name, "inventory");
  for (const [fn, level] of rows) {
    must(functionKeys, fn, "function");
    must(new Set(["view", "edit"]), level, "inventory level");
  }
}
for (const [name, groups] of Object.entries(attributeGroups)) {
  const keys = new Set(definitions[name].attributes.map((a) => a.key));
  const used = new Set();
  for (const [, , members] of groups)
    for (const member of members) {
      must(keys, member, `attribute of ${name}`);
      if (used.has(member)) throw new Error(`${name}.${member} in two groups`);
      used.add(member);
    }
}
for (const key of favorites) must(processKeys, key, "process");
for (const entry of feedback) must(processKeys, entry.process, "process");
for (const [key, steps] of Object.entries(versions)) {
  must(processKeys, key, "process");
  for (const [action] of steps)
    must(
      new Set(["publish", "capture", "archive", "describe"]),
      action,
      "version step",
    );
}

function build(locale) {
  const index = locales.indexOf(locale);
  return {
    key: "industrial",
    version: 1,
    organization: "Thermalis Industries",
    approval: {
      workflow: text(approval.workflow, index),
      step: text(approval.step, index),
    },
    accessRoles: accessRoles.map((role) => ({
      name: text(role.name, index),
      permissions: role.permissions,
    })),
    inventoryAccess: Object.entries(restrictedInventories).map(
      ([name, rows]) => ({
        inventoryId: definitions[name].id,
        grants: rows.map(([fn, permission]) => ({ function: fn, permission })),
      }),
    ),
    attributeGroups: Object.entries(attributeGroups).map(([name, groups]) => ({
      inventoryId: definitions[name].id,
      groups: groups.map(([key, label, keys]) => ({
        id: uuid(`group/${name}/${key}`),
        label: text(label, index),
        keys,
      })),
    })),
    functions: functions.map(([key, name, parent]) => ({
      key,
      name: text(name, index),
      parent: parent ?? null,
    })),
    catalogs: catalogs.map((catalog) => ({
      name: text(catalog.name, index),
      description: text(catalog.description, index),
      icon: catalog.icon,
      libraryKeys: catalog.libraryKeys,
      levelLabels: (catalog.levelLabels ?? []).map((name) => text(name, index)),
      showNumbering: catalog.showNumbering ?? false,
      inventoryIds: catalogInventories[catalog.key]
        ? catalogInventories[catalog.key].map((name) => definitions[name].id)
        : null,
      grants: {
        catalog: (grants[catalog.key]?.catalog ?? []).map(
          ([fn, permission]) => ({
            function: fn,
            permission,
          }),
        ),
        categories: (grants[catalog.key]?.categories ?? []).map(
          ([category, fn, permission]) => ({
            category,
            function: fn,
            permission,
          }),
        ),
      },
      categories: catalog.categories.map(([key, name, description]) => ({
        key,
        name: text(name, index),
        description: text(description, index),
      })),
      processes: catalog.processes.map((process) => {
        const key = `${catalog.key}/${text(process.name, 0)}`;
        const drawn = diagram(process, catalog.key, index);
        return {
          ref: key,
          name: text(process.name, index),
          description: text(process.description, index),
          category: process.category ?? null,
          parent: process.parent ? `${catalog.key}/${process.parent}` : null,
          status: process.status,
          document: drawn?.doc ?? null,
          ...assignments(key, drawn),
          grants: (grants[catalog.key]?.processes ?? [])
            .filter(([name]) => name === text(process.name, 0))
            .map(([, fn, permission]) => ({ function: fn, permission })),
          favorite: favorites.includes(key),
          feedback: feedback
            .filter((entry) => entry.process === key)
            .map((entry) => {
              const elementId =
                entry.element === null ? null : drawn?.keys[entry.element];
              if (elementId === undefined)
                throw new Error(`${key}: unknown element ${entry.element}`);
              return {
                elementId,
                content: text(entry.text, index),
                replies: entry.replies.map((reply) => text(reply, index)),
              };
            }),
          versions: (versions[key] ?? []).map(([action, value]) => ({
            action,
            text: value ? text(value, index) : "",
          })),
        };
      }),
    })),
    items: inventory.map((entry) => item(entry, index)),
  };
}

const check = process.argv.includes("--check");
mkdirSync(output, { recursive: true });
let stale = [];
for (const locale of locales) {
  const file = resolve(output, `industrial.${locale}.json`);
  const content = `${JSON.stringify(build(locale), null, 1)}\n`;
  if (check) {
    let current = "";
    try {
      current = readFileSync(file, "utf8");
    } catch {}
    if (current !== content) stale.push(file);
  } else writeFileSync(file, content);
}
if (stale.length) {
  console.error(
    `Demo data out of date, run node tools/demo/generate.mjs:\n${stale.join("\n")}`,
  );
  process.exit(1);
}
const sample = build("fr");
console.log(
  `${check ? "Checked" : "Wrote"} demo data: ${sample.catalogs.length} catalogs, ${sample.catalogs.reduce((n, c) => n + c.processes.length, 0)} processes, ${sample.catalogs.reduce((n, c) => n + c.processes.filter((p) => p.document).length, 0)} diagrams, ${sample.items.length} inventory objects, ${sample.functions.length} functions, ${sample.catalogs.reduce((n, c) => n + c.processes.reduce((m, p) => m + p.responsibilities.length, 0), 0)} responsibilities, ${sample.catalogs.reduce((n, c) => n + c.processes.reduce((m, p) => m + p.links.length, 0), 0)} links.`,
);

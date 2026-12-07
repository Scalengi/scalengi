import { format } from "prettier";
import { bundledLibraries } from "@scalengi/modeling/libraries";
import {
  createRegistryFromLibraries,
  addNode,
  addPartition,
  applyTransaction,
  semanticIssues,
  validateDocument,
} from "@scalengi/modeling/core";
import { createHash } from "node:crypto";
import { writeFile, readFile } from "node:fs/promises";
const registry = createRegistryFromLibraries(bundledLibraries);
const documentId = "11111111-1111-4111-8111-111111111111";
const transactionId = "22222222-2222-4222-8222-222222222222";
const base = {
  schemaVersion: 1,
  id: documentId,
  title: "Parité",
  nodes: [],
  edges: [],
};
let document = addNode(
  base,
  registry,
  "core:activity",
  { x: 1e-6, y: 10 },
  "n1",
);
document.nodes[0].properties = { "astral-😀": 0.000001, é: -0, int: 1 };
let count = 0;
function stableIds(doc) {
  return {
    ...doc,
    nodes: doc.nodes.map((n, i) => ({
      ...n,
      id: `n${i}`,
      ...(n.parentId
        ? { parentId: `n${doc.nodes.findIndex((p) => p.id === n.parentId)}` }
        : {}),
    })),
    edges: doc.edges.map((e, i) => ({ ...e, id: `e${i}` })),
  };
}
document = stableIds(document);
document.nodes[0].label = "";
const transactions = [];
const canonical = (v) =>
  v === null || typeof v !== "object"
    ? JSON.stringify(v)
    : Array.isArray(v)
      ? `[${v.map(canonical).join(",")}]`
      : `{${Object.keys(v)
          .sort()
          .map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`)
          .join(",")}}`;
function addCase(name, tx, revision = 1, doc = document) {
  let result;
  try {
    result = {
      expected: applyTransaction({ document: doc, revision }, tx, registry)
        .document,
    };
  } catch (e) {
    result = {
      error:
        e.name === "DiagramConflict"
          ? "MODELING_CONFLICT"
          : "INVALID_MODELING_TRANSACTION",
    };
  }
  transactions.push({
    name,
    document: doc,
    revision,
    transaction: tx,
    ...result,
    fingerprint: createHash("sha256").update(canonical(tx)).digest("hex"),
  });
}
const make = (mutations, baseRevision = 0) => ({
  protocolVersion: 1,
  id: transactionId,
  documentId,
  baseRevision,
  mutations,
});
const change = (path, before, after) => ({
  type: "set",
  kind: "node",
  id: "n0",
  path,
  before,
  after,
});
addCase(
  "field update from an older revision",
  make([
    change(
      ["label"],
      { exists: true, value: "" },
      { exists: true, value: "Edited" },
    ),
  ]),
);
addCase(
  "geometry with integer-equivalent numbers",
  make([
    change(
      ["position"],
      { exists: true, value: { x: 1e-6, y: 10.0 } },
      { exists: true, value: { x: 10, y: 20 } },
    ),
  ]),
);
addCase(
  "missing precondition",
  make([
    change(
      ["label"],
      { exists: true, value: "stale" },
      { exists: true, value: "Edited" },
    ),
  ]),
);
addCase(
  "future revision",
  make([{ type: "title", before: "Parité", after: "New" }], 3),
);
addCase(
  "unknown shape",
  make([
    change(
      ["shapeId"],
      { exists: true, value: "core:activity" },
      { exists: true, value: "invented" },
    ),
  ]),
);
addCase(
  "unsafe property path",
  make([
    change(
      ["properties", "__proto__"],
      { exists: false },
      { exists: true, value: "bad" },
    ),
  ]),
);
addCase(
  "style invalid",
  make([
    change(
      ["style", "fill"],
      { exists: false },
      { exists: true, value: "url(secret)" },
    ),
  ]),
);
addCase(
  "valid style",
  make([
    change(
      ["style", "fill"],
      { exists: false },
      { exists: true, value: "#AABBCC" },
    ),
  ]),
);
addCase(
  "duplicate mutation",
  make([
    change(
      ["label"],
      { exists: true, value: "" },
      { exists: true, value: "Edited" },
    ),
    change(
      ["label"],
      { exists: true, value: "" },
      { exists: true, value: "Edited" },
    ),
  ]),
);
addCase(
  "remove concurrently changed element",
  make([
    {
      type: "remove",
      kind: "node",
      element: { ...document.nodes[0], label: "Changed" },
    },
  ]),
);
addCase(
  "atomic failure",
  make([
    { type: "title", before: "Parité", after: "Changed" },
    change(
      ["label"],
      { exists: true, value: "old" },
      { exists: true, value: "Edited" },
    ),
  ]),
);
addCase(
  "add stable occurrence",
  make([
    {
      type: "add",
      kind: "node",
      element: { ...document.nodes[0], id: "second" },
    },
  ]),
);
addCase(
  "duplicate occurrence",
  make([{ type: "add", kind: "node", element: document.nodes[0] }]),
);
addCase(
  "style field removal",
  make([
    change(
      ["style", "fill"],
      { exists: true, value: "#aabbcc" },
      { exists: false },
    ),
  ]),
  1,
  {
    ...document,
    nodes: [{ ...document.nodes[0], style: { fill: "#aabbcc" } }],
  },
);
const semantic = [];
const definitions = bundledLibraries.flatMap((l) => l.shapes);
for (const family of ["bpmn:", "archimate:"]) {
  const shapes = definitions.filter((s) => s.id.startsWith(family));
  const sample = shapes.filter(
    (s) =>
      family === "bpmn:" ||
      /(Actor|Process|Event|Service|WorkPackage|ValueStream|Artifact|Function)$/.test(
        s.semanticType ?? "",
      ),
  );
  for (const a of sample)
    for (const b of sample) {
      if (count++ % 3 !== 0) continue;
      const nodes = [a, b].map((s, i) => ({
        id: `n${i}`,
        shapeId: s.id,
        label: "",
        position: { x: i * 200, y: 0 },
        size: { width: 140, height: 70 },
        properties: {},
      }));
      const properties =
        family === "archimate:"
          ? {
              "archimate:relationship":
                count % 4 === 0
                  ? "Unknown"
                  : count % 2 === 0
                    ? "Triggering"
                    : "Association",
            }
          : {
              "bpmn:default": count % 7 === 0,
              ...(count % 5 === 0 ? { "bpmn:condition": "x" } : {}),
            };
      const doc = {
        ...base,
        nodes,
        edges: [
          {
            id: "e",
            sourceNodeId: "n0",
            targetNodeId: count % 11 === 0 ? "n0" : "n1",
            kind: ["default", "sequence", "message"][count % 3],
            label: "",
            properties,
          },
        ],
      };
      semantic.push({
        document: doc,
        issues: semanticIssues(doc, registry)
          .map((i) => `${i.code}:${i.elementId}`)
          .sort(),
      });
    }
}
// Expanded sub-processes: a sequence flow stays inside its scope.
{
  let doc = addNode(base, registry, "bpmn:pool", { x: 0, y: 0 }, "");
  doc = addNode(doc, registry, "bpmn:expanded-sub-process", { x: 120, y: 40 });
  doc = addNode(doc, registry, "bpmn:task", { x: 140, y: 80 });
  doc = addNode(doc, registry, "bpmn:task", { x: 140, y: 160 });
  doc = addNode(doc, registry, "bpmn:end-event", { x: 600, y: 100 });
  doc = stableIds(doc);
  for (const [source, target, kind] of [
    ["n2", "n3", "default"],
    ["n2", "n4", "default"],
    ["n2", "n4", "sequence"],
    ["n1", "n4", "default"],
    ["n1", "n2", "sequence"],
  ]) {
    const document = {
      ...doc,
      edges: [
        {
          id: "e",
          sourceNodeId: source,
          targetNodeId: target,
          kind,
          label: "",
          properties: {},
        },
      ],
    };
    semantic.push({
      document,
      issues: semanticIssues(document, registry)
        .map((i) => `${i.code}:${i.elementId}`)
        .sort(),
    });
  }
}
// New pack constraints use the same issue keys in TypeScript and Rust.
for (const family of ["organization", "capabilities", "sipoc", "c4"]) {
  const shapes = [...registry.values()].filter((shape) =>
    shape.id.startsWith(family + ":"),
  );
  for (const source of shapes)
    for (const target of shapes) {
      for (const kind of [
        "default",
        "unknown",
        ...(source.relations ?? []).map((relation) => relation.id),
      ]) {
        const document = {
          ...base,
          nodes: [source, target].map((shape, index) => ({
            id: `p${index}`,
            shapeId: shape.id,
            label: "",
            position: { x: index * 240, y: 0 },
            size: shape.defaultSize,
            properties: {},
          })),
          edges: [
            {
              id: "p-edge",
              sourceNodeId: "p0",
              targetNodeId: "p1",
              kind,
              label: "",
              properties: {},
            },
          ],
        };
        semantic.push({
          document,
          issues: semanticIssues(document, registry)
            .map((issue) => `${issue.code}:${issue.elementId}`)
            .sort(),
        });
      }
    }
  const shape = shapes.find((shape) =>
    shape.relations?.some((relation) => relation.acyclic),
  );
  if (shape) {
    const document = {
      ...base,
      nodes: [0, 1].map((index) => ({
        id: `p${index}`,
        shapeId: shape.id,
        label: "",
        position: { x: index * 240, y: 0 },
        size: shape.defaultSize,
        properties: {},
      })),
      edges: [0, 1].map((index) => ({
        id: `p-edge-${index}`,
        sourceNodeId: `p${index}`,
        targetNodeId: `p${1 - index}`,
        kind: "default",
        label: "",
        properties: {},
      })),
    };
    semantic.push({
      document,
      issues: semanticIssues(document, registry)
        .map((issue) => `${issue.code}:${issue.elementId}`)
        .sort(),
    });
  }
}
// Alpha.24: GRAFCET (IEC 60848) and UML 2.5.1 rules, mirrored in notation_rules.rs.
{
  const shapeNode = (id, shapeId, label = "", properties = {}, parentId) => ({
    id,
    shapeId,
    label,
    position: { x: 0, y: 0 },
    size: registry.get(shapeId).defaultSize,
    properties,
    ...(parentId ? { parentId } : {}),
  });
  const link = (id, sourceNodeId, targetNodeId, properties = {}) => ({
    id,
    sourceNodeId,
    targetNodeId,
    kind: "default",
    label: "",
    properties,
  });
  const push = (nodes, edges) => {
    const doc = { ...base, nodes, edges };
    semantic.push({
      document: doc,
      issues: semanticIssues(doc, registry)
        .map((i) => `${i.code}:${i.elementId}`)
        .sort(),
    });
  };
  const ids = (prefix) =>
    [...registry.values()]
      .filter((shape) => shape.id.startsWith(prefix) && !shape.container)
      .map((shape) => shape.id);
  // Every GRAFCET link between two kinds of occurrence.
  for (const a of ids("grafcet:"))
    for (const b of ids("grafcet:"))
      push(
        [shapeNode("a", a, "1"), shapeNode("b", b, "2")],
        [link("e", "a", "b")],
      );
  // Junctions, source/sink transitions, shared actions and duplicated names.
  for (const junction of ["grafcet:or-junction", "grafcet:and-junction"]) {
    push(
      [
        shapeNode("s1", "grafcet:step", "1"),
        shapeNode("s2", "grafcet:step", "2"),
        shapeNode("j", junction),
        shapeNode("t", "grafcet:transition", "", { "grafcet:number": 1 }),
      ],
      [link("e1", "s1", "j"), link("e2", "s2", "j"), link("e3", "j", "t")],
    );
    push(
      [
        shapeNode("t1", "grafcet:transition", "", { "grafcet:number": "1" }),
        shapeNode("t2", "grafcet:transition", "", { "grafcet:number": 2 }),
        shapeNode("j", junction),
        shapeNode("s", "grafcet:step", "3"),
      ],
      [link("e1", "t1", "j"), link("e2", "t2", "j"), link("e3", "j", "s")],
    );
    push(
      [
        shapeNode("s1", "grafcet:step", "1"),
        shapeNode("t1", "grafcet:transition"),
        shapeNode("j", junction),
        shapeNode("s2", "grafcet:step", "2"),
      ],
      [link("e1", "s1", "j"), link("e2", "t1", "j"), link("e3", "j", "s2")],
    );
  }
  push(
    [
      shapeNode("s1", "grafcet:step", " 1 "),
      shapeNode("s2", "grafcet:initial-step", "1"),
      shapeNode("s3", "grafcet:macro-step", ""),
      shapeNode("t1", "grafcet:transition", "", { "grafcet:number": 4 }),
      shapeNode("t2", "grafcet:source-transition", "", {
        "grafcet:number": "4 ",
      }),
      shapeNode("t3", "grafcet:sink-transition", "", {
        "grafcet:number": true,
      }),
      shapeNode("a", "grafcet:action", "Moteur"),
      shapeNode("p1", "grafcet:partial-grafcet", "G1"),
      shapeNode("p2", "grafcet:partial-grafcet", "G1"),
    ],
    [
      link("e1", "s1", "t2"),
      link("e2", "t3", "s2"),
      link("e3", "s1", "a"),
      link("e4", "s2", "a"),
      link("e5", "s3", "t1"),
    ],
  );
  // Every UML relationship between every pair of UML shapes.
  const relationships = [
    undefined,
    "Association",
    "Aggregation",
    "Composition",
    "Generalization",
    "Realization",
    "Dependency",
    "Usage",
    "Unknown",
    7,
  ];
  for (const a of ids("uml:"))
    for (const b of ids("uml:"))
      for (const relationship of relationships)
        push(
          [shapeNode("a", a, "A"), shapeNode("b", b, "B")],
          [
            link(
              "e",
              "a",
              "b",
              relationship === undefined
                ? {}
                : { "uml:relationship": relationship },
            ),
          ],
        );
  // Multiplicities and role names on association ends.
  const multiplicities = [
    "1",
    "0..1",
    "*",
    "1..*",
    " 2 .. 5 ",
    "5..2",
    "1..2..3",
    "a",
    "-1",
    "0123456789",
    "1\u00a0..\u00a0*",
    "..",
    "1..",
    "*..*",
    "",
    " ",
  ];
  const roles = [
    "owner",
    "+owner",
    "- owner",
    "/total",
    "+/total",
    "# a b",
    "a  b",
    "a:b",
    "static x",
    "x()",
    "",
    "+",
    "/",
    "~é",
    "\ufeffname",
  ];
  multiplicities.forEach((m, i) =>
    push(
      [shapeNode("a", "uml:class", "A"), shapeNode("b", "uml:class", "B")],
      [
        link("e", "a", "b", {
          "uml:sourceMultiplicity": m,
          "uml:targetRole": roles[i % roles.length],
        }),
      ],
    ),
  );
  roles.forEach((r) =>
    push(
      [shapeNode("a", "uml:class", "A"), shapeNode("b", "uml:class", "B")],
      [
        link("e", "a", "b", {
          "uml:sourceRole": r,
          "uml:targetMultiplicity": 3,
        }),
      ],
    ),
  );
  // Attribute, operation and literal notation.
  const attributes = [
    "name",
    "+ name : String",
    "-count : Integer [0..1] = 0",
    "/total : Real",
    "static + id : UUID {readOnly}",
    "abstract x",
    "x : ",
    "x [1]",
    "x [1",
    "x : List<A, B>",
    "x = ",
    ": T",
    "a b : T",
    "x : T = f(1, 2)",
    "x : [T]",
    "#x:T[*]",
    "x : T {ordered, unique}",
    "x{",
    "x : T = 1 = 2",
    "",
  ];
  const operations = [
    "run()",
    "+ run(in a : Integer, out b : String [0..*]) : Boolean",
    "static abstract make() : T [1..*]",
    "f(",
    "f() =",
    "f() : T = 1",
    "f(a b)",
    "f(inout x : T = 3)",
    "f(a,)",
    "(x)",
    "f(g(h)) : T",
    "f() {query}",
    "f() : ",
    "input(x)",
    "f(in)",
    "f()x",
  ];
  const literals = ["RED", "DARK RED", "a:b", "x(y)", " ok "];
  const feature = (key, values) =>
    values.forEach((value) =>
      push([shapeNode("c", "uml:class", "C", { [key]: value })], []),
    );
  feature("uml:attributes", attributes);
  feature("uml:operations", operations);
  feature("uml:literals", literals);
  push(
    [
      shapeNode("c", "uml:class", "C", {
        "uml:attributes": attributes.join("\r\n"),
        "uml:operations": operations.slice(0, 3).join("\n"),
      }),
      shapeNode("e", "uml:enumeration", "E", { "uml:literals": 3 }),
    ],
    [],
  );
  // Associations must join classifiers: a package is not one.
  for (const relationship of [
    undefined,
    "Aggregation",
    "Composition",
    "Dependency",
  ])
    push(
      [
        shapeNode("p", "uml:package", "P"),
        shapeNode("a", "uml:class", "A", {}, "p"),
      ],
      [
        link(
          "e",
          "a",
          "p",
          relationship ? { "uml:relationship": relationship } : {},
        ),
      ],
    );
  // Generalization cycles, self generalization, comments and name clashes.
  const general = (id, from, to) =>
    link(id, from, to, { "uml:relationship": "Generalization" });
  push(
    ["a", "b", "c", "d"].map((id) =>
      shapeNode(id, "uml:class", id.toUpperCase()),
    ),
    [
      general("e1", "a", "b"),
      general("e2", "b", "c"),
      general("e3", "c", "a"),
      general("e4", "d", "d"),
    ],
  );
  push(
    [
      shapeNode("p", "uml:package", "P"),
      shapeNode("a", "uml:class", "Same", {}, "p"),
      shapeNode("b", "uml:interface", " Same ", {}, "p"),
      shapeNode("c", "uml:class", "Same", { "uml:elementId": "x" }),
      shapeNode("d", "uml:class", "Same", { "uml:elementId": "x" }),
      shapeNode("f", "uml:class", "Same", { "uml:elementId": 1 }),
      shapeNode("k1", "uml:comment", "note"),
      shapeNode("k2", "uml:comment", "note"),
    ],
    [
      link("e1", "k1", "k2"),
      link("e2", "k1", "a", { "uml:relationship": "Bad" }),
    ],
  );
}
let pool = addNode(base, registry, "bpmn:pool", { x: 0, y: 0 }, "");
pool = addPartition(pool, registry, pool.nodes[0].id);
pool = stableIds(pool);
// Vertical pool: lanes side by side, same document fields.
let vertical = addNode(base, registry, "bpmn:pool", { x: 0, y: 0 }, "");
vertical.nodes[0].properties = { "bpmn:isHorizontal": false };
vertical = addPartition(vertical, registry, vertical.nodes[0].id);
vertical = addPartition(vertical, registry, vertical.nodes[0].id);
vertical = stableIds(vertical);
const valid = [base, document, pool, vertical];
for (const doc of valid) validateDocument(doc, registry);
const output = await format(JSON.stringify({ transactions, semantic, valid }), {
  parser: "json",
});
const path = new URL("../protocol/native-fixtures.json", import.meta.url);
if (process.argv.includes("--check")) {
  if ((await readFile(path, "utf8")) !== output)
    throw new Error("Native fixture drift");
} else await writeFile(path, output);
console.log(
  `Native package: ${transactions.length} transaction cases, ${semantic.length} semantic cases, ${valid.length} documents`,
);

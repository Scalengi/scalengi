import { beforeAll, afterAll, it, expect } from "vitest";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { createApp } from "../rust-app.js";
import { createDatabase } from "../support/database.js";
import { FixtureIdentityError } from "../support/identity.js";
// Demo data is opt-in at organization creation and only reaches that organization.
const database = createDatabase(process.env["TEST_DATABASE_URL"]!);
const admin = new pg.Pool({
  connectionString: process.env["TEST_ADMIN_DATABASE_URL"]!,
});
const users = ["owner", "other"].map((name) => ({
  user: {
    id: randomUUID(),
    email: `${randomUUID()}@scalengi.invalid`,
    displayName: name,
    isActive: true as const,
  },
  csrfToken: randomUUID(),
  installationProfile: "standard" as const,
}));
const app = await createApp(
  {},
  {
    database,
    origin: "http://localhost",
    identity: {
      async session(cookie: string) {
        const user = users.find(
          (u) => cookie === `scalengi_session=${u.user.id}`,
        );
        if (!user) throw new FixtureIdentityError(401, "UNAUTHORIZED");
        return user;
      },
    },
  },
);
const organizations: string[] = [];
async function request(
  path: string,
  method = "GET",
  payload?: unknown,
  organization = "",
  user = users[0]!,
) {
  const response = await app.inject({
    url: "/api/v1" + path,
    method,
    headers: {
      cookie: `scalengi_session=${user.user.id}`,
      origin: "http://localhost",
      "x-csrf-token": user.csrfToken,
      ...(organization ? { "x-organization-id": organization } : {}),
    },
    ...(payload === undefined ? {} : { payload }),
  });
  expect(response.statusCode, `${path}: ${response.body}`).toBe(200);
  return response.json();
}
async function create(body: Record<string, unknown>, user = users[0]!) {
  const id = (await request("/organizations", "POST", body, "", user))
    .id as string;
  organizations.push(id);
  return id;
}
beforeAll(async () => {
  await database.ready();
  for (const user of users)
    await request("/workspace", "GET", undefined, "", user);
});
afterAll(async () => {
  await app.close();
  await database.close();
  // The demo fills many tables (versions, feedback, rights…): delete every row of
  // these organizations, retrying until foreign keys no longer hold any back.
  const { rows: tables } = await admin.query(
    "SELECT c.table_name FROM information_schema.columns c JOIN information_schema.tables t USING (table_schema, table_name) WHERE c.table_schema='public' AND c.column_name='org_id' AND t.table_type='BASE TABLE'",
  );
  let pending = tables.map((t: { table_name: string }) => t.table_name);
  for (let pass = 0; pending.length && pass < 20; pass++) {
    const failed: string[] = [];
    for (const table of pending)
      await admin
        .query(`DELETE FROM ${table} WHERE org_id=ANY($1::uuid[])`, [
          organizations,
        ])
        .catch(() => failed.push(table));
    pending = failed;
  }
  expect(pending).toEqual([]);
  await admin.query("DELETE FROM organizations WHERE id=ANY($1::uuid[])", [
    organizations,
  ]);
  await admin.query("DELETE FROM accounts WHERE id=ANY($1::uuid[])", [
    users.map((u) => u.user.id),
  ]);
  await admin.end();
});

it("fills a new organization with catalogs, diagrams and connected inventory objects", async () => {
  const org = await create({ name: "Démo industrielle", demo: true });
  const catalogs = (await request("/catalogs", "GET", undefined, org))
    .catalogs as Array<{
    id: string;
    name: string;
    libraryKeys: string[];
    processCount: number;
  }>;
  expect(catalogs.map((c) => [c.name, c.libraryKeys]).sort()).toEqual(
    [
      ["Architecture du SI", ["archimate", "c4", "capabilities"]],
      ["Espace libre", []],
      ["Processus métier", ["bpmn"]],
      ["Procédures et modes opératoires", ["diagram", "sipoc"]],
    ].sort(),
  );
  const bpmn = catalogs.find((c) => c.name === "Processus métier")!;
  const detail = await request(`/catalogs/${bpmn.id}`, "GET", undefined, org);
  expect(detail.categories).toHaveLength(3);
  // Eight modelled processes under a numbered APQC-style hierarchy.
  expect(detail.processes).toHaveLength(14);
  expect(detail.catalog.levelLabels).toEqual([
    "Catégorie",
    "Groupe de processus",
    "Processus",
    "Activité",
    "Tâche",
  ]);
  expect(detail.catalog.showNumbering).toBe(true);
  type Row = {
    id: string;
    name: string;
    parentId: string | null;
    categoryId: string | null;
  };
  const named = (name: string) =>
    (detail.processes as Row[]).find((p) => p.name === name)!;
  const order = named("Traiter une commande client");
  expect(order.categoryId).toBeTruthy();
  // Category → process group → process → activity.
  expect(named("Diagnostiquer la panne").parentId).toBe(
    named("Traiter une panne machine").id,
  );
  expect(named("Traiter une panne machine").parentId).toBe(
    named("Produire").id,
  );
  expect(named("Produire").parentId).toBe(
    named("Délivrer les produits aux clients").id,
  );
  expect(named("Délivrer les produits aux clients").parentId).toBeNull();
  const snapshot = await request(
    `/processes/${order.id}/document`,
    "GET",
    undefined,
    org,
  );
  expect(snapshot.revision).toBe(1);
  expect(snapshot.document.title).toBe("Traiter une commande client");
  const shapes = snapshot.document.nodes.map(
    (n: { shapeId: string }) => n.shapeId,
  );
  expect(shapes.filter((s: string) => s === "bpmn:lane")).toHaveLength(3);
  expect(shapes.every((s: string) => s.startsWith("bpmn:"))).toBe(true);
  expect(snapshot.document.edges.length).toBeGreaterThan(5);

  const { rows: diagrams } = await admin.query(
    "SELECT count(*)::int AS count FROM modeling_documents WHERE org_id=$1",
    [org],
  );
  expect(diagrams[0].count).toBe(17);
  const { rows: objects } = await admin.query(
    "SELECT d.name, count(o.id)::int AS count FROM inventory_definitions d LEFT JOIN inventory_objects o ON o.org_id=d.org_id AND o.inventory_id=d.id WHERE d.org_id=$1 GROUP BY d.name",
    [org],
  );
  expect(objects).toHaveLength(12);
  expect(objects.every((r: { count: number }) => r.count >= 5)).toBe(true);
  const { rows: relations } = await admin.query(
    "SELECT count(*)::int AS count FROM inventory_relations WHERE org_id=$1",
    [org],
  );
  expect(relations[0].count).toBeGreaterThan(400);

  // Functions, RACI on diagram elements and links between processes.
  const { rows: roles } = await admin.query(
    "SELECT name, parent_id FROM business_roles WHERE org_id=$1",
    [org],
  );
  expect(roles).toHaveLength(27);
  expect(roles.filter((r) => r.parent_id === null)).toHaveLength(1);
  const { rows: raci } = await admin.query(
    "SELECT p.name AS process, e.label AS element, e.type AS shape, r.responsibility_type AS type, b.name AS function FROM modeling_responsibilities r JOIN processes p ON p.org_id=r.org_id AND p.id=r.process_id JOIN modeling_elements e ON e.org_id=r.org_id AND e.document_id=r.process_id AND e.id=r.element_id JOIN business_roles b ON b.org_id=r.org_id AND b.id=r.role_id WHERE r.org_id=$1 AND r.subject_type='role'",
    [org],
  );
  // Kept light: a few badges per diagram, none on pools.
  expect(raci.length).toBe(38);
  expect(new Set(raci.map((r) => r.type))).toEqual(
    new Set(["executor", "supervisor", "improver", "viewer"]),
  );
  expect(raci.filter((r) => r.shape === "bpmn:pool")).toEqual([]);
  // Lane functions only where the lane names a role worth showing.
  expect(raci).toContainEqual(
    expect.objectContaining({
      process: "Traiter une panne machine",
      shape: "bpmn:lane",
      type: "executor",
    }),
  );
  const orders = raci.filter((r) => r.process === order.name);
  expect(orders.filter((r) => r.shape === "bpmn:lane")).toEqual([]);
  const matrix = await request(
    `/processes/${order.id}/responsibility-matrix`,
    "GET",
    undefined,
    org,
  );
  expect(matrix.assignments.length).toBe(orders.length);
  // The demo RACI names functions and keeps the default mode, both offered.
  expect(
    await request("/organization/responsibility-mode", "GET", undefined, org),
  ).toEqual({ mode: "both" });
  const { rows: links } = await admin.query(
    "SELECT s.name AS source, t.name AS target FROM modeling_process_links l JOIN processes s ON s.org_id=l.org_id AND s.id=l.process_id JOIN processes t ON t.org_id=l.org_id AND t.id=l.target_process_id WHERE l.org_id=$1",
    [org],
  );
  expect(links).toHaveLength(12);
  expect(links).toContainEqual({
    source: "Traiter une commande client",
    target: "Planifier et exécuter la production",
  });
  // Diagram elements stand for inventory objects.
  const { rows: objectLinks } = await admin.query(
    "SELECT p.name AS process, e.label AS element, o.values->>'name' AS object, o.inventory_id AS inventory, o.id FROM modeling_process_links l JOIN processes p ON p.org_id=l.org_id AND p.id=l.process_id JOIN modeling_elements e ON e.org_id=l.org_id AND e.document_id=l.process_id AND e.id=l.element_id JOIN inventory_objects o ON o.org_id=l.org_id AND o.id=l.target_object_id WHERE l.org_id=$1",
    [org],
  );
  // A few objects per diagram, mostly applications.
  expect(objectLinks).toHaveLength(31);
  const mes = objectLinks.find(
    (r) =>
      r.process === "Vue applicative de l’usine" &&
      r.element === "Opcenter MES",
  );
  expect(mes?.object).toBe("Siemens Opcenter Execution");
  const occurrences = await request(
    `/inventories/${mes.inventory}/objects/${mes.id}/occurrences`,
    "GET",
    undefined,
    org,
  );
  expect(
    occurrences.occurrences.map((o: { processName: string }) => o.processName),
  ).toEqual(
    expect.arrayContaining([
      "Contexte du MES (C4)",
      "Planifier et exécuter la production",
      "Vue applicative de l’usine",
    ]),
  );

  // Access roles, versions, field feedback and favourites of the demo.
  const { rows: accessRoles } = await admin.query(
    "SELECT name FROM access_roles WHERE org_id=$1",
    [org],
  );
  expect(accessRoles.map((r) => r.name)).toEqual(
    expect.arrayContaining([
      "Contributeur de catégorie",
      "Lecteur métier – objets liés",
      "Auditeur",
      "Administrateur de l’outil",
    ]),
  );
  const { rows: versions } = await admin.query(
    "SELECT p.name, v.number, v.status FROM process_versions v JOIN processes p ON p.org_id=v.org_id AND p.id=v.process_id WHERE v.org_id=$1",
    [org],
  );
  // Every diagram has a published version; one waits in the Processus métier circuit.
  expect(versions.length).toBeGreaterThan(17);
  expect(
    new Set(versions.filter((v) => v.status === "published").map((v) => v.name))
      .size,
  ).toBe(17);
  expect(versions.filter((v) => v.status === "review")).toEqual([
    { name: "Traiter une panne machine", number: 2, status: "review" },
  ]);
  const { rows: statuses } = await admin.query(
    "SELECT DISTINCT status FROM processes WHERE org_id=$1 AND name<>'Traiter une panne machine'",
    [org],
  );
  expect(statuses.map((r) => r.status)).toEqual(["active"]);
  expect(versions).toContainEqual({
    name: "Traiter une commande client",
    number: 2,
    status: "published",
  });
  expect(versions).toContainEqual({
    name: "Traiter une commande client",
    number: 1,
    status: "archived",
  });
  const { rows: social } = await admin.query(
    "SELECT (SELECT count(*)::int FROM feedback_threads WHERE org_id=$1) AS feedback, (SELECT count(*)::int FROM favorites WHERE org_id=$1) AS favorites",
    [org],
  );
  expect(social[0]).toEqual({ feedback: 5, favorites: 3 });
}, 30000);

it("follows the creator's language and leaves other organizations empty", async () => {
  const english = await create({ name: "Demo", demo: true, locale: "en" });
  const names = (
    (await request("/catalogs", "GET", undefined, english)).catalogs as Array<{
      name: string;
    }>
  ).map((c) => c.name);
  expect(names.sort()).toEqual(
    [
      "Business processes",
      "IT architecture",
      "Open space",
      "Procedures and work instructions",
    ].sort(),
  );
  const german = await create({ name: "Demo", demo: true, locale: "de" });
  expect(
    (
      (await request("/catalogs", "GET", undefined, german)).catalogs as Array<{
        name: string;
      }>
    )
      .map((c) => c.name)
      .sort(),
  ).toEqual(
    [
      "Freier Bereich",
      "Geschäftsprozesse",
      "IT-Architektur",
      "Verfahren und Arbeitsanweisungen",
    ].sort(),
  );
  const plain = await create({ name: "Sans démo" });
  expect(
    (await request("/catalogs", "GET", undefined, plain)).catalogs,
  ).toHaveLength(0);
  const { rows } = await admin.query(
    "SELECT count(*)::int AS count FROM inventory_objects WHERE org_id=$1",
    [plain],
  );
  expect(rows[0].count).toBe(0);
  // Demo data brings the metamodel it fills, even when "empty" was asked.
  const forced = await create(
    { name: "Démo sans modèle", demo: true, metamodel: "empty", locale: "es" },
    users[1]!,
  );
  const inventories = await request(
    "/inventories",
    "GET",
    undefined,
    forced,
    users[1]!,
  );
  expect(inventories.inventories).toHaveLength(12);
  expect(
    (
      await request("/catalogs", "GET", undefined, forced, users[1]!)
    ).catalogs.map((c: { name: string }) => c.name),
  ).toContain("Procesos de negocio");
}, 30000);

// The metamodel is optional; a new organization starts empty by default.
it("starts empty by default and installs the enterprise metamodel only when asked", async () => {
  const plain = await create({ name: "Départ vide" });
  expect(
    (await request("/inventories", "GET", undefined, plain)).inventories,
  ).toEqual([]);
  // The enterprise model stays available to add later from the settings.
  expect(
    (await request("/inventory/metamodel/default", "GET", undefined, plain))
      .availability,
  ).toBe("available");
  const enterprise = await create({
    name: "Départ entreprise",
    metamodel: "enterprise",
  });
  expect(
    (await request("/inventories", "GET", undefined, enterprise)).inventories,
  ).toHaveLength(12);
  expect(
    (await request("/catalogs", "GET", undefined, enterprise)).catalogs,
  ).toHaveLength(0);
  const { rows } = await admin.query(
    "SELECT count(*)::int AS count FROM inventory_objects WHERE org_id=$1",
    [enterprise],
  );
  expect(rows[0].count).toBe(0);
});

it("keeps every screen of an empty organization usable", async () => {
  const org = await create({ name: "Organisation vide", metamodel: "empty" });
  expect(
    (await request("/workspace")).organizations.some(
      (o: { id: string }) => o.id === org,
    ),
  ).toBe(true);
  await request("/overview", "GET", undefined, org);
  // A first list of its own, without any metamodel.
  const list = randomUUID();
  await request(
    `/inventories/${list}`,
    "PUT",
    {
      definition: {
        id: list,
        name: "Équipements de mesure",
        description: "",
        icon: "truck",
        color: "#64748b",
        attributes: [
          {
            id: randomUUID(),
            key: "title",
            label: "Nom",
            type: "text",
            required: true,
          },
        ],
      },
      expectedVersion: null,
    },
    org,
  );
  await request(
    `/inventories/${list}/objects/${randomUUID()}`,
    "PUT",
    { values: { title: "Banc de pesée" }, expectedVersion: null },
    org,
  );
  // Catalog, diagram and inventory pickers work with this single list.
  const catalog = (await request("/catalogs", "POST", { name: "Achats" }, org))
    .id as string;
  const process = (
    await request(
      `/catalogs/${catalog}/processes`,
      "POST",
      { name: "Commander" },
      org,
    )
  ).id as string;
  expect(
    (await request(`/catalogs/${catalog}`, "GET", undefined, org)).processes,
  ).toHaveLength(1);
  const scopes = await request(
    `/processes/${process}/link-scopes?targetType=inventory`,
    "GET",
    undefined,
    org,
  );
  expect(JSON.stringify(scopes)).toContain("Équipements de mesure");
  const targets = await request(
    `/processes/${process}/link-targets?targetType=inventory&search=Banc`,
    "GET",
    undefined,
    org,
  );
  expect(targets.targets.map((t: { label: string }) => t.label)).toEqual([
    "Banc de pesée",
  ]);
  // The enterprise model can still be added afterwards, next to a list whose name it does not use.
  const installed = await request(
    "/inventory/metamodel/default",
    "POST",
    {},
    org,
  );
  expect(installed.inventories).toHaveLength(13);
});

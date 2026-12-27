// Every operation of the API, tried by every kind of account. The operations come from
// protocol/routes.json and the bodies from the published contract, so a new operation is
// tried without anyone thinking of it: this test then fails until role-matrix.json says
// which roles it is open to.
import { beforeAll, afterAll, expect, it } from "vitest";
import pg from "pg";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createApp } from "../rust-app.js";
import { createDatabase } from "../support/database.js";
import type { IdentitySession } from "@scalengi/contracts";
import { circuitBody } from "../support/validation.js";
import { FixtureIdentityError } from "../support/identity.js";
const url = process.env["TEST_DATABASE_URL"];
const adminUrl = process.env["TEST_ADMIN_DATABASE_URL"];
if (!url || !adminUrl)
  throw new Error(
    "Integration tests require an isolated PostgreSQL installation",
  );
const database = createDatabase(url);
const admin = new pg.Pool({ connectionString: adminUrl });
const read = (path: string) =>
  JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));

/** From the weakest to the strongest. All of them hold every right on the open resources:
 * only their access role differs. */
const roles = ["none", "viewer", "member", "admin"] as const;
type Role = (typeof roles)[number];
const accounts = [
  "owner",
  ...roles,
  // The same roles without any right on the closed resources, to keep each request budget apart.
  "closedViewer",
  "closedMember",
  "suspended",
  "stranger",
  // Nobody signs in as these: one member is changed, one removed, one invited.
  "colleague",
  "leaver",
  "newcomer",
] as const;
type Account = (typeof accounts)[number];
const users = Object.fromEntries(
  accounts.map((name) => [
    name,
    {
      user: {
        id: randomUUID(),
        email: `${name.toLowerCase()}-${randomUUID()}@scalengi.invalid`,
        displayName: name,
        isActive: true,
      },
      csrfToken: randomUUID(),
      installationProfile: "standard",
    },
  ]),
) as unknown as Record<Account, IdentitySession>;
const origin = "http://localhost";
let address = 0;
const app = await createApp(
  { TRUSTED_PROXY_IPS: "127.0.0.1" },
  {
    database,
    origin,
    identity: {
      async ready() {},
      async session(cookie) {
        const value = Object.values(users).find(
          (u) => cookie === `scalengi_session=${u.user.id}`,
        );
        if (!value) throw new FixtureIdentityError(401, "UNAUTHORIZED");
        return value;
      },
      instanceAdmin: (session) => session.user.id === users.owner.user.id,
      async relay() {
        throw new Error("No identity relay in this isolated API fixture");
      },
      // The identity service owns this answer; the Core only asks after its own checks.
      admin: async () => ({
        status: 200,
        body: {
          users: Object.values(users).map(({ user }) => ({
            ...user,
            role: "user",
            authProvider: "local",
          })),
        },
      }),
    },
  },
);
let organization = "",
  elsewhere = "";
interface Call {
  user?: IdentitySession;
  org?: string;
  csrf?: string;
}
async function request(
  { user, org = organization, csrf = user?.csrfToken }: Call,
  path: string,
  method = "GET",
  body?: unknown,
) {
  return app.inject({
    url: path.startsWith("/api/") ? path : "/api/v1" + path,
    method,
    headers: {
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...(user ? { cookie: `scalengi_session=${user.user.id}` } : {}),
      origin,
      "x-forwarded-for": `198.19.${(++address >> 8) & 255}.${address & 255}`,
      ...(csrf ? { "x-csrf-token": csrf } : {}),
      ...(org ? { "x-organization-id": org } : {}),
    },
    ...(body === undefined ? {} : { payload: JSON.stringify(body) }),
  });
}
async function ok(
  user: IdentitySession,
  path: string,
  method = "GET",
  body?: unknown,
  org = organization,
) {
  const response = await request({ user, org }, path, method, body);
  expect(response.statusCode, `${method} ${path} ${response.body}`).toBe(200);
  return response.json();
}
interface Route {
  path: string;
  method: string;
  operation: string;
  kind: string;
  input?: string | null;
}
const routes = (read("../../protocol/routes.json") as Route[]).filter(
  (route) => route.kind === "workspace",
);
type Schema = {
  type?: string;
  format?: string;
  const?: unknown;
  enum?: unknown[];
  anyOf?: Schema[];
  oneOf?: Schema[];
  properties?: Record<string, Schema>;
  required?: string[];
  items?: Schema;
  minItems?: number;
  minimum?: number;
};
const schemas = (
  read("../../../../docs/contracts/core-openapi.json") as {
    components: { schemas: Record<string, Schema> };
  }
).components.schemas;
/** The smallest value a schema accepts. */
function sample(schema: Schema): unknown {
  if ("const" in schema) return schema.const;
  if (schema.enum) return schema.enum[0];
  const choice = schema.anyOf ?? schema.oneOf;
  if (choice)
    return choice.some((item) => item.type === "null")
      ? null
      : sample(choice[0]!);
  switch (schema.type) {
    case "object":
      return Object.fromEntries(
        (schema.required ?? []).map((key) => [
          key,
          sample(schema.properties?.[key] ?? {}),
        ]),
      );
    case "array":
      return Array.from({ length: schema.minItems ?? 0 }, () =>
        sample(schema.items ?? {}),
      );
    case "integer":
    case "number":
      return Math.max(schema.minimum ?? 1, 1);
    case "boolean":
      return false;
    default:
      return schema.format === "uuid" ? randomUUID() : "Essai";
  }
}
/** Path parameters and bodies that must name something real, by operation. */
type Target = { id?: string; child?: string; element?: string };
const targets: Record<string, Target> = {};
/** Saved under a new identifier each time: whoever saves one becomes its owner. */
const created: Record<string, () => Target> = {
  SaveFeedbackReport: () => ({ id: randomUUID() }),
  SaveInventoryListView: () => ({ child: randomUUID() }),
};
const bodies: Record<string, (target: Target) => unknown> = {};
const queries: Record<string, string> = {};
const families: Record<string, Target> = {};
function call(route: Route, override: Target = {}) {
  const family = route.path.split("/")[3] ?? "";
  const target = {
    ...families[family],
    ...targets[route.operation],
    ...created[route.operation]?.(),
    ...override,
  };
  const path =
    route.path
      .replace("{id}", target.id ?? "missing-id")
      .replace("{child}", target.child ?? "missing-child")
      .replace("{element}", encodeURIComponent(target.element ?? "missing")) +
    (queries[route.operation] ?? "");
  const schema = route.input ? schemas[route.input] : undefined;
  const body =
    bodies[route.operation]?.(target) ?? (schema ? sample(schema) : undefined);
  return { path, body, method: route.method.toUpperCase() };
}
async function insert(
  user: IdentitySession,
  path: string,
  body: unknown,
  method = "POST",
) {
  return (await ok(user, path, method, body)).id as string;
}
const one = async (sql: string, ...values: unknown[]) => {
  const { rows } = await admin.query(sql, [organization, ...values]);
  expect(rows, sql).not.toHaveLength(0);
  return rows[0];
};
const closed: Record<string, Target> = {};
beforeAll(async () => {
  await database.ready();
  const { owner } = users;
  for (const user of Object.values(users)) await ok(user, "/workspace");
  organization = await insert(owner, "/organizations", {
    name: "Matrice des droits",
    demo: true,
  });
  elsewhere = await insert(owner, "/organizations", { name: "Ailleurs" });
  const systemRoles: Record<string, string> = {};
  for (const item of (await ok(owner, "/access-roles")).roles as {
    id: string;
    systemKey: string | null;
  }[])
    if (item.systemKey) systemRoles[item.systemKey] = item.id;
  const accessRole = (name: string) =>
    insert(owner, "/access-roles", { name, permissions: [] });
  systemRoles["none"] = await accessRole("Aucun droit");
  const team = await insert(owner, "/roles", { name: "Équipe" });
  const join = (user: IdentitySession, key: string, roleIds: string[] = []) =>
    ok(owner, "/members", "POST", {
      email: user.user.email,
      role: key === "admin" ? "admin" : "member",
      ...(key === "admin" ? {} : { accessRoleId: systemRoles[key] }),
      roleIds,
    });
  for (const role of roles) await join(users[role], role, [team]);
  await join(users.closedViewer, "viewer");
  await join(users.closedMember, "member");
  await join(users.suspended, "member", [team]);
  await join(users.colleague, "viewer");
  await join(users.leaver, "viewer");
  await ok(owner, `/members/${users.suspended.user.id}/active`, "PUT", {
    active: false,
  });
  await ok(
    owner,
    "/members",
    "POST",
    { email: users.stranger.user.email, role: "admin" },
    elsewhere,
  );
  const colleague = users.colleague.user.id;
  const spare = (name: string) => `${name} à supprimer`;

  // Diagrams. The team manages one catalogue; nobody but the owner was given the other.
  const catalog = (name: string) =>
    insert(owner, "/catalogs", { name, description: "", libraryKeys: [] });
  const process = (into: string, name: string, more = {}) =>
    insert(owner, `/catalogs/${into}/processes`, {
      name,
      status: "active",
      ...more,
    });
  const category = (into: string, name: string) =>
    insert(owner, `/catalogs/${into}/categories`, { name });
  const publish = (id: string) =>
    ok(owner, `/processes/${id}/draft/publish`, "POST", {
      requestId: randomUUID(),
    });
  const share = (path: string, permission: string, who: object) =>
    ok(owner, path, "POST", { ...who, permission });
  const shareWithTeam = { userId: null, roleId: team };
  const shareWithColleague = { userId: colleague, roleId: null };
  // The open catalogue: one drawn and published diagram, taken from the demonstration.
  const open = await catalog("Ouvert");
  const model = await one(
    "SELECT document_id AS id FROM modeling_elements WHERE org_id=$1 AND kind='node' ORDER BY 1 LIMIT 1",
  );
  const { document } = await ok(owner, `/processes/${model.id}/document`);
  const drawing = await insert(owner, `/catalogs/${open}/processes/import`, {
    requestId: randomUUID(),
    name: "Diagramme ouvert",
    document,
  });
  await ok(owner, `/catalogs/${open}/processes/${drawing}`, "PUT", {
    name: "Diagramme ouvert",
    status: "active",
    version: 1,
  });
  await publish(drawing);
  const drawn = {
    id: drawing,
    element: document.nodes[0].id as string,
    version: (
      await one(
        "SELECT id FROM process_versions WHERE org_id=$1 AND process_id=$2",
        drawing,
      )
    ).id as string,
  };
  await share(`/catalogs/${open}/permissions`, "manage", shareWithTeam);
  await share(`/catalogs/${open}/permissions`, "view", shareWithColleague);
  await share(`/processes/${drawn.id}/permissions`, "view", shareWithColleague);
  const shelf = await category(open, "Rayon");
  await share(`/catalogs/${open}/category-permissions`, "view", {
    ...shareWithColleague,
    categoryId: shelf,
  });
  const shut = await catalog("Fermé");
  const secret = await process(shut, "Diagramme fermé");
  await publish(secret);
  const secretVersion = await one(
    "SELECT id FROM process_versions WHERE org_id=$1 AND process_id=$2",
    secret,
  );
  // Two catalogues where publishing waits for the owner's approval.
  const reviewed = await catalog("Avec approbation");
  await share(`/catalogs/${reviewed}/permissions`, "manage", shareWithTeam);
  const reviewedShut = await catalog("Fermé, avec approbation");
  for (const id of [reviewed, reviewedShut])
    await ok(
      owner,
      `/catalogs/${id}/validation`,
      "PUT",
      circuitBody({
        revision: (await ok(owner, `/catalogs/${id}/validation`)).revision,
        steps: [
          {
            name: "Accord",
            validators: [{ subjectType: "user", subjectId: owner.user.id }],
          },
        ],
        authorCanValidate: true,
      }),
    );
  const proposed = async (name: string, into = reviewed) => {
    const id = await process(into, name);
    await ok(owner, `/processes/${id}/draft/submit`, "POST", {
      requestId: randomUUID(),
    });
    return id;
  };
  await ok(owner, `/processes/${drawn.id}/public-shares`, "POST", {
    expiresInDays: 7,
  });

  // Inventories, one of them restricted.
  const { rows: filled } = await admin.query(
    `SELECT r.inventory_id AS id, min(r.source_id::text) AS object, max(o.id::text) AS other
     FROM inventory_relations r JOIN inventory_definitions i ON i.org_id=r.org_id AND i.id=r.inventory_id
     JOIN inventory_objects o ON o.org_id=r.org_id AND o.inventory_id=r.inventory_id AND o.id<>r.source_id
     WHERE r.org_id=$1 AND NOT i.restricted AND NOT i.links_only
       AND NOT EXISTS (SELECT 1 FROM inventory_sources s WHERE s.org_id=r.org_id AND s.inventory_id=i.id)
     GROUP BY 1 ORDER BY 1`,
    [organization],
  );
  const inventory = filled[0].id as string;
  const restricted = filled[1].id as string;
  await ok(owner, `/inventories/${restricted}/access`, "PUT", {
    restricted: true,
  });
  await share(
    `/inventories/${inventory}/permissions`,
    "view",
    shareWithColleague,
  );
  const object = await ok(
    owner,
    `/inventories/${inventory}/objects/${filled[0].object}`,
  );
  const linked = await one(
    `SELECT attribute_id AS "relationId", target_id AS "objectId" FROM inventory_relations
     WHERE org_id=$1 AND source_id=$2 ORDER BY 1,2 LIMIT 1`,
    object.id,
  );
  const definition = {
    id: randomUUID(),
    name: "Inventaire essayé",
    description: "",
    icon: "box",
    color: "#4f46e5",
    attributes: [
      {
        id: randomUUID(),
        key: "name",
        label: "Nom",
        type: "text",
        required: true,
      },
    ],
  };
  const unused = randomUUID();
  await ok(owner, `/inventories/${unused}`, "PUT", {
    definition: {
      ...definition,
      id: unused,
      name: spare("Inventaire"),
      attributes: [{ ...definition.attributes[0], id: randomUUID() }],
    },
    expectedVersion: null,
  });
  const source = {
    serviceUrl: "https://odata.invalid/service",
    authKind: "none",
    username: "",
    secret: null,
    entitySet: "Things",
    keyProperty: "Id",
  };
  const layers = await ok(owner, "/inventory/layers");
  const { relations } = await ok(owner, "/inventory/relations");
  const view = randomUUID();
  const viewBody = (name: string, expectedVersion: number | null = null) => ({
    name,
    visibility: "private",
    settings: {},
    expectedVersion,
  });
  await ok(
    users.viewer,
    `/inventories/${inventory}/list-views/${view}`,
    "PUT",
    viewBody(spare("Vue")),
  );

  // Feedback, tokens and roles.
  const comment = async (content: string, author = owner) => {
    const id = randomUUID();
    await ok(author, "/feedbacks", "POST", {
      id,
      processId: drawn.id,
      content,
    });
    return id;
  };
  const thread = await comment("Avis");
  const report = randomUUID();
  const reportBody = (name: string) => ({
    recipe: {
      schemaVersion: 2,
      source: "feedback",
      viewType: "verbatim-cloud",
      name,
      query: {},
    },
    visibility: "organization",
    expectedVersion: null,
  });
  await ok(owner, `/feedback-reports/${report}`, "PUT", reportBody("Analyse"));
  const ownReport = randomUUID();
  await ok(
    users.viewer,
    `/feedback-reports/${ownReport}`,
    "PUT",
    reportBody(spare("Analyse")),
  );
  const notice = randomUUID();
  await admin.query(
    `INSERT INTO notifications(id,org_id,kind,subject,title,permission,recipient_id)
     VALUES($1,$2,'matrix.notice','matrix','Essai','process.read',$3)`,
    [notice, organization, users.viewer.user.id],
  );
  const token = async (name: string, user: IdentitySession) => {
    await ok(user, "/odata/tokens", "POST", { name, expiresInDays: 30 });
    return (
      await one(
        "SELECT id FROM odata_feed_tokens WHERE org_id=$1 AND name=$2",
        name,
      )
    ).id as string;
  };
  const revoked = await token("Révoqué", users.viewer);
  await ok(users.viewer, `/odata/tokens/${revoked}`, "DELETE");

  families["catalogs"] = { id: open, child: drawn.id };
  families["processes"] = {
    id: drawn.id,
    child: drawn.version,
    element: drawn.element,
  };
  families["inventories"] = { id: inventory, child: object.id };
  families["members"] = { id: colleague };
  families["instance"] = { id: colleague };
  families["feedbacks"] = { id: thread, child: thread };
  families["feedback-reports"] = { id: report };
  families["notifications"] = { id: notice };
  families["roles"] = {
    id: await insert(owner, "/roles", { name: "Fonction" }),
  };
  families["access-roles"] = { id: await accessRole("Rôle") };
  Object.assign(closed, {
    catalogs: { id: shut, child: secret },
    processes: { id: secret, child: secretVersion.id, element: "x" },
    inventories: { id: restricted, child: filled[1].object },
  });
  // Something to decide on.
  const closedProposal = {
    id: await proposed("Proposition fermée", reviewedShut),
  };
  Object.assign(closed, {
    WithdrawProcessDraft: closedProposal,
    DecideProcessDraft: closedProposal,
  });
  Object.assign(targets, {
    UpdateCategory: { child: shelf },
    DeleteCategory: { child: await category(open, spare("Rayon")) },
    DeleteMember: { id: users.leaver.user.id },
    DeleteCatalog: {
      id: await catalog(spare("Catalogue")).then(async (id) => {
        await share(`/catalogs/${id}/permissions`, "manage", shareWithTeam);
        return id;
      }),
    },
    DeleteProcess: { child: await process(open, spare("Diagramme")) },
    DeletePermission: {
      child: (
        await one(
          "SELECT id FROM catalog_permissions WHERE org_id=$1 AND catalog_id=$2 AND user_id=$3",
          open,
          colleague,
        )
      ).id,
    },
    DeleteCategoryPermission: {
      child: (
        await one(
          "SELECT id FROM category_permissions WHERE org_id=$1 AND user_id=$2",
          colleague,
        )
      ).id,
    },
    DeleteProcessPermission: {
      child: (
        await one(
          "SELECT id FROM process_permissions WHERE org_id=$1 AND user_id=$2",
          colleague,
        )
      ).id,
    },
    DeleteInventoryPermission: {
      child: (
        await one(
          "SELECT id FROM inventory_permissions WHERE org_id=$1 AND user_id=$2",
          colleague,
        )
      ).id,
    },
    CreateDiagram: {
      id: await process(open, "Entrée simple", { diagram: false }),
    },
    ImportDiagram: {
      id: await process(open, "Entrée importée", { diagram: false }),
    },
    PublishProcessDraft: { id: await process(open, "À publier") },
    SubmitProcessDraft: { id: await process(reviewed, "À soumettre") },
    WithdrawProcessDraft: { id: await proposed("À retirer") },
    DecideProcessDraft: { id: await proposed("À décider") },
    RevokePublicShare: {
      child: (
        await one(
          "SELECT id FROM process_public_shares WHERE org_id=$1 AND process_id=$2",
          drawn.id,
        )
      ).id,
    },
    SaveInventory: { id: definition.id },
    DeleteInventory: { id: unused },
    DeleteInventoryObject: { child: filled[0].other },
    DeleteInventoryListView: { child: view },
    SaveInventoryRelation: { id: relations[0].id },
    CheckInventoryRelation: { id: relations[0].id },
    DeleteInventoryRelation: { id: relations[0].id },
    SaveInventoryLayer: { id: randomUUID() },
    DeleteInventoryLayer: { id: layers.layers[0].id },
    DeleteFeedbackMessage: await comment(spare("Avis"), users.viewer).then(
      (id) => ({ id, child: id }),
    ),
    DeleteFeedbackReport: { id: ownReport },
    RevokeOdataToken: { id: await token("Personnel", users.viewer) },
    DeleteOdataToken: { id: revoked },
    RevokeMemberOdataToken: { id: await token("Perdu", users.member) },
    DeleteRole: {
      id: await insert(owner, "/roles", { name: spare("Fonction") }),
    },
    DeleteAccessRole: { id: await accessRole(spare("Rôle")) },
  });
  const exported = await ok(owner, "/inventory/export");
  // What an answer adds to the values it was given is not sent back.
  const only = (schema: string, key: string, value: Record<string, unknown>) =>
    Object.fromEntries(
      Object.keys(schemas[schema]?.properties?.[key]?.properties ?? {})
        .filter((name) => name in value)
        .map((name) => [name, value[name]]),
    );
  const receipt = () => ({ requestId: randomUUID() });
  Object.assign(bodies, {
    SubmitProcessDraft: receipt,
    PublishProcessDraft: receipt,
    AddMember: () => ({
      email: users.newcomer.user.email,
      role: "member",
      accessRoleId: systemRoles["viewer"],
    }),
    ChangeMember: () => ({
      role: "member",
      accessRoleId: systemRoles["member"],
    }),
    SetMemberAuthentication: () => ({ authProvider: "local" }),
    UpdateRole: () => ({ name: "Fonction renommée" }),
    UpdateAccessRole: () => ({ name: "Rôle renommé", permissions: [] }),
    UpdateCategory: () => ({ name: "Rayon renommé" }),
    GrantPermission: () => ({ ...shareWithColleague, permission: "view" }),
    GrantCategoryPermission: () => ({
      ...shareWithColleague,
      categoryId: shelf,
      permission: "view",
    }),
    GrantProcessPermission: () => ({
      ...shareWithColleague,
      permission: "view",
    }),
    GrantInventoryPermission: () => ({
      ...shareWithColleague,
      permission: "view",
    }),
    ImportProcess: () => ({
      requestId: randomUUID(),
      name: "Importé",
      document,
    }),
    ImportDiagram: () => ({ document }),
    DecideProcessDraft: () => ({ action: "approve", stateVersion: 1 }),
    Commit: ({ id }: Target) => ({
      sessionId: randomUUID(),
      locks: [],
      transaction: {
        protocolVersion: 1,
        id: randomUUID(),
        documentId: id,
        baseRevision: 0,
        mutations: [{ type: "title", before: "a", after: "b" }],
      },
    }),
    SaveInventory: () => ({ definition, expectedVersion: null }),
    CheckInventoryConversion: () => ({
      definition: { ...definition, id: inventory },
      expectedVersion: 1,
    }),
    SaveInventoryRelation: () => ({
      relation: only("inventoryRelationSaveInput", "relation", relations[0]),
      expectedVersion: 1,
    }),
    CheckInventoryRelation: () => ({
      relation: only("inventoryRelationSaveInput", "relation", relations[0]),
      expectedVersion: 1,
    }),
    SaveInventorySource: () => ({
      ...source,
      schedule: "off",
      expectedVersion: null,
    }),
    DiscoverInventorySource: () => ({
      ...source,
      entitySet: undefined,
      keyProperty: undefined,
    }),
    PreviewInventorySource: () => source,
    BulkInventoryObjects: () => ({
      items: [{ id: filled[0].other, expectedVersion: 1 }],
      delete: true,
    }),
    SaveInventoryObject: () => ({
      values: object.values,
      expectedVersion: object.version,
    }),
    SaveInventoryListView: () => viewBody("Vue essayée"),
    ImportInventory: () => ({
      repository: exported.repository ?? exported,
      mode: "merge",
    }),
    ChangeInventoryObjectLinks: () => ({
      add: [],
      remove: [{ ...linked, direction: "forward" }],
    }),
    SaveInventoryLayer: () => ({ label: "Couche", expectedVersion: 1 }),
    SaveFeedbackReport: () => reportBody("Analyse essayée"),
    CreateFeedback: () => ({
      id: randomUUID(),
      processId: drawn.id,
      content: "Avis",
    }),
    ReplyFeedback: () => ({
      id: randomUUID(),
      parentId: thread,
      content: "Réponse",
    }),
    VoteFeedback: () => ({ vote: "up" }),
    SetOrganizationModule: () => ({ module: "feedback", enabled: true }),
    RecordViewAs: () => ({
      event: "start",
      accessRoleId: systemRoles["viewer"],
    }),
  });
}, 90000);
afterAll(async () => {
  await app.close();
  await database.close();
  const { rows: tables } = await admin.query(
    "SELECT c.table_name FROM information_schema.columns c JOIN information_schema.tables t USING (table_schema, table_name) WHERE c.table_schema='public' AND c.column_name='org_id' AND t.table_type='BASE TABLE'",
  );
  for (const org of [organization, elsewhere].filter(Boolean)) {
    let pending = tables.map((t: { table_name: string }) => t.table_name);
    for (let pass = 0; pending.length && pass < 20; pass++) {
      const failed: string[] = [];
      for (const table of pending)
        await admin
          .query(`DELETE FROM ${table} WHERE org_id=$1`, [org])
          .catch(() => failed.push(table));
      pending = failed;
    }
    await admin.query("DELETE FROM organizations WHERE id=$1", [org]);
  }
  await admin.query("DELETE FROM accounts WHERE id=ANY($1::uuid[])", [
    Object.values(users).map((u) => u.user.id),
  ]);
  await admin.end();
}, 90000);
/** The roles each operation is open to, on resources they all hold every right on. */
const expected = read("./role-matrix.json") as Record<string, Role[]>;
/** Refused for want of a right. */
const refused = (status: number) => [401, 403, 404].includes(status);
/** These answer about the account itself, before any organization is known. */
const outsideAnyOrganization = ["Workspace", "Preferences"];
/** Everything stored for the organization, except the trail that refusals leave. */
async function stored() {
  const { rows: tables } = await admin.query(
    `SELECT c.table_name AS name FROM information_schema.columns c
     JOIN information_schema.tables t USING (table_schema, table_name)
     WHERE c.table_schema='public' AND c.column_name='org_id' AND t.table_type='BASE TABLE'
       AND c.table_name NOT IN ('audit_events','audit_seals','audit_chains') ORDER BY 1`,
  );
  const state: Record<string, string> = {};
  for (const { name } of tables)
    state[name] = (
      await admin.query(
        `SELECT count(*)||' '||coalesce(md5(string_agg(t::text,'' ORDER BY t::text)),'') AS state
         FROM ${name} t WHERE org_id=$1`,
        [organization],
      )
    ).rows[0].state;
  return state;
}
/** Tries operations and returns those that were not refused. */
async function opened(
  caller: Call,
  tried: Route[],
  override: (route: Route) => Target | undefined = () => undefined,
) {
  const found: string[] = [];
  for (const route of tried) {
    const { path, method, body } = call(route, override(route));
    const response = await request(caller, path, method, body);
    const label = `${route.operation} ${response.statusCode} ${response.body.slice(0, 200)}`;
    // An invalid try proves nothing: complete `targets` or `bodies` above.
    expect([400, 413, 415, 429], label).not.toContain(response.statusCode);
    expect(response.statusCode, label).toBeLessThan(500);
    if (!refused(response.statusCode)) found.push(label);
  }
  return found;
}

it("declares who may use each operation", () => {
  expect(Object.keys(expected).sort()).toEqual(
    routes.map((route) => route.operation).sort(),
  );
});
it("asks for a session, and for its token on every write", async () => {
  expect(await opened({}, routes)).toEqual([]);
  const writes = routes.filter((route) => route.method !== "get");
  expect(await opened({ user: users.admin, csrf: "forged" }, writes)).toEqual(
    [],
  );
}, 120000);
it.each(roles)(
  "refuses the operations closed to the role %s, and writes nothing",
  async (role) => {
    const before = await stored();
    const tried = routes.filter(
      (route) => !expected[route.operation]?.includes(role),
    );
    expect(await opened({ user: users[role] }, tried)).toEqual([]);
    expect(await stored()).toEqual(before);
  },
  120000,
);
/** Operations on one resource of a family that has a closed twin. */
const targeted = routes.filter(
  (route) =>
    route.path.includes("{id}") &&
    // Leaving a session one never opened does nothing and says so.
    route.operation !== "Leave" &&
    ["catalogs", "processes", "inventories"].includes(
      route.path.split("/")[3]!,
    ),
);
const onClosed = (route: Route) =>
  closed[route.operation] ?? closed[route.path.split("/")[3]!];
it.each(["closedViewer", "closedMember"] as const)(
  "refuses %s every operation on a resource nobody shared with them",
  async (name) => {
    const before = await stored();
    expect(await opened({ user: users[name] }, targeted, onClosed)).toEqual([]);
    expect(await stored()).toEqual(before);
  },
  120000,
);
it("refuses a suspended member and the administrator of another organization", async () => {
  const before = await stored();
  const inside = routes.filter(
    (route) => !outsideAnyOrganization.includes(route.operation),
  );
  for (const user of [users.suspended, users.stranger])
    expect(await opened({ user }, inside)).toEqual([]);
  expect(await stored()).toEqual(before);
}, 120000);
it("keeps the identifiers of an organization useless in another one", async () => {
  const before = await stored();
  const read = routes.filter(
    (route) => route.method === "get" && route.path.includes("{id}"),
  );
  const caller = { user: users.stranger, org: elsewhere };
  expect(await opened(caller, read)).toEqual([]);
  // A write may create something of the same identifier at home, never touch this one.
  for (const route of routes.filter((item) => item.method !== "get")) {
    const { path, method, body } = call(route);
    const response = await request(caller, path, method, body);
    expect(response.statusCode, route.operation).toBeLessThan(500);
  }
  expect(await stored()).toEqual(before);
}, 120000);
it("keeps the rows of an organization from the database role of the application", async () => {
  const { rows: tables } = await admin.query(
    `SELECT c.relname AS name, c.relkind='v' OR c.relrowsecurity AS protected
     FROM pg_class c JOIN pg_attribute a ON a.attrelid=c.oid AND a.attname='org_id' AND NOT a.attisdropped
     WHERE c.relnamespace='public'::regnamespace AND c.relkind IN ('r','p','v','m')
     ORDER BY 1`,
  );
  expect(tables.filter((table) => !table.protected)).toEqual([]);
  const { rows: readable } = await admin.query(
    "SELECT name FROM unnest($1::text[]) name WHERE has_table_privilege('scalengi_app', name, 'SELECT')",
    [tables.map((table) => table.name)],
  );
  let filled = 0;
  const leaks: string[] = [];
  for (const { name } of readable) {
    const query = `SELECT count(*)::int AS rows FROM ${name} WHERE org_id=$1`;
    const all = (await admin.query(query, [organization])).rows[0].rows;
    if (all) filled++;
    // No organization at all, then the one of someone else.
    const none = await database.transaction(
      users.stranger.user.id,
      null,
      (sql) => sql.query(query, [organization]),
    );
    const other = await database.transaction(
      users.stranger.user.id,
      elsewhere,
      (sql) => sql.query(query, [organization]),
    );
    if (none.rows[0].rows) leaks.push(`${name} without an organization`);
    if (other.rows[0].rows) leaks.push(`${name} from another organization`);
  }
  expect(leaks).toEqual([]);
  expect(filled).toBeGreaterThan(30);
});
// Last: these tries succeed and change the organization, so reads come first and removals at
// the end, each on something of its own.
const kinds = {
  reads: (route: Route) => route.method === "get",
  writes: (route: Route) => !kinds.reads(route) && !kinds.removals(route),
  removals: (route: Route) => route.method === "delete",
};
it.each(["reads", "writes", "removals"] as const)(
  "opens the %s to the roles declared",
  async (kind) => {
    const missing: string[] = [];
    for (const route of routes.filter(kinds[kind])) {
      const allowed = expected[route.operation] ?? [];
      // A removal succeeds once: the weakest role declared tries it.
      for (const role of kind === "removals" ? allowed.slice(0, 1) : allowed)
        if (!(await opened({ user: users[role] }, [route])).length)
          missing.push(`${route.operation} as ${role}`);
    }
    expect(missing).toEqual([]);
  },
  120000,
);

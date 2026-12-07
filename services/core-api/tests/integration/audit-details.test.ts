// The audit trail says what changed. Rights of a member and of a role,
// records, placement and catalogues before and after, the circuit and each decision with
// its version, round and step, functions and their cascade, branding and inventories,
// a demonstration summed up in one event, sensitive refusals, one revocation per token.
import { afterAll, beforeAll, expect, it } from "vitest";
import pg from "pg";
import { randomUUID } from "node:crypto";
import type { IdentitySession } from "@scalengi/contracts";
import { createApp } from "../rust-app.js";
import { createDatabase } from "../support/database.js";
import { FixtureIdentityError } from "../support/identity.js";
const url = process.env["TEST_DATABASE_URL"];
const adminUrl = process.env["TEST_ADMIN_DATABASE_URL"];
if (!url || !adminUrl)
  throw new Error(
    "Integration tests require an isolated PostgreSQL installation",
  );
const database = createDatabase(url);
const admin = new pg.Pool({ connectionString: adminUrl });
const names = ["owner", "delegate", "author", "validator", "paul"] as const;
const users = names.map((name) => ({
  user: {
    id: randomUUID(),
    email: `auditd-${name}-${randomUUID()}@scalengi.invalid`,
    displayName: `C5 ${name}`,
    isActive: true,
  },
  csrfToken: randomUUID(),
  installationProfile: "standard",
})) as IdentitySession[];
const [owner, delegate, author, validator, paul] = users as [
  IdentitySession,
  IdentitySession,
  IdentitySession,
  IdentitySession,
  IdentitySession,
];
const origin = "http://localhost";
const app = await createApp(
  {},
  {
    database,
    origin,
    identity: {
      async ready() {},
      async session(cookie) {
        const value = users.find(
          (u) => cookie === `scalengi_session=${u.user.id}`,
        );
        if (!value) throw new FixtureIdentityError(401, "UNAUTHORIZED");
        return value;
      },
      instanceAdmin: (session) => session.user.id === owner.user.id,
    },
  },
);
const organizations: string[] = [];
let organization = "";
function request(
  user: IdentitySession,
  path: string,
  method: "GET" | "POST" | "PUT" | "DELETE" = "GET",
  body?: unknown,
  org = organization,
) {
  return app.inject({
    url: "/api/v1" + path,
    method,
    headers: {
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      cookie: `scalengi_session=${user.user.id}`,
      origin,
      "x-csrf-token": user.csrfToken,
      ...(org ? { "x-organization-id": org } : {}),
    },
    ...(body === undefined ? {} : { payload: JSON.stringify(body) }),
  });
}
async function ok(
  user: IdentitySession,
  path: string,
  method: "GET" | "POST" | "PUT" | "DELETE" = "GET",
  body?: unknown,
) {
  const response = await request(user, path, method, body);
  expect(response.statusCode, `${method} ${path}: ${response.body}`).toBe(200);
  return response.json();
}
type Event = { action: string; details: Record<string, unknown> | null };
/** The last event of `action` on `resource`, read as the administrator would. */
async function last(action: string, resource?: string, org = organization) {
  const rows = (
    await admin.query(
      "SELECT action,details FROM audit_events WHERE org_id=$1 AND action=$2 AND ($3::uuid IS NULL OR resource_id=$3) ORDER BY id DESC LIMIT 1",
      [org, action, resource ?? null],
    )
  ).rows as Event[];
  expect(rows, `${action} on ${resource}`).toHaveLength(1);
  return rows[0]!.details ?? {};
}
async function count(action: string, resource?: string) {
  return Number(
    (
      await admin.query(
        "SELECT count(*) AS n FROM audit_events WHERE org_id=$1 AND action=$2 AND ($3::uuid IS NULL OR resource_id=$3)",
        [organization, action, resource ?? null],
      )
    ).rows[0].n,
  );
}
let catalog = "";
let category = "";
let other = "";
let viewer = "";
let memberRole = "";
beforeAll(async () => {
  await database.ready();
  for (const user of users) await ok(user, "/workspace");
  organization = (
    await ok(owner, "/organizations", "POST", {
      name: "Audit details",
      metamodel: "empty",
    })
  ).id;
  organizations.push(organization);
  const roles = (await ok(owner, "/access-roles")).roles as {
    id: string;
    systemKey: string | null;
  }[];
  viewer = roles.find((r) => r.systemKey === "viewer")!.id;
  memberRole = roles.find((r) => r.systemKey === "member")!.id;
  const managing = (
    await ok(owner, "/access-roles", "POST", {
      name: "Gestion des membres",
      permissions: ["members.manage"],
    })
  ).id;
  for (const [user, accessRoleId] of [
    [delegate, managing],
    [author, memberRole],
    [validator, viewer],
    [paul, viewer],
  ] as const)
    await ok(owner, "/members", "POST", {
      email: user.user.email,
      role: "member",
      accessRoleId,
    });
  catalog = (await ok(owner, "/catalogs", "POST", { name: "Processus" })).id;
  category = (
    await ok(owner, `/catalogs/${catalog}/categories`, "POST", {
      name: "Achats",
    })
  ).id;
  other = (
    await ok(owner, `/catalogs/${catalog}/categories`, "POST", {
      name: "Ventes",
    })
  ).id;
}, 30000);
afterAll(async () => {
  await app.close();
  await database.close();
  await admin.end();
});

it("records the access role and the functions of a member", async () => {
  const quality = (await ok(owner, "/roles", "POST", { name: "Qualité" })).id;
  const buyer = (await ok(owner, "/roles", "POST", { name: "Acheteur" })).id;
  await ok(owner, `/members/${paul.user.id}`, "PUT", {
    role: "member",
    accessRoleId: memberRole,
    roleIds: [quality, buyer],
  });
  let details = await last("member.updated", paul.user.id);
  expect(details).toMatchObject({
    before: "member",
    after: "member",
    accessRoleBefore: "Lecteur",
    accessRoleAfter: "Membre",
    functionsAdded: "Acheteur, Qualité",
  });
  await ok(owner, `/members/${paul.user.id}`, "PUT", {
    role: "member",
    accessRoleId: memberRole,
    roleIds: [buyer],
  });
  details = await last("member.updated", paul.user.id);
  expect(details).toMatchObject({ functionsRemoved: "Qualité" });
  expect(details).not.toHaveProperty("accessRoleBefore");
});

it("records which permissions a role gains and loses", async () => {
  const created = (
    await ok(owner, "/access-roles", "POST", {
      name: "Contribution",
      permissions: ["process.read", "process.edit"],
    })
  ).id;
  expect(await last("access-role.saved", created)).toMatchObject({
    permissionsAdded: "process.edit, process.read",
  });
  await ok(owner, `/access-roles/${created}`, "PUT", {
    name: "Contribution",
    permissions: ["process.read", "process.comment"],
  });
  expect(await last("access-role.saved", created)).toMatchObject({
    permissionsAdded: "process.comment",
    permissionsRemoved: "process.edit",
  });
});

it("tells a creation from a change, field by field, and the parents of a move", async () => {
  const parent = (
    await ok(owner, `/catalogs/${catalog}/processes`, "POST", {
      name: "Acheter",
      categoryId: category,
    })
  ).id;
  expect(await last("process.created", parent)).toMatchObject({
    name: "Acheter",
    category: "Achats",
  });
  const child = (
    await ok(owner, `/catalogs/${catalog}/processes`, "POST", {
      name: "Commander",
      categoryId: other,
    })
  ).id;
  const record = (await ok(owner, `/processes/${child}/context`)).process;
  await ok(owner, `/catalogs/${catalog}/processes/${child}`, "PUT", {
    name: "Passer commande",
    description: record.description,
    categoryId: category,
    status: record.status,
    version: record.version,
  });
  expect(await last("process.metadata.saved", child)).toMatchObject({
    nameBefore: "Commander",
    nameAfter: "Passer commande",
    categoryBefore: "Ventes",
    categoryAfter: "Achats",
  });
  await ok(owner, `/catalogs/${catalog}/processes/${child}/placement`, "PUT", {
    parentId: parent,
    childrenTitle: null,
  });
  expect(await last("process.placement.saved", child)).toMatchObject({
    parentBefore: null,
    parentAfter: "Acheter",
  });
});

it("records what changed in a catalogue", async () => {
  const inventory = randomUUID();
  await ok(owner, `/inventories/${inventory}`, "PUT", {
    definition: {
      id: inventory,
      name: "Applications",
      description: "",
      icon: "boxes",
      color: "#2563eb",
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
  });
  const current = (await ok(owner, `/catalogs/${catalog}`)).catalog;
  await ok(owner, `/catalogs/${catalog}`, "PUT", {
    name: "Processus",
    description: "Tous les processus",
    icon: current.icon,
    libraryKeys: ["bpmn"],
    levelLabels: [],
    childrenTitle: null,
    showNumbering: true,
    inventoryIds: [inventory],
    version: current.version,
  });
  expect(await last("catalog.updated", catalog)).toMatchObject({
    descriptionBefore: "",
    descriptionAfter: "Tous les processus",
    numberingBefore: false,
    numberingAfter: true,
    allInventoriesBefore: true,
    allInventoriesAfter: false,
    inventoriesAdded: "Applications",
  });
});

it("records the circuit and the version, round and step of each decision", async () => {
  const circuit = (await ok(owner, `/catalogs/${catalog}/validation`)).revision;
  await ok(owner, `/catalogs/${catalog}/validation`, "PUT", {
    revision: circuit,
    enabled: true,
    steps: [
      {
        name: "Qualité",
        validators: [{ subjectType: "user", subjectId: validator.user.id }],
      },
    ],
    authorCanValidate: false,
    multiStepValidator: false,
    reminderDays: null,
    categories: [],
  });
  expect(await last("catalog.validation.configured", catalog)).toMatchObject({
    enabled: true,
    steps: 1,
    circuit: "1. Qualité : C5 validator",
  });
  await ok(owner, `/catalogs/${catalog}/permissions`, "POST", {
    userId: author.user.id,
    roleId: null,
    permission: "create_process",
  });
  await ok(owner, `/catalogs/${catalog}/permissions`, "POST", {
    userId: validator.user.id,
    roleId: null,
    permission: "view",
  });
  const id = (
    await ok(author, `/catalogs/${catalog}/processes`, "POST", {
      name: "Valider une facture",
      categoryId: category,
    })
  ).id;
  const context = (await ok(author, `/processes/${id}/context`)).process;
  const snapshot = await ok(author, `/processes/${id}/document`);
  const heads = await ok(author, `/processes/${id}/versions`);
  const version = (
    await ok(author, `/processes/${id}/versions`, "POST", {
      requestId: randomUUID(),
      responsibilityRevision: heads.responsibilityRevision,
      linkRevision: heads.linkRevision,
      processVersion: context.version,
      documentRevision: snapshot.revision,
    })
  ).id as string;
  const move = async (action: string, actor: IdentitySession) => {
    const detail = await ok(owner, `/processes/${id}/versions/${version}`);
    await ok(
      actor,
      `/processes/${id}/versions/${version}/transitions`,
      "POST",
      {
        action,
        stateVersion: detail.version.stateVersion,
        reason: "",
      },
    );
  };
  await move("submit", author);
  expect(await last("process.version.submit", id)).toMatchObject({
    version: 1,
    versionId: version,
    round: 1,
  });
  await move("approve", validator);
  expect(await last("process.version.approve", id)).toMatchObject({
    version: 1,
    round: 1,
    stage: 1,
  });
  expect(await last("process.version.publish", id)).toMatchObject({
    version: 1,
    after: "published",
  });
});

it("names a function, its place and what its deletion takes away", async () => {
  const parent = (await ok(owner, "/roles", "POST", { name: "Direction" })).id;
  const role = (await ok(owner, "/roles", "POST", { name: "Audit interne" }))
    .id;
  expect(await last("role.saved", role)).toMatchObject({
    name: "Audit interne",
    creation: true,
  });
  await ok(owner, `/roles/${role}`, "PUT", {
    name: "Audit",
    parentId: parent,
  });
  expect(await last("role.saved", role)).toMatchObject({
    nameBefore: "Audit interne",
    nameAfter: "Audit",
    parentBefore: null,
    parentAfter: "Direction",
  });
  await ok(owner, `/members/${paul.user.id}`, "PUT", {
    role: "member",
    accessRoleId: memberRole,
    roleIds: [role],
  });
  await ok(owner, `/catalogs/${catalog}/permissions`, "POST", {
    userId: null,
    roleId: role,
    permission: "view",
  });
  await ok(owner, `/roles/${role}`, "DELETE");
  expect(await last("role.deleted", role)).toMatchObject({
    name: "Audit",
    members: 1,
    grants: 1,
  });
});

it("details branding and inventories", async () => {
  await ok(owner, "/organization/branding", "PUT", {
    toolName: "Atelier",
    icon: null,
    logo: null,
  });
  expect(await last("organization.branding.updated")).toMatchObject({
    nameBefore: null,
    nameAfter: "Atelier",
    iconChanged: false,
  });
  const inventory = (await ok(owner, "/inventories")).inventories[0] as {
    id: string;
    version: number;
    attributes: unknown[];
  };
  await ok(owner, `/inventories/${inventory.id}/access`, "PUT", {
    restricted: true,
  });
  expect(await last("inventory.access.saved", inventory.id)).toEqual({
    before: false,
    after: true,
  });
  await ok(owner, `/inventories/${inventory.id}`, "PUT", {
    definition: {
      id: inventory.id,
      name: "Logiciels",
      description: "",
      icon: "boxes",
      color: "#2563eb",
      attributes: [
        ...inventory.attributes,
        {
          id: randomUUID(),
          key: "cost",
          label: "Coût",
          type: "number",
          required: false,
        },
      ],
    },
    expectedVersion: inventory.version,
  });
  expect(await last("inventory.definition.saved", inventory.id)).toMatchObject({
    nameBefore: "Applications",
    nameAfter: "Logiciels",
    attributesAdded: "Coût",
  });
});

it("sums up the demonstration in one event", async () => {
  const demo = (
    await ok(owner, "/organizations", "POST", {
      name: "Démo C5",
      demo: true,
    })
  ).id;
  organizations.push(demo);
  const actions = (
    await admin.query(
      "SELECT action FROM audit_events WHERE org_id=$1 ORDER BY id",
      [demo],
    )
  ).rows.map((row) => row.action as string);
  expect(actions).not.toContain("document.links.updated");
  expect(actions).not.toContain("document.responsibilities.updated");
  expect(
    actions.filter((a) => a === "organization.demo.installed"),
  ).toHaveLength(1);
  const summary = await last("organization.demo.installed", undefined, demo);
  expect(summary["processes"]).toBeGreaterThan(0);
  expect(summary["functions"]).toBeGreaterThan(0);
}, 30_000);

it("records sensitive refusals apart from the refused change", async () => {
  // The delegate manages members but may not hand out rights they do not hold.
  const governing = (
    await ok(owner, "/access-roles", "POST", {
      name: "Gestion des rôles",
      permissions: ["roles.manage"],
    })
  ).id;
  const escalation = await request(
    delegate,
    `/members/${paul.user.id}`,
    "PUT",
    {
      role: "member",
      accessRoleId: governing,
      roleIds: [],
    },
  );
  expect(escalation.statusCode).toBe(403);
  const refused = await last("access.denied", paul.user.id);
  expect(refused).toMatchObject({
    operation: "ChangeMember",
    code: escalation.json().error,
  });
  // An ordinary read refusal stays out.
  const before = await count("access.denied");
  expect((await request(paul, "/audit-events")).statusCode).toBe(403);
  expect(await count("access.denied")).toBe(before);
});

it("writes one event when a token is revoked twice", async () => {
  const token = (
    await ok(owner, "/odata/tokens", "POST", {
      name: "Power BI",
      expiresInDays: 30,
    })
  ).record.id as string;
  await ok(owner, `/odata/tokens/${token}`, "DELETE");
  await ok(owner, `/odata/tokens/${token}`, "DELETE");
  expect(await count("odata.token.revoked", token)).toBe(1);
});

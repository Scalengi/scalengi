// Levels Voir / Créer /
// Modifier / Gérer, one validation circuit per catalogue with separation of duties, the
// designated validator without role ceiling, derived or manual entry status.
import { afterAll, beforeAll, expect, it } from "vitest";
import pg from "pg";
import { randomUUID } from "node:crypto";
import type { IdentitySession } from "@scalengi/contracts";
import { createApp } from "../rust-app.js";
import { createDatabase } from "../support/database.js";
import { FixtureIdentityError } from "../support/identity.js";
import { circuitBody } from "../support/validation.js";
const url = process.env["TEST_DATABASE_URL"];
const adminUrl = process.env["TEST_ADMIN_DATABASE_URL"];
if (!url || !adminUrl)
  throw new Error(
    "Integration tests require an isolated PostgreSQL installation",
  );
const database = createDatabase(url);
const admin = new pg.Pool({ connectionString: adminUrl });
const names = [
  "owner",
  "author",
  "editor",
  "validator",
  "second",
  "absent",
  "delegate",
] as const;
const users = names.map((name) => ({
  user: {
    id: randomUUID(),
    email: `levels-${name}-${randomUUID()}@scalengi.invalid`,
    displayName: `C2a ${name}`,
    isActive: true,
  },
  csrfToken: randomUUID(),
  installationProfile: "standard",
})) as IdentitySession[];
const [owner, author, editor, validator, second, absent, delegate] = users as [
  IdentitySession,
  IdentitySession,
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
      async relay() {
        throw new Error("No identity relay in this isolated API fixture");
      },
    },
  },
);
let organization = "";
let catalog = "";
let category = "";
function request(
  user: IdentitySession,
  path: string,
  method: "GET" | "POST" | "PUT" | "DELETE" = "GET",
  body?: unknown,
) {
  return app.inject({
    url: "/api/v1" + path,
    method,
    headers: {
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      cookie: `scalengi_session=${user.user.id}`,
      origin,
      "x-csrf-token": user.csrfToken,
      ...(organization ? { "x-organization-id": organization } : {}),
    },
    ...(body === undefined ? {} : { payload: JSON.stringify(body) }),
  });
}
const subject = (who: IdentitySession) => ({
  subjectType: "user",
  subjectId: who.user.id,
});
async function systemRole(key: string) {
  const roles = (await request(owner, "/access-roles")).json().roles as {
    id: string;
    systemKey: string | null;
  }[];
  return roles.find((r) => r.systemKey === key)!.id;
}
async function saveCircuit(
  target: string,
  input: Record<string, unknown>,
  actor = owner,
) {
  const current = (
    await request(owner, `/catalogs/${target}/validation`)
  ).json();
  return request(
    actor,
    `/catalogs/${target}/validation`,
    "PUT",
    circuitBody({
      revision: current.revision,
      enabled: true,
      steps: [],
      authorCanValidate: false,
      multiStepValidator: false,
      categories: [],
      ...input,
    }),
  );
}
async function entry(user: IdentitySession, name: string, cat = catalog) {
  const response = await request(user, `/catalogs/${cat}/processes`, "POST", {
    name,
    categoryId: cat === catalog ? category : null,
  });
  expect(response.statusCode, response.body).toBe(200);
  return response.json().id as string;
}
async function context(user: IdentitySession, id: string) {
  return (await request(user, `/processes/${id}/context`)).json();
}
/** Submitting or publishing again needs a change; the record is touched as a person would. */
async function changeIfCaptured(id: string) {
  if ((await request(owner, `/processes/${id}/draft`)).json().changed) return;
  const record = (await context(owner, id)).process;
  const response = await request(
    owner,
    `/catalogs/${record.catalogId}/processes/${id}`,
    "PUT",
    {
      name: record.name,
      description: record.description.endsWith(".")
        ? record.description.slice(0, -1)
        : `${record.description}.`.slice(0, 2000),
      categoryId: record.categoryId,
      status: record.status,
      version: record.version,
    },
  );
  expect(response.statusCode, response.body).toBe(200);
}
/** Submit, publish or withdraw the draft. */
async function act(
  id: string,
  action: "submit" | "publish" | "withdraw",
  actor: IdentitySession,
) {
  if (action !== "withdraw") await changeIfCaptured(id);
  const draft = (await request(owner, `/processes/${id}/draft`)).json();
  return request(
    actor,
    `/processes/${id}/draft/${action}`,
    "POST",
    action === "withdraw"
      ? { stateVersion: draft.proposal?.stateVersion }
      : { requestId: randomUUID() },
  );
}
async function proposal(id: string) {
  return (await request(owner, `/processes/${id}/draft`)).json().proposal
    .id as string;
}
async function decide(
  id: string,
  action: "approve" | "reject",
  actor: IdentitySession,
  reason = "",
) {
  const draft = (await request(owner, `/processes/${id}/draft`)).json();
  return request(actor, `/processes/${id}/draft/decisions`, "POST", {
    action,
    stateVersion: draft.proposal?.stateVersion ?? 1,
    reason,
  });
}
async function status(id: string, version: string) {
  return (await request(owner, `/processes/${id}/history/${version}`)).json()
    .version.status as string;
}
async function update(
  user: IdentitySession,
  id: string,
  changes: Record<string, unknown>,
) {
  const ctx = await context(owner, id);
  return request(user, `/catalogs/${catalog}/processes/${id}`, "PUT", {
    name: ctx.process.name,
    description: ctx.process.description,
    categoryId: ctx.process.categoryId,
    status: ctx.process.status,
    version: ctx.process.version,
    ...changes,
  });
}

beforeAll(async () => {
  await database.ready();
  for (const user of users)
    expect((await request(user, "/workspace")).statusCode).toBe(200);
  const created = await request(owner, "/organizations", "POST", {
    metamodel: "empty",
    name: "Access levels and circuit",
  });
  expect(created.statusCode, created.body).toBe(200);
  organization = created.json().id;
  catalog = (
    await request(owner, "/catalogs", "POST", { name: "Processus qualité" })
  ).json().id;
  category = (
    await request(owner, `/catalogs/${catalog}/categories`, "POST", {
      name: "Production",
      description: "",
    })
  ).json().id;
  for (const [user, key] of [
    [author, "member"],
    [editor, "member"],
    [validator, "viewer"],
    [second, "member"],
    [absent, "member"],
  ] as const)
    expect(
      (
        await request(owner, "/members", "POST", {
          email: user.user.email,
          role: "member",
          accessRoleId: await systemRole(key),
        })
      ).statusCode,
    ).toBe(200);
  for (const [user, permission] of [
    [author, "create"],
    [editor, "edit"],
  ] as const) {
    const granted = await request(
      owner,
      `/catalogs/${catalog}/category-permissions`,
      "POST",
      { categoryId: category, userId: user.user.id, permission },
    );
    expect(granted.statusCode, granted.body).toBe(200);
  }
  for (const user of [validator, second, absent])
    expect(
      (
        await request(owner, `/catalogs/${catalog}/permissions`, "POST", {
          userId: user.user.id,
          roleId: null,
          permission: "view",
        })
      ).statusCode,
    ).toBe(200);
});
afterAll(async () => {
  await app.close();
  await database.close();
  const tables = (
    await admin.query(
      "SELECT table_name FROM information_schema.columns WHERE table_schema='public' AND column_name='org_id'",
    )
  ).rows.map((r: { table_name: string }) => r.table_name);
  for (let pass = 0; pass < 6; pass++)
    for (const table of tables)
      await admin
        .query(`DELETE FROM ${table} WHERE org_id=$1`, [organization])
        .catch(() => undefined);
  await admin.query("DELETE FROM organizations WHERE id=$1", [organization]);
  await admin.query("DELETE FROM accounts WHERE id=ANY($1::uuid[])", [
    users.map((u) => u.user.id),
  ]);
  await admin.end();
});

it("Créer works on one's own entries, Modifier on all, Gérer publishes", async () => {
  const own = await entry(author, "Contrôler les lots");
  const ctx = await context(author, own);
  expect(ctx).toMatchObject({ editable: true, manageable: false });
  expect((await update(author, own, { name: "Contrôler" })).statusCode).toBe(
    200,
  );
  // Without a circuit, Actif and À revoir need Modifier.
  const active = await update(author, own, { status: "active" });
  expect(active.statusCode).toBe(403);
  expect(active.json().error).toBe("PROCESS_STATUS_FORBIDDEN");
  expect((await update(editor, own, { status: "active" })).statusCode).toBe(
    200,
  );
  // Créer does not publish one's own entry.
  expect((await act(own, "publish", author)).statusCode).toBe(403);
  expect((await act(own, "publish", owner)).statusCode).toBe(200);
  // Someone else's entry: Créer reads it, Modifier edits it, only Gérer archives it.
  const theirs = await entry(owner, "Libérer les lots");
  // Someone else's Brouillon entry stays hidden from Créer.
  expect(
    (await request(author, `/processes/${theirs}/context`)).statusCode,
  ).toBe(403);
  expect(
    (await update(editor, theirs, { name: "Libérer", status: "review" }))
      .statusCode,
  ).toBe(200);
  expect((await context(author, theirs)).editable).toBe(false);
  expect((await update(author, theirs, { name: "Pris" })).statusCode).toBe(403);
  const archived = await update(editor, theirs, { status: "archived" });
  expect(archived.statusCode).toBe(403);
  expect((await update(author, own, { status: "archived" })).statusCode).toBe(
    200,
  );
  // A category grant now accepts the three levels.
  const levels = await admin.query(
    "SELECT permission FROM category_permissions WHERE org_id=$1 AND category_id=$2 ORDER BY permission",
    [organization, category],
  );
  expect(levels.rows.map((r: { permission: string }) => r.permission)).toEqual([
    "create",
    "edit",
  ]);
});

it("separation of duties, any role decides, the last approval publishes", async () => {
  const id = await entry(author, "Étalonner");
  // Off by default: no submission.
  const off = await act(id, "submit", author);
  expect(off.statusCode).toBe(409);
  expect(off.json().error).toBe("VALIDATION_DISABLED");
  expect(
    (
      await saveCircuit(catalog, {
        steps: [
          { name: "Qualité", validators: [subject(validator)] },
          {
            name: "Direction",
            validators: [subject(author), subject(second)],
          },
        ],
      })
    ).statusCode,
  ).toBe(200);
  // Before the submission, the validator does not see the entry.
  expect(
    (await request(validator, `/processes/${id}/validation`)).statusCode,
  ).toBe(403);
  const circuit = (await request(author, `/processes/${id}/validation`)).json();
  expect(circuit).toMatchObject({ enabled: true, source: "catalog" });
  expect(circuit.unavailable).toEqual([]);
  expect((await act(id, "submit", author)).statusCode).toBe(200);
  const version = await proposal(id);
  expect((await context(owner, id)).process.status).toBe("review");
  // A validator with the Lecteur role decides.
  const first = await decide(id, "approve", validator);
  expect(first.statusCode, first.body).toBe(200);
  // The author does not validate their own version.
  const self = await decide(id, "approve", author);
  expect(self.statusCode).toBe(403);
  expect(self.json().error).toBe("REVIEW_AUTHOR_CANNOT_VALIDATE");
  expect((await decide(id, "approve", second)).statusCode).toBe(200);
  expect(await status(id, version)).toBe("published");
  const events = (
    await request(owner, `/processes/${id}/history/${version}`)
  ).json().events as { action: string; reason: string }[];
  expect(events.at(-1)).toMatchObject({
    action: "publish",
    reason: "Published automatically after the last approval",
  });
  expect((await context(owner, id)).process.status).toBe("active");
  // With a circuit the status is derived; only Gérer archives.
  expect((await update(editor, id, { status: "draft" })).statusCode).toBe(200);
  expect((await context(owner, id)).process.status).toBe("active");
  expect((await update(editor, id, { status: "archived" })).statusCode).toBe(
    403,
  );
  // The same person does not decide two steps of one round.
  expect(
    (
      await saveCircuit(catalog, {
        steps: [
          { name: "Qualité", validators: [subject(second)] },
          { name: "Direction", validators: [subject(second)] },
        ],
      })
    ).statusCode,
  ).toBe(200);
  expect((await act(id, "submit", author)).statusCode).toBe(200);
  expect((await decide(id, "approve", second)).statusCode).toBe(200);
  const twice = await decide(id, "approve", second);
  expect(twice.statusCode).toBe(403);
  expect(twice.json().error).toBe("REVIEW_STAGE_ALREADY_DECIDED");
  // One proposal at a time: its author withdraws it before submitting again.
  const again = await act(id, "submit", author);
  expect(again.statusCode).toBe(409);
  expect(again.json().error).toBe("DRAFT_IN_APPROVAL");
  expect((await act(id, "withdraw", author)).statusCode).toBe(200);
  expect((await act(id, "submit", author)).statusCode).toBe(200);
  expect((await act(id, "withdraw", owner)).statusCode).toBe(200);
  // The version in force stays the one the last approval published.
  expect(await status(id, version)).toBe("published");
  expect(await saveCircuit(catalog, { enabled: false })).toMatchObject({
    statusCode: 200,
  });
});

it("a step nobody can decide blocks the submission, a backup unblocks it", async () => {
  const id = await entry(owner, "Réceptionner");
  expect(
    (
      await saveCircuit(catalog, {
        steps: [{ name: "Achats", validators: [subject(absent)] }],
      })
    ).statusCode,
  ).toBe(200);
  expect(
    (
      await request(owner, `/members/${absent.user.id}/active`, "PUT", {
        active: false,
      })
    ).statusCode,
  ).toBe(200);
  expect(
    (await request(owner, `/processes/${id}/validation`)).json().unavailable,
  ).toEqual([{ stage: 0, ...subject(absent) }]);
  const blocked = await act(id, "submit", owner);
  expect(blocked.statusCode).toBe(409);
  expect(blocked.json().error).toBe("VALIDATOR_UNAVAILABLE");
  expect(
    (
      await saveCircuit(catalog, {
        steps: [
          {
            name: "Achats",
            validators: [subject(absent)],
            backups: [subject(second)],
          },
        ],
      })
    ).statusCode,
  ).toBe(200);
  expect((await act(id, "submit", owner)).statusCode).toBe(200);
  const version = await proposal(id);
  expect((await decide(id, "approve", second)).statusCode).toBe(200);
  expect(await status(id, version)).toBe("published");
  await request(owner, `/members/${absent.user.id}/active`, "PUT", {
    active: true,
  });
  // With the designated validator back, the backup no longer decides.
  expect((await act(id, "submit", owner)).statusCode).toBe(200);
  expect((await decide(id, "approve", second)).statusCode).toBe(403);
  expect((await act(id, "withdraw", owner)).statusCode).toBe(200);
  expect(await saveCircuit(catalog, { enabled: false })).toMatchObject({
    statusCode: 200,
  });
});

it("circuit warnings, used functions and category scope: warnings, used functions and category scope", async () => {
  const role = (
    await request(owner, "/roles", "POST", { name: "Comité C2a" })
  ).json().id as string;
  const outsider = (
    await request(owner, "/catalogs", "POST", { name: "Autre catalogue" })
  ).json().id as string;
  const foreignCategory = (
    await request(owner, `/catalogs/${outsider}/categories`, "POST", {
      name: "Ailleurs",
      description: "",
    })
  ).json().id as string;
  const wrong = await saveCircuit(catalog, {
    steps: [
      {
        name: "Comité",
        validators: [{ subjectType: "role", subjectId: role }],
      },
    ],
    categories: [
      {
        categoryId: foreignCategory,
        steps: [{ name: "X", validators: [subject(second)] }],
      },
    ],
  });
  expect(wrong.statusCode).toBe(409);
  expect(wrong.json().error).toBe("CATEGORY_NOT_FOUND");
  // Only Gérer configures the circuit.
  expect(
    (
      await saveCircuit(
        catalog,
        { steps: [{ name: "Comité", validators: [subject(second)] }] },
        editor,
      )
    ).statusCode,
  ).toBe(403);
  const saved = await saveCircuit(catalog, {
    steps: [
      {
        name: "Comité",
        validators: [{ subjectType: "role", subjectId: role }],
      },
    ],
    categories: [
      {
        categoryId: category,
        steps: [{ name: "Atelier", validators: [subject(second)] }],
        authorCanValidate: true,
        multiStepValidator: false,
      },
    ],
  });
  expect(saved.statusCode, saved.body).toBe(200);
  // A function without Voir on the catalogue is flagged by name.
  expect(saved.json().warnings).toEqual([
    {
      subjectType: "role",
      subjectId: role,
      name: "Comité C2a",
      categoryId: null,
    },
  ]);
  // The category circuit replaces the catalogue's for its entries.
  const inside = await entry(owner, "Usiner");
  expect(
    (await request(owner, `/processes/${inside}/validation`)).json(),
  ).toMatchObject({ source: "category", authorCanValidate: true });
  // A function named in a circuit cannot be deleted.
  const removed = await request(owner, `/roles/${role}`, "DELETE");
  expect(removed.statusCode).toBe(409);
  expect(removed.json().error).toBe("ROLE_IN_VALIDATION");
  expect(await saveCircuit(catalog, { enabled: false })).toMatchObject({
    statusCode: 200,
  });
});

it("a hierarchy line pointing outside the catalogue is refused", async () => {
  const outsider = (
    await request(owner, "/catalogs", "POST", { name: "Import ailleurs" })
  ).json().id as string;
  const foreignEntry = await entry(owner, "Hors catalogue", outsider);
  const refused = await request(
    owner,
    `/catalogs/${catalog}/hierarchy/import`,
    "POST",
    {
      requestId: randomUUID(),
      categories: [],
      nodes: [{ name: "Hors catalogue", existingId: foreignEntry }],
    },
  );
  expect(refused.statusCode).toBe(409);
  expect(refused.json().error).toBe("HIERARCHY_LINE_REFUSED");
  // A contributor with Modifier on a category does not import.
  const contributor = await request(
    editor,
    `/catalogs/${catalog}/hierarchy/import`,
    "POST",
    { requestId: randomUUID(), categories: [], nodes: [{ name: "Ajout" }] },
  );
  expect(contributor.statusCode).toBe(403);
});

it("a delegated account manager cannot join a validating function", async () => {
  const accessRole = (
    await request(owner, "/access-roles", "POST", {
      name: "Gestion des comptes C2a",
      permissions: ["process.read", "members.manage"],
    })
  ).json().id as string;
  expect(
    (
      await request(owner, "/members", "POST", {
        email: delegate.user.email,
        role: "member",
        accessRoleId: accessRole,
      })
    ).statusCode,
  ).toBe(200);
  await request(owner, `/catalogs/${catalog}/permissions`, "POST", {
    userId: delegate.user.id,
    roleId: null,
    permission: "view",
  });
  const validators = (
    await request(owner, "/roles", "POST", { name: "Valideurs C2a" })
  ).json().id as string;
  const plain = (
    await request(owner, "/roles", "POST", { name: "Sans circuit C2a" })
  ).json().id as string;
  expect(
    (
      await saveCircuit(catalog, {
        steps: [
          {
            name: "Valideurs",
            validators: [{ subjectType: "role", subjectId: validators }],
          },
        ],
      })
    ).statusCode,
  ).toBe(200);
  const joined = await request(
    delegate,
    `/members/${delegate.user.id}`,
    "PUT",
    { role: "member", accessRoleId: accessRole, roleIds: [validators] },
  );
  expect(joined.statusCode).toBe(403);
  expect(joined.json().error).toBe("FUNCTION_RIGHTS_NOT_HELD");
  // A function outside every circuit can still be handed out.
  expect(
    (
      await request(delegate, `/members/${delegate.user.id}`, "PUT", {
        role: "member",
        accessRoleId: accessRole,
        roleIds: [plain],
      })
    ).statusCode,
  ).toBe(200);
  expect(await saveCircuit(catalog, { enabled: false })).toMatchObject({
    statusCode: 200,
  });
});

it("lists the same readable diagrams as the per-diagram check", async () => {
  // scalengi_readable_processes repeats scalengi_can_read_process for a whole
  // organization at once: compare them for every member and diagram of this suite.
  const differences = await admin.query(
    `WITH readable AS MATERIALIZED (
       SELECT m.user_id, r AS id FROM memberships m,
         scalengi_readable_processes(m.org_id, m.user_id) r WHERE m.org_id = $1)
     SELECT m.user_id, p.id FROM memberships m
     JOIN processes p ON p.org_id = m.org_id
     WHERE m.org_id = $1
       AND scalengi_can_read_process(p.org_id, p.id, m.user_id) IS DISTINCT FROM
           EXISTS(SELECT 1 FROM readable x WHERE x.user_id = m.user_id AND x.id = p.id)`,
    [organization],
  );
  expect(differences.rows).toEqual([]);
  const compared = await admin.query(
    "SELECT count(*)::int AS n FROM memberships m JOIN processes p ON p.org_id = m.org_id WHERE m.org_id = $1",
    [organization],
  );
  expect(compared.rows[0].n).toBeGreaterThan(0);
});

it("named workflows: a default for the catalogue, and each category follows it, picks another or has none", async () => {
  const target = (
    await request(owner, "/catalogs", "POST", { name: "Circuits nommés" })
  ).json().id as string;
  const category = async (name: string) =>
    (
      await request(owner, `/catalogs/${target}/categories`, "POST", {
        name,
        description: "",
      })
    ).json().id as string;
  const [usine, achats, libre] = [
    await category("Usine"),
    await category("Achats"),
    await category("Libre"),
  ];
  const diagram = async (name: string, categoryId: string | null) => {
    const response = await request(
      owner,
      `/catalogs/${target}/processes`,
      "POST",
      { name, categoryId },
    );
    expect(response.statusCode, response.body).toBe(200);
    return response.json().id as string;
  };
  const inUsine = await diagram("Assembler", usine);
  const inAchats = await diagram("Commander", achats);
  const inLibre = await diagram("Ranger", libre);
  const outside = await diagram("Accueillir", null);
  const circuitOf = async (id: string) =>
    (await request(owner, `/processes/${id}/validation`)).json() as {
      enabled: boolean;
      source: string;
      name: string | null;
    };
  const workflow = (name: string) => ({
    id: randomUUID(),
    name,
    steps: [{ name, validators: [subject(second)], backups: [] }],
    authorCanValidate: false,
    multiStepValidator: false,
  });
  const qualite = workflow("Qualité");
  const direction = workflow("Direction");
  const save = async (revision: number, body: Record<string, unknown>) =>
    request(owner, `/catalogs/${target}/validation`, "PUT", {
      revision,
      defaultWorkflowId: null,
      workflows: [qualite, direction],
      categories: [],
      ...body,
    });
  // Without a default, only the category that chose a workflow has one.
  const first = await save(0, {
    categories: [{ categoryId: usine, workflowId: direction.id }],
  });
  expect(first.statusCode, first.body).toBe(200);
  expect(first.json()).toMatchObject({
    defaultWorkflowId: null,
    workflows: [{ name: "Qualité" }, { name: "Direction" }],
  });
  expect(await circuitOf(inUsine)).toMatchObject({
    enabled: true,
    source: "category",
    name: "Direction",
  });
  expect(await circuitOf(outside)).toMatchObject({ enabled: false });
  // With a default, a category may still have none.
  const second_ = await save(1, {
    defaultWorkflowId: qualite.id,
    categories: [
      { categoryId: usine, workflowId: direction.id },
      { categoryId: achats, workflowId: null },
    ],
  });
  expect(second_.statusCode, second_.body).toBe(200);
  expect(await circuitOf(inLibre)).toMatchObject({
    enabled: true,
    source: "catalog",
    name: "Qualité",
  });
  expect(await circuitOf(outside)).toMatchObject({ name: "Qualité" });
  expect(await circuitOf(inAchats)).toMatchObject({ enabled: false });
  expect(await circuitOf(inUsine)).toMatchObject({ name: "Direction" });
  // A default or a category choice outside the list, or an id of another catalogue,
  // is refused.
  expect((await save(2, { defaultWorkflowId: randomUUID() })).statusCode).toBe(
    400,
  );
  expect(
    (
      await save(2, {
        categories: [{ categoryId: usine, workflowId: randomUUID() }],
      })
    ).statusCode,
  ).toBe(400);
  const foreign = (
    await request(owner, `/catalogs/${catalog}/validation`)
  ).json() as { revision: number; workflows: { id: string }[] };
  const taken = await request(owner, `/catalogs/${catalog}/validation`, "PUT", {
    revision: foreign.revision,
    defaultWorkflowId: null,
    workflows: [{ ...qualite }],
    categories: [],
  });
  expect(taken.statusCode).toBe(409);
  expect(taken.json().error).toBe("VALIDATION_WORKFLOW_CONFLICT");
  // A workflow taken out of the list goes; categories that used it must be changed too.
  const removed = await save(2, {
    workflows: [qualite],
    defaultWorkflowId: qualite.id,
    categories: [],
  });
  expect(removed.statusCode, removed.body).toBe(200);
  expect(removed.json().workflows).toHaveLength(1);
  expect(await circuitOf(inUsine)).toMatchObject({ name: "Qualité" });
});

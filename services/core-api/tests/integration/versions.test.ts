import { beforeAll, beforeEach, afterAll, expect, it } from "vitest";
import pg from "pg";
import { randomUUID } from "node:crypto";
import {
  addNode,
  connectNodes,
  moveNodeLabel,
  placeLinkLabel,
  renameNode,
  applyTransaction,
  createTransaction,
  validateDocument,
  parseTransaction,
  transactionElementIds,
} from "@scalengi/modeling/core";
import type { DiagramDocument } from "@scalengi/modeling/core";
import { bundledLibraries } from "@scalengi/modeling/libraries";
import { createRegistryFromLibraries } from "@scalengi/modeling/core";
import { createApp } from "../rust-app.js";
import { createDatabase } from "../support/database.js";
import {
  processVersionSchema,
  processVersionsSchema,
} from "@scalengi/contracts";
import type {
  IdentitySession,
  ProcessVersionAction,
} from "@scalengi/contracts";
import { FixtureIdentityError } from "../support/identity.js";
const registry = createRegistryFromLibraries(bundledLibraries);
const url = process.env["TEST_DATABASE_URL"],
  adminUrl = process.env["TEST_ADMIN_DATABASE_URL"];
if (!url || !adminUrl) throw new Error("Isolated PostgreSQL required");
const database = createDatabase(url),
  admin = new pg.Pool({ connectionString: adminUrl });
const users = ["modeler", "reader", "outsider"].map((name) => ({
  user: {
    id: randomUUID(),
    email: `${name}-${randomUUID()}@scalengi.invalid`,
    displayName: name,
    isActive: true,
  },
  csrfToken: randomUUID(),
  installationProfile: "standard",
})) as IdentitySession[];
const owner = users[0]!,
  reader = users[1]!,
  outsider = users[2]!;
const revoked = new Set<string>();
const origin = "http://localhost";
async function createFixtureApp() {
  return createApp(
    // Restarted before each test: rate limit counters must not carry over.
    {},
    {
      database,
      origin,
      identity: {
        async ready() {},
        async session(cookie) {
          const session = users.find(
            (u) => cookie === `scalengi_session=${u.user.id}`,
          );
          if (!session || revoked.has(session.user.id))
            throw new FixtureIdentityError(401, "UNAUTHORIZED");
          return session;
        },
        async relay() {
          throw new Error("Fixture has no relay");
        },
      },
    },
  );
}
let app = await createFixtureApp();
beforeEach(async () => {
  await app.close();
  app = await createFixtureApp();
});
let organization: string, foreign: string, catalog: string;
const editors = new Map<string, { id: string; sequence: number }>();
async function request(
  user: IdentitySession,
  path: string,
  method: "GET" | "POST" | "PUT" | "DELETE" = "GET",
  body?: unknown,
  orgId = organization,
): Promise<Awaited<ReturnType<typeof app.inject>>> {
  if (method === "POST" && path.endsWith("/document/transactions")) {
    const base = path.slice(0, -"/transactions".length),
      key = user.user.id + orgId + base;
    let editor = editors.get(key);
    if (!editor) {
      const joined = await request(
        user,
        base + "/live/sessions",
        "POST",
        {},
        orgId,
      );
      if (joined.statusCode !== 200) return joined;
      editor = { id: joined.json().sessionId, sequence: 0 };
      editors.set(key, editor);
    }
    let ids: readonly string[] = [];
    try {
      ids = transactionElementIds(parseTransaction(body));
    } catch {
      /* Invalid transactions must still reach wire validation. */
    }
    const leases = await request(
      user,
      base + "/live/" + editor.id,
      "POST",
      {
        sequence: ++editor.sequence,
        presence: { selectedElementIds: [] },
        lockIds: [...ids],
      },
      orgId,
    );
    if (leases.statusCode !== 200) return leases;
    body = {
      sessionId: editor.id,
      locks: leases
        .json()
        .locks.filter((l: { token?: string }) => l.token)
        .map((l: { elementId: string; token: string }) => ({
          elementId: l.elementId,
          token: l.token,
        })),
      transaction: body,
    };
  }
  return app.inject({
    url: "/api/v1" + path,
    method,
    headers: {
      cookie: `scalengi_session=${user.user.id}`,
      origin,
      "x-csrf-token": user.csrfToken,
      ...(orgId ? { "x-organization-id": orgId } : {}),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { payload: JSON.stringify(body) }),
  });
}
async function createProcessFixture(
  user = owner,
  cat = catalog,
  orgId = organization,
): Promise<string> {
  const response = await request(
    user,
    `/catalogs/${cat}/processes`,
    "POST",
    // Readers do not see Brouillon entries.
    {
      name: "Schéma de recette",
      ...(user === owner ? { status: "active" } : {}),
    },
    orgId,
  );
  expect(response.statusCode).toBe(200);
  return response.json().id as string;
}
async function snapshot(id: string) {
  const response = await request(owner, `/processes/${id}/document`);
  expect(response.statusCode).toBe(200);
  const body = response.json();
  return { ...body, document: validateDocument(body.document, registry) };
}
function tx(before: DiagramDocument, after: DiagramDocument, revision: number) {
  return createTransaction(before, after, {
    id: randomUUID(),
    baseRevision: revision,
  })!;
}
async function post(id: string, transaction: unknown) {
  return request(
    owner,
    `/processes/${id}/document/transactions`,
    "POST",
    transaction,
  );
}
beforeAll(async () => {
  await database.ready();
  for (const u of users)
    expect((await request(u, "/workspace")).statusCode).toBe(200);
  organization = (
    await request(owner, "/organizations", "POST", {
      metamodel: "empty",
      name: "Versions recette",
    })
  ).json().id;
  foreign = (
    await request(outsider, "/organizations", "POST", {
      metamodel: "empty",
      name: "Modeling étranger",
    })
  ).json().id;
  catalog = (
    await request(owner, "/catalogs", "POST", { name: "Modeling" })
  ).json().id;
  expect(
    (
      await request(owner, "/members", "POST", {
        email: reader.user.email,
        role: "member",
      })
    ).statusCode,
  ).toBe(200);
  expect(
    (
      await request(owner, `/catalogs/${catalog}/permissions`, "POST", {
        userId: reader.user.id,
        permission: "view",
      })
    ).statusCode,
  ).toBe(200);
}, 15000);
afterAll(async () => {
  await app.close();
  await database.close();
  for (const table of [
    "process_public_shares",
    "process_review_decisions",
    "process_reviews",
    "category_validation",
    "catalog_validation",
    "process_version_restores",
    "modeling_process_links",
    "inventory_relations",
    "inventory_objects",
    "inventory_definitions",
    "process_version_events",
    "process_versions",
    "audit_events",
    "favorites",
    "processes",
    "catalog_permissions",
    "categories",
    "catalogs",
    "role_members",
    "business_roles",
    "memberships",
    "organizations",
  ])
    await admin.query(
      `DELETE FROM ${table} WHERE ${table === "organizations" ? "id" : "org_id"}=ANY($1::uuid[])`,
      [[organization, foreign].filter(Boolean)],
    );
  await admin.query("DELETE FROM accounts WHERE id=ANY($1::uuid[])", [
    users.map((u) => u.user.id),
  ]);
  await admin.end();
});

/**
 * A copy of the same work as the last version is refused. A test
 * that captures again first changes the record, as a person would change the diagram.
 */
async function changeIfCaptured(id: string) {
  const versions = (await request(owner, `/processes/${id}/versions`)).json();
  if (!versions.versions?.length || versions.versions[0].outdated) return;
  const record = (await request(owner, `/processes/${id}/context`)).json()
    .process;
  const response = await request(
    owner,
    `/catalogs/${record.catalogId}/processes/${id}`,
    "PUT",
    {
      name: record.name,
      description: `${record.description} `.slice(0, 2000),
      categoryId: record.categoryId,
      status: record.status,
      version: record.version,
    },
  );
  expect(response.statusCode, response.body).toBe(200);
}
async function captureVersion(
  id: string,
  actor = owner,
  requestId = randomUUID(),
) {
  await changeIfCaptured(id);
  const context = (await request(actor, `/processes/${id}/context`)).json();
  const snapshot = (await request(actor, `/processes/${id}/document`)).json();
  const versionHeads = (
    await request(actor, `/processes/${id}/versions`)
  ).json();
  const input = {
    requestId,
    responsibilityRevision: versionHeads.responsibilityRevision,
    linkRevision: versionHeads.linkRevision,
    processVersion: context.process.version,
    documentRevision: snapshot.revision,
  };
  const response = await request(
    actor,
    `/processes/${id}/versions`,
    "POST",
    input,
  );
  expect(response.statusCode, response.body).toBe(200);
  return { id: response.json().id as string, input };
}
async function readVersion(id: string, versionId: string, actor = owner) {
  const response = await request(
    actor,
    `/processes/${id}/versions/${versionId}`,
  );
  expect(response.statusCode, response.body).toBe(200);
  return processVersionSchema.parse(response.json());
}
async function transitionVersion(
  id: string,
  versionId: string,
  action: ProcessVersionAction,
  actor = owner,
  reason = "",
  stateVersion?: number,
) {
  const state =
    stateVersion ??
    (await readVersion(id, versionId, actor)).version.stateVersion;
  return request(
    actor,
    `/processes/${id}/versions/${versionId}/transitions`,
    "POST",
    { action, stateVersion: state, reason },
  );
}
/** A catalogue with its validation circuit on. */
async function circuitCatalog(
  steps: unknown[] = [
    {
      name: "Validation",
      validators: [{ subjectType: "user", subjectId: owner.user.id }],
      backups: [],
    },
  ],
  options: { authorCanValidate?: boolean; multiStepValidator?: boolean } = {},
) {
  const c = (
    await request(owner, "/catalogs", "POST", {
      name: `Circuit ${randomUUID().slice(0, 8)}`,
    })
  ).json().id as string;
  expect(
    (
      await request(owner, `/catalogs/${c}/permissions`, "POST", {
        userId: reader.user.id,
        permission: "view",
      })
    ).statusCode,
  ).toBe(200);
  const saved = await request(owner, `/catalogs/${c}/validation`, "PUT", {
    ...circuitInput(steps, options),
    revision: 0,
  });
  expect(saved.statusCode, saved.body).toBe(200);
  return c;
}
function circuitInput(
  steps: unknown[],
  options: { authorCanValidate?: boolean; multiStepValidator?: boolean } = {},
) {
  return {
    enabled: true,
    steps,
    authorCanValidate: options.authorCanValidate ?? true,
    multiStepValidator: options.multiStepValidator ?? true,
    reminderDays: null,
    categories: [],
  };
}
const user = (who: IdentitySession) => ({
  subjectType: "user",
  subjectId: who.user.id,
});
it("stores immutable copies, reviews, rejects with a reason, publishes and archives superseded versions", async () => {
  const c = await circuitCatalog();
  const id = await createProcessFixture(owner, c);
  const initial = await snapshot(id);
  const document = addNode(
    initial.document,
    registry,
    "core:activity",
    { x: 10, y: 20 },
    "Versionnée",
  );
  expect((await post(id, tx(initial.document, document, 0))).statusCode).toBe(
    200,
  );
  const first = await captureVersion(id);
  expect(
    (
      await request(owner, `/processes/${id}/versions`, "POST", first.input)
    ).json().id,
  ).toBe(first.id);
  expect(
    (
      await request(owner, `/processes/${id}/versions`, "POST", {
        ...first.input,
        documentRevision: 0,
      })
    ).statusCode,
  ).toBe(409);
  expect((await transitionVersion(id, first.id, "publish")).statusCode).toBe(
    409,
  );
  expect((await transitionVersion(id, first.id, "submit")).statusCode).toBe(
    200,
  );
  expect((await transitionVersion(id, first.id, "reject")).statusCode).toBe(
    400,
  );
  expect(
    (
      await transitionVersion(
        id,
        first.id,
        "reject",
        owner,
        "Préciser la responsabilité",
      )
    ).statusCode,
  ).toBe(200);
  expect((await readVersion(id, first.id)).version.status).toBe("draft");
  for (const action of ["submit", "approve"] as const)
    expect((await transitionVersion(id, first.id, action)).statusCode).toBe(
      200,
    );
  const second = await captureVersion(id);
  for (const action of ["submit", "approve"] as const)
    expect((await transitionVersion(id, second.id, action)).statusCode).toBe(
      200,
    );
  const archived = await readVersion(id, first.id);
  expect(archived.version.status).toBe("archived");
  expect(archived.snapshot.document).toEqual(document);
  expect(archived.snapshot.editable).toBe(false);
  expect(archived.events.map((e) => e.action)).toEqual([
    "capture",
    "submit",
    "reject",
    "submit",
    "approve",
    "publish",
    "supersede",
  ]);
  expect(archived.events[2]!.reason).toBe("Préciser la responsabilité");
  expect(archived.metadata).not.toHaveProperty("favorite");
  const page = processVersionsSchema.parse(
    (await request(owner, `/processes/${id}/versions`)).json(),
  );
  expect(page.publishedVersionId).toBe(second.id);
  expect(page.versions.map((v) => v.number)).toEqual([2, 1]);
  expect(
    (await request(owner, `/catalogs/${c}/processes/${id}`, "DELETE"))
      .statusCode,
  ).toBe(409);
  expect(
    (
      await transitionVersion(
        id,
        second.id,
        "archive",
        owner,
        "Publication retirée pour correction",
      )
    ).statusCode,
  ).toBe(200);
  expect(
    (await request(owner, `/processes/${id}/versions`)).json()
      .publishedVersionId,
  ).toBeNull();
  expect((await snapshot(id)).document).toEqual(document);
  expect(
    (await request(owner, `/processes/${id}/context`)).json().process.status,
  ).toBe("draft");
});
it("allows delegated editing to capture/submit but reserves decisions to validators, and revokes historical reads", async () => {
  const c = await circuitCatalog();
  const id = await createProcessFixture(owner, c),
    path = `/processes/${id}/versions`;
  expect((await request(reader, path)).statusCode).toBe(403);
  expect(
    (
      await request(owner, `/processes/${id}/permissions`, "POST", {
        userId: reader.user.id,
        permission: "edit",
      })
    ).statusCode,
  ).toBe(200);
  const captured = await captureVersion(id, reader);
  expect(
    (await transitionVersion(id, captured.id, "submit", reader)).statusCode,
  ).toBe(200);
  for (const action of ["approve", "reject", "publish", "archive"] as const)
    expect(
      (await transitionVersion(id, captured.id, action, reader, "Motif"))
        .statusCode,
    ).toBe(403);
  expect((await transitionVersion(id, captured.id, "approve")).statusCode).toBe(
    200,
  );
  expect((await readVersion(id, captured.id, reader)).version.createdBy).toBe(
    reader.user.id,
  );
  const grant = (await request(owner, `/processes/${id}/permissions`)).json()
    .permissions[0].id;
  expect(
    (await request(owner, `/processes/${id}/permissions/${grant}`, "DELETE"))
      .statusCode,
  ).toBe(200);
  for (const suffix of ["", `/${captured.id}`]) {
    expect((await request(reader, path + suffix)).statusCode).toBe(403);
    expect(
      (await request(outsider, path + suffix, "GET", undefined, foreign))
        .statusCode,
    ).toBe(404);
  }
  expect((await request(reader, path, "POST", captured.input)).statusCode).toBe(
    403,
  );
  expect(
    (
      await request(reader, path + `/${captured.id}/transitions`, "POST", {
        action: "submit",
        stateVersion: 1,
      })
    ).statusCode,
  ).toBe(403);
  await database.transaction(owner.user.id, foreign, async (sql) => {
    for (const table of ["process_versions", "process_version_events"])
      expect(
        (await sql.query(`SELECT * FROM ${table} WHERE process_id=$1`, [id]))
          .rowCount,
      ).toBe(0);
  });
});
it("a submitted copy stays decidable after graph or metadata changes, and the last approval publishes it", async () => {
  const c = await circuitCatalog([
    { name: "Métier", validators: [user(owner)], backups: [] },
    { name: "Publication", validators: [user(owner)], backups: [] },
  ]);
  const id = await createProcessFixture(owner, c);
  const approved = await captureVersion(id);
  for (const action of ["submit", "approve"] as const)
    expect((await transitionVersion(id, approved.id, action)).statusCode).toBe(
      200,
    );
  const initial = await snapshot(id);
  const changed = addNode(initial.document, registry, "core:activity", {
    x: 0,
    y: 0,
  });
  expect(
    (await post(id, tx(initial.document, changed, initial.revision)))
      .statusCode,
  ).toBe(200);
  const decided = await transitionVersion(id, approved.id, "approve");
  expect(decided.statusCode, decided.body).toBe(200);
  const history = await readVersion(id, approved.id);
  expect(history.version).toMatchObject({
    status: "published",
    outdated: true,
  });
  expect(history.snapshot.document).toEqual(initial.document);
  expect(history.events.map((e) => e.action)).toEqual([
    "capture",
    "submit",
    "approve",
    "approve",
    "publish",
  ]);
  expect(
    (await request(owner, `/processes/${id}/context`)).json().process.status,
  ).toBe("active");
  expect(
    (
      await request(owner, `/processes/${id}/versions`, "POST", {
        requestId: randomUUID(),
        processVersion: 1,
        documentRevision: 0,
      })
    ).statusCode,
  ).toBe(409);
  const latest = await captureVersion(id);
  const context = (await request(owner, `/processes/${id}/context`)).json();
  // With a circuit the status follows the versions: a manual status is ignored.
  expect(
    (
      await request(owner, `/catalogs/${c}/processes/${id}`, "PUT", {
        name: "Nouvelle fiche",
        version: context.process.version,
        status: "draft",
      })
    ).statusCode,
  ).toBe(200);
  expect(
    (await request(owner, `/processes/${id}/context`)).json().process.status,
  ).toBe("active");
  expect((await transitionVersion(id, latest.id, "submit")).json().error).toBe(
    "VERSION_OUTDATED",
  );
  expect(
    (await request(owner, `/processes/${id}/versions`)).json()
      .publishedVersionId,
  ).toBe(approved.id);
  expect((await readVersion(id, approved.id)).metadata.name).toBe(
    "Schéma de recette",
  );
});

it("serializes competing publication decisions with one publication and one audit transition", async () => {
  const id = await createProcessFixture(owner, await circuitCatalog()),
    captured = await captureVersion(id);
  expect((await transitionVersion(id, captured.id, "submit")).statusCode).toBe(
    200,
  );
  const state = (await readVersion(id, captured.id)).version.stateVersion;
  const responses = await Promise.all([
    transitionVersion(id, captured.id, "approve", owner, "", state),
    transitionVersion(id, captured.id, "approve", owner, "", state),
  ]);
  expect(responses.map((r) => r.statusCode).sort()).toEqual([200, 403]);
  expect(
    (await readVersion(id, captured.id)).events.filter(
      (e) => e.action === "publish",
    ),
  ).toHaveLength(1);
  expect(
    (
      await admin.query(
        "SELECT count(*)::int AS n FROM process_versions WHERE org_id=$1 AND process_id=$2 AND status='published'",
        [organization, id],
      )
    ).rows[0].n,
  ).toBe(1);
});
it("paginates summaries without full snapshots, rejects mixed process/version targets and enforces runtime immutability", async () => {
  const id = await createProcessFixture(),
    other = await createProcessFixture();
  const first = await captureVersion(id);
  for (let i = 0; i < 11; i++) await captureVersion(id);
  const page = processVersionsSchema.parse(
    (await request(owner, `/processes/${id}/versions?page=2&limit=5`)).json(),
  );
  expect(page.total).toBe(12);
  expect(page.versions.map((v) => v.number)).toEqual([7, 6, 5, 4, 3]);
  expect(page.versions[0]).not.toHaveProperty("snapshot");
  expect(
    (await request(owner, `/processes/${other}/versions/${first.id}`))
      .statusCode,
  ).toBe(404);
  expect(
    (await request(owner, `/processes/${id}/versions?limit=51`)).statusCode,
  ).toBe(400);
  expect(
    (await request(owner, `/processes/${id}/versions?search=absent`)).json()
      .total,
  ).toBe(0);
  for (const sql of [
    "UPDATE process_versions SET snapshot='{}' WHERE org_id=$1 AND id=$2",
    "DELETE FROM process_versions WHERE org_id=$1 AND id=$2",
    "UPDATE process_version_events SET reason='altérée' WHERE org_id=$1 AND version_id=$2",
    "DELETE FROM process_version_events WHERE org_id=$1 AND version_id=$2",
  ]) {
    await expect(
      database.transaction(owner.user.id, organization, (client) =>
        client.query(sql, [organization, first.id]),
      ),
    ).rejects.toMatchObject({ code: "42501" });
  }
  expect((await readVersion(id, first.id)).version.status).toBe("draft");
});
it("rejects version captures and decisions without CSRF and refuses unbounded event histories", async () => {
  const id = await createProcessFixture(),
    captured = await captureVersion(id);
  const response = await app.inject({
    url: `/api/v1/processes/${id}/versions`,
    method: "POST",
    headers: {
      cookie: `scalengi_session=${owner.user.id}`,
      origin,
      "x-organization-id": organization,
      "content-type": "application/json",
    },
    payload: JSON.stringify({ ...captured.input, requestId: randomUUID() }),
  });
  expect(response.statusCode).toBe(403);
  await admin.query(
    "UPDATE process_versions SET state_version=200 WHERE org_id=$1 AND id=$2",
    [organization, captured.id],
  );
  expect(
    (
      await request(
        owner,
        `/processes/${id}/versions/${captured.id}/transitions`,
        "POST",
        { action: "submit", stateVersion: 200 },
      )
    ).statusCode,
  ).toBe(400);
  await admin.query(
    "UPDATE process_versions SET number=1000 WHERE org_id=$1 AND id=$2",
    [organization, captured.id],
  );
  expect(
    (
      await request(owner, `/processes/${id}/versions`, "POST", {
        ...captured.input,
        requestId: randomUUID(),
      })
    ).json().error,
  ).toBe("CAPACITY_REACHED");
});

async function populated(cat = catalog) {
  const id = await createProcessFixture(owner, cat);
  const before = await snapshot(id);
  const document = addNode(
    before.document,
    registry,
    "core:activity",
    { x: 10, y: 20 },
    "Historique",
  );
  expect((await post(id, tx(before.document, document, 0))).statusCode).toBe(
    200,
  );
  return { id, elementId: document.nodes[0]!.id };
}
async function restorationInput(
  id: string,
  version: string,
  sessionId?: string,
) {
  const preview = await request(
    owner,
    `/processes/${id}/versions/${version}/restore-preview`,
  );
  expect(preview.statusCode, preview.body).toBe(200);
  const heads = preview.json();
  const session =
    sessionId ??
    (
      await request(
        owner,
        `/processes/${id}/document/live/sessions`,
        "POST",
        {},
      )
    ).json().sessionId;
  return {
    requestId: randomUUID(),
    sessionId: session,
    reason: "Reprendre la version examinée",
    documentRevision: heads.documentRevision,
    processVersion: heads.processVersion,
    responsibilityRevision: heads.responsibilityRevision,
    linkRevision: heads.linkRevision,
  };
}
it("links filter target search and historic labels by current rights and enforce tenant, revision and FK integrity", async () => {
  const { id, elementId } = await populated();
  const targetCatalog = (
    await request(owner, "/catalogs", "POST", { name: "Cible confidentielle" })
  ).json().id;
  const named = async (name: string, cat = targetCatalog) => {
    const created = await request(owner, `/catalogs/${cat}/processes`, "POST", {
      name,
      status: "active",
    });
    expect(created.statusCode).toBe(200);
    return created.json().id as string;
  };
  const target = await named("Cible confidentielle A");
  const second = await named("Cible confidentielle B");
  const linkPath = `/processes/${id}/document/elements/${elementId}/links`;
  const links = [
    { targetType: "process", targetId: target },
    { targetType: "process", targetId: second },
  ];
  // A catalog is not a link target: the contract refuses it.
  expect(
    (
      await request(owner, linkPath, "PUT", {
        revision: 0,
        links: [{ targetType: "catalog", targetId: targetCatalog }],
      })
    ).statusCode,
  ).toBe(400);
  expect(
    (
      await request(
        owner,
        `/processes/${id}/link-targets?search=Cible&targetType=catalog`,
      )
    ).statusCode,
  ).toBe(400);
  expect(
    (await request(owner, linkPath, "PUT", { revision: 0, links })).statusCode,
  ).toBe(200);
  const copy = await captureVersion(id);
  const hidden = (await request(reader, linkPath)).json();
  expect(hidden.links).toEqual([]);
  expect(hidden.unavailable).toBe(2);
  expect(JSON.stringify(hidden)).not.toContain(target);
  // A reader reads neither the version nor its frozen links.
  expect(
    (await request(reader, `/processes/${id}/versions/${copy.id}`)).statusCode,
  ).toBe(403);
  const frozenPath = `/processes/${id}/versions/${copy.id}/elements/${elementId}/links`;
  const frozenHidden = await request(reader, frozenPath);
  expect(frozenHidden.statusCode).toBe(403);
  expect(frozenHidden.body).not.toContain(target);
  const frozenOwner = (await request(owner, frozenPath)).json();
  expect(frozenOwner.links).toHaveLength(2);
  expect(frozenOwner.editable).toBe(false);
  const search = (
    await request(
      reader,
      `/processes/${id}/link-targets?search=Cible&targetType=process`,
    )
  ).json();
  expect(search.total).toBe(0);
  expect(search.targets).toEqual([]);
  expect(
    (await request(reader, linkPath, "PUT", { revision: 1, links: [] }))
      .statusCode,
  ).toBe(403);
  expect(
    (await request(owner, linkPath, "PUT", { revision: 0, links: [] }))
      .statusCode,
  ).toBe(409);
  const foreignCatalog = (
    await request(
      outsider,
      "/catalogs",
      "POST",
      { name: "Cible étrangère" },
      foreign,
    )
  ).json().id;
  const foreignProcess = await createProcessFixture(
    outsider,
    foreignCatalog,
    foreign,
  );
  expect(
    (
      await request(owner, linkPath, "PUT", {
        revision: 1,
        links: [{ targetType: "process", targetId: foreignProcess }],
      })
    ).statusCode,
  ).toBe(403);
  expect(
    (
      await request(
        owner,
        `/catalogs/${targetCatalog}/processes/${target}`,
        "DELETE",
      )
    ).statusCode,
  ).toBe(409);
  expect(
    (await request(owner, linkPath, "PUT", { revision: 1, links })).statusCode,
  ).toBe(200);
  const captured = await readVersion(id, copy.id);
  expect(captured.links).toHaveLength(2);
  expect(captured.version.outdated).toBe(true);
  const ownSearch = (
    await request(
      owner,
      `/processes/${id}/link-targets?targetType=process&search=Cible&limit=1`,
    )
  ).json();
  expect(ownSearch.targets).toHaveLength(1);
  expect(ownSearch.total).toBe(2);
  // A link first chooses a catalog, among those holding diagrams the
  // person can read; the search then stays inside it.
  const scopes = (actor = owner) =>
    request(actor, `/processes/${id}/link-scopes?targetType=process`);
  const owned = (await scopes()).json().scopes;
  expect(owned).toContainEqual({
    id: targetCatalog,
    name: "Cible confidentielle",
    count: 2,
  });
  expect(
    (await scopes(reader))
      .json()
      .scopes.some((scope: { id: string }) => scope.id === targetCatalog),
  ).toBe(false);
  const scoped = (scopeId: string, actor = owner) =>
    request(
      actor,
      `/processes/${id}/link-targets?targetType=process&search=&scopeId=${scopeId}`,
    );
  const inside = (await scoped(targetCatalog)).json();
  expect(inside.total).toBe(2);
  expect(
    inside.targets.every(
      (item: { catalogId: string }) => item.catalogId === targetCatalog,
    ),
  ).toBe(true);
  expect((await scoped(targetCatalog, reader)).json().total).toBe(0);
  expect((await scoped(foreignCatalog)).json().total).toBe(0);
  expect((await scoped("not-an-id")).statusCode).toBe(400);
  expect(
    (
      await request(
        outsider,
        `/processes/${id}/link-scopes`,
        "GET",
        undefined,
        foreign,
      )
    ).statusCode,
  ).not.toBe(200);
});
it("diagram links may open one element of the target, frozen in versions and falling back when it is removed", async () => {
  const { id, elementId } = await populated();
  const { id: target, elementId: targetElement } = await populated();
  const linkPath = `/processes/${id}/document/elements/${elementId}/links`;
  // The element must exist in the target diagram.
  const missing = await request(owner, linkPath, "PUT", {
    revision: 0,
    links: [
      { targetType: "process", targetId: target, targetElementId: "absent" },
    ],
  });
  expect(missing.statusCode).toBe(409);
  expect(missing.json().error).toBe("LINK_TARGET_ELEMENT_UNAVAILABLE");
  const saved = await request(owner, linkPath, "PUT", {
    revision: 0,
    links: [
      {
        targetType: "process",
        targetId: target,
        targetElementId: targetElement,
      },
    ],
  });
  expect(saved.statusCode, saved.body).toBe(200);
  expect(saved.json().links).toEqual([
    expect.objectContaining({
      targetType: "process",
      targetId: target,
      targetElementId: targetElement,
      targetElementLabel: "Historique",
    }),
  ]);
  // Element labels are only read for targets that pass the diagram rights filter
  // (the hidden-target case is covered by the rights test above).
  const copy = await captureVersion(id);
  const frozen = (
    await request(
      owner,
      `/processes/${id}/versions/${copy.id}/elements/${elementId}/links`,
    )
  ).json();
  expect(frozen.links[0].targetElementId).toBe(targetElement);
  // Removing the element in the target keeps the link on the whole diagram.
  const current = await snapshot(target);
  const emptied = {
    ...current.document,
    nodes: current.document.nodes.filter(
      (node: { id: string }) => node.id !== targetElement,
    ),
  };
  expect(
    (await post(target, tx(current.document, emptied, current.revision)))
      .statusCode,
  ).toBe(200);
  const fallback = (await request(owner, linkPath)).json();
  expect(fallback.links[0]).toMatchObject({
    targetId: target,
    targetElementId: targetElement,
    targetElementMissing: true,
  });
  expect(fallback.links[0].targetElementLabel).toBeUndefined();
  // Links without an element keep their former shape.
  const plain = await request(owner, linkPath, "PUT", {
    revision: 1,
    links: [{ targetType: "process", targetId: target }],
  });
  expect(plain.statusCode, plain.body).toBe(200);
  expect(plain.json().links[0].targetElementId).toBeUndefined();
});
it("a diagram lists its parents: readable elements of other diagrams linking to it", async () => {
  const { id: parent, elementId } = await populated();
  const { id: child, elementId: childElement } = await populated();
  expect(
    (await request(owner, `/processes/${child}/link-sources`)).json(),
  ).toEqual({
    sources: [],
    hidden: 0,
  });
  expect(
    (
      await request(
        owner,
        `/processes/${parent}/document/elements/${elementId}/links`,
        "PUT",
        {
          revision: 0,
          links: [
            {
              targetType: "process",
              targetId: child,
              targetElementId: childElement,
            },
          ],
        },
      )
    ).statusCode,
  ).toBe(200);
  const sources = (
    await request(owner, `/processes/${child}/link-sources`)
  ).json();
  expect(sources.hidden).toBe(0);
  expect(sources.sources).toEqual([
    expect.objectContaining({
      processId: parent,
      elementId,
      elementLabel: "Historique",
      targetElementId: childElement,
    }),
  ]);
  // The parent itself has no parent; a foreign organization sees nothing.
  expect(
    (await request(owner, `/processes/${parent}/link-sources`)).json().sources,
  ).toEqual([]);
  expect(
    (
      await request(
        outsider,
        `/processes/${child}/link-sources`,
        "GET",
        undefined,
        foreign,
      )
    ).statusCode,
  ).not.toBe(200);
});
it("lists a readable parent placed after 200 hidden links (rights before LIMIT, ADR 0011)", async () => {
  const { id: child } = await populated();
  const { id: visible, elementId } = await populated();
  expect(
    (
      await request(
        owner,
        `/processes/${visible}/document/elements/${elementId}/links`,
        "PUT",
        { revision: 0, links: [{ targetType: "process", targetId: child }] },
      )
    ).statusCode,
  ).toBe(200);
  // A diagram of a catalog the reader cannot open, whose name sorts first,
  // holds 200 elements linking to the child.
  const secret = (
    await request(owner, "/catalogs", "POST", { name: "Catalogue privé" })
  ).json().id as string;
  const hiddenProcess = (
    await request(owner, `/catalogs/${secret}/processes`, "POST", {
      name: "A privé",
      status: "active",
    })
  ).json().id as string;
  const blank = await snapshot(hiddenProcess);
  const secretDocument = addNode(
    blank.document,
    registry,
    "core:activity",
    { x: 10, y: 20 },
    "Secret",
  );
  expect(
    (await post(hiddenProcess, tx(blank.document, secretDocument, 0)))
      .statusCode,
  ).toBe(200);
  await admin.query(
    `INSERT INTO modeling_elements(org_id,document_id,id,ordinal,kind,type,label,position,size,properties)
     SELECT $1,$2,'hidden-'||g,g,'node','core:activity','A '||g,'{"x":0,"y":0}','{"width":10,"height":10}','{}'
     FROM generate_series(1,200) g`,
    [organization, hiddenProcess],
  );
  await admin.query(
    `INSERT INTO modeling_process_links(org_id,process_id,element_id,target_type,target_id,target_process_id)
     SELECT $1,$2,'hidden-'||g,'process',$3,$3 FROM generate_series(1,200) g`,
    [organization, hiddenProcess, child],
  );
  const response = await request(reader, `/processes/${child}/link-sources`);
  expect(response.statusCode, response.body).toBe(200);
  expect(response.json()).toEqual({
    sources: [expect.objectContaining({ processId: visible, elementId })],
    hidden: 200,
  });
  expect(response.body).not.toContain(hiddenProcess);
  expect(response.body).not.toContain("A privé");
}, 20000);
it("restores graph, metadata, responsibilities and links atomically with a backup, native peer replay and an idempotent receipt", async () => {
  const { id, elementId } = await populated();
  const linkPath = `/processes/${id}/document/elements/${elementId}/links`;
  const target = await createProcessFixture();
  expect(
    (
      await request(owner, linkPath, "PUT", {
        revision: 0,
        links: [{ targetType: "process", targetId: target }],
      })
    ).statusCode,
  ).toBe(200);
  const rp = `/processes/${id}/document/elements/${elementId}/responsibilities`;
  expect(
    (
      await request(owner, rp, "PUT", {
        revision: 0,
        assignments: [
          { type: "executor", subjectType: "user", subjectId: owner.user.id },
        ],
      })
    ).statusCode,
  ).toBe(200);
  const copy = await captureVersion(id);
  const immutable = await readVersion(id, copy.id);
  const first = await snapshot(id);
  const changed = renameNode(first.document, elementId, "Courant modifié");
  expect(
    (await post(id, tx(first.document, changed, first.revision))).statusCode,
  ).toBe(200);
  const context = (await request(owner, `/processes/${id}/context`)).json();
  expect(
    (
      await request(owner, `/catalogs/${catalog}/processes/${id}`, "PUT", {
        name: "Fiche modifiée",
        version: context.process.version,
      })
    ).statusCode,
  ).toBe(200);
  expect(
    (await request(owner, linkPath, "PUT", { revision: 1, links: [] }))
      .statusCode,
  ).toBe(200);
  expect(
    (await request(owner, rp, "PUT", { revision: 1, assignments: [] }))
      .statusCode,
  ).toBe(200);
  const current = await snapshot(id);
  const input = await restorationInput(
    id,
    copy.id,
    editors.get(owner.user.id + organization + `/processes/${id}/document`)!.id,
  );
  const response = await request(
    owner,
    `/processes/${id}/versions/${copy.id}/restore`,
    "POST",
    input,
  );
  expect(response.statusCode, response.body).toBe(200);
  const restored = response.json();
  expect(restored.documentRevision).toBe(current.revision + 2);
  expect((await snapshot(id)).document).toEqual(immutable.snapshot.document);
  expect(
    (await request(owner, `/processes/${id}/context`)).json().process.name,
  ).toBe(immutable.metadata.name);
  expect((await request(owner, rp)).json().direct).toHaveLength(1);
  expect((await request(owner, linkPath)).json().links).toHaveLength(1);
  const backup = await readVersion(id, restored.backupVersionId);
  expect(backup.snapshot.document).toEqual(current.document);
  expect(backup.metadata.name).toBe("Fiche modifiée");
  const afterCopy = await readVersion(id, copy.id);
  expect(afterCopy.snapshot).toEqual(immutable.snapshot);
  expect(afterCopy.events).toEqual(immutable.events);
  expect(afterCopy.version.status).toBe(immutable.version.status);
  const journal = (
    await request(
      owner,
      `/processes/${id}/document/commits?after=${current.revision}`,
    )
  ).json();
  expect(journal.commits).toHaveLength(2);
  let replay = { revision: current.revision, document: current.document };
  for (const commit of journal.commits)
    replay = applyTransaction(
      replay,
      parseTransaction(commit.transaction),
      registry,
    );
  expect(replay.document).toEqual(immutable.snapshot.document);
  await admin.query(
    "UPDATE modeling_sessions SET expires_at=clock_timestamp()-interval '1 second' WHERE org_id=$1 AND document_id=$2 AND id=$3",
    [organization, id, input.sessionId],
  );
  const retry = await request(
    owner,
    `/processes/${id}/versions/${copy.id}/restore`,
    "POST",
    input,
  );
  expect(retry.statusCode, retry.body).toBe(200);
  expect(retry.json()).toEqual(restored);
  expect((await snapshot(id)).revision).toBe(restored.documentRevision);
  expect(
    (
      await request(
        owner,
        `/processes/${id}/versions/${copy.id}/restore`,
        "POST",
        { ...input, reason: "Autre intention" },
      )
    ).statusCode,
  ).toBe(409);
});
it("restoration rejects stale heads, readers, foreign tenants and another tab's lease without creating a backup", async () => {
  const { id, elementId } = await populated();
  const copy = await captureVersion(id);
  const input = await restorationInput(id, copy.id);
  const path = `/processes/${id}/versions/${copy.id}/restore`;
  expect((await request(reader, path, "POST", input)).statusCode).toBe(403);
  expect(
    (await request(outsider, path, "POST", input, foreign)).statusCode,
  ).toBe(404);
  expect(
    (await request(owner, path, "POST", { ...input, reason: " " })).statusCode,
  ).toBe(400);
  expect(
    (await request(owner, path, "POST", { ...input, documentRevision: 99 }))
      .statusCode,
  ).toBe(409);
  const other = (
    await request(owner, `/processes/${id}/document/live/sessions`, "POST", {})
  ).json().sessionId;
  expect(
    (
      await request(owner, `/processes/${id}/document/live/${other}`, "POST", {
        sequence: 1,
        presence: { selectedElementIds: [elementId] },
        lockIds: [elementId],
      })
    ).statusCode,
  ).toBe(200);
  // Release the fixture's prior creation lease, then let the other tab acquire a real fenced lease.
  const previous = editors.get(
    owner.user.id + organization + `/processes/${id}/document`,
  )!;
  await request(
    owner,
    `/processes/${id}/document/live/${previous.id}`,
    "POST",
    {
      sequence: ++previous.sequence,
      presence: { selectedElementIds: [] },
      lockIds: [],
    },
  );
  await request(owner, `/processes/${id}/document/live/${other}`, "POST", {
    sequence: 2,
    presence: { selectedElementIds: [elementId] },
    lockIds: [elementId],
  });
  const blocked = await request(owner, path, "POST", input);
  expect(blocked.statusCode, blocked.body).toBe(409);
  expect(blocked.json().error).toBe("RESTORE_EDITOR_BUSY");
  expect((await request(owner, `/processes/${id}/versions`)).json().total).toBe(
    1,
  );
  expect((await snapshot(id)).revision).toBe(1);
});
it("keeps moved shape and link texts through saving, versions, restore and public shares", async () => {
  // Modeling 1.0.0 (cc94b9e): labelOffset and labelPosition survive the element table.
  const id = await createProcessFixture();
  const initial = await snapshot(id);
  let drawn = addNode(
    initial.document,
    registry,
    "bpmn:start-event",
    { x: 0, y: 0 },
    "Demande reçue",
  );
  drawn = addNode(drawn, registry, "bpmn:task", { x: 240, y: 0 }, "Traiter");
  drawn = connectNodes(drawn, drawn.nodes[0]!.id, drawn.nodes[1]!.id);
  expect((await post(id, tx(initial.document, drawn, 0))).statusCode).toBe(200);
  const [event, edge] = [drawn.nodes[0]!.id, drawn.edges[0]!.id];
  let moved = moveNodeLabel(drawn, event, { x: 18, y: -42 });
  moved = placeLinkLabel(moved, edge, {
    along: "end",
    beside: true,
    offset: { x: 6, y: -12 },
  });
  expect((await post(id, tx(drawn, moved, 1))).statusCode).toBe(200);
  const saved = await snapshot(id);
  expect(saved.document).toEqual(moved);
  expect(saved.document.nodes[0]!.labelOffset).toEqual({ x: 18, y: -42 });
  expect(saved.document.edges[0]!.labelPosition).toEqual({
    along: "end",
    beside: true,
    offset: { x: 6, y: -12 },
  });
  const rows = await admin.query(
    "SELECT kind,label_offset,label_position FROM modeling_elements WHERE org_id=$1 AND document_id=$2 AND (label_offset IS NOT NULL OR label_position IS NOT NULL) ORDER BY kind",
    [organization, id],
  );
  expect(rows.rows).toEqual([
    {
      kind: "edge",
      label_offset: null,
      label_position: { along: "end", beside: true, offset: { x: 6, y: -12 } },
    },
    { kind: "node", label_offset: { x: 18, y: -42 }, label_position: null },
  ]);
  // A version keeps the moved texts; a restore brings them back after a reset.
  const copy = await captureVersion(id);
  expect((await readVersion(id, copy.id)).snapshot.document).toEqual(moved);
  // A public share reads the published copy with its moved texts.
  for (const action of ["publish"] as const)
    expect((await transitionVersion(id, copy.id, action)).statusCode).toBe(200);
  const share = await request(owner, `/processes/${id}/public-shares`, "POST", {
    expiresInDays: 7,
  });
  expect(share.statusCode, share.body).toBe(200);
  const shared = await app.inject(
    `/api/public/processes/${share.json().token}`,
  );
  expect(shared.statusCode, shared.body).toBe(200);
  expect(shared.json().snapshot.document).toEqual(moved);
  let reset = moveNodeLabel(moved, event, null);
  reset = placeLinkLabel(reset, edge, null);
  expect((await post(id, tx(moved, reset, 2))).statusCode).toBe(200);
  const current = await snapshot(id);
  expect(current.document.nodes[0]!.labelOffset).toBeUndefined();
  expect(current.document.edges[0]!.labelPosition).toBeUndefined();
  const restored = await request(
    owner,
    `/processes/${id}/versions/${copy.id}/restore`,
    "POST",
    await restorationInput(
      id,
      copy.id,
      editors.get(owner.user.id + organization + `/processes/${id}/document`)!
        .id,
    ),
  );
  expect(restored.statusCode, restored.body).toBe(200);
  expect((await snapshot(id)).document).toEqual(moved);
  // Out-of-contract positions are refused by the native validation.
  const far = structuredClone(moved);
  far.nodes[0]!.labelOffset = { x: 2001, y: 0 };
  expect((await post(id, tx(moved, far, 4))).statusCode).toBe(400);
});
it("restoration rolls back when a historical subject or disabled library cannot be restored", async () => {
  const { id, elementId } = await populated();
  const rp = `/processes/${id}/document/elements/${elementId}/responsibilities`;
  const role = (
    await request(owner, "/roles", "POST", { name: "Fonction historique" })
  ).json().id;
  await request(owner, rp, "PUT", {
    revision: 0,
    assignments: [{ type: "executor", subjectType: "role", subjectId: role }],
  });
  const copy = await captureVersion(id);
  await request(owner, rp, "PUT", { revision: 1, assignments: [] });
  expect((await request(owner, `/roles/${role}`, "DELETE")).statusCode).toBe(
    200,
  );
  const input = await restorationInput(id, copy.id);
  const response = await request(
    owner,
    `/processes/${id}/versions/${copy.id}/restore`,
    "POST",
    input,
  );
  expect(response.statusCode, response.body).toBe(409);
  expect(response.json().error).toBe("RESPONSIBILITY_SUBJECT_UNAVAILABLE");
  expect((await request(owner, `/processes/${id}/versions`)).json().total).toBe(
    1,
  );
  expect((await snapshot(id)).revision).toBe(1);
  // A disabled family is rejected after backup construction, exercising rollback of all writes.
  const second = await populated();
  const secondCopy = await captureVersion(second.id);
  const secondInput = await restorationInput(
    second.id,
    secondCopy.id,
    editors.get(
      owner.user.id + organization + `/processes/${second.id}/document`,
    )!.id,
  );
  const cat = (await request(owner, `/catalogs/${catalog}`)).json().catalog;
  const changedCatalog = await request(owner, `/catalogs/${catalog}`, "PUT", {
    name: cat.name,
    version: cat.version,
    libraryKeys: ["bpmn"],
  });
  expect(changedCatalog.statusCode, changedCatalog.body).toBe(200);
  try {
    const rejected = await request(
      owner,
      `/processes/${second.id}/versions/${secondCopy.id}/restore`,
      "POST",
      secondInput,
    );
    expect(rejected.statusCode, rejected.body).toBe(403);
    expect(
      (await request(owner, `/processes/${second.id}/versions`)).json().total,
    ).toBe(1);
    expect((await snapshot(second.id)).revision).toBe(1);
  } finally {
    const c = (await request(owner, `/catalogs/${catalog}`)).json().catalog;
    await request(owner, `/catalogs/${catalog}`, "PUT", {
      name: c.name,
      version: c.version,
      libraryKeys: [],
    });
  }
});

it("lets a delegated process editor restore without granting governance and rechecks revoked rights on a receipt retry", async () => {
  const { id, elementId } = await populated();
  const copy = await captureVersion(id);
  const prior = editors.get(
    owner.user.id + organization + `/processes/${id}/document`,
  )!;
  await request(owner, `/processes/${id}/document/live/${prior.id}`, "DELETE");
  expect(
    (
      await request(owner, `/processes/${id}/permissions`, "POST", {
        userId: reader.user.id,
        permission: "edit",
      })
    ).statusCode,
  ).toBe(200);
  const heads = (
    await request(
      reader,
      `/processes/${id}/versions/${copy.id}/restore-preview`,
    )
  ).json();
  expect(heads.editable).toBe(true);
  const sessionId = (
    await request(reader, `/processes/${id}/document/live/sessions`, "POST", {})
  ).json().sessionId;
  const input = {
    requestId: randomUUID(),
    sessionId,
    reason: "Restauration déléguée",
    documentRevision: heads.documentRevision,
    processVersion: heads.processVersion,
    responsibilityRevision: heads.responsibilityRevision,
    linkRevision: heads.linkRevision,
  };
  const path = `/processes/${id}/versions/${copy.id}/restore`;
  expect((await request(reader, path, "POST", input)).statusCode).toBe(200);
  expect((await snapshot(id)).document.nodes[0]!.id).toBe(elementId);
  const versions = (await request(reader, `/processes/${id}/versions`)).json();
  expect(versions.editable).toBe(true);
  expect(versions.manageable).toBe(false);
  expect(versions.total).toBe(2);
  const grant = (await request(owner, `/processes/${id}/permissions`))
    .json()
    .permissions.find((g: { userId: string }) => g.userId === reader.user.id);
  await request(owner, `/processes/${id}/permissions/${grant.id}`, "DELETE");
  expect((await request(reader, path, "POST", input)).statusCode).toBe(403);
  expect((await snapshot(id)).revision).toBe(3);
});

it("copies a sequential circuit, lets any assigned reader decide, and prevents governance bypass or duplicate stage decisions", async () => {
  const steps = [
    { name: "Métier", validators: [user(reader)], backups: [] },
    { name: "Publication", validators: [user(owner)], backups: [] },
  ];
  const c = await circuitCatalog(steps);
  const { id } = await populated(c);
  const configPath = `/catalogs/${c}/validation`;
  expect(
    (
      await request(reader, configPath, "PUT", {
        ...circuitInput(steps),
        revision: 1,
      })
    ).statusCode,
  ).toBe(403);
  expect(
    (
      await request(owner, configPath, "PUT", {
        ...circuitInput(steps),
        revision: 0,
      })
    ).statusCode,
  ).toBe(409);
  expect(
    (await request(outsider, configPath, "GET", undefined, foreign)).statusCode,
  ).toBe(404);
  const copy = await captureVersion(id);
  expect((await transitionVersion(id, copy.id, "submit")).statusCode).toBe(200);
  // Later config edits do not mutate a submitted circuit.
  expect(
    (
      await request(owner, configPath, "PUT", {
        ...circuitInput([]),
        enabled: false,
        revision: 1,
      })
    ).statusCode,
  ).toBe(200);
  const progressPath = `/processes/${id}/versions/${copy.id}/review`;
  const first = (await request(reader, progressPath)).json();
  expect(first.stage).toBe(0);
  expect(first.steps).toEqual(steps);
  expect(first.canDecide).toBe(true);
  expect(
    (await transitionVersion(id, copy.id, "approve", owner)).statusCode,
  ).toBe(403);
  const before = (await readVersion(id, copy.id)).version.stateVersion;
  const competing = await Promise.all([
    transitionVersion(id, copy.id, "approve", reader, "", before),
    transitionVersion(id, copy.id, "approve", reader, "", before),
  ]);
  expect(competing.map((r) => r.statusCode).sort()).toEqual([200, 403]);
  // Once their stage is decided, the reader no longer reads the review.
  expect((await request(reader, progressPath)).statusCode).toBe(403);
  expect((await request(owner, progressPath)).json().decisions).toHaveLength(1);
  expect((await readVersion(id, copy.id)).version.status).toBe("review");
  expect(
    (await transitionVersion(id, copy.id, "approve", reader, "", before))
      .statusCode,
  ).toBe(403);
  expect((await request(reader, progressPath)).statusCode).toBe(403);
  expect(
    (await transitionVersion(id, copy.id, "approve", owner)).statusCode,
  ).toBe(200);
  // The last approval publishes.
  expect((await readVersion(id, copy.id)).version.status).toBe("published");
  expect((await request(owner, progressPath)).json().decisions).toHaveLength(2);
  expect(
    (
      await transitionVersion(
        id,
        copy.id,
        "publish",
        reader,
        "",
        (await readVersion(id, copy.id)).version.stateVersion,
      )
    ).statusCode,
  ).toBe(403);
});

it("resolves current role membership, records rejection, and restarts from the first step on resubmission", async () => {
  const role = (
    await request(owner, "/roles", "POST", { name: "Validation recette" })
  ).json().id;
  const steps = [
    {
      name: "Qualité",
      validators: [{ subjectType: "role", subjectId: role }],
      backups: [],
    },
  ];
  expect(
    (
      await request(owner, `/members/${reader.user.id}`, "PUT", {
        role: "member",
        roleIds: [role],
      })
    ).statusCode,
  ).toBe(200);
  const c = await circuitCatalog(steps);
  const { id } = await populated(c);
  const copy = await captureVersion(id);
  await transitionVersion(id, copy.id, "submit");
  expect(
    (await transitionVersion(id, copy.id, "reject", reader, "À corriger"))
      .statusCode,
  ).toBe(200);
  expect((await readVersion(id, copy.id)).version.status).toBe("draft");
  await transitionVersion(id, copy.id, "submit");
  expect(
    (
      await request(reader, `/processes/${id}/versions/${copy.id}/review`)
    ).json().round,
  ).toBe(2);
  await request(owner, `/members/${reader.user.id}`, "PUT", {
    role: "member",
    roleIds: [],
  });
  const state = (await readVersion(id, copy.id)).version.stateVersion;
  expect(
    (await transitionVersion(id, copy.id, "approve", reader, "", state))
      .statusCode,
  ).toBe(403);
  // No longer a validator, the reader no longer reads the review either.
  expect(
    (await request(reader, `/processes/${id}/versions/${copy.id}/review`))
      .statusCode,
  ).toBe(403);
  const removed = [
    {
      name: "Absent",
      validators: [{ subjectType: "user", subjectId: outsider.user.id }],
      backups: [],
    },
  ];
  expect(
    (
      await request(owner, `/catalogs/${c}/validation`, "PUT", {
        ...circuitInput(removed),
        revision: 1,
      })
    ).statusCode,
  ).toBe(409);
});

it("shares only a published immutable copy, exposes no business relations, and revokes or expires opaque tokens", async () => {
  const { id, elementId } = await populated();
  const path = `/processes/${id}/public-shares`;
  expect(
    (await request(owner, path, "POST", { expiresInDays: 7 })).statusCode,
  ).toBe(409);
  const copy = await captureVersion(id);
  for (const action of ["publish"] as const)
    expect((await transitionVersion(id, copy.id, action)).statusCode).toBe(200);
  expect(
    (await request(reader, path, "POST", { expiresInDays: 7 })).statusCode,
  ).toBe(403);
  const created = await request(owner, path, "POST", { expiresInDays: 7 });
  expect(created.statusCode, created.body).toBe(200);
  const share = created.json(),
    publicPath = `/api/public/processes/${share.token}`;
  expect(share.token).toMatch(/^[0-9a-f]{64}$/);
  const anonymous = await app.inject(publicPath);
  expect(anonymous.statusCode, anonymous.body).toBe(200);
  const body = anonymous.json();
  expect(Object.keys(body).sort()).toEqual([
    "description",
    "expiresAt",
    "name",
    "snapshot",
    "versionNumber",
  ]);
  expect(body.snapshot.editable).toBe(false);
  expect(body.snapshot.document.nodes[0].id).toBe(elementId);
  // Archiving the entry closes the link, restoring reopens it.
  const status = (
    await admin.query("SELECT status FROM processes WHERE id=$1", [id])
  ).rows[0].status;
  await admin.query("UPDATE processes SET status='archived' WHERE id=$1", [id]);
  expect((await app.inject(publicPath)).statusCode).toBe(404);
  await admin.query("UPDATE processes SET status=$2 WHERE id=$1", [id, status]);
  expect((await app.inject(publicPath)).statusCode).toBe(200);
  const original = body.snapshot.document;
  const live = await snapshot(id);
  await post(
    id,
    tx(
      live.document,
      renameNode(live.document, elementId, "Travail privé"),
      live.revision,
    ),
  );
  expect((await app.inject(publicPath)).json().snapshot.document).toEqual(
    original,
  );
  const nextPublication = await captureVersion(id);
  for (const action of ["publish"] as const)
    expect(
      (await transitionVersion(id, nextPublication.id, action)).statusCode,
    ).toBe(200);
  expect((await app.inject(publicPath)).json().snapshot.document).toEqual(
    original,
  );
  expect((await app.inject(publicPath)).json().versionNumber).toBe(
    body.versionNumber,
  );
  const listed = (await request(owner, path)).json();
  expect(JSON.stringify(listed)).not.toContain(share.token);
  const stored = (
    await admin.query(
      "SELECT token_hash FROM process_public_shares WHERE id=$1",
      [share.id],
    )
  ).rows[0].token_hash;
  expect(stored).not.toBe(share.token);
  expect(
    (await request(reader, `${path}/${share.id}`, "DELETE")).statusCode,
  ).toBe(403);
  expect(
    (await request(owner, `${path}/${share.id}`, "DELETE")).statusCode,
  ).toBe(200);
  expect((await app.inject(publicPath)).statusCode).toBe(404);
  const second = (
    await request(owner, path, "POST", { expiresInDays: 1 })
  ).json();
  await admin.query(
    "UPDATE process_public_shares SET expires_at=now()-interval '1 second' WHERE id=$1",
    [second.id],
  );
  expect(
    (await app.inject(`/api/public/processes/${second.token}`)).statusCode,
  ).toBe(404);
  expect(
    (await app.inject(`/api/public/processes/${"f".repeat(64)}`)).statusCode,
  ).toBe(404);
  await database.transaction(reader.user.id, null, async (sql) =>
    expect(
      (await sql.query("SELECT id FROM process_public_shares")).rowCount,
    ).toBe(0),
  );
});

it("projects canvas business data in one authorized batch and hides revoked targets without leaking their labels or identifiers", async () => {
  const empty = await createProcessFixture();
  expect(
    (await request(owner, `/processes/${empty}/canvas-projection`)).json(),
  ).toEqual({
    documentRevision: 0,
    responsibilityRevision: 0,
    linkRevision: 0,
    assignments: [],
    links: [],
  });
  const { id, elementId } = await populated();
  const otherCatalog = (
    await request(owner, "/catalogs", "POST", { name: "Cible privée" })
  ).json().id;
  const target = await createProcessFixture(owner, otherCatalog);
  await request(
    owner,
    `/processes/${id}/document/elements/${elementId}/responsibilities`,
    "PUT",
    {
      revision: 0,
      assignments: [
        { type: "executor", subjectType: "user", subjectId: owner.user.id },
      ],
    },
  );
  await request(
    owner,
    `/processes/${id}/document/elements/${elementId}/links`,
    "PUT",
    { revision: 0, links: [{ targetType: "process", targetId: target }] },
  );
  const path = `/processes/${id}/canvas-projection`;
  const ownerBatch = await request(owner, path);
  expect(ownerBatch.statusCode, ownerBatch.body).toBe(200);
  expect(ownerBatch.json().links[0].targetId).toBe(target);
  expect(ownerBatch.json().assignments).toHaveLength(1);
  const readerBatch = await request(reader, path);
  expect(readerBatch.statusCode, readerBatch.body).toBe(200);
  expect(readerBatch.json().links).toHaveLength(0);
  expect(readerBatch.body).not.toContain(target);
  const grant = await request(
    owner,
    `/processes/${target}/permissions`,
    "POST",
    {
      userId: reader.user.id,
      permission: "view",
    },
  );
  expect(grant.statusCode, grant.body).toBe(200);
  expect((await request(reader, path)).json().links[0].targetId).toBe(target);
  const grantId = (
    await request(owner, `/processes/${target}/permissions`)
  ).json().permissions[0].id;
  expect(
    (
      await request(
        owner,
        `/processes/${target}/permissions/${grantId}`,
        "DELETE",
      )
    ).statusCode,
  ).toBe(200);
  expect((await request(reader, path)).json().links).toHaveLength(0);
  expect(
    (await request(outsider, path, "GET", undefined, foreign)).statusCode,
  ).toBe(404);
  expect(ownerBatch.json().documentRevision).toBe(
    (await snapshot(id)).revision,
  );
});
// The Core edition has no extension to attach anything to restored elements.
it.skipIf(
  process.env["SCALENGI_CORE_EDITION"] === "1" ||
    process.env["SCALENGI_BASE_EDITION"] === "1",
)(
  "keeps the indicators of surviving elements across a restore, in process or through a durable event",
  async () => {
    const { id, elementId } = await populated();
    const variable = randomUUID(),
      binding = randomUUID();
    const target = { kind: "element", processId: id, elementId };
    const bindings = async () =>
      (
        (await request(owner, "/telemetry/context", "POST", target)).json()
          .bindings as { id: string }[]
      ).map((item) => item.id);
    try {
      expect(
        (
          await request(owner, `/variables/${variable}`, "PUT", {
            definition: {
              id: variable,
              name: "Indicateur restauré",
              description: "",
              unit: "%",
              visibility: "organization",
              freshForSeconds: 60,
            },
            expectedVersion: null,
          })
        ).statusCode,
      ).toBe(200);
      expect(
        (
          await request(owner, `/telemetry/bindings/${binding}`, "PUT", {
            target,
            variableId: variable,
          })
        ).statusCode,
      ).toBe(200);
      const copy = await captureVersion(id);
      const first = await snapshot(id);
      expect(
        (
          await post(
            id,
            tx(
              first.document,
              renameNode(first.document, elementId, "Après la version"),
              first.revision,
            ),
          )
        ).statusCode,
      ).toBe(200);
      expect(await bindings()).toEqual([binding]);
      const restored = await request(
        owner,
        `/processes/${id}/versions/${copy.id}/restore`,
        "POST",
        await restorationInput(
          id,
          copy.id,
          editors.get(
            owner.user.id + organization + `/processes/${id}/document`,
          )!.id,
        ),
      );
      expect(restored.statusCode, restored.body).toBe(200);
      // Behind the gateway the association comes back with the event, shortly after commit.
      await expect.poll(bindings, { timeout: 10000 }).toEqual([binding]);
    } finally {
      for (const table of ["variable_current", "variable_definitions"])
        await admin.query(`DELETE FROM ${table} WHERE org_id=$1`, [
          organization,
        ]);
    }
  },
);

it("links elements to inventory objects, lists their occurrences and follows rights, deletion and restores", async () => {
  const { id, elementId } = await populated();
  const inventory = randomUUID(),
    mes = randomUUID(),
    erp = randomUUID();
  const definition = {
    id: inventory,
    name: "Applications",
    description: "",
    icon: "boxes",
    color: "#2563eb",
    attributes: [
      {
        id: randomUUID(),
        key: "title",
        label: "Titre",
        type: "text",
        required: true,
      },
    ],
  };
  const created = await request(owner, `/inventories/${inventory}`, "PUT", {
    definition,
    expectedVersion: null,
  });
  expect(created.statusCode, created.body).toBe(200);
  for (const [key, title] of [
    [mes, "MES Atelier"],
    [erp, "ERP Groupe"],
  ] as const)
    expect(
      (
        await request(
          owner,
          `/inventories/${inventory}/objects/${key}`,
          "PUT",
          {
            values: { title },
            expectedVersion: null,
          },
        )
      ).statusCode,
    ).toBe(200);
  // Objects are searched by title or by the name of their inventory.
  const search = (query: string, actor = owner) =>
    request(
      actor,
      `/processes/${id}/link-targets?targetType=inventory&search=${encodeURIComponent(query)}`,
    );
  expect((await search("mes")).json().targets).toEqual([
    {
      targetType: "inventory",
      targetId: mes,
      label: "MES Atelier",
      inventoryId: inventory,
      inventoryName: "Applications",
    },
  ]);
  expect((await search("applic")).json().total).toBe(2);
  // Any inventory holding objects is offered, then searched alone.
  const inventoryScopes = (
    await request(owner, `/processes/${id}/link-scopes?targetType=inventory`)
  ).json().scopes;
  expect(inventoryScopes).toContainEqual({
    id: inventory,
    name: "Applications",
    count: 2,
  });
  const inInventory = (
    await request(
      owner,
      `/processes/${id}/link-targets?targetType=inventory&scopeId=${inventory}`,
    )
  ).json();
  expect(inInventory.total).toBe(2);
  expect(
    (
      await request(
        owner,
        `/processes/${id}/link-targets?targetType=inventory&scopeId=${randomUUID()}`,
      )
    ).json().total,
  ).toBe(0);

  const linkPath = `/processes/${id}/document/elements/${elementId}/links`;
  const saved = await request(owner, linkPath, "PUT", {
    revision: 0,
    links: [
      { targetType: "inventory", targetId: mes },
      { targetType: "inventory", targetId: erp },
    ],
  });
  expect(saved.statusCode, saved.body).toBe(200);
  expect(
    saved
      .json()
      .links.map((l: { label: string }) => l.label)
      .sort(),
  ).toEqual(["ERP Groupe", "MES Atelier"]);
  expect(
    (
      await request(owner, linkPath, "PUT", {
        revision: saved.json().revision,
        links: [{ targetType: "inventory", targetId: randomUUID() }],
      })
    ).json().error,
  ).toBe("LINK_TARGET_UNAVAILABLE");
  const projection = (
    await request(owner, `/processes/${id}/canvas-projection`)
  ).json();
  expect(
    projection.links.filter(
      (l: { targetType: string }) => l.targetType === "inventory",
    ),
  ).toHaveLength(2);

  // The object knows the diagrams it appears in.
  const occurrencesPath = `/inventories/${inventory}/objects/${mes}/occurrences`;
  expect((await request(owner, occurrencesPath)).json()).toEqual({
    occurrences: [
      expect.objectContaining({
        processId: id,
        elementId,
        elementLabel: "Historique",
      }),
    ],
    hidden: 0,
  });
  expect(
    (
      await request(
        owner,
        `/inventories/${randomUUID()}/objects/${mes}/occurrences`,
      )
    ).statusCode,
  ).toBe(404);

  // Without inventory.read the links are hidden like any unavailable target.
  expect((await request(reader, linkPath)).json().links).toHaveLength(2);
  const blind = (
    await request(owner, "/access-roles", "POST", {
      name: "Lecteur sans inventaire",
      permissions: ["process.read"],
    })
  ).json().id as string;
  const member = (accessRoleId: string | null) =>
    request(owner, `/members/${reader.user.id}`, "PUT", {
      role: "member",
      accessRoleId,
      roleIds: [],
    });
  expect((await member(blind)).statusCode).toBe(200);
  const hidden = (await request(reader, linkPath)).json();
  expect(hidden.links).toEqual([]);
  expect(hidden.unavailable).toBe(2);
  expect(JSON.stringify(hidden)).not.toContain(mes);
  expect((await search("mes", reader)).statusCode).toBe(403);
  expect((await request(reader, occurrencesPath)).statusCode).toBe(403);
  expect((await member(null)).statusCode).toBe(200);
  expect(
    (await request(owner, `/access-roles/${blind}`, "DELETE")).statusCode,
  ).toBe(200);

  // Without process.read the diagrams are only counted, never named.
  const noDiagrams = (
    await request(owner, "/access-roles", "POST", {
      name: "Inventaire sans schémas",
      permissions: ["inventory.read"],
    })
  ).json().id as string;
  expect((await member(noDiagrams)).statusCode).toBe(200);
  const counted = await request(reader, occurrencesPath);
  expect(counted.statusCode, counted.body).toBe(200);
  expect(counted.json()).toEqual({ occurrences: [], hidden: 1 });
  expect(counted.body).not.toContain("Historique");
  expect(counted.body).not.toContain(id);
  expect((await member(null)).statusCode).toBe(200);
  expect(
    (await request(owner, `/access-roles/${noDiagrams}`, "DELETE")).statusCode,
  ).toBe(200);

  // Deleting an object removes its links; a restore drops links to deleted objects.
  const copy = await captureVersion(id);
  const current = (
    await request(owner, `/inventories/${inventory}/objects/${erp}`)
  ).json();
  expect(
    (
      await request(
        owner,
        `/inventories/${inventory}/objects/${erp}`,
        "DELETE",
        {
          expectedVersion: current.version,
        },
      )
    ).statusCode,
  ).toBe(200);
  const remaining = (await request(owner, linkPath)).json();
  expect(remaining.links.map((l: { label: string }) => l.label)).toEqual([
    "MES Atelier",
  ]);
  expect(
    (
      await request(owner, linkPath, "PUT", {
        revision: remaining.revision,
        links: [],
      })
    ).statusCode,
  ).toBe(200);
  const preview = (
    await request(owner, `/processes/${id}/versions/${copy.id}/restore-preview`)
  ).json();
  expect(preview.issues).not.toContain("LINK_TARGET_UNAVAILABLE");
  const restored = await request(
    owner,
    `/processes/${id}/versions/${copy.id}/restore`,
    "POST",
    await restorationInput(id, copy.id),
  );
  expect(restored.statusCode, restored.body).toBe(200);
  expect(
    (await request(owner, linkPath))
      .json()
      .links.map((l: { label: string }) => l.label),
  ).toEqual(["MES Atelier"]);
});

it("linked objects without the Inventories area, and inventories chosen per catalogue", async () => {
  const { id, elementId } = await populated();
  const apps = randomUUID(),
    sites = randomUUID(),
    crm = randomUUID(),
    plant = randomUUID();
  for (const [inventory, name, object, title] of [
    [apps, "Applications 123", crm, "CRM 123"],
    [sites, "Sites 123", plant, "Usine 123"],
  ] as const) {
    const saved = await request(owner, `/inventories/${inventory}`, "PUT", {
      definition: {
        id: inventory,
        name,
        description: "",
        icon: "boxes",
        color: "#2563eb",
        attributes: [
          {
            id: randomUUID(),
            key: "title",
            label: "Titre",
            type: "text",
            required: true,
          },
        ],
      },
      expectedVersion: null,
    });
    expect(saved.statusCode, saved.body).toBe(200);
    expect(
      (
        await request(
          owner,
          `/inventories/${inventory}/objects/${object}`,
          "PUT",
          {
            values: { title },
            expectedVersion: null,
          },
        )
      ).statusCode,
    ).toBe(200);
  }
  const linkPath = `/processes/${id}/document/elements/${elementId}/links`;
  const both = await request(owner, linkPath, "PUT", {
    revision: (await request(owner, linkPath)).json().revision,
    links: [
      { targetType: "inventory", targetId: crm },
      { targetType: "inventory", targetId: plant },
    ],
  });
  expect(both.statusCode, both.body).toBe(200);

  // 1. Without inventory.browse the area is refused, linked objects stay visible.
  const business = (
    await request(owner, "/access-roles", "POST", {
      name: "Métier sans inventaires",
      permissions: ["process.read", "inventory.read"],
    })
  ).json().id as string;
  const assign = (accessRoleId: string | null) =>
    request(owner, `/members/${reader.user.id}`, "PUT", {
      role: "member",
      accessRoleId,
      roleIds: [],
    });
  expect((await assign(business)).statusCode).toBe(200);
  const seen = (await request(reader, linkPath)).json();
  expect(seen.links.map((l: { label: string }) => l.label).sort()).toEqual([
    "CRM 123",
    "Usine 123",
  ]);
  expect(seen.unavailable).toBe(0);
  // The inventory types stay readable: they describe the fields of a linked object.
  expect((await request(reader, "/inventories")).statusCode).toBe(200);
  expect(
    (await request(reader, `/inventories/${apps}/objects`)).statusCode,
  ).toBe(403);
  expect(
    (await request(reader, `/inventories/${apps}/list-views`)).statusCode,
  ).toBe(403);
  expect((await request(reader, "/inventory/export")).statusCode).toBe(403);
  const detail = await request(reader, `/inventories/${apps}/objects/${crm}`);
  expect(detail.statusCode, detail.body).toBe(200);
  expect(
    (await request(reader, `/inventories/${apps}/objects/${crm}/occurrences`))
      .statusCode,
  ).toBe(200);
  expect((await assign(null)).statusCode).toBe(200);
  expect(
    (await request(owner, `/access-roles/${business}`, "DELETE")).statusCode,
  ).toBe(200);

  // 2. The catalogue keeps only the Applications inventory.
  const setScope = async (inventoryIds: string[] | null) => {
    const current = (await request(owner, `/catalogs/${catalog}`)).json()
      .catalog;
    const saved = await request(owner, `/catalogs/${catalog}`, "PUT", {
      name: current.name,
      description: current.description,
      icon: current.icon,
      libraryKeys: current.libraryKeys,
      levelLabels: current.levelLabels,
      childrenTitle: current.childrenTitle,
      showNumbering: current.showNumbering,
      version: current.version,
      inventoryIds,
    });
    expect(saved.statusCode, saved.body).toBe(200);
  };
  await setScope([apps]);
  expect(
    (await request(owner, `/catalogs/${catalog}`)).json().catalog.inventoryIds,
  ).toEqual([apps]);
  const scoped = (await request(owner, linkPath)).json();
  expect(scoped.links.map((l: { label: string }) => l.label)).toEqual([
    "CRM 123",
  ]);
  expect(scoped.unavailable).toBe(0);
  const scopes = (
    await request(owner, `/processes/${id}/link-scopes?targetType=inventory`)
  ).json().scopes;
  expect(scopes.map((s: { id: string }) => s.id)).toEqual([apps]);
  const targets = (
    await request(
      owner,
      `/processes/${id}/link-targets?targetType=inventory&search=123`,
    )
  ).json();
  expect(targets.targets.map((t: { targetId: string }) => t.targetId)).toEqual([
    crm,
  ]);
  expect(
    (
      await request(
        owner,
        `/processes/${id}/link-targets?targetType=inventory&scopeId=${sites}`,
      )
    ).json().total,
  ).toBe(0);
  const projection = (
    await request(owner, `/processes/${id}/canvas-projection`)
  ).json();
  expect(
    projection.links
      .filter((l: { targetType: string }) => l.targetType === "inventory")
      .map((l: { targetId: string }) => l.targetId),
  ).toEqual([crm]);
  // Linking an object of another inventory is refused.
  expect(
    (
      await request(owner, linkPath, "PUT", {
        revision: scoped.revision,
        links: [
          { targetType: "inventory", targetId: crm },
          { targetType: "inventory", targetId: plant },
        ],
      })
    ).json().error,
  ).toBe("LINK_TARGET_UNAVAILABLE");
  // Saving the visible links keeps the hidden one; it comes back with every inventory.
  expect(
    (
      await request(owner, linkPath, "PUT", {
        revision: scoped.revision,
        links: [{ targetType: "inventory", targetId: crm }],
      })
    ).statusCode,
  ).toBe(200);
  await setScope(null);
  expect(
    (await request(owner, `/catalogs/${catalog}`)).json().catalog.inventoryIds,
  ).toBeNull();
  expect(
    (await request(owner, linkPath))
      .json()
      .links.map((l: { label: string }) => l.label)
      .sort(),
  ).toEqual(["CRM 123", "Usine 123"]);

  // Deleting a linked object removes its link and gives the diagram a new link
  // revision, so its versions see the change.
  const before = (await request(owner, linkPath)).json().revision as number;
  const gone = (
    await request(owner, `/inventories/${sites}/objects/${plant}`)
  ).json();
  expect(
    (
      await request(owner, `/inventories/${sites}/objects/${plant}`, "DELETE", {
        expectedVersion: gone.version,
      })
    ).statusCode,
  ).toBe(200);
  const after = (await request(owner, linkPath)).json();
  expect(after.revision).toBe(before + 1);
  expect(after.links.map((l: { label: string }) => l.label)).toEqual([
    "CRM 123",
  ]);
});

import { beforeAll, beforeEach, afterAll, expect, it } from "vitest";
import pg from "pg";
import { randomUUID } from "node:crypto";
import {
  addNode,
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
  responsibilityMatrixSchema,
} from "@scalengi/contracts";
import type { IdentitySession } from "@scalengi/contracts";
import { FixtureIdentityError } from "../support/identity.js";
import { circuitBody } from "../support/validation.js";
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
    await request(owner, "/catalogs", "POST", {
      name: "Modeling",
      libraryKeys: ["diagram", "bpmn"],
    })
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
    "modeling_responsibilities",
    "modeling_responsibility_heads",
    "process_review_decisions",
    "process_reviews",
    "catalog_validation",
    "validation_workflows",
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

/** Freezes the draft: submitted with a circuit, published without one. */
async function captureVersion(id: string, actor = owner) {
  const draft = (await request(actor, `/processes/${id}/draft`)).json();
  const response = await request(
    actor,
    `/processes/${id}/draft/${draft.circuit ? "submit" : "publish"}`,
    "POST",
    { requestId: randomUUID() },
  );
  expect(response.statusCode, response.body).toBe(200);
  const after = (await request(actor, `/processes/${id}/draft`)).json();
  return {
    id: (draft.circuit ? after.proposal.id : after.published.id) as string,
  };
}
async function readVersion(id: string, versionId: string, actor = owner) {
  const response = await request(
    actor,
    `/processes/${id}/history/${versionId}`,
  );
  expect(response.statusCode, response.body).toBe(200);
  return processVersionSchema.parse(response.json());
}
async function objectFixture(catalogId = catalog) {
  const process = await createProcessFixture(owner, catalogId);
  const current = await snapshot(process);
  const document = addNode(
    current.document,
    registry,
    "bpmn:task",
    { x: 0, y: 0 },
    "Activité affectée",
  );
  expect(
    (await post(process, tx(current.document, document, 0))).statusCode,
  ).toBe(200);
  return { process, element: document.nodes[0]!.id };
}
const assignment = (
  subjectId = owner.user.id,
  type = "executor",
  subjectType = "user",
) => ({ subjectId, type, subjectType });
const responsibilityPath = (process: string, element: string) =>
  `/processes/${process}/document/elements/${encodeURIComponent(element)}/responsibilities`;
it("replaces assignments atomically, prevents lost updates and duplicates, and stores business roles", async () => {
  const { process, element } = await objectFixture();
  const path = responsibilityPath(process, element);
  const role = (
    await request(owner, "/roles", "POST", { name: "Contrôle qualité" })
  ).json().id;
  expect((await request(owner, path)).json()).toMatchObject({
    revision: 0,
    editable: true,
    direct: [],
    inherited: [],
  });
  const input = {
    revision: 0,
    assignments: [assignment(), assignment(role, "supervisor", "role")],
  };
  const saved = await request(owner, path, "PUT", input);
  expect(saved.statusCode, saved.body).toBe(200);
  expect((await request(owner, `/roles/${role}`, "DELETE")).statusCode).toBe(
    409,
  );
  expect(
    saved
      .json()
      .direct.map((r: { label: string }) => r.label)
      .sort(),
  ).toEqual(["Contrôle qualité", "modeler"]);
  expect((await request(owner, path, "PUT", input)).json().error).toBe(
    "RESPONSIBILITY_CONFLICT",
  );
  expect(
    (
      await request(owner, path, "PUT", {
        revision: 1,
        assignments: [assignment(), assignment()],
      })
    ).statusCode,
  ).toBe(400);
  const results = await Promise.all([
    request(owner, path, "PUT", { revision: 1, assignments: [] }),
    request(owner, path, "PUT", { revision: 1, assignments: [assignment()] }),
  ]);
  expect(results.map((r) => r.statusCode).sort()).toEqual([200, 409]);
  expect((await request(owner, path)).json().revision).toBe(2);
  expect((await request(owner, `/roles/${role}`, "DELETE")).statusCode).toBe(
    200,
  );
});
it("enforces process access, tenant isolation, eligible subjects and revocation for every request", async () => {
  const privateCatalog = (
    await request(owner, "/catalogs", "POST", {
      name: "Affectations privées",
      libraryKeys: ["bpmn"],
    })
  ).json().id;
  const { process, element } = await objectFixture(privateCatalog);
  const path = responsibilityPath(process, element);
  expect((await request(reader, path)).statusCode).toBe(403);
  expect(
    (await request(outsider, path, "GET", undefined, foreign)).statusCode,
  ).toBe(404);
  await request(owner, `/processes/${process}/permissions`, "POST", {
    userId: reader.user.id,
    permission: "view",
  });
  expect((await request(reader, path)).json().editable).toBe(false);
  expect(
    (
      await request(reader, path, "PUT", {
        revision: 0,
        assignments: [assignment(reader.user.id)],
      })
    ).statusCode,
  ).toBe(403);
  expect(
    (
      await request(owner, path, "PUT", {
        revision: 0,
        assignments: [assignment(outsider.user.id)],
      })
    ).statusCode,
  ).toBe(400);
  expect(
    (
      await request(owner, path, "PUT", {
        revision: 0,
        assignments: [assignment(randomUUID(), "viewer", "role")],
      })
    ).statusCode,
  ).toBe(400);
  // The people and functions to choose from are for editors.
  expect(
    (await request(reader, `/processes/${process}/responsibility-subjects`))
      .statusCode,
  ).toBe(403);
  const directory = await request(
    owner,
    `/processes/${process}/responsibility-subjects`,
  );
  expect(directory.statusCode).toBe(200);
  expect(
    directory
      .json()
      .members.some((m: { id: string }) => m.id === outsider.user.id),
  ).toBe(false);
  expect(directory.body).not.toContain(outsider.user.email);
  const grant = (
    await request(owner, `/processes/${process}/permissions`)
  ).json().permissions[0].id;
  await request(owner, `/processes/${process}/permissions/${grant}`, "DELETE");
  expect((await request(reader, path)).statusCode).toBe(403);
  expect(
    (await request(reader, `/processes/${process}/responsibility-subjects`))
      .statusCode,
  ).toBe(403);
  await database.transaction(owner.user.id, foreign, async (sql) => {
    expect(
      (
        await sql.query(
          "SELECT * FROM modeling_responsibilities WHERE process_id=$1",
          [process],
        )
      ).rowCount,
    ).toBe(0);
  });
});
it("captures immutable responsibilities and moves the proposal after assignment edits", async () => {
  // Submitting needs the catalogue's circuit.
  const circuitCatalog = (
    await request(owner, "/catalogs", "POST", {
      name: "Circuit responsabilités",
    })
  ).json().id as string;
  expect(
    (
      await request(
        owner,
        `/catalogs/${circuitCatalog}/validation`,
        "PUT",
        circuitBody({
          revision: 0,
          enabled: true,
          steps: [
            {
              name: "Validation",
              validators: [{ subjectType: "user", subjectId: owner.user.id }],
            },
          ],
          authorCanValidate: true,
          multiStepValidator: true,
          categories: [],
        }),
      )
    ).statusCode,
  ).toBe(200);
  const { process, element } = await objectFixture(circuitCatalog);
  const path = responsibilityPath(process, element);
  expect(
    (
      await request(owner, path, "PUT", {
        revision: 0,
        assignments: [assignment()],
      })
    ).statusCode,
  ).toBe(200);
  const capture = await captureVersion(process);
  expect(
    (await readVersion(process, capture.id)).responsibilities,
  ).toMatchObject([
    { subjectId: owner.user.id, label: "modeler", elementId: element },
  ]);
  expect(
    (
      await request(owner, path, "PUT", {
        revision: 1,
        assignments: [assignment(reader.user.id, "viewer")],
      })
    ).statusCode,
  ).toBe(200);
  // A responsibility is a change of meaning: the proposal follows the draft and the
  // first copy keeps what it froze (ADR 0043).
  const draft = (await request(owner, `/processes/${process}/draft`)).json();
  expect(draft.state).toBe("in_approval");
  expect(draft.proposal.id).not.toBe(capture.id);
  expect(
    (await readVersion(process, draft.proposal.id)).responsibilities[0]!.label,
  ).toBe("reader");
  const frozen = await database.transaction(
    owner.user.id,
    organization,
    (sql) =>
      sql.query(
        "SELECT responsibilities FROM process_versions WHERE org_id=$1 AND id=$2",
        [organization, capture.id],
      ),
  );
  expect(frozen.rows[0].responsibilities[0].label).toBe("modeler");
  await expect(
    database.transaction(owner.user.id, organization, (sql) =>
      sql.query(
        "UPDATE process_versions SET responsibilities='[]' WHERE org_id=$1 AND id=$2",
        [organization, capture.id],
      ),
    ),
  ).rejects.toMatchObject({ code: "42501" });
});
it("inherits from a native container and removes assignments atomically with a deleted occurrence", async () => {
  const { process, element } = await objectFixture();
  const current = await snapshot(process);
  const parent = addNode(
    current.document,
    registry,
    "bpmn:pool",
    { x: 300, y: 0 },
    "Conteneur",
  );
  const parentId = parent.nodes[1]!.id;
  const document = {
    ...parent,
    nodes: parent.nodes.map((n) => (n.id === element ? { ...n, parentId } : n)),
  };
  expect(
    (await post(process, tx(current.document, document, current.revision)))
      .statusCode,
  ).toBe(200);
  expect(
    (
      await request(owner, responsibilityPath(process, parentId), "PUT", {
        revision: 0,
        assignments: [assignment()],
      })
    ).statusCode,
  ).toBe(200);
  expect(
    (await request(owner, responsibilityPath(process, element))).json()
      .inherited,
  ).toMatchObject([{ elementId: parentId, inheritedFrom: "Conteneur" }]);
  const next = {
    ...document,
    nodes: document.nodes
      .filter((n) => n.id !== element)
      .map(({ parentId: ignored, ...n }) => {
        void ignored;
        return n;
      }),
  };
  expect(
    (await post(process, tx(document, next, current.revision + 1))).statusCode,
  ).toBe(200);
  expect(
    (await request(owner, responsibilityPath(process, element))).statusCode,
  ).toBe(404);
  const latest = await snapshot(process);
  const empty = { ...latest.document, nodes: [], edges: [] };
  expect(
    (await post(process, tx(latest.document, empty, latest.revision)))
      .statusCode,
  ).toBe(200);
  expect(
    (
      await admin.query(
        "SELECT * FROM modeling_responsibilities WHERE org_id=$1 AND process_id=$2",
        [organization, process],
      )
    ).rowCount,
  ).toBe(0);
});
it("rejects missing CSRF, unknown objects and oversized assignment lists", async () => {
  const { process, element } = await objectFixture();
  const path = responsibilityPath(process, element);
  expect(
    (
      await app.inject({
        url: "/api/v1" + path,
        method: "PUT",
        headers: {
          cookie: `scalengi_session=${owner.user.id}`,
          origin,
          "x-organization-id": organization,
        },
        payload: { revision: 0, assignments: [] },
      })
    ).statusCode,
  ).toBe(403);
  expect(
    (
      await request(owner, responsibilityPath(process, "missing"), "PUT", {
        revision: 0,
        assignments: [],
      })
    ).statusCode,
  ).toBe(404);
  expect(
    (
      await request(owner, path, "PUT", {
        revision: 0,
        assignments: Array.from({ length: 33 }, () => assignment()),
      })
    ).statusCode,
  ).toBe(400);
});

it("reads the whole RACI matrix at consistent independent heads, and rechecks reader, tenant and revoked access", async () => {
  const privateCatalog = (
    await request(owner, "/catalogs", "POST", {
      name: "Matrice privée",
      libraryKeys: ["bpmn"],
    })
  ).json().id;
  const { process, element } = await objectFixture(privateCatalog);
  const path = `/processes/${process}/responsibility-matrix`;
  expect((await request(reader, path)).statusCode).toBe(403);
  expect(
    (await request(outsider, path, "GET", undefined, foreign)).statusCode,
  ).toBe(404);
  await request(owner, responsibilityPath(process, element), "PUT", {
    revision: 0,
    assignments: [assignment()],
  });
  await request(owner, `/processes/${process}/permissions`, "POST", {
    userId: reader.user.id,
    permission: "view",
  });
  const response = await request(reader, path);
  expect(response.statusCode, response.body).toBe(200);
  expect(responsibilityMatrixSchema.parse(response.json())).toMatchObject({
    documentRevision: 1,
    revision: 1,
    assignments: [
      { elementId: element, label: "modeler", inheritedFrom: null },
    ],
  });
  expect(response.body).not.toContain(owner.user.email);
  const grant = (
    await request(owner, `/processes/${process}/permissions`)
  ).json().permissions[0].id;
  await request(owner, `/processes/${process}/permissions/${grant}`, "DELETE");
  expect((await request(reader, path)).statusCode).toBe(403);
  expect((await snapshot(process)).revision).toBe(1);
});
it("responsibility mode narrows new assignments without losing existing ones", async () => {
  const modePath = "/organization/responsibility-mode";
  expect((await request(owner, modePath)).json()).toEqual({ mode: "both" });
  expect((await request(reader, modePath)).json()).toEqual({ mode: "both" });
  expect(
    (await request(reader, modePath, "PUT", { mode: "functions" })).statusCode,
  ).toBe(403);
  expect(
    (await request(owner, modePath, "PUT", { mode: "people" })).statusCode,
  ).toBe(400);
  const { process, element } = await objectFixture();
  const path = responsibilityPath(process, element);
  const role = (
    await request(owner, "/roles", "POST", { name: "Pilote du mode" })
  ).json().id;
  expect(
    (
      await request(owner, path, "PUT", {
        revision: 0,
        assignments: [assignment()],
      })
    ).statusCode,
  ).toBe(200);
  try {
    const saved = await request(owner, modePath, "PUT", { mode: "functions" });
    expect(saved.statusCode, saved.body).toBe(200);
    expect(saved.json()).toEqual({ mode: "functions" });
    expect(
      (await request(owner, `/processes/${process}/context`)).json()
        .responsibilityMode,
    ).toBe("functions");
    const subjects = (
      await request(owner, `/processes/${process}/responsibility-subjects`)
    ).json();
    expect(subjects.members).toEqual([]);
    expect(subjects.roles.some((r: { id: string }) => r.id === role)).toBe(
      true,
    );
    // The user assignment made before the change stays readable.
    const before = (await request(owner, path)).json();
    expect(before.direct).toMatchObject([{ subjectType: "user" }]);
    // A new user assignment is refused; the kept one rides along with a new function.
    const refused = await request(owner, path, "PUT", {
      revision: before.revision,
      assignments: [assignment(), assignment(owner.user.id, "viewer")],
    });
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error).toBe("RESPONSIBILITY_SUBJECT_TYPE_DISABLED");
    const kept = await request(owner, path, "PUT", {
      revision: before.revision,
      assignments: [assignment(), assignment(role, "supervisor", "role")],
    });
    expect(kept.statusCode, kept.body).toBe(200);
    expect(
      kept
        .json()
        .direct.map((r: { subjectType: string }) => r.subjectType)
        .sort(),
    ).toEqual(["role", "user"]);
    // Removing the kept user assignment is allowed.
    const removed = await request(owner, path, "PUT", {
      revision: kept.json().revision,
      assignments: [assignment(role, "supervisor", "role")],
    });
    expect(removed.statusCode, removed.body).toBe(200);
    expect(
      (await request(owner, modePath, "PUT", { mode: "users" })).statusCode,
    ).toBe(200);
    const users = (
      await request(owner, `/processes/${process}/responsibility-subjects`)
    ).json();
    expect(users.roles).toEqual([]);
    expect(users.members.length).toBeGreaterThan(0);
    const functionRefused = await request(owner, path, "PUT", {
      revision: removed.json().revision,
      assignments: [
        assignment(role, "supervisor", "role"),
        assignment(role, "executor", "role"),
      ],
    });
    expect(functionRefused.json().error).toBe(
      "RESPONSIBILITY_SUBJECT_TYPE_DISABLED",
    );
    const userAdded = await request(owner, path, "PUT", {
      revision: removed.json().revision,
      assignments: [assignment(role, "supervisor", "role"), assignment()],
    });
    expect(userAdded.statusCode, userAdded.body).toBe(200);
    // The RACI matrix shows everything that exists, whatever the mode.
    expect(
      (await request(owner, `/processes/${process}/responsibility-matrix`))
        .json()
        .assignments.filter(
          (a: { elementId: string }) => a.elementId === element,
        ),
    ).toHaveLength(2);
  } finally {
    expect(
      (await request(owner, modePath, "PUT", { mode: "both" })).statusCode,
    ).toBe(200);
  }
});

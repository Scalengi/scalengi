import { beforeAll, afterAll, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import pg from "pg";
import {
  addNode,
  addPartition,
  createTransaction,
} from "@scalengi/modeling/core";
import type { DiagramDocument } from "@scalengi/modeling/core";
import { bundledLibraries } from "@scalengi/modeling/libraries";
import { createRegistryFromLibraries } from "@scalengi/modeling/core";
import type { IdentitySession, CollaborationState } from "@scalengi/contracts";
import { createApp } from "../rust-app.js";
import { createDatabase } from "../support/database.js";
import { FixtureIdentityError } from "../support/identity.js";
const url = process.env["TEST_DATABASE_URL"],
  adminUrl = process.env["TEST_ADMIN_DATABASE_URL"];
if (!url || !adminUrl) throw new Error("Disposable PostgreSQL required");
const database = createDatabase(url),
  admin = new pg.Pool({ connectionString: adminUrl }),
  registry = createRegistryFromLibraries(bundledLibraries);
const users = ["Alice", "Bob", "Lecteur", "Étranger"].map((name) => ({
  user: {
    id: randomUUID(),
    email: `live-${randomUUID()}@scalengi.invalid`,
    displayName: name,
    isActive: true,
  },
  csrfToken: randomUUID(),
  installationProfile: "standard",
})) as IdentitySession[];
const [alice, bob, reader, outsider] = users as [
  IdentitySession,
  IdentitySession,
  IdentitySession,
  IdentitySession,
];
const revoked = new Set<string>();
const dependencies = {
  database,
  origin: "http://localhost",
  identity: {
    async ready() {},
    async session(cookie?: string) {
      const found = users.find(
        (u) => cookie === `scalengi_session=${u.user.id}`,
      );
      if (!found || revoked.has(found.user.id))
        throw new FixtureIdentityError(401, "UNAUTHORIZED");
      return found;
    },
    async relay() {
      throw new Error("No relay in fixture");
    },
  },
};
const app = await createApp({}, dependencies);
// One Core process holds the collaboration state: the second user works through the same API.
const other = app;
let organization: string, foreign: string, catalog: string;
async function request(
  user: IdentitySession,
  path: string,
  method: "GET" | "POST" | "DELETE" = "GET",
  payload?: unknown,
  instance = app,
  org = organization,
) {
  return instance.inject({
    url: "/api/v1" + path,
    method,
    headers: {
      cookie: `scalengi_session=${user.user.id}`,
      origin: dependencies.origin,
      "x-csrf-token": user.csrfToken,
      ...(org ? { "x-organization-id": org } : {}),
      ...(payload === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(payload === undefined ? {} : { payload: JSON.stringify(payload) }),
  });
}
async function ok(
  user: IdentitySession,
  path: string,
  method: "GET" | "POST" | "DELETE" = "GET",
  payload?: unknown,
  instance = app,
  org = organization,
) {
  const response = await request(user, path, method, payload, instance, org);
  expect(response.statusCode, response.body).toBe(200);
  return response.json();
}
async function join(user: IdentitySession, id: string, instance = app) {
  return (
    await ok(
      user,
      `/processes/${id}/document/live/sessions`,
      "POST",
      {},
      instance,
    )
  ).sessionId as string;
}
const sequences = new Map<string, number>();
async function update(
  user: IdentitySession,
  id: string,
  sessionId: string,
  selected: string[],
  instance = app,
  extra: Record<string, unknown> = {},
) {
  const sequence = (sequences.get(sessionId) ?? 0) + 1;
  sequences.set(sessionId, sequence);
  return ok(
    user,
    `/processes/${id}/document/live/${sessionId}`,
    "POST",
    {
      sequence,
      presence: { selectedElementIds: selected, cursor: { x: 30, y: 40 } },
      ...extra,
    },
    instance,
  ) as Promise<CollaborationState>;
}
function locks(state: CollaborationState) {
  return state.locks
    .filter((l) => l.token)
    .map((l) => ({ elementId: l.elementId, token: l.token! }));
}
async function fixture(container = false) {
  const id = (
    await ok(alice, `/catalogs/${catalog}/processes`, "POST", {
      name: "Collaboration de recette",
      status: "active",
    })
  ).id as string;
  const sessionId = await join(alice, id);
  const snapshot = await ok(alice, `/processes/${id}/document`);
  let document = snapshot.document as DiagramDocument;
  document = addNode(document, registry, "bpmn:task", { x: 10, y: 10 }, "A");
  document = addNode(document, registry, "bpmn:task", { x: 250, y: 10 }, "B");
  if (container) {
    document = addNode(document, registry, "bpmn:pool", { x: 0, y: 100 });
    const pool = document.nodes.find((n) => n.shapeId === "bpmn:pool")!;
    document = addPartition(document, registry, pool.id);
    document.nodes[0]!.parentId = document.nodes.find(
      (n) => n.shapeId === "bpmn:lane",
    )!.id;
  }
  const transaction = createTransaction(snapshot.document, document, {
    id: randomUUID(),
    baseRevision: 0,
  })!;
  await ok(alice, `/processes/${id}/document/transactions`, "POST", {
    sessionId,
    locks: [],
    transaction,
  });
  return {
    id,
    sessionId,
    document,
    a: document.nodes[0]!.id,
    b: document.nodes[1]!.id,
  };
}
beforeAll(async () => {
  await database.ready();
  for (const user of users) await ok(user, "/workspace");
  organization = (
    await ok(alice, "/organizations", "POST", {
      metamodel: "empty",
      name: "Recette collaboration",
    })
  ).id;
  foreign = (
    await ok(outsider, "/organizations", "POST", {
      metamodel: "empty",
      name: "Organisation étrangère",
    })
  ).id;
  catalog = (await ok(alice, "/catalogs", "POST", { name: "Collaboration" }))
    .id;
  for (const user of [bob, reader]) {
    await ok(alice, "/members", "POST", {
      email: user.user.email,
      role: "member",
    });
    await ok(alice, `/catalogs/${catalog}/permissions`, "POST", {
      userId: user.user.id,
      permission: user === bob ? "manage" : "view",
    });
  }
});
afterAll(async () => {
  await app.close();
  await database.close();
  for (const table of [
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
it("coordinates distinct authenticated users and never grants a partial selection", async () => {
  const { id, sessionId, a, b } = await fixture(),
    peerId = await join(bob, id, other);
  const first = await update(alice, id, sessionId, [a]);
  expect(first.locks[0]?.token).toBeTruthy();
  const blocked = await update(bob, id, peerId, [a, b], other);
  expect(blocked.blocked).toEqual([a]);
  expect(blocked.locks.some((l) => l.ownerSessionId === peerId)).toBe(false);
  expect(
    blocked.participants.find((p) => p.sessionId === sessionId)?.name,
  ).toBe("Alice");
  expect(
    blocked.participants.find((p) => p.sessionId === sessionId)?.presence
      .cursor,
  ).toEqual({ x: 30, y: 40 });
  expect(blocked.locks.find((l) => l.elementId === a)).not.toHaveProperty(
    "token",
  );
  const accepted = await update(bob, id, peerId, [b], other);
  expect(accepted.locks.find((l) => l.elementId === b)?.ownerSessionId).toBe(
    peerId,
  );
  const visible = await update(alice, id, sessionId, [a]);
  expect(visible.locks.find((l) => l.elementId === b)?.ownerName).toBe("Bob");
});
it("enforces fencing on every commit, refuses the direct bypass and returns a duplicate receipt after lease expiry", async () => {
  const { id, sessionId, a, document } = await fixture();
  const state = await update(alice, id, sessionId, [a]);
  const changed = structuredClone(document);
  changed.nodes[0]!.label = "Accepté";
  const transaction = createTransaction(document, changed, {
    id: randomUUID(),
    baseRevision: 1,
  })!;
  const input = { sessionId, locks: locks(state), transaction };
  expect(
    (
      await request(
        alice,
        `/processes/${id}/document/transactions`,
        "POST",
        transaction,
      )
    ).statusCode,
  ).toBe(400);
  await ok(alice, `/processes/${id}/document/transactions`, "POST", input);
  await admin.query(
    "UPDATE modeling_locks SET expires_at=clock_timestamp()-interval '1 second' WHERE document_id=$1",
    [id],
  );
  const peerId = await join(bob, id, other);
  await update(bob, id, peerId, [a], other);
  expect(
    (await ok(alice, `/processes/${id}/document/transactions`, "POST", input))
      .revision,
  ).toBe(2);
  const after = structuredClone(changed);
  after.nodes[0]!.label = "Ancien détenteur";
  const stale = {
    ...input,
    transaction: createTransaction(changed, after, {
      id: randomUUID(),
      baseRevision: 2,
    })!,
  };
  expect(
    (
      await request(
        alice,
        `/processes/${id}/document/transactions`,
        "POST",
        stale,
      )
    ).json().error,
  ).toBe("MODELING_LEASE_LOST");
  expect((await ok(alice, `/processes/${id}/document`)).revision).toBe(2);
  await ok(
    bob,
    `/processes/${id}/document/live/${peerId}`,
    "DELETE",
    undefined,
    other,
  );
  const renewed = await update(alice, id, sessionId, [a]);
  expect(locks(renewed)[0]!.token).not.toBe(locks(state)[0]!.token);
  // Even when the same editor owns the new lease, the old generation is fenced out.
  expect(
    (
      await request(
        alice,
        `/processes/${id}/document/transactions`,
        "POST",
        stale,
      )
    ).json().error,
  ).toBe("MODELING_LEASE_LOST");
  const fresh = {
    ...stale,
    locks: locks(renewed),
    transaction: { ...stale.transaction, id: randomUUID() },
  };
  expect(
    (
      await ok(
        alice,
        `/processes/${id}/document/transactions`,
        "POST",
        fresh,
        other,
      )
    ).revision,
  ).toBe(3);
});
it("reserves descendants and ancestors atomically for container edits", async () => {
  const { id, sessionId, a, document } = await fixture(true),
    pool = document.nodes.find((n) => n.shapeId === "bpmn:pool")!,
    peerId = await join(bob, id, other);
  const state = await update(alice, id, sessionId, [a]);
  expect(state.locks.map((l) => l.elementId)).toContain(pool.id);
  expect((await update(bob, id, peerId, [pool.id], other)).blocked).toContain(
    a,
  );
});
it("allows reader presence but rejects previews, writes and forged session ownership", async () => {
  const { id, sessionId, a, document } = await fixture(),
    readerId = await join(reader, id),
    peerId = await join(bob, id, other);
  expect((await update(reader, id, readerId, [a])).locks).toHaveLength(0);
  const interaction = {
    protocolVersion: 1,
    documentId: id,
    gestureId: randomUUID(),
    sequence: 1,
    phase: "update",
    kind: "move",
    nodes: [
      { id: a, position: { x: 90, y: 20 }, size: document.nodes[0]!.size },
    ],
  };
  expect(
    (
      await request(
        reader,
        `/processes/${id}/document/live/${readerId}`,
        "POST",
        { sequence: 2, presence: { selectedElementIds: [a] }, interaction },
      )
    ).statusCode,
  ).toBe(403);
  expect(
    (
      await request(
        bob,
        `/processes/${id}/document/live/${sessionId}`,
        "POST",
        { sequence: 1, presence: { selectedElementIds: [] } },
      )
    ).statusCode,
  ).toBe(410);
  expect(
    (
      await request(bob, `/processes/${id}/document/live/${peerId}`, "POST", {
        sequence: 1,
        presence: { selectedElementIds: [] },
        name: "Alice",
        userId: alice.user.id,
      })
    ).statusCode,
  ).toBe(400);
  const changed = structuredClone(document);
  changed.nodes[0]!.label = "Interdit";
  expect(
    (
      await request(reader, `/processes/${id}/document/transactions`, "POST", {
        sessionId: readerId,
        locks: [],
        transaction: createTransaction(document, changed, {
          id: randomUUID(),
          baseRevision: 1,
        })!,
      })
    ).statusCode,
  ).toBe(403);
});
it("validates and expires previews without modifying the native graph or resurrecting stale sequences", async () => {
  const { id, sessionId, a, document } = await fixture();
  await update(alice, id, sessionId, [a]);
  const interaction = {
    protocolVersion: 1,
    documentId: id,
    gestureId: randomUUID(),
    sequence: 8,
    phase: "update",
    kind: "move",
    nodes: [
      { id: a, position: { x: 90, y: 20 }, size: document.nodes[0]!.size },
    ],
  };
  const preview = await update(alice, id, sessionId, [a], app, { interaction });
  expect(preview.participants[0]?.interaction?.sequence).toBe(8);
  expect(
    (await ok(alice, `/processes/${id}/document`)).document.nodes[0].position,
  ).toEqual(document.nodes[0]!.position);
  await admin.query(
    "UPDATE modeling_sessions SET interaction_at=clock_timestamp()-interval '3 seconds' WHERE document_id=$1",
    [id],
  );
  const stale = await update(alice, id, sessionId, [a], app, {
    interaction: { ...interaction, sequence: 7 },
  });
  expect(stale.participants[0]?.interaction).toBeNull();
  const response = await request(
    alice,
    `/processes/${id}/document/live/${sessionId}`,
    "POST",
    {
      sequence: 99,
      presence: { selectedElementIds: [a] },
      interaction: {
        ...interaction,
        sequence: 9,
        nodes: [{ ...interaction.nodes[0], position: { x: 1e20, y: 0 } }],
      },
    },
  );
  expect(response.statusCode).toBe(400);
});
it("releases sessions on departure or expiry and cannot revive an expired owner", async () => {
  const { id, sessionId, a } = await fixture(),
    peerId = await join(bob, id, other);
  await update(alice, id, sessionId, [a]);
  await ok(alice, `/processes/${id}/document/live/${sessionId}`, "DELETE");
  expect((await update(bob, id, peerId, [a], other)).blocked).toEqual([]);
  await admin.query(
    "UPDATE modeling_sessions SET expires_at=clock_timestamp()-interval '1 second' WHERE document_id=$1 AND id=$2",
    [id, peerId],
  );
  const replacement = await join(alice, id);
  const acquired = await update(alice, id, replacement, [a]);
  expect(acquired.participants.map((p) => p.sessionId)).not.toContain(peerId);
  expect(
    (
      await request(bob, `/processes/${id}/document/live/${peerId}`, "POST", {
        sequence: 99,
        presence: { selectedElementIds: [a] },
      })
    ).statusCode,
  ).toBe(410);
});
it("isolates documents and tenants, including equal occurrence IDs, and rechecks revoked permissions", async () => {
  const one = await fixture(),
    two = await fixture();
  const peerId = await join(bob, one.id, other);
  await update(alice, one.id, one.sessionId, [one.a]);
  expect(
    (
      await request(
        bob,
        `/processes/${two.id}/document/live/${peerId}`,
        "POST",
        { sequence: 1, presence: { selectedElementIds: [] } },
        other,
      )
    ).statusCode,
  ).toBe(410);
  expect(
    (
      await request(
        outsider,
        `/processes/${one.id}/document/live/sessions`,
        "POST",
        {},
        other,
        foreign,
      )
    ).statusCode,
  ).toBe(404);
  const rls = await database.transaction(outsider.user.id, foreign, (sql) =>
    sql.query("SELECT * FROM modeling_sessions WHERE document_id=$1", [one.id]),
  );
  expect(rls.rows).toHaveLength(0);
  const grant = (
    await admin.query(
      "SELECT id FROM catalog_permissions WHERE org_id=$1 AND catalog_id=$2 AND user_id=$3",
      [organization, catalog, bob.user.id],
    )
  ).rows[0].id;
  await ok(alice, `/catalogs/${catalog}/permissions/${grant}`, "DELETE");
  expect(
    (
      await request(
        bob,
        `/processes/${one.id}/document/live/${peerId}`,
        "POST",
        { sequence: 2, presence: { selectedElementIds: [] } },
        other,
      )
    ).statusCode,
  ).toBe(403);
  await ok(alice, `/catalogs/${catalog}/permissions`, "POST", {
    userId: bob.user.id,
    permission: "manage",
  });
});

it("revalidates the authenticated identity during an already open live stream", async () => {
  const { id } = await fixture(),
    sessionId = await join(bob, id);
  const address = await app.listen({ host: "127.0.0.1", port: 0 });
  const controller = new AbortController();
  const response = await fetch(
    `${address}/api/v1/processes/${id}/document/live/${sessionId}?after=1`,
    {
      headers: {
        cookie: `scalengi_session=${bob.user.id}`,
        "x-organization-id": organization,
      },
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]),
    },
  );
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(response.headers.get("content-security-policy")).toContain(
    "frame-ancestors 'none'",
  );
  const stream = response.body!.getReader();
  try {
    await stream.read();
    revoked.add(bob.user.id);
    let received = "",
      chunk;
    while (!(chunk = await stream.read()).done) {
      received += new TextDecoder().decode(chunk.value);
      if (received.includes("event: failure")) break;
    }
    expect(received).toContain('"status":401');
    expect(received).toContain('"code":"UNAUTHORIZED"');
    await expect
      .poll(async () =>
        Number(
          (
            await admin.query(
              "SELECT count(*) FROM modeling_sessions WHERE document_id=$1 AND id=$2",
              [id, sessionId],
            )
          ).rows[0].count,
        ),
      )
      .toBe(0);
  } finally {
    controller.abort();
    await stream.cancel().catch(() => {});
    stream.releaseLock();
    revoked.delete(bob.user.id);
  }
});

it("stores cursor/preview payloads only in the temporary adapter and rejects reordered presence without renewing its lease", async () => {
  const { id, sessionId } = await fixture();
  await update(alice, id, sessionId, []);
  const before = (
    await admin.query(
      "SELECT sequence,presence,interaction,expires_at FROM modeling_sessions WHERE id=$1",
      [sessionId],
    )
  ).rows[0];
  expect(before.presence).toEqual({});
  expect(before.interaction).toBeNull();
  const stale = await ok(
    alice,
    `/processes/${id}/document/live/${sessionId}`,
    "POST",
    {
      sequence: 1,
      presence: { selectedElementIds: [], cursor: { x: 999, y: 999 } },
    },
    other,
  );
  expect(
    stale.participants.find(
      (p: { sessionId: string }) => p.sessionId === sessionId,
    ).presence.cursor,
  ).toEqual({ x: 30, y: 40 });
  const after = (
    await admin.query(
      "SELECT sequence,expires_at FROM modeling_sessions WHERE id=$1",
      [sessionId],
    )
  ).rows[0];
  expect(after).toEqual({
    sequence: before.sequence,
    expires_at: before.expires_at,
  });
});

it("diffuses changes only to their schema, catches up committed revisions and leaves idle streams quiet", async () => {
  const one = await fixture(),
    two = await fixture();
  const onePeer = await join(bob, one.id, other),
    twoPeer = await join(bob, two.id, other);
  const controller = new AbortController();
  async function watch(id: string, editor: string) {
    const response = await fetch(
      `${other.base}/api/v1/processes/${id}/document/live/${editor}?after=1`,
      {
        headers: {
          cookie: `scalengi_session=${bob.user.id}`,
          "x-organization-id": organization,
        },
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]),
      },
    );
    expect(response.status).toBe(200);
    const frames: Record<string, unknown>[] = [];
    let heartbeats = 0;
    const task = (async () => {
      const reader = response.body!.getReader();
      let pending = "";
      try {
        for (;;) {
          const chunk = await reader.read();
          if (chunk.done) break;
          pending += new TextDecoder().decode(chunk.value);
          let end;
          while ((end = pending.indexOf("\n\n")) >= 0) {
            const event = pending.slice(0, end);
            pending = pending.slice(end + 2);
            if (event.startsWith(":")) heartbeats++;
            if (event.startsWith("event: frame"))
              frames.push(JSON.parse(event.split("data: ")[1]!));
          }
        }
      } catch (error) {
        if (!controller.signal.aborted) throw error;
      } finally {
        reader.releaseLock();
      }
    })();
    await expect.poll(() => frames.length).toBe(1);
    return {
      frames,
      task,
      get heartbeats() {
        return heartbeats;
      },
    };
  }
  const first = await watch(one.id, onePeer),
    second = await watch(two.id, twoPeer);
  try {
    await update(alice, one.id, one.sessionId, [one.a], app, {
      presence: { selectedElementIds: [one.a], cursor: { x: 777, y: 333 } },
    });
    await expect.poll(() => first.frames.length).toBe(2);
    const participants = first.frames[1]![
      "participants"
    ] as CollaborationState["participants"];
    expect(
      participants.find((p) => p.sessionId === one.sessionId)?.presence.cursor,
    ).toEqual({ x: 777, y: 333 });
    await new Promise((resolve) => setTimeout(resolve, 2300));
    expect(second.frames).toHaveLength(1);
    expect(second.heartbeats).toBeGreaterThan(0);
    expect(first.frames).toHaveLength(2);
    const state = await update(alice, one.id, one.sessionId, [one.a]);
    const changed = structuredClone(one.document);
    changed.nodes[0]!.label = "Diffusé";
    const input = {
      sessionId: one.sessionId,
      locks: locks(state),
      transaction: createTransaction(one.document, changed, {
        id: randomUUID(),
        baseRevision: 1,
      })!,
    };
    await ok(
      alice,
      `/processes/${one.id}/document/transactions`,
      "POST",
      input,
    );
    await expect
      .poll(() => first.frames.some((frame) => frame["revision"] === 2))
      .toBe(true);
    expect(second.frames).toHaveLength(1);
  } finally {
    controller.abort();
    await Promise.all([first.task, second.task]);
  }
}, 10000);

it("hides a temporary payload when SQL commit rolls back, and recovers with the same sequence", async () => {
  const { id, sessionId } = await fixture();
  await update(alice, id, sessionId, []);
  const name = "fixture_rollback_" + randomUUID().replaceAll("-", "");
  try {
    await admin.query(
      `CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.id='${sessionId}'::uuid AND NEW.sequence=2 THEN RAISE EXCEPTION 'fixture rollback'; END IF; RETURN NEW; END $$; CREATE CONSTRAINT TRIGGER ${name} AFTER UPDATE ON modeling_sessions DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION ${name}();`,
    );
    const input = {
      sequence: 2,
      presence: { selectedElementIds: [], cursor: { x: 999, y: 999 } },
    };
    const failed = await request(
      alice,
      `/processes/${id}/document/live/${sessionId}`,
      "POST",
      input,
    );
    expect(failed.statusCode).toBe(500);
    expect(
      Number(
        (
          await admin.query(
            "SELECT sequence FROM modeling_sessions WHERE id=$1",
            [sessionId],
          )
        ).rows[0].sequence,
      ),
    ).toBe(1);
    const old = await ok(
      alice,
      `/processes/${id}/document/live/${sessionId}`,
      "POST",
      { sequence: 1, presence: { selectedElementIds: [] } },
      other,
    );
    expect(
      old.participants.find(
        (p: { sessionId: string }) => p.sessionId === sessionId,
      ).presence.cursor,
    ).toEqual({ x: 30, y: 40 }); // the last accepted place, never the refused one
    await admin.query(
      `DROP TRIGGER ${name} ON modeling_sessions; DROP FUNCTION ${name}();`,
    );
    const recovered = await ok(
      alice,
      `/processes/${id}/document/live/${sessionId}`,
      "POST",
      input,
      other,
    );
    expect(
      recovered.participants.find(
        (p: { sessionId: string }) => p.sessionId === sessionId,
      ).presence.cursor,
    ).toEqual({ x: 999, y: 999 });
  } finally {
    await admin.query(
      `DROP TRIGGER IF EXISTS ${name} ON modeling_sessions; DROP FUNCTION IF EXISTS ${name}();`,
    );
  }
});

it("serializes concurrent commits in one room without lock promotion deadlocks and lets another room commit", async () => {
  const one = await fixture(),
    two = await fixture();
  // Two tabs of the same authenticated user still have distinct room sessions.
  const secondEditor = await join(alice, one.id, other);
  const command = (document: DiagramDocument, x: number) =>
    createTransaction(
      document,
      addNode(document, registry, "bpmn:task", { x, y: 400 }),
      { id: randomUUID(), baseRevision: 1 },
    );
  const results = await Promise.all([
    request(alice, `/processes/${one.id}/document/transactions`, "POST", {
      sessionId: one.sessionId,
      locks: [],
      transaction: command(one.document, 100),
    }),
    request(
      alice,
      `/processes/${one.id}/document/transactions`,
      "POST",
      {
        sessionId: secondEditor,
        locks: [],
        transaction: command(one.document, 300),
      },
      other,
    ),
  ]);
  expect(results.map((r) => r.statusCode)).toEqual([200, 200]);
  const saved = await ok(alice, `/processes/${one.id}/document`);
  expect(saved.revision).toBe(3);
  expect(saved.document.nodes).toHaveLength(4);
  const metadata = await admin.query(
    "SELECT version FROM processes WHERE org_id=$1 AND id=$2",
    [organization, one.id],
  );
  expect(metadata.rows[0].version).toBe(1);
  const lock = await admin.connect();
  await lock.query("BEGIN");
  await lock.query(
    "SELECT pg_advisory_xact_lock(hashtextextended($1::text,0))",
    [`collaboration:${organization}:${one.id}`],
  );
  let waiting: ReturnType<typeof request> | undefined;
  try {
    const snapshot = saved.document as DiagramDocument;
    waiting = request(
      alice,
      `/processes/${one.id}/document/transactions`,
      "POST",
      {
        sessionId: one.sessionId,
        locks: [],
        transaction: createTransaction(
          snapshot,
          addNode(snapshot, registry, "bpmn:task", { x: 500, y: 500 }),
          { id: randomUUID(), baseRevision: 3 },
        ),
      },
    );
    const pid = (await lock.query("SELECT pg_backend_pid() AS id")).rows[0].id;
    let blocked = false;
    for (let i = 0; i < 100; i++) {
      blocked = (
        await admin.query(
          "SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))) AS yes",
          [pid],
        )
      ).rows[0].yes;
      if (blocked) break;
      await new Promise((r) => setTimeout(r, 10));
    }
    expect(blocked).toBe(true);
    const independent = await Promise.race([
      request(
        alice,
        `/processes/${two.id}/document/transactions`,
        "POST",
        {
          sessionId: two.sessionId,
          locks: [],
          transaction: command(two.document, 700),
        },
        other,
      ),
      new Promise<never>((_, reject) =>
        setTimeout(
          () => reject(new Error("Other schema blocked by global lock")),
          1500,
        ),
      ),
    ]);
    expect(independent.statusCode, independent.body).toBe(200);
  } finally {
    await lock.query("ROLLBACK");
    lock.release();
  }
  expect((await waiting!).statusCode).toBe(200);
});

it("revokes an already open process-scoped stream without touching sibling rooms", async () => {
  const c = await ok(alice, "/catalogs", "POST", { name: "Partage SSE isolé" });
  const one = await ok(alice, `/catalogs/${c.id}/processes`, "POST", {
    name: "Partagé",
    status: "active",
  });
  const two = await ok(alice, `/catalogs/${c.id}/processes`, "POST", {
    name: "Privé",
    status: "active",
  });
  await ok(alice, `/processes/${one.id}/permissions`, "POST", {
    userId: bob.user.id,
    permission: "edit",
  });
  const editor = await join(bob, one.id, other);
  expect(
    (
      await request(
        bob,
        `/processes/${two.id}/document/live/sessions`,
        "POST",
        {},
        other,
      )
    ).statusCode,
  ).toBe(403);
  const address = await other.listen({ host: "127.0.0.1", port: 0 });
  const controller = new AbortController();
  const response = await fetch(
    `${address}/api/v1/processes/${one.id}/document/live/${editor}?after=0`,
    {
      headers: {
        cookie: `scalengi_session=${bob.user.id}`,
        "x-organization-id": organization,
      },
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]),
    },
  );
  expect(response.status).toBe(200);
  const stream = response.body!.getReader();
  try {
    await stream.read();
    const grants = await ok(alice, `/processes/${one.id}/permissions`);
    await ok(
      alice,
      `/processes/${one.id}/permissions/${grants.permissions[0].id}`,
      "DELETE",
    );
    let received = "";
    for (;;) {
      const chunk = await stream.read();
      if (chunk.done) break;
      received += new TextDecoder().decode(chunk.value);
      if (received.includes("event: failure")) break;
    }
    expect(received).toContain('"status":403');
    await expect
      .poll(async () =>
        Number(
          (
            await admin.query(
              "SELECT count(*) FROM modeling_sessions WHERE document_id=$1 AND id=$2",
              [one.id, editor],
            )
          ).rows[0].count,
        ),
      )
      .toBe(0);
    expect(
      (
        await request(
          bob,
          `/processes/${one.id}/document`,
          "GET",
          undefined,
          other,
        )
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await request(
          alice,
          `/processes/${two.id}/document`,
          "GET",
          undefined,
          app,
        )
      ).statusCode,
    ).toBe(200);
  } finally {
    controller.abort();
    await stream.cancel().catch(() => {});
    stream.releaseLock();
  }
});

it("consultative selection releases editor leases and readers cannot forge editing capabilities", async () => {
  const { id, sessionId, a } = await fixture();
  const peerId = await join(bob, id, other),
    readerId = await join(reader, id);
  expect(
    (await update(alice, id, sessionId, [a])).locks.some((lock) => lock.token),
  ).toBe(true);
  const viewing = await update(alice, id, sessionId, [a], app, { lockIds: [] });
  expect(
    viewing.locks.filter((lock) => lock.ownerSessionId === sessionId),
  ).toHaveLength(0);
  const peer = await update(bob, id, peerId, [a], other);
  expect(peer.locks.some((lock) => lock.elementId === a && lock.token)).toBe(
    true,
  );
  const reading = await update(reader, id, readerId, [a], app, { lockIds: [] });
  expect(reading.editable).toBe(false);
  expect(reading.locks.some((lock) => lock.token)).toBe(false);
  const forged = await request(
    reader,
    `/processes/${id}/document/live/${readerId}`,
    "POST",
    {
      sequence: 99,
      presence: { selectedElementIds: [a] },
      lockIds: [a],
      editable: true,
      mode: "edit",
    },
  );
  expect(forged.statusCode).toBe(400);
  expect((await ok(alice, `/processes/${id}/document`)).revision).toBe(1);
});

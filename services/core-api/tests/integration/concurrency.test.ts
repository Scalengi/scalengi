import { beforeAll, afterAll, expect, it } from "vitest";
import pg from "pg";
import { randomUUID } from "node:crypto";
import type { IdentitySession } from "@scalengi/contracts";
import { createApp } from "../rust-app.js";
import { createDatabase } from "../support/database.js";
import { FixtureIdentityError } from "../support/identity.js";
const url = process.env["TEST_DATABASE_URL"],
  adminUrl = process.env["TEST_ADMIN_DATABASE_URL"];
if (!url || !adminUrl) throw new Error("Disposable PostgreSQL required");
const database = createDatabase(url),
  admin = new pg.Pool({ connectionString: adminUrl });
const users = ["Propriétaire", "Gestionnaire", "Étranger"].map((name) => ({
  user: {
    id: randomUUID(),
    email: `concurrency-${randomUUID()}@scalengi.invalid`,
    displayName: name,
    isActive: true,
  },
  csrfToken: randomUUID(),
  installationProfile: "standard",
})) as IdentitySession[];
const [owner, manager, outsider] = users as [
  IdentitySession,
  IdentitySession,
  IdentitySession,
];
const deps = {
  database,
  origin: "http://localhost",
  identity: {
    async ready() {},
    async session(cookie: string) {
      const s = users.find((u) => cookie === `scalengi_session=${u.user.id}`);
      if (!s) throw new FixtureIdentityError(401, "UNAUTHORIZED");
      return s;
    },
  },
};
const app = await createApp({}, deps),
  other = await createApp({}, deps);
const organization = randomUUID(),
  foreign = randomUUID(),
  catalog = randomUUID(),
  a = randomUUID(),
  b = randomUUID(),
  grant = randomUUID();
async function request(
  user: IdentitySession,
  path: string,
  method: "GET" | "PUT" | "DELETE" = "GET",
  body?: unknown,
  instance = app,
  org = organization,
) {
  return instance.inject({
    url: `/api/v1${path}`,
    method,
    headers: {
      cookie: `scalengi_session=${user.user.id}`,
      origin: deps.origin,
      "x-csrf-token": user.csrfToken,
      "x-organization-id": org,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { payload: JSON.stringify(body) }),
  });
}
async function ok(
  user: IdentitySession,
  path: string,
  method: "GET" | "PUT" | "DELETE" = "GET",
  body?: unknown,
  instance = app,
) {
  const r = await request(user, path, method, body, instance);
  expect(r.statusCode, r.body).toBe(200);
  return r.json();
}
beforeAll(async () => {
  await database.ready();
  for (const u of users)
    await admin.query("INSERT INTO accounts(id,email,name) VALUES($1,$2,$3)", [
      u.user.id,
      u.user.email,
      u.user.displayName,
    ]);
  for (const [id, u] of [
    [organization, owner],
    [foreign, outsider],
  ] as const) {
    await admin.query(
      "INSERT INTO organizations(id,name,creator_id) VALUES($1,'Concurrence',$2)",
      [id, u.user.id],
    );
    await admin.query("INSERT INTO memberships VALUES($1,$2,'owner')", [
      id,
      u.user.id,
    ]);
  }
  await admin.query("INSERT INTO memberships VALUES($1,$2,'member')", [
    organization,
    manager.user.id,
  ]);
  await admin.query(
    "INSERT INTO catalogs(org_id,id,owner_id,name) VALUES($1,$2,$3,'Principal')",
    [organization, catalog, owner.user.id],
  );
  await admin.query(
    "INSERT INTO catalog_permissions(org_id,catalog_id,id,user_id,permission) VALUES($1,$2,$3,$4,'manage')",
    [organization, catalog, grant, manager.user.id],
  );
  for (const id of [a, b])
    await admin.query(
      "INSERT INTO processes(org_id,catalog_id,id,owner_id,name,status) VALUES($1,$2,$3,$4,'Fiche concurrente','draft')",
      [organization, catalog, id, owner.user.id],
    );
  // Beyond one page, including invisible rows sorting before visible rows.
  for (let i = 0; i < 53; i++) {
    const id = randomUUID(),
      role = randomUUID();
    await admin.query(
      "INSERT INTO catalogs(org_id,id,owner_id,name,description) VALUES($1,$2,$3,$4,$5)",
      [
        organization,
        id,
        owner.user.id,
        `Catalogue ${String(i).padStart(3, "0")}`,
        i === 52 ? "Littéral %_" : "Recherche",
      ],
    );
    await admin.query(
      "INSERT INTO business_roles(org_id,id,name) VALUES($1,$2,$3)",
      [organization, role, `Fonction ${String(i).padStart(3, "0")}`],
    );
    if (i % 2 === 0)
      await admin.query(
        "INSERT INTO catalog_permissions(org_id,catalog_id,id,user_id,permission) VALUES($1,$2,$3,$4,'view')",
        [organization, id, randomUUID(), manager.user.id],
      );
    const user = randomUUID();
    await admin.query("INSERT INTO accounts(id,email,name) VALUES($1,$2,$3)", [
      user,
      `paged-${user}@scalengi.invalid`,
      `Membre ${String(i).padStart(3, "0")}`,
    ]);
    await admin.query("INSERT INTO memberships VALUES($1,$2,'member')", [
      organization,
      user,
    ]);
  }
});
afterAll(async () => {
  await app.close();
  await other.close();
  await database.close();
  for (const org of [organization, foreign]) {
    const ids = await admin.query(
      "SELECT user_id FROM memberships WHERE org_id=$1",
      [org],
    );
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
        `DELETE FROM ${table} WHERE ${table === "organizations" ? "id" : "org_id"}=$1`,
        [org],
      );
    for (const row of ids.rows)
      await admin.query("DELETE FROM accounts WHERE id=$1", [row.user_id]);
  }
  await admin.end();
});
it("allows exactly one concurrent metadata version across Rust instances without changing document revisions", async () => {
  const before = await ok(owner, `/processes/${a}/document`);
  const path = `/catalogs/${catalog}/processes/${a}`;
  const responses = await Promise.all([
    request(owner, path, "PUT", { name: "Compte A", version: 1 }),
    request(manager, path, "PUT", { name: "Compte B", version: 1 }, other),
  ]);
  expect(responses.map((r) => r.statusCode).sort()).toEqual([200, 409]);
  expect(responses.find((r) => r.statusCode === 409)!.json().error).toBe(
    "PROCESS_VERSION_CONFLICT",
  );
  const saved = (await ok(owner, `/catalogs/${catalog}`)).processes.find(
    (p: { id: string }) => p.id === a,
  );
  expect(saved.version).toBe(2);
  expect(saved.name).toBe(
    responses[0]!.statusCode === 200 ? "Compte A" : "Compte B",
  );
  expect((await ok(owner, `/processes/${a}/document`)).revision).toBe(
    before.revision,
  );
  expect(
    (
      await admin.query(
        "SELECT count(*)::int AS n FROM audit_events WHERE org_id=$1 AND resource_id=$2 AND action='process.metadata.saved'",
        [organization, a],
      )
    ).rows[0].n,
  ).toBe(1);
  expect(
    (await request(owner, path, "PUT", { name: "Ancien client" })).statusCode,
  ).toBe(400);
  expect(
    (
      await request(owner, path, "PUT", {
        name: "Forgée",
        version: 2,
        orgId: foreign,
      })
    ).statusCode,
  ).toBe(400);
  expect(
    (await request(outsider, path, "PUT", { name: "Interdit", version: 2 }))
      .statusCode,
  ).toBe(403);
  expect(
    (
      await request(
        outsider,
        path,
        "PUT",
        { name: "Interdit", version: 2 },
        app,
        foreign,
      )
    ).statusCode,
  ).toBe(404);
});
it("does not serialize independent metadata writes, and waits for an in-flight write before revoking access", async () => {
  const lock = await admin.connect();
  await lock.query("BEGIN");
  await lock.query(
    "SELECT id FROM processes WHERE org_id=$1 AND id=$2 FOR UPDATE",
    [organization, a],
  );
  const pid = (await lock.query("SELECT pg_backend_pid() AS id")).rows[0].id;
  let pending: ReturnType<typeof request> | undefined;
  let revoke: ReturnType<typeof request> | undefined;
  try {
    pending = request(manager, `/catalogs/${catalog}/processes/${a}`, "PUT", {
      name: "Acceptée avant révocation",
      version: 2,
    });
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
        owner,
        `/catalogs/${catalog}/processes/${b}`,
        "PUT",
        { name: "Indépendante", version: 1 },
        other,
      ),
      new Promise<never>((_, reject) =>
        setTimeout(
          () =>
            reject(
              new Error(
                "Independent resource blocked by organization-wide write",
              ),
            ),
          1500,
        ),
      ),
    ]);
    expect(independent.statusCode).toBe(200);
    let revoked = false;
    revoke = request(
      owner,
      `/catalogs/${catalog}/permissions/${grant}`,
      "DELETE",
      undefined,
      other,
    ).then((r) => {
      revoked = true;
      return r;
    });
    await new Promise((r) => setTimeout(r, 100));
    expect(revoked).toBe(false);
  } finally {
    await lock.query("ROLLBACK");
    lock.release();
  }
  expect((await pending!).statusCode).toBe(200);
  expect((await revoke!).statusCode).toBe(200);
  expect(
    (
      await request(manager, `/catalogs/${catalog}/processes/${a}`, "PUT", {
        name: "Après révocation",
        version: 3,
      })
    ).statusCode,
  ).toBe(403);
});
it("paginates authorized catalogs before totals and limit, with deterministic ordering and literal search", async () => {
  const first = await ok(manager, "/catalogs/search?limit=10"),
    second = await ok(
      manager,
      "/catalogs/search?limit=10&page=2",
      "GET",
      undefined,
      other,
    );
  expect(first.total).toBe(27);
  expect(second.total).toBe(27);
  expect(first.catalogs).toHaveLength(10);
  expect(second.catalogs).toHaveLength(10);
  expect(
    new Set(
      [...first.catalogs, ...second.catalogs].map((c: { id: string }) => c.id),
    ).size,
  ).toBe(20);
  expect(first.catalogs.map((c: { name: string }) => c.name)).toEqual(
    Array.from(
      { length: 10 },
      (_, i) => `Catalogue ${String(i * 2).padStart(3, "0")}`,
    ),
  );
  expect(
    (await ok(owner, "/catalogs/search?search=%25_")).catalogs,
  ).toHaveLength(1);
  expect((await ok(manager, "/catalogs/search?page=10000")).catalogs).toEqual(
    [],
  );
  expect((await request(outsider, "/catalogs/search")).statusCode).toBe(403);
});
it("paginates member and role searches while protecting the administrative directory", async () => {
  const m = await ok(owner, "/members/search?search=Membre&limit=24&page=3"),
    r = await ok(manager, "/roles/search?search=Fonction&limit=24&page=3");
  expect(m.total).toBe(53);
  expect(m.members).toHaveLength(5);
  expect(r.total).toBe(53);
  expect(r.roles).toHaveLength(5);
  expect((await request(manager, "/members/search")).statusCode).toBe(403);
  expect((await request(outsider, "/roles/search")).statusCode).toBe(403);
  for (const path of ["/catalogs/search", "/members/search", "/roles/search"]) {
    for (const q of [
      "page=0",
      "page=10001",
      "limit=51",
      "limit=-1",
      "page=abc",
      "page=1&page=2",
      "orgId=" + foreign,
      "search=" + "a".repeat(121),
    ])
      expect(
        (await request(owner, `${path}?${q}`)).statusCode,
        `${path}?${q}`,
      ).toBe(400);
  }
});

it("includes assigned function grants, does not implicitly inherit parent access, and hides foreign catalogs", async () => {
  const parent = randomUUID(),
    child = randomUUID();
  await admin.query(
    "INSERT INTO business_roles(org_id,id,name) VALUES($1,$2,'Accès parent')",
    [organization, parent],
  );
  await admin.query(
    "INSERT INTO business_roles(org_id,id,name,parent_id) VALUES($1,$2,'Accès enfant',$3)",
    [organization, child, parent],
  );
  await admin.query(
    "INSERT INTO role_members(org_id,user_id,role_id) VALUES($1,$2,$3)",
    [organization, manager.user.id, child],
  );
  const hidden = (
    await admin.query(
      "SELECT id FROM catalogs WHERE org_id=$1 AND name='Catalogue 001'",
      [organization],
    )
  ).rows[0].id;
  await admin.query(
    "INSERT INTO catalog_permissions(org_id,catalog_id,id,role_id,permission) VALUES($1,$2,$3,$4,'view')",
    [organization, hidden, randomUUID(), parent],
  );
  const before = await ok(
    manager,
    "/catalogs/search?search=Catalogue%20001&limit=1",
  );
  expect(before.total).toBe(0);
  // Preserve the established policy: hierarchy organizes functions; grants are explicit.
  await admin.query(
    "INSERT INTO catalog_permissions(org_id,catalog_id,id,role_id,permission) VALUES($1,$2,$3,$4,'view')",
    [organization, hidden, randomUUID(), child],
  );
  const response = await ok(
    manager,
    "/catalogs/search?search=Catalogue%20001&limit=1",
  );
  expect(response.total).toBe(1);
  expect(response.catalogs[0].id).toBe(hidden);
  expect(response.catalogs[0].permission).toBe("view");
  const scoped = await request(
    outsider,
    "/catalogs/search",
    "GET",
    undefined,
    other,
    foreign,
  );
  expect(scoped.statusCode).toBe(200);
  expect(scoped.json().total).toBe(0);
});

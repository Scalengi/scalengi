// ADR 0054: an administrator views the organization as an access role and/or a function.
// The proof is a comparison: every read answers what a real member with that role, that
// function and no personal right gets. Every write is refused, and nothing is kept.
import { beforeAll, afterAll, expect, it } from "vitest";
import pg from "pg";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createApp } from "../rust-app.js";
import { createDatabase } from "../support/database.js";
import type { IdentitySession } from "@scalengi/contracts";
import { FixtureIdentityError } from "../support/identity.js";
const url = process.env["TEST_DATABASE_URL"];
const adminUrl = process.env["TEST_ADMIN_DATABASE_URL"];
if (!url || !adminUrl)
  throw new Error(
    "Integration tests require an isolated PostgreSQL installation",
  );
const database = createDatabase(url);
const admin = new pg.Pool({ connectionString: adminUrl });
// Several administrators: each account has its own request budget.
const names = [
  "owner",
  "second",
  "delegate",
  "reader",
  "author",
  "manager",
  "third",
  "fourth",
  "fifth",
];
const users = names.map((name) => ({
  user: {
    id: randomUUID(),
    email: `${name}-${randomUUID()}@scalengi.invalid`,
    displayName: name,
    isActive: true,
  },
  csrfToken: randomUUID(),
  installationProfile: "standard",
})) as IdentitySession[];
const [owner, second, delegate, reader, author, manager, third, fourth, fifth] =
  users as [
    IdentitySession,
    IdentitySession,
    IdentitySession,
    IdentitySession,
    IdentitySession,
    IdentitySession,
    IdentitySession,
    IdentitySession,
    IdentitySession,
  ];
const origin = "http://localhost";
// Hundreds of reads in a row: each comes from its own address, for the request budget.
let address = 0;
const app = await createApp(
  { TRUSTED_PROXY_IPS: "127.0.0.1" },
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
async function request(
  user: IdentitySession,
  path: string,
  method = "GET",
  body?: unknown,
  viewAs?: string,
) {
  return app.inject({
    url: path.startsWith("/api/") ? path : "/api/v1" + path,
    method,
    headers: {
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      cookie: `scalengi_session=${user.user.id}`,
      origin,
      "x-forwarded-for": `198.18.${(++address >> 8) & 255}.${address & 255}`,
      "x-csrf-token": user.csrfToken,
      ...(organization ? { "x-organization-id": organization } : {}),
      ...(viewAs ? { "x-scalengi-view-as": viewAs } : {}),
    },
    ...(body === undefined ? {} : { payload: JSON.stringify(body) }),
  });
}
async function ok(
  user: IdentitySession,
  path: string,
  method = "GET",
  body?: unknown,
  viewAs?: string,
) {
  const response = await request(user, path, method, body, viewAs);
  expect(response.statusCode, `${method} ${path} ${response.body}`).toBe(200);
  return response.json();
}
type Route = {
  path: string;
  method: string;
  operation: string;
  kind: string;
};
const routes = (
  JSON.parse(
    readFileSync(
      new URL("../../protocol/routes.json", import.meta.url),
      "utf8",
    ),
  ) as Route[]
).filter((route) => route.kind === "workspace");
/** Answers for the installation or follows a live session: no role opens them. */
const unavailable = [
  "LiveFrame",
  "InstanceAdmins",
  "SsoProvisioning",
  "DiscoverInventorySource",
  "PreviewInventorySource",
];
/** Reads sent with a body. */
const bodies: Record<string, unknown> = {
  CheckInventoryConversion: undefined,
  CheckInventoryRelation: undefined,
  QueryInventoryObjects: {},
  FeedbackReportPreview: undefined,
};
const role: Record<string, string> = {};
let quality = "",
  finance = "",
  shared = "",
  hidden = "";
const ids: Record<string, string[]> = {};
let version = "",
  versionProcess = "",
  object = "",
  objectInventory = "",
  element = "",
  drawn = "";
/** Concrete paths of a route, one for each resource of the organization it may target. */
function paths(route: Route): string[] {
  const family = route.path.split("/")[3] ?? "";
  let targets = ids[family] ?? [randomUUID()];
  if (route.path.includes("/history/{child}")) targets = [versionProcess];
  if (route.path.includes("/objects/{child}")) targets = [objectInventory];
  if (route.path.includes("{element}")) targets = [drawn];
  if (!route.path.includes("{id}")) targets = [""];
  return targets.map((id) =>
    route.path
      .replace("{id}", id)
      .replace(
        "{child}",
        route.path.includes("/objects/")
          ? object
          : route.path.includes("/history/")
            ? version
            : randomUUID(),
      )
      .replace("{element}", encodeURIComponent(element)),
  );
}
beforeAll(async () => {
  await database.ready();
  for (const user of users) await ok(user, "/workspace");
  organization = (
    await ok(owner, "/organizations", "POST", {
      name: "Voir en tant que",
      demo: true,
    })
  ).id;
  for (const item of (await ok(owner, "/access-roles")).roles as {
    id: string;
    systemKey: string | null;
  }[])
    if (item.systemKey) role[item.systemKey] = item.id;
  // Delegated administration, without being an administrator.
  role["custom"] = (
    await ok(owner, "/access-roles", "POST", {
      name: "Gestion déléguée",
      permissions: [
        "process.read",
        "inventory.read",
        "inventory.browse",
        "members.manage",
        "roles.manage",
        "functions.manage",
        "audit.read",
      ],
    })
  ).id;
  quality = (await ok(owner, "/roles", "POST", { name: "Essai qualité" })).id;
  finance = (await ok(owner, "/roles", "POST", { name: "Essai finance" })).id;
  const join = (user: IdentitySession, body: Record<string, unknown>) =>
    ok(owner, "/members", "POST", { email: user.user.email, ...body });
  await join(second, { role: "admin", roleIds: [finance] });
  await join(delegate, { role: "member", accessRoleId: role["custom"] });
  await join(reader, {
    role: "member",
    accessRoleId: role["viewer"],
    roleIds: [quality],
  });
  await join(author, {
    role: "member",
    accessRoleId: role["member"],
    roleIds: [quality],
  });
  for (const user of [third, fourth, fifth])
    await join(user, { role: "admin" });
  await join(manager, { role: "admin", roleIds: [quality] });
  // One catalogue for the function, one nobody but its owner was given.
  const catalog = async (name: string) =>
    (
      await ok(owner, "/catalogs", "POST", {
        name,
        description: "",
        libraryKeys: [],
      })
    ).id as string;
  shared = await catalog("Partagé avec la qualité");
  hidden = await catalog("Personnel");
  await ok(owner, `/catalogs/${shared}/permissions`, "POST", {
    userId: null,
    roleId: quality,
    permission: "create_process",
  });
  await ok(owner, `/catalogs/${hidden}/permissions`, "POST", {
    userId: second.user.id,
    roleId: null,
    permission: "manage",
  });
  for (const target of [shared, hidden])
    await ok(owner, `/catalogs/${target}/processes`, "POST", {
      name: `Fiche ${target === shared ? "partagée" : "personnelle"}`,
      description: "",
    });
  const { rows } = await admin.query(
    `SELECT v.process_id,v.id,
      (SELECT e.id FROM modeling_elements e WHERE e.org_id=v.org_id
       AND e.document_id=v.process_id AND e.kind='node' ORDER BY e.id LIMIT 1) AS element
     FROM process_versions v WHERE v.org_id=$1 AND v.status='published'
     ORDER BY v.process_id LIMIT 1`,
    [organization],
  );
  versionProcess = rows[0].process_id;
  drawn = versionProcess;
  version = rows[0].id;
  element = rows[0].element;
  const objects = await admin.query(
    "SELECT id,inventory_id FROM inventory_objects WHERE org_id=$1 ORDER BY id LIMIT 1",
    [organization],
  );
  object = objects.rows[0].id;
  objectInventory = objects.rows[0].inventory_id;
  const list = async (sql: string) =>
    (await admin.query(sql, [organization])).rows.map(
      (row: { id: string }) => row.id,
    );
  ids["catalogs"] = [
    shared,
    hidden,
    ...(await list("SELECT id FROM catalogs WHERE org_id=$1 LIMIT 2")),
  ];
  ids["processes"] = [
    versionProcess,
    ...(await list(
      `SELECT p.id FROM processes p WHERE p.org_id=$1 AND p.name LIKE 'Fiche %'`,
    )),
  ];
  ids["inventories"] = [objectInventory];
  ids["feedbacks"] = await list(
    "SELECT id FROM feedback_threads WHERE org_id=$1 LIMIT 1",
  );
}, 90000);
afterAll(async () => {
  await app.close();
  await database.close();
  const { rows: tables } = await admin.query(
    "SELECT c.table_name FROM information_schema.columns c JOIN information_schema.tables t USING (table_schema, table_name) WHERE c.table_schema='public' AND c.column_name='org_id' AND t.table_type='BASE TABLE'",
  );
  let pending = !organization
    ? []
    : tables.map((t: { table_name: string }) => t.table_name);
  for (let pass = 0; pending.length && pass < 20; pass++) {
    const failed: string[] = [];
    for (const table of pending)
      await admin
        .query(`DELETE FROM ${table} WHERE org_id=$1`, [organization])
        .catch(() => failed.push(table));
    pending = failed;
  }
  if (organization)
    await admin.query("DELETE FROM organizations WHERE id=$1", [organization]);
  await admin.query("DELETE FROM accounts WHERE id=ANY($1::uuid[])", [
    users.map((u) => u.user.id),
  ]);
  await admin.end();
}, 90000);
/** Rows of the tables a preview goes through, and of the trail. */
async function stored() {
  const { rows } = await admin.query(
    `SELECT (SELECT count(*)::int FROM accounts WHERE email LIKE 'view-as-%') AS ghosts,
      (SELECT count(*)::int FROM memberships WHERE org_id=$1) AS members,
      (SELECT count(*)::int FROM role_members WHERE org_id=$1) AS functions,
      (SELECT count(*)::int FROM processes WHERE org_id=$1) AS processes,
      (SELECT count(*)::int FROM audit_events WHERE org_id=$1) AS events`,
    [organization],
  );
  return rows[0];
}
const reads = routes.filter(
  (route) =>
    // Taking data out leaves a trace, which a view cannot write.
    route.operation !== "ExportInventory" &&
    (route.method === "get" || route.operation in bodies) &&
    !unavailable.includes(route.operation) &&
    route.operation !== "Workspace",
);
async function compare(
  viewer: IdentitySession,
  header: string,
  witness: IdentitySession,
) {
  let opened = 0;
  for (const route of reads) {
    if (route.operation in bodies && !bodies[route.operation]) continue;
    for (const path of paths(route)) {
      const body = bodies[route.operation];
      const method = route.method.toUpperCase();
      const [viewed, real] = await Promise.all([
        request(viewer, path, method, body, header),
        request(witness, path, method, body),
      ]);
      const label = `${route.operation} ${path}`;
      expect(viewed.statusCode, `${label} ${viewed.body}`).toBeLessThan(500);
      expect(viewed.statusCode, `${label} ${viewed.body}`).toBe(
        real.statusCode,
      );
      const plain = (value: Record<string, unknown>) => {
        return { ...value, requestId: undefined };
      };
      expect(plain(viewed.json()), label).toEqual(plain(real.json()));
      if (viewed.statusCode === 200) opened++;
    }
  }
  return opened;
}
it("shows a reader with a function exactly what such a member reads", async () => {
  const before = await stored();
  const header = `role=${role["viewer"]};function=${quality}`;
  expect(await compare(owner, header, reader)).toBeGreaterThan(15);
  const catalogs = (await ok(owner, "/catalogs", "GET", undefined, header))
    .catalogs as { id: string }[];
  const visible = catalogs.map((catalog) => catalog.id);
  expect(visible).toContain(shared);
  // The administrator owns this one: their personal rights are set aside.
  expect(visible).not.toContain(hidden);
  expect(await stored()).toEqual(before);
}, 120000);
it("shows a member with a function exactly what such a member reads", async () => {
  const header = `role=${role["member"]};function=${quality}`;
  expect(await compare(third, header, author)).toBeGreaterThan(15);
}, 120000);
it("shows delegated administration without its holder being listed", async () => {
  const header = `role=${role["custom"]};function=none`;
  expect(await compare(fourth, header, delegate)).toBeGreaterThan(20);
  const { members } = await ok(owner, "/members", "GET", undefined, header);
  expect(members).toHaveLength(users.length);
}, 120000);
it("keeps the Administrator role when only a function is chosen", async () => {
  expect(await compare(fifth, `function=${quality}`, manager)).toBeGreaterThan(
    25,
  );
}, 120000);
it("keeps the administrator's own functions when only a role is chosen", async () => {
  // `second` holds Finance; quality alone opens the shared catalogue.
  const seen = async (user: IdentitySession) =>
    (
      (await ok(user, "/catalogs", "GET", undefined, `role=${role["viewer"]}`))
        .catalogs as { id: string }[]
    ).map((catalog) => catalog.id);
  expect(await seen(second)).not.toContain(shared);
  // A right given to `second` by name is set aside too.
  expect(await seen(second)).not.toContain(hidden);
  expect(await seen(manager)).toContain(shared);
});
it("carries the simulated rights in the workspace of the open organization", async () => {
  const header = `role=${role["viewer"]};function=none`;
  const own = await ok(owner, "/workspace");
  const viewed = await ok(owner, "/workspace", "GET", undefined, header);
  const real = await ok(reader, "/workspace");
  const pick = (value: { organizations: { id: string }[] }) =>
    value.organizations.find((item) => item.id === organization);
  expect(pick(viewed)).toEqual(pick(real));
  expect(viewed.user).toEqual(own.user);
  expect(viewed.preferences).toEqual(own.preferences);
});
it("refuses every write and every installation route, and writes nothing", async () => {
  const before = await stored();
  const header = `function=none`;
  for (const route of routes) {
    if (reads.includes(route) || route.operation === "Workspace") continue;
    const path = paths(route)[0]!;
    const response = await request(
      third,
      path,
      route.method.toUpperCase(),
      route.method === "get" ? undefined : {},
      header,
    );
    expect(
      [response.statusCode, response.json().error],
      route.operation,
    ).toEqual([
      403,
      unavailable.includes(route.operation)
        ? "VIEW_AS_UNAVAILABLE"
        : "VIEW_AS_READ_ONLY",
    ]);
  }
  for (const [path, method] of [
    ["/api/auth/administration", "GET"],
    ["/api/auth/sessions", "GET"],
    ["/api/auth/password", "POST"],
  ] as const) {
    const response = await request(
      third,
      path,
      method,
      method === "GET" ? undefined : {},
      header,
    );
    expect(response.json().error, path).toBe("VIEW_AS_UNAVAILABLE");
  }
  expect(await stored()).toEqual(before);
}, 120000);
it("is reserved to system administrators, checked on every request", async () => {
  const header = `role=${role["viewer"]}`;
  for (const user of [reader, author, delegate]) {
    const read = await request(user, "/catalogs", "GET", undefined, header);
    expect([read.statusCode, read.json().error]).toEqual([
      403,
      "VIEW_AS_FORBIDDEN",
    ]);
    const start = await request(user, "/view-as", "POST", {
      event: "start",
      accessRoleId: role["viewer"],
    });
    expect([start.statusCode, start.json().error]).toEqual([
      403,
      "VIEW_AS_FORBIDDEN",
    ]);
  }
  await ok(second, "/catalogs", "GET", undefined, header);
  await ok(owner, `/members/${second.user.id}`, "PUT", {
    role: "member",
    accessRoleId: role["member"],
    roleIds: [finance],
  });
  const after = await request(second, "/catalogs", "GET", undefined, header);
  expect(after.json().error).toBe("VIEW_AS_FORBIDDEN");
});
it("says that the view is gone when its role or function is deleted meanwhile", async () => {
  const kinds = [
    ["access_roles", "role"],
    ["business_roles", "function"],
  ] as const;
  for (const [table, choice] of kinds) {
    const target = randomUUID();
    await admin.query(`INSERT INTO ${table}(org_id,id,name) VALUES($1,$2,$3)`, [
      organization,
      target,
      `Removed ${target}`,
    ]);
    // The same order as a deletion: the organization, then the role.
    const deletion = await admin.connect();
    try {
      await deletion.query("BEGIN");
      await deletion.query(
        "SELECT id FROM organizations WHERE id=$1 FOR UPDATE",
        [organization],
      );
      const viewing = request(
        fifth,
        "/catalogs",
        "GET",
        undefined,
        `${choice}=${target}`,
      );
      // The preview has started and waits for the deletion.
      await expect
        .poll(
          async () =>
            (
              await admin.query(
                `SELECT count(*)::int AS waiting FROM pg_stat_activity
                 WHERE datname=current_database() AND wait_event_type='Lock'`,
              )
            ).rows[0].waiting,
        )
        .toBeGreaterThan(0);
      await deletion.query(`DELETE FROM ${table} WHERE org_id=$1 AND id=$2`, [
        organization,
        target,
      ]);
      await deletion.query("COMMIT");
      const response = await viewing;
      expect([response.statusCode, response.json().error], choice).toEqual([
        409,
        "VIEW_AS_INVALID",
      ]);
    } finally {
      await deletion.query("ROLLBACK");
      deletion.release();
    }
  }
});
it("never falls back to the administrator's data on an invalid choice", async () => {
  for (const [header, status] of [
    [`role=${randomUUID()}`, 409],
    [`function=${randomUUID()}`, 409],
    ["role=viewer", 400],
    ["nothing", 400],
  ] as const) {
    const response = await request(
      owner,
      "/catalogs",
      "GET",
      undefined,
      header,
    );
    expect([response.statusCode, response.json().error], header).toEqual([
      status,
      "VIEW_AS_INVALID",
    ]);
  }
});
it("records start, change and exit in the name of the administrator", async () => {
  const start = await ok(owner, "/view-as", "POST", {
    event: "start",
    accessRoleId: role["viewer"],
    functionId: quality,
  });
  expect(start.accessRole.systemKey).toBe("viewer");
  expect(start.functions).toEqual([{ id: quality, name: "Essai qualité" }]);
  await ok(owner, "/view-as", "POST", {
    event: "change",
    functionId: finance,
  });
  await ok(owner, `/roles/${finance}`, "DELETE");
  // Leaving is possible, and recorded, once the function is gone.
  const exit = await ok(owner, "/view-as", "POST", {
    event: "exit",
    functionId: finance,
  });
  expect(exit.functions).toBeNull();
  const { events } = await ok(owner, "/audit-events?family=view-as");
  expect(
    events.map(
      (event: {
        action: string;
        actorId: string;
        details: Record<string, unknown>;
      }) => [event.action, event.actorId, event.details["function"]],
    ),
  ).toEqual([
    ["view-as.exited", owner.user.id, ""],
    ["view-as.changed", owner.user.id, "Essai finance"],
    ["view-as.started", owner.user.id, "Essai qualité"],
  ]);
  const none = await request(owner, "/view-as", "POST", { event: "start" });
  expect(none.statusCode).toBe(400);
});

import { afterAll, beforeAll, expect, it } from "vitest";
import pg from "pg";
import { randomUUID } from "node:crypto";
import { createApp } from "../rust-app.js";
import { createDatabase } from "../support/database.js";
import type {
  AccessRole,
  AuditEventList,
  AuditExport,
  AuditRetention,
  IdentitySession,
} from "@scalengi/contracts";
import { FixtureIdentityError } from "../support/identity.js";
// Audit trail: administrators read the events of their own organization,
// newest first, filtered on the server; nobody else reads them. Each event says who,
// what, from where and what changed, and is kept for the organization's retention.
const url = process.env["TEST_DATABASE_URL"];
const adminUrl = process.env["TEST_ADMIN_DATABASE_URL"];
if (!url || !adminUrl)
  throw new Error(
    "Integration tests require an isolated PostgreSQL installation",
  );
const database = createDatabase(url);
const admin = new pg.Pool({ connectionString: adminUrl });
const users = ["owner", "member", "outsider"].map((name) => ({
  user: {
    id: randomUUID(),
    email: `audit-${name}-${randomUUID()}@scalengi.invalid`,
    displayName: `Audit ${name}`,
    isActive: true,
  },
  csrfToken: randomUUID(),
  installationProfile: "standard",
})) as IdentitySession[];
const [owner, member, outsider] = users as [
  IdentitySession,
  IdentitySession,
  IdentitySession,
];
const origin = "http://localhost";
const agent = "scalengi-audit-test/1.0";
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
      async relay() {
        throw new Error("No identity relay in this isolated API fixture");
      },
    },
  },
);
let organization: string;
let foreign: string;
let memberRole: AccessRole;
let kept: string;
let deleted: string;
async function request(
  user: IdentitySession,
  path: string,
  method: "GET" | "POST" | "PUT" | "DELETE" = "GET",
  body?: unknown,
  org: string | undefined = organization,
) {
  return app.inject({
    url: "/api/v1" + path,
    method,
    headers: {
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      cookie: `scalengi_session=${user.user.id}`,
      origin,
      "user-agent": agent,
      "x-csrf-token": user.csrfToken,
      ...(org ? { "x-organization-id": org } : {}),
    },
    ...(body === undefined ? {} : { payload: JSON.stringify(body) }),
  });
}
const page = async (query = "", user = owner, org = organization) => {
  const response = await request(
    user,
    `/audit-events${query}`,
    "GET",
    undefined,
    org,
  );
  expect(response.statusCode).toBe(200);
  return response.json() as AuditEventList;
};
const setMember = (role: "admin" | "member") =>
  request(owner, `/members/${member.user.id}`, "PUT", {
    role,
    // A null access role lets the server pick the system role of the level.
    accessRoleId: role === "admin" ? null : memberRole.id,
    roleIds: [],
  });
beforeAll(async () => {
  await database.ready();
  for (const user of users)
    expect(
      (await request(user, "/workspace", "GET", undefined, undefined))
        .statusCode,
    ).toBe(200);
  organization = (
    await request(
      owner,
      "/organizations",
      "POST",
      { metamodel: "empty", name: "Audit" },
      undefined,
    )
  ).json().id;
  foreign = (
    await request(
      outsider,
      "/organizations",
      "POST",
      { metamodel: "empty", name: "Audit étranger" },
      undefined,
    )
  ).json().id;
  const roles = (await request(owner, "/access-roles")).json()
    .roles as AccessRole[];
  memberRole = roles.find((role) => role.systemKey === "member")!;
  expect(
    (
      await request(owner, "/members", "POST", {
        email: member.user.email,
        role: "member",
        accessRoleId: memberRole.id,
        roleIds: [],
      })
    ).statusCode,
  ).toBe(200);
  kept = (
    await request(owner, "/catalogs", "POST", { name: "Catalogue conservé" })
  ).json().id;
  deleted = (
    await request(owner, "/catalogs", "POST", { name: "Catalogue supprimé" })
  ).json().id;
  expect(
    (await request(owner, `/catalogs/${deleted}`, "DELETE")).statusCode,
  ).toBe(200);
  // An event of another organization, which must never be listed here.
  expect(
    (
      await request(
        outsider,
        "/catalogs",
        "POST",
        { name: "Catalogue étranger" },
        foreign,
      )
    ).statusCode,
  ).toBe(200);
}, 30000);
afterAll(async () => {
  await app.close();
  await database.close();
  for (const org of [organization, foreign])
    for (const table of [
      "audit_events",
      "catalogs",
      "memberships",
      "organizations",
    ])
      await admin.query(
        `DELETE FROM ${table} WHERE ${table === "organizations" ? "id" : "org_id"}=$1`,
        [org],
      );
  await admin.query("DELETE FROM accounts WHERE id=ANY($1::uuid[])", [
    users.map((u) => u.user.id),
  ]);
  await admin.end();
});

it("lists the organization's events newest first, with who and what", async () => {
  const { events, nextCursor } = await page();
  expect(nextCursor).toBeNull();
  const ids = events.map((event) => BigInt(event.id));
  expect([...ids].sort((a, b) => (a < b ? 1 : -1))).toEqual(ids);
  const actions = events.map((event) => event.action);
  expect(actions[0]).toBe("catalog.deleted");
  for (const action of ["organization.created", "member.added"])
    expect(actions).toContain(action);
  for (const event of events) {
    expect(event.actorId).toBe(owner.user.id);
    expect(event.actorName).toBe(owner.user.displayName);
    expect(event.actorEmail).toBe(owner.user.email);
  }
  const founded = events.find(
    (event) => event.action === "organization.created",
  )!;
  expect(founded.resourceId).toBe(organization);
  expect(founded.resourceName).toBe("Audit");
  const added = events.find((event) => event.action === "member.added")!;
  expect(added.resourceId).toBe(member.user.id);
  expect(added.resourceName).toBe(member.user.displayName);
  const created = events.filter((event) => event.action === "catalog.created");
  expect(created.map((event) => event.resourceId).sort()).toEqual(
    [kept, deleted].sort(),
  );
  // The name is the one of the moment: a deleted resource keeps it.
  expect(created.find((event) => event.resourceId === kept)!.resourceName).toBe(
    "Catalogue conservé",
  );
  expect(
    created.find((event) => event.resourceId === deleted)!.resourceName,
  ).toBe("Catalogue supprimé");
  expect(events[0]!.resourceId).toBe(deleted);
  expect(events[0]!.resourceName).toBe("Catalogue supprimé");
  expect(JSON.stringify(events)).not.toContain("étranger");
});

it("keeps where each request came from and what changed", async () => {
  const { events } = await page();
  for (const event of events) {
    expect(event.requestId).toMatch(/^[0-9a-f-]{36}$/);
    expect(event.clientAddress).toBeTruthy();
    expect(event.userAgent).toBe(agent);
  }
  // One request, one identifier: two events never share it here.
  expect(new Set(events.map((event) => event.requestId)).size).toBe(
    events.length,
  );
  const removal = events.find((event) => event.action === "catalog.deleted")!;
  expect(removal.method).toBe("DELETE");
  expect(removal.route).toBe("/api/v1/catalogs/{id}");
  const added = events.find((event) => event.action === "member.added")!;
  expect(added.method).toBe("POST");
  expect(added.route).toBe("/api/v1/members");
  expect(added.details).toEqual({ email: member.user.email, role: "member" });
  expect(
    events.find(
      (event) =>
        event.action === "catalog.created" && event.resourceId === kept,
    )!.details,
  ).toEqual({ name: "Catalogue conservé" });
  // A rename keeps both names; the event is named as the organization was called then.
  expect(
    (await request(owner, "/organization", "PUT", { name: "Audit renommé" }))
      .statusCode,
  ).toBe(200);
  const renamed = (await page("?family=organization&limit=1")).events[0]!;
  expect(renamed.action).toBe("organization.updated");
  expect(renamed.details).toEqual({ before: "Audit", after: "Audit renommé" });
  expect(
    (await request(owner, "/organization", "PUT", { name: "Audit" }))
      .statusCode,
  ).toBe(200);
  // A user agent is cut, never refused, and control characters never reach the trail.
  const long = await app.inject({
    url: "/api/v1/catalogs",
    method: "POST",
    headers: {
      "content-type": "application/json",
      cookie: `scalengi_session=${owner.user.id}`,
      origin,
      "user-agent": "x".repeat(900),
      "x-csrf-token": owner.csrfToken,
      "x-organization-id": organization,
    },
    payload: JSON.stringify({ name: "Catalogue au long agent" }),
  });
  expect(long.statusCode).toBe(200);
  const cut = (await page("?family=catalog&limit=1")).events[0]!;
  expect(cut.userAgent).toBe("x".repeat(300));
  expect(
    (await request(owner, `/catalogs/${long.json().id}`, "DELETE")).statusCode,
  ).toBe(200);
});

it("is closed to members and to other organizations", async () => {
  expect((await request(member, "/audit-events")).statusCode).toBe(403);
  // Not a member of this organization at all.
  expect([403, 404]).toContain(
    (await request(outsider, "/audit-events")).statusCode,
  );
  const theirs = await page("", outsider, foreign);
  expect(theirs.events.length).toBeGreaterThan(0);
  for (const event of theirs.events)
    expect(event.actorId).toBe(outsider.user.id);
  expect(JSON.stringify(theirs.events)).not.toContain("Catalogue conservé");
  // The governance level opens it, not a permission of the access role.
  expect((await setMember("admin")).statusCode).toBe(200);
  expect((await request(member, "/audit-events")).statusCode).toBe(200);
  expect((await setMember("member")).statusCode).toBe(200);
  expect((await request(member, "/audit-events")).statusCode).toBe(403);
});

it("filters by family and by member, and pages with a cursor", async () => {
  const catalogs = await page("?family=catalog");
  expect(catalogs.events.length).toBe(5);
  for (const event of catalogs.events)
    expect(event.action.startsWith("catalog.")).toBe(true);
  expect((await page("?family=odata")).events).toEqual([]);
  expect(
    (await page(`?search=${encodeURIComponent("AUDIT OWN")}`)).events.length,
  ).toBeGreaterThan(3);
  expect(
    (await page(`?search=${encodeURIComponent(owner.user.email)}`)).events
      .length,
  ).toBeGreaterThan(3);
  expect((await page("?search=personne")).events).toEqual([]);
  const first = await page("?family=catalog&limit=2");
  expect(first.events.length).toBe(2);
  expect(first.nextCursor).toBe(first.events[1]!.id);
  const second = await page(
    `?family=catalog&limit=2&before=${first.nextCursor}`,
  );
  expect(second.events.length).toBe(2);
  expect(second.nextCursor).toBe(second.events[1]!.id);
  const third = await page(
    `?family=catalog&limit=2&before=${second.nextCursor}`,
  );
  expect(third.events.length).toBe(1);
  expect(third.nextCursor).toBeNull();
  expect(
    [...first.events, ...second.events, ...third.events].map(
      (event) => event.id,
    ),
  ).toEqual(catalogs.events.map((event) => event.id));
  // The search also reads the name of the resource.
  const named = await page(`?search=${encodeURIComponent("conservé")}`);
  expect(named.events.map((event) => event.resourceId)).toEqual([kept]);
});

it("refuses malformed filters and any write", async () => {
  for (const query of [
    "?family=Catalog",
    "?family=a.b",
    "?before=0",
    "?before=abc",
    "?limit=0",
    "?limit=101",
    "?actor=x",
  ])
    expect((await request(owner, `/audit-events${query}`)).statusCode).toBe(
      400,
    );
  for (const method of ["POST", "PUT", "DELETE"] as const)
    expect((await request(owner, "/audit-events", method, {})).statusCode).toBe(
      404,
    );
  // The runtime role may neither rewrite nor erase the trail.
  const runtime = new pg.Pool({ connectionString: url });
  try {
    for (const statement of [
      "UPDATE audit_events SET action='x'",
      "DELETE FROM audit_events",
    ])
      await expect(runtime.query(statement)).rejects.toThrow(
        /permission denied/,
      );
  } finally {
    await runtime.end();
  }
});

it("keeps events for the organization's retention, forever at zero", async () => {
  const retention = async (user = owner, org = organization) =>
    request(user, "/audit-retention", "GET", undefined, org);
  const save = (days: unknown) =>
    request(owner, "/audit-retention", "PUT", { days });
  expect((await retention()).json() as AuditRetention).toEqual({ days: 365 });
  expect((await retention(member)).statusCode).toBe(403);
  expect(
    (await request(member, "/audit-retention", "PUT", { days: 0 })).statusCode,
  ).toBe(403);
  for (const days of [-1, 3651, 1.5, "30", null])
    expect((await save(days)).statusCode).toBe(400);
  expect((await request(owner, "/audit-retention", "PUT", {})).statusCode).toBe(
    400,
  );
  // Old events, as an instance that has run for years would hold.
  const old = async (org: string, actor: IdentitySession, days: number) =>
    admin.query(
      "INSERT INTO audit_events(org_id,actor_id,action,resource_id,created_at) VALUES($1,$2,$3,$1,now()-make_interval(days=>$4))",
      [org, actor.user.id, `old.${days}`, days],
    );
  const actions = async (user = owner, org = organization) =>
    (await page("?family=old", user, org)).events.map((event) => event.action);
  // Zero keeps everything, whatever its age. It is saved before the old events are
  // written: any Core that starts meanwhile (other test files share the database)
  // applies every retention at once.
  expect(((await save(0)).json() as AuditRetention).days).toBe(0);
  for (const days of [10, 200, 400]) await old(organization, owner, days);
  for (const days of [200, 400]) await old(foreign, outsider, days);
  expect(await actions()).toEqual(["old.400", "old.200", "old.10"]);
  // Saving applies every organization's own retention: the other one keeps its year.
  expect(((await save(30)).json() as AuditRetention).days).toBe(30);
  expect((await retention()).json()).toEqual({ days: 30 });
  expect(await actions()).toEqual(["old.10"]);
  expect(await actions(outsider, foreign)).toEqual(["old.200"]);
  // The change is itself an event, with the previous duration.
  const changes = (await page("?family=audit")).events;
  expect(changes.map((event) => event.action)).toEqual([
    "audit.retention.updated",
    "audit.retention.updated",
  ]);
  expect(changes[0]!.details).toEqual({ before: 0, after: 30 });
  expect(changes[1]!.details).toEqual({ before: 365, after: 0 });
  expect(changes[0]!.route).toBe("/api/v1/audit-retention");
  // The runtime role still cannot erase anything by itself.
  const runtime = new pg.Pool({ connectionString: url });
  try {
    await expect(runtime.query("DELETE FROM audit_events")).rejects.toThrow(
      /permission denied/,
    );
  } finally {
    await runtime.end();
  }
});

it("exports the filtered events and records who took them", async () => {
  const exportEvents = (body: unknown, user = owner) =>
    request(user, "/audit-events/export", "POST", body);
  expect((await exportEvents({}, member)).statusCode).toBe(403);
  for (const body of [
    { limit: 5 },
    { before: "12" },
    { family: "Catalog" },
    { search: "x".repeat(121) },
  ])
    expect((await exportEvents(body)).statusCode).toBe(400);
  const listed = (await page("?limit=100")).events;
  const all = (await exportEvents({})).json() as AuditExport;
  expect(all.truncated).toBe(false);
  // The whole trail as the list shows it, with every recorded field.
  expect(all.events).toEqual(listed);
  const trace = (await page("?limit=1")).events[0]!;
  expect(trace.action).toBe("audit.exported");
  expect(trace.details).toEqual({ count: listed.length });
  expect(trace.route).toBe("/api/v1/audit-events/export");
  expect(trace.actorId).toBe(owner.user.id);
  // Filters narrow the file, and the trace says which were used.
  const some = (
    await exportEvents({ family: "catalog", search: "conservé" })
  ).json() as AuditExport;
  expect(some.events.map((event) => event.resourceId)).toEqual([kept]);
  expect((await page("?limit=1")).events[0]!.details).toEqual({
    count: 1,
    family: "catalog",
    search: "conservé",
  });
  expect(JSON.stringify(all.events)).not.toContain("étranger");
});

it("filters by period and by person, and the export holds the same events", async () => {
  // Two events of the member, a day and three weeks old, and one of the owner today.
  // Three weeks, not a month: the retention test leaves this organization at 30 days,
  // and a Core starting meanwhile (other files share the database) purges older events.
  const dated = (actor: IdentitySession, action: string, days: number) =>
    admin.query(
      "INSERT INTO audit_events(org_id,actor_id,action,resource_id,created_at) VALUES($1,$2,$3,$1,now()-make_interval(days=>$4))",
      [organization, actor.user.id, action, days],
    );
  // Written in the order they happened, as the trail always is.
  await dated(member, "period.old", 21);
  await dated(member, "period.recent", 1);
  await dated(owner, "period.today", 0);
  const day = (offset: number) =>
    new Date(Date.now() - offset * 86_400_000).toISOString();
  const query = (filters: Record<string, string>) =>
    "?" + new URLSearchParams({ family: "period", ...filters }).toString();
  const actions = async (filters: Record<string, string>) =>
    (await page(query(filters))).events.map((event) => event.action);
  expect(await actions({ actor: member.user.id })).toEqual([
    "period.recent",
    "period.old",
  ]);
  expect(await actions({ from: day(7) })).toEqual([
    "period.today",
    "period.recent",
  ]);
  // `to` is left out: the last instant is excluded.
  expect(await actions({ from: day(40), to: day(7) })).toEqual(["period.old"]);
  expect(await actions({ actor: member.user.id, from: day(7) })).toEqual([
    "period.recent",
  ]);
  expect(await actions({ actor: owner.user.id, to: day(7) })).toEqual([]);
  // The export of the same filters holds exactly the listed events, and its
  // trace names the filters.
  const filters = { family: "period", actor: member.user.id, from: day(40) };
  const listed = (await page(query(filters))).events;
  const exported = (
    await request(owner, "/audit-events/export", "POST", filters)
  ).json() as AuditExport;
  expect(exported.events).toEqual(listed);
  expect((await page("?limit=1")).events[0]!.details).toEqual({
    count: 2,
    ...filters,
  });
  for (const bad of [
    { from: "2026-12-14" },
    { from: "2026-02-30T00:00:00Z" },
    { to: "2026-12-14T08:30:00+01:00" },
    { actor: "personne" },
  ]) {
    expect(
      (await request(owner, `/audit-events?${new URLSearchParams(bad)}`))
        .statusCode,
    ).toBe(400);
    expect(
      (await request(owner, "/audit-events/export", "POST", bad)).statusCode,
    ).toBe(400);
  }
});

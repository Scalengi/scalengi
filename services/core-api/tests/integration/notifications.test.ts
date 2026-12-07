import { afterAll, beforeAll, expect, it } from "vitest";
import pg from "pg";
import { createServer, type IncomingHttpHeaders } from "node:http";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { createApp } from "../rust-app.js";
import { createDatabase } from "../support/database.js";
import type {
  AccessRole,
  IdentitySession,
  NotificationList,
} from "@scalengi/contracts";
import { FixtureIdentityError } from "../support/identity.js";
// Notifications and release check: the releases API is simulated; only members
// whose access role grants updates.read receive the notification of a newer release.
const url = process.env["TEST_DATABASE_URL"];
const adminUrl = process.env["TEST_ADMIN_DATABASE_URL"];
if (!url || !adminUrl)
  throw new Error(
    "Integration tests require an isolated PostgreSQL installation",
  );
const database = createDatabase(url);
const admin = new pg.Pool({ connectionString: adminUrl });
const repository = `acme-${randomUUID().slice(0, 8)}/scalengi`;
// Far above any real build, unique to this run: the notification belongs to the instance.
const version = `990.${Math.floor(Math.random() * 1e6)}.0`;
const received: {
  url: string;
  method: string;
  headers: IncomingHttpHeaders;
}[] = [];
const releases = createServer((request, response) => {
  received.push({
    url: request.url ?? "",
    method: request.method ?? "",
    headers: request.headers,
  });
  if (request.url !== `/repos/${repository}/releases/latest`) {
    response.writeHead(404).end();
    return;
  }
  response.setHeader("content-type", "application/json");
  response.end(
    JSON.stringify({
      tag_name: `v${version}`,
      html_url: `https://github.com/${repository}/releases/tag/v${version}`,
      draft: false,
      prerelease: false,
      body: "Release notes",
    }),
  );
});
releases.listen(0, "127.0.0.1");
await once(releases, "listening");
const address = releases.address();
if (!address || typeof address === "string") throw new Error("No address");
const users = ["owner", "member", "outsider"].map((name) => ({
  user: {
    id: randomUUID(),
    email: `notifications-${name}-${randomUUID()}@scalengi.invalid`,
    displayName: name,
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
const app = await createApp(
  {
    RELEASES: { api: `http://127.0.0.1:${address.port}`, repository },
  },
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
let available: string[];
async function request(
  user: IdentitySession,
  path: string,
  method: "GET" | "POST" | "PUT" = "GET",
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
      "x-csrf-token": user.csrfToken,
      ...(org ? { "x-organization-id": org } : {}),
    },
    ...(body === undefined ? {} : { payload: JSON.stringify(body) }),
  });
}
const list = async (user: IdentitySession, org = organization) => {
  const response = await request(user, "/notifications", "GET", undefined, org);
  expect(response.statusCode).toBe(200);
  return response.json() as NotificationList;
};
const releaseOf = (body: NotificationList) =>
  body.notifications.find(
    (item) =>
      item.kind === "release.available" && item.data["version"] === version,
  );
async function grantUpdates(granted: boolean) {
  // Clients send only permissions this installation offers.
  const permissions = memberRole.permissions.filter(
    (key) => key !== "updates.read" && available.includes(key),
  );
  const response = await request(
    owner,
    `/access-roles/${memberRole.id}`,
    "PUT",
    {
      name: memberRole.name,
      permissions: granted ? [...permissions, "updates.read"] : permissions,
    },
  );
  expect(response.statusCode).toBe(200);
}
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
      { metamodel: "empty", name: "Notifications" },
      undefined,
    )
  ).json().id;
  foreign = (
    await request(
      outsider,
      "/organizations",
      "POST",
      { metamodel: "empty", name: "Notifications étrangères" },
      undefined,
    )
  ).json().id;
  const access = (await request(owner, "/access-roles")).json();
  available = access.available as string[];
  expect(available).toContain("updates.read");
  const roles = access.roles as AccessRole[];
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
  // The server checks once at start-up, in the background.
  for (
    let attempt = 0;
    attempt < 100 && !releaseOf(await list(owner));
    attempt++
  )
    await new Promise((resolve) => setTimeout(resolve, 100));
}, 30000);
afterAll(async () => {
  await app.close();
  releases.close();
  await database.close();
  await admin.query("DELETE FROM notifications WHERE kind=$1 AND subject=$2", [
    "release.available",
    version,
  ]);
  for (const org of [organization, foreign])
    for (const table of ["audit_events", "memberships", "organizations"])
      await admin.query(
        `DELETE FROM ${table} WHERE ${table === "organizations" ? "id" : "org_id"}=$1`,
        [org],
      );
  await admin.query("DELETE FROM accounts WHERE id=ANY($1::uuid[])", [
    users.map((u) => u.user.id),
  ]);
  await admin.end();
});

it("asks the simulated releases API anonymously, without instance data", () => {
  const calls = received.filter((call) =>
    call.url.startsWith(`/repos/${repository}/`),
  );
  expect(calls.length).toBeGreaterThan(0);
  for (const call of calls) {
    expect(call.method).toBe("GET");
    expect(call.url).toBe(`/repos/${repository}/releases/latest`);
    expect(call.headers["user-agent"]).toBe("Scalengi");
    for (const header of ["cookie", "authorization", "origin", "referer"])
      expect(call.headers[header], header).toBeUndefined();
  }
});

it("notifies administrators of a newer release, once", async () => {
  const body = await list(owner);
  const release = releaseOf(body);
  expect(release).toMatchObject({
    kind: "release.available",
    title: `Scalengi ${version}`,
    link: `https://github.com/${repository}/releases/tag/v${version}`,
    read: false,
    data: {
      version,
      releaseUrl: `https://github.com/${repository}/releases/tag/v${version}`,
      guideUrl: `https://github.com/${repository}/blob/main/docs/operations/upgrade.md`,
    },
  });
  expect(body.unread).toBeGreaterThanOrEqual(1);
  const { rows } = await admin.query(
    "SELECT count(*)::int AS n FROM notifications WHERE kind=$1 AND subject=$2",
    ["release.available", version],
  );
  expect(rows[0].n).toBe(1);
  const status = await request(owner, "/system/updates");
  expect(status.statusCode).toBe(200);
  expect(status.json()).toMatchObject({
    checks: "enabled",
    repository,
    latest: version,
    updateAvailable: true,
    releaseUrl: release?.link,
  });
  expect(status.json().installed).toMatch(/^\d+\.\d+\.\d+/);
  expect(status.json().checkedAt).toEqual(expect.any(String));
});

it("shows nothing to a role without updates.read, then the notification once granted", async () => {
  expect(releaseOf(await list(member))).toBeUndefined();
  expect((await request(member, "/system/updates")).statusCode).toBe(403);
  const id = releaseOf(await list(owner))!.id;
  expect(
    (await request(member, `/notifications/${id}/read`, "POST")).statusCode,
  ).toBe(404);
  // The release concerns the instance: the owner of another organization sees it there,
  // never through an organization they do not belong to.
  expect(releaseOf(await list(outsider, foreign))?.id).toBe(id);
  expect(
    (await request(outsider, "/notifications", "GET", undefined, organization))
      .statusCode,
  ).toBe(403);
  // The database applies the rule as well, whatever the query.
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      "SELECT set_config('app.user_id',$1,true),set_config('app.org_id',$2,true)",
      [member.user.id, organization],
    );
    const hidden = await client.query(
      "SELECT count(*)::int AS n FROM notifications WHERE subject=$1",
      [version],
    );
    expect(hidden.rows[0].n).toBe(0);
  } finally {
    await client.query("ROLLBACK");
    await client.end();
  }

  await grantUpdates(true);
  const granted = releaseOf(await list(member));
  expect(granted?.id).toBe(id);
  expect(granted?.read).toBe(false);
  expect((await request(member, "/system/updates")).statusCode).toBe(200);
  // Read state is personal.
  const marked = (
    await request(member, `/notifications/${id}/read`, "POST")
  ).json() as NotificationList;
  expect(releaseOf(marked)?.read).toBe(true);
  expect(releaseOf(await list(owner))?.read).toBe(false);

  await grantUpdates(false);
  expect(releaseOf(await list(member))).toBeUndefined();
});

it("marks every visible notification as read", async () => {
  const before = await list(owner);
  expect(before.unread).toBeGreaterThan(0);
  const after = (
    await request(owner, "/notifications/read", "POST")
  ).json() as NotificationList;
  expect(after.unread).toBe(0);
  expect(after.notifications.every((item) => item.read)).toBe(true);
  expect(
    (await request(owner, `/notifications/${randomUUID()}/read`, "POST"))
      .statusCode,
  ).toBe(404);
});

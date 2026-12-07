// Organization branding: tool name, icon and logo, their checks, rights and
// the page served before sign-in.
import { afterAll, beforeAll, expect, it } from "vitest";
import pg from "pg";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  organizationBrandingSchema,
  publicBrandingSchema,
} from "@scalengi/contracts";
import type { IdentitySession } from "@scalengi/contracts";
import { createApp } from "../rust-app.js";
import { createDatabase } from "../support/database.js";
import { FixtureIdentityError } from "../support/identity.js";
const url = process.env["TEST_DATABASE_URL"],
  adminUrl = process.env["TEST_ADMIN_DATABASE_URL"];
if (!url || !adminUrl) throw new Error("Isolated PostgreSQL required");
const database = createDatabase(url),
  admin = new pg.Pool({ connectionString: adminUrl });
const users = ["owner", "member", "outsider"].map((name) => ({
  user: {
    id: randomUUID(),
    email: `${name}-${randomUUID()}@scalengi.invalid`,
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
const port = await new Promise<number>((resolve) => {
  const server = createServer().listen(0, "127.0.0.1", () => {
    const address = server.address();
    server.close(() =>
      resolve(typeof address === "object" && address ? address.port : 0),
    );
  });
});
const origin = `http://127.0.0.1:${port}`;
const webRoot = await mkdtemp(join(tmpdir(), "scalengi-branding-"));
await writeFile(
  join(webRoot, "index.html"),
  '<!doctype html><html><head><title>Scalengi</title><link rel="icon" type="image/png" href="/favicon.png" /></head><body><div id="root"></div></body></html>',
);
await writeFile(join(webRoot, "favicon.png"), PNG());
function PNG() {
  return Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
    "base64",
  );
}
const png = "data:image/png;base64," + PNG().toString("base64");
const svg =
  "data:image/svg+xml;base64," +
  Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><circle cx="4" cy="4" r="4" fill="#2563eb"/></svg>',
  ).toString("base64");
const identity = {
  async ready() {},
  async session(cookie: string) {
    const session = users.find(
      (u) => cookie === `scalengi_session=${u.user.id}`,
    );
    if (!session) throw new FixtureIdentityError(401, "UNAUTHORIZED");
    return session;
  },
  async relay() {
    throw new Error("Fixture has no relay");
  },
};
const start = (brandingOrganization?: string) =>
  createApp(
    {
      WEB_ROOT: webRoot,
      ...(brandingOrganization
        ? { BRANDING_ORGANIZATION: brandingOrganization }
        : {}),
    },
    { database, origin, identity },
  );
let app = await start();
let organization: string, foreign: string;
async function request(
  user: IdentitySession,
  path: string,
  method: "GET" | "PUT" | "POST" = "GET",
  body?: unknown,
  orgId: string | null = organization,
) {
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
beforeAll(async () => {
  await database.ready();
  for (const u of users)
    expect(
      (await request(u, "/workspace", "GET", undefined, null)).statusCode,
    ).toBe(200);
  organization = (
    await request(
      owner,
      "/organizations",
      "POST",
      { metamodel: "empty", name: "Atlas" },
      null,
    )
  ).json().id;
  foreign = (
    await request(
      outsider,
      "/organizations",
      "POST",
      { metamodel: "empty", name: "Ailleurs" },
      null,
    )
  ).json().id;
  expect(
    (
      await request(owner, "/members", "POST", {
        email: member.user.email,
        role: "member",
      })
    ).statusCode,
  ).toBe(200);
}, 20000);
afterAll(async () => {
  await app.close();
  await database.close();
  await admin.query(
    "DELETE FROM organization_branding WHERE org_id = ANY($1)",
    [[organization, foreign]],
  );
  for (const table of ["audit_events", "memberships", "organizations"])
    await admin.query(
      `DELETE FROM ${table} WHERE ${table === "organizations" ? "id" : "org_id"} = ANY($1)`,
      [[organization, foreign]],
    );
  await admin.end();
  await rm(webRoot, { recursive: true, force: true });
});
it("an administrator brands the organization; members read it, outsiders do not see it", async () => {
  const empty = await request(member, "/organization/branding");
  expect(empty.statusCode).toBe(200);
  expect(empty.json()).toEqual({ toolName: null, icon: null, logo: null });
  const branding = { toolName: "  Atlas EA  ", icon: svg, logo: png };
  expect(
    (await request(member, "/organization/branding", "PUT", branding))
      .statusCode,
  ).toBe(403);
  const saved = await request(owner, "/organization/branding", "PUT", branding);
  expect(saved.statusCode).toBe(200);
  expect(organizationBrandingSchema.parse(saved.json())).toEqual({
    toolName: "Atlas EA",
    icon: svg,
    logo: png,
  });
  expect(
    (await request(member, "/organization/branding")).json().toolName,
  ).toBe("Atlas EA");
  // Row-level security: another organization keeps Scalengi's own.
  expect(
    (
      await request(
        outsider,
        "/organization/branding",
        "GET",
        undefined,
        foreign,
      )
    ).json(),
  ).toEqual({
    toolName: null,
    icon: null,
    logo: null,
  });
  expect((await request(outsider, "/organization/branding")).statusCode).toBe(
    403,
  );
  const audit = await admin.query(
    "SELECT count(*)::int AS n FROM audit_events WHERE org_id=$1 AND action='organization.branding.updated'",
    [organization],
  );
  expect(audit.rows[0].n).toBe(1);
});
it("images are checked by content, size and, for SVG, the absence of anything active", async () => {
  const put = (body: Record<string, unknown>) =>
    request(owner, "/organization/branding", "PUT", {
      toolName: null,
      icon: null,
      logo: null,
      ...body,
    });
  const script = (source: string) =>
    "data:image/svg+xml;base64," + Buffer.from(source).toString("base64");
  for (const icon of [
    script(
      '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
    ),
    script('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"></svg>'),
    script(
      '<svg xmlns="http://www.w3.org/2000/svg"><use href="https://evil.example/x.svg#a"/></svg>',
    ),
    // Declared PNG, actually HTML.
    "data:image/png;base64," + Buffer.from("<html></html>").toString("base64"),
    // A PNG claiming to be an SVG.
    png.replace("image/png", "image/svg+xml"),
  ]) {
    const refused = await put({ icon });
    expect(refused.statusCode, icon.slice(0, 40)).toBe(400);
  }
  // JPEG is a logo format, not an icon one (schema), GIF neither.
  expect(
    (await put({ icon: "data:image/jpeg;base64,/9j/4AAQ" })).statusCode,
  ).toBe(400);
  expect(
    (await put({ logo: "data:image/gif;base64,R0lGODlh" })).statusCode,
  ).toBe(400);
  const large = Buffer.concat([PNG(), Buffer.alloc(110_000)]).toString(
    "base64",
  );
  expect(
    (await put({ icon: "data:image/png;base64," + large })).statusCode,
  ).toBe(400);
  const tooLargeForTheLogo = Buffer.concat([
    PNG(),
    Buffer.alloc(320_000),
  ]).toString("base64");
  expect(
    (await put({ logo: "data:image/png;base64," + tooLargeForTheLogo }))
      .statusCode,
  ).toBe(400);
  expect((await put({ toolName: "x".repeat(61) })).statusCode).toBe(400);
  // Nothing was saved by the refusals.
  expect((await request(owner, "/organization/branding")).json().toolName).toBe(
    "Atlas EA",
  );
});
it("the page served before sign-in carries the instance branding, then Scalengi's again", async () => {
  // Two organizations and none designated: Scalengi's own.
  let page = await app.inject("/");
  expect(page.statusCode).toBe(200);
  expect(page.body).toContain("<title>Scalengi</title>");
  expect(
    publicBrandingSchema.parse((await app.inject("/api/v1/branding")).json()),
  ).toEqual({
    name: "Scalengi",
    icon: null,
    logo: null,
  });
  expect((await app.inject("/api/v1/branding/icon")).statusCode).toBe(404);
  expect((await app.inject("/favicon.png")).statusCode).toBe(200);
  // The operator designates the organization.
  await app.close();
  app = await start(organization);
  page = await app.inject("/");
  expect(page.body).toContain("<title>Atlas EA</title>");
  expect(page.body).toContain(
    '<meta property="og:title" content="Atlas EA" />',
  );
  expect(page.body).toMatch(
    /<link rel="icon" href="\/api\/v1\/branding\/icon\?v=\d+" \/>/,
  );
  expect(page.body).toContain(`content="${origin}/api/v1/branding/logo?v=`);
  const summary = publicBrandingSchema.parse(
    (await app.inject("/api/v1/branding")).json(),
  );
  expect(summary.name).toBe("Atlas EA");
  const icon = await app.inject(summary.icon!);
  expect(icon.statusCode).toBe(200);
  expect(icon.headers["content-type"]).toBe("image/svg+xml");
  expect(icon.headers["content-security-policy"]).toContain(
    "script-src 'self'",
  );
  expect(icon.body).toContain("<circle");
  const logo = await app.inject(summary.logo!);
  expect(logo.headers["content-type"]).toBe("image/png");
  // Reset: every value back to null returns to Scalengi.
  const reset = await request(owner, "/organization/branding", "PUT", {
    toolName: null,
    icon: null,
    logo: null,
  });
  expect(reset.json()).toEqual({ toolName: null, icon: null, logo: null });
  const rows = await admin.query(
    "SELECT count(*)::int AS n FROM organization_branding WHERE org_id=$1",
    [organization],
  );
  expect(rows.rows[0].n).toBe(0);
  page = await app.inject("/");
  expect(page.body).toContain("<title>Scalengi</title>");
  expect(page.body).toContain('href="/favicon.png"');
  expect((await app.inject("/api/v1/branding/logo")).statusCode).toBe(404);
});

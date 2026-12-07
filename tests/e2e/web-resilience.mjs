import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { createRequire } from "node:module";
import { chromium, expect } from "@playwright/test";
import { createApp } from "../../services/core-api/tests/rust-app.ts";
import { createDatabase } from "../../services/core-api/tests/support/database.ts";
import { FixtureIdentityError } from "../../services/core-api/tests/support/identity.ts";

// Member changes kept whole (one saved draft), "Remove" offered only when
// it can succeed, and a deferred screen that cannot load says so.
assert(
  process.env.TEST_DATABASE_URL && process.env.TEST_ADMIN_DATABASE_URL,
  "Disposable PostgreSQL required",
);
const pg = createRequire(
  new URL("../../services/core-api/package.json", import.meta.url),
)("pg");
const database = createDatabase(process.env.TEST_DATABASE_URL);
const admin = new pg.Pool({
  connectionString: process.env.TEST_ADMIN_DATABASE_URL,
});
const users = [
  "Olivia Propriétaire",
  "Adam Administrateur",
  "Bruno Membre",
].map((displayName) => ({
  user: {
    id: randomUUID(),
    email: `web91-${randomUUID()}@scalengi.invalid`,
    displayName,
    isActive: true,
  },
  csrfToken: randomUUID(),
  installationProfile: "standard",
}));
const [owner, administrator, member] = users;
const origin = "http://127.0.0.1:8291";
const app = await createApp(
  {
    WEB_ROOT: resolve(process.env.SCALENGI_BROWSER_WEB_ROOT ?? "apps/web/dist"),
  },
  {
    database,
    origin,
    identity: {
      async ready() {},
      async session(cookie) {
        const session = users.find(
          (item) => cookie === `scalengi_session=${item.user.id}`,
        );
        if (!session) throw new FixtureIdentityError(401, "UNAUTHORIZED");
        return session;
      },
    },
  },
);
let organization, browser;
async function request(path, method = "GET", payload, user = owner) {
  const response = await app.inject({
    url: "/api/v1" + path,
    method,
    headers: {
      cookie: `scalengi_session=${user.user.id}`,
      origin,
      "x-csrf-token": user.csrfToken,
      ...(organization ? { "x-organization-id": organization } : {}),
      ...(payload === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(payload === undefined ? {} : { payload: JSON.stringify(payload) }),
  });
  assert.equal(response.statusCode, 200, `${path}: ${response.body}`);
  return response.json();
}
const functionsOf = async (id) =>
  (await request("/members")).members.find((m) => m.id === id).roleIds;
try {
  await database.ready();
  for (const user of users) await request("/workspace", "GET", undefined, user);
  organization = (
    await request("/organizations", "POST", {
      name: "Résilience web",
      metamodel: "empty",
    })
  ).id;
  await request("/members", "POST", {
    email: administrator.user.email,
    role: "admin",
    roleIds: [],
  });
  await request("/members", "POST", {
    email: member.user.email,
    role: "member",
    roleIds: [],
  });
  for (const name of ["Architecte", "Urbaniste"])
    await request("/roles", "POST", { name, parentId: null });
  await app.listen({ host: "127.0.0.1", port: 8291 });
  browser = await chromium.launch({ headless: true });
  const errors = [];
  const open = async (user) => {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    await context.addCookies([
      {
        name: "scalengi_session",
        value: user.user.id,
        url: origin,
        httpOnly: true,
        sameSite: "Lax",
      },
    ]);
    const page = await context.newPage();
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(`${origin}/#admin/members`);
    await expect(
      page.getByRole("heading", {
        name: "Membres de l’organisation",
        exact: true,
      }),
    ).toBeVisible();
    return page;
  };

  // Functions are a draft of the panel, saved together in one request.
  const page = await open(owner);
  let answered = 0;
  page.on("response", (response) => {
    if (
      response.request().method() === "PUT" &&
      response.url().endsWith(`/api/v1/members/${member.user.id}`)
    )
      answered += 1;
  });
  await page.getByRole("row", { name: /Bruno Membre/ }).click();
  const panel = page.getByRole("complementary", {
    name: "Bruno Membre",
    exact: true,
  });
  await panel
    .getByRole("checkbox", { name: "Architecte", exact: true })
    .check();
  await panel.getByRole("checkbox", { name: "Urbaniste", exact: true }).check();
  const save = panel.getByRole("button", { name: "Enregistrer", exact: true });
  await save.click();
  // Disabled while it saves, then gone until the next change.
  await expect(save).toBeHidden();
  await expect.poll(() => answered, { timeout: 10000 }).toBe(1);
  assert.equal(
    (await functionsOf(member.user.id)).length,
    2,
    "both functions are saved together",
  );
  // The owner may remove a member.
  await expect(
    panel.getByRole("button", { name: "Retirer Bruno Membre", exact: true }),
  ).toBeEnabled();

  // An administrator manages the members too, so may remove a member (not an owner).
  const adminPage = await open(administrator);
  await adminPage.getByRole("row", { name: /Bruno Membre/ }).click();
  const remove = adminPage
    .getByRole("complementary", { name: "Bruno Membre", exact: true })
    .getByRole("button", { name: "Retirer Bruno Membre", exact: true });
  await expect(remove).toBeEnabled();

  // The shared page's module answers 503: a message and a focused retry, no blank page.
  const offline = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    locale: "fr-FR",
  });
  const offlinePage = await offline.newPage();
  await offlinePage.route("**/assets/PublicProcess-*.js", (route) =>
    route.fulfill({ status: 503, body: "" }),
  );
  await offlinePage.goto(`${origin}/#shared/${"a".repeat(64)}`);
  await expect(offlinePage.getByRole("alert")).toContainText(
    "n’a pas pu se charger",
  );
  await expect(
    offlinePage.getByRole("button", { name: "Réessayer", exact: true }),
  ).toBeFocused();
  await offline.close();

  assert.deepEqual(errors, []);
  console.log(
    "Web resilience browser passed: member changes saved together from the panel, Remove open to administrators, deferred screen failure with retry.",
  );
} finally {
  await browser?.close();
  await app.close();
  await database.close();
  if (organization)
    for (const table of [
      "audit_events",
      "role_members",
      "business_roles",
      "memberships",
      "access_roles",
      "organizations",
    ])
      await admin.query(
        `DELETE FROM ${table} WHERE ${table === "organizations" ? "id" : "org_id"}=$1`,
        [organization],
      );
  await admin.query("DELETE FROM accounts WHERE id=ANY($1::uuid[])", [
    users.map((u) => u.user.id),
  ]);
  await admin.end();
}

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { createRequire } from "node:module";
import { chromium, expect } from "@playwright/test";
import { createApp } from "../../services/core-api/tests/rust-app.ts";
import { createDatabase } from "../../services/core-api/tests/support/database.ts";
import { FixtureIdentityError } from "../../services/core-api/tests/support/identity.ts";

// The bell, its panel and the update status, against a simulated releases API.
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
const repository = "Scalengi/scalengi";
const version = "9.0.0";
const releases = createServer((request, response) => {
  if (request.url !== `/repos/${repository}/releases/latest`)
    return void response.writeHead(404).end();
  response.setHeader("content-type", "application/json");
  response.end(
    JSON.stringify({
      tag_name: `v${version}`,
      html_url: `https://github.com/${repository}/releases/tag/v${version}`,
      draft: false,
      prerelease: false,
    }),
  );
});
releases.listen(0, "127.0.0.1");
await once(releases, "listening");
const users = ["Alice Admin", "Bruno Membre"].map((displayName) => ({
  user: {
    id: randomUUID(),
    email: `notif101-${randomUUID()}@scalengi.invalid`,
    displayName,
    isActive: true,
  },
  csrfToken: randomUUID(),
  installationProfile: "standard",
}));
const origin = "http://127.0.0.1:8301";
const app = await createApp(
  {
    WEB_ROOT: resolve("apps/web/dist"),
    RELEASES: {
      api: `http://127.0.0.1:${releases.address().port}`,
      repository,
    },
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
const captures = resolve("reports/screenshots/notifications");
let organization, browser;
async function request(path, method = "GET", payload, user = users[0]) {
  const response = await app.inject({
    url: "/api/v1" + path,
    method,
    headers: {
      cookie: `scalengi_session=${user.user.id}`,
      origin,
      "x-csrf-token": user.csrfToken,
      ...(organization ? { "x-organization-id": organization } : {}),
    },
    ...(payload === undefined ? {} : { payload }),
  });
  assert.equal(response.statusCode, 200, `${path}: ${response.body}`);
  return response.json();
}
try {
  await database.ready();
  for (const user of users) await request("/workspace", "GET", undefined, user);
  organization = (
    await request("/organizations", "POST", {
      name: "Atelier mises à jour",
      metamodel: "empty",
    })
  ).id;
  await request("/members", "POST", {
    email: users[1].user.email,
    role: "member",
  });
  await expect
    .poll(
      async () =>
        (await request("/notifications")).notifications.some(
          (item) => item.data.version === version,
        ),
      { timeout: 10000 },
    )
    .toBe(true);
  await app.listen({ host: "127.0.0.1", port: 8301 });
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
  });
  await context.addCookies([
    {
      name: "scalengi_session",
      value: users[0].user.id,
      url: origin,
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await mkdir(captures, { recursive: true });

  // The administrator sees the bell with one unread notification.
  await page.goto(origin + "/#home");
  const bell = page.getByRole("button", {
    name: /^Notifications, 1 notification non lue/,
  });
  await bell.waitFor();
  await page.locator(".sidebar").screenshot({
    path: resolve(captures, "cloche.png"),
    animations: "disabled",
  });
  await bell.click();
  const panel = page.getByRole("dialog", { name: "Notifications" });
  await panel
    .getByText(`Version ${version} disponible`, { exact: true })
    .waitFor();
  await expect(
    panel.getByRole("link", { name: "Notes de version" }),
  ).toHaveAttribute(
    "href",
    `https://github.com/${repository}/releases/tag/v${version}`,
  );
  await expect(
    panel.getByRole("link", { name: "Procédure de mise à jour" }),
  ).toHaveAttribute(
    "href",
    `https://github.com/${repository}/blob/main/docs/operations/upgrade.md`,
  );
  await page.screenshot({
    path: resolve(captures, "panneau-notifications.png"),
    animations: "disabled",
  });
  await panel
    .getByRole("button", { name: "Marquer comme lu", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Notifications", exact: true })
    .waitFor();
  await expect(
    panel.getByRole("button", { name: "Marquer comme lu", exact: true }),
  ).toHaveCount(0);
  await page.keyboard.press("Escape");

  // Settings → Général: installed version and latest known release.
  await page.goto(origin + "/#settings/updates");
  const updates = page.locator("#settings-general-updates");
  await updates.getByRole("heading", { name: "Mises à jour" }).waitFor();
  await updates
    .getByText(`La version ${version} est disponible.`, { exact: true })
    .waitFor();
  await updates.scrollIntoViewIfNeeded();
  await updates.screenshot({
    path: resolve(captures, "parametres-mises-a-jour.png"),
    animations: "disabled",
  });

  // The role sheet offers the new permission, off for the default member role.
  await page.goto(origin + "/#admin/access-roles");
  await page.getByText("Mises à jour", { exact: true }).first().waitFor();

  // A member without updates.read: an empty bell, no settings panel.
  const memberContext = await browser.newContext({
    viewport: { width: 1440, height: 900 },
  });
  await memberContext.addCookies([
    { name: "scalengi_session", value: users[1].user.id, url: origin },
  ]);
  const member = await memberContext.newPage();
  member.on("pageerror", (error) => errors.push(error.message));
  await member.goto(origin + "/#settings/organization");
  await member
    .getByRole("button", { name: "Notifications", exact: true })
    .click();
  await member
    .getByRole("dialog", { name: "Notifications" })
    .getByText("Aucune notification.", { exact: true })
    .waitFor();
  await expect(member.locator("#settings-general-updates")).toHaveCount(0);
  await memberContext.close();
  assert.deepEqual(errors, []);
  console.log(
    "Notifications browser passed: bell badge, release notification with notes and procedure, mark as read, update status in settings, role sheet entry, member without the permission.",
  );
} finally {
  await browser?.close();
  await app.close();
  releases.close();
  await database.close();
  await admin.query(
    "DELETE FROM notifications WHERE kind='release.available' AND subject=$1",
    [version],
  );
  if (organization)
    for (const table of ["audit_events", "memberships", "organizations"])
      await admin.query(
        `DELETE FROM ${table} WHERE ${table === "organizations" ? "id" : "org_id"}=$1`,
        [organization],
      );
  await admin.query("DELETE FROM accounts WHERE id=ANY($1::uuid[])", [
    users.map((user) => user.user.id),
  ]);
  await admin.end();
}

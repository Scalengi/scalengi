// Two users and tabs on one base API, with no extension.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { chromium, expect } from "@playwright/test";
import {
  addNode,
  createTransaction,
  createRegistryFromLibraries,
  bundledLibraries,
} from "../../services/core-api/tests/support/presentation.ts";
import { createApp } from "../../services/core-api/tests/rust-app.ts";
import { createDatabase } from "../../services/core-api/tests/support/database.ts";
import { FixtureIdentityError } from "../../services/core-api/tests/support/identity.ts";
const pg = createRequire(
  new URL("../../services/core-api/package.json", import.meta.url),
)("pg");
const database = createDatabase(process.env.TEST_DATABASE_URL);
const admin = new pg.Pool({
  connectionString: process.env.TEST_ADMIN_DATABASE_URL,
});
const users = ["Alice Deux-Onglets", "Bob Deux-Onglets"].map((displayName) => ({
  user: {
    id: randomUUID(),
    email: `two-users-${randomUUID()}@scalengi.invalid`,
    displayName,
    isActive: true,
  },
  csrfToken: randomUUID(),
  installationProfile: "standard",
}));
const [alice, bob] = users;
const origin = "http://127.0.0.1:8258";
const revoked = new Set();
const dependencies = {
  database,
  origin,
  identity: {
    async ready() {},
    async session(cookie) {
      const user = users.find(
        (user) => cookie === `scalengi_session=${user.user.id}`,
      );
      if (!user || revoked.has(user.user.id))
        throw new FixtureIdentityError(401, "UNAUTHORIZED");
      return user;
    },
  },
};
const config = { WEB_ROOT: resolve("apps/web/dist") };
let app = await createApp(config, dependencies),
  organization,
  browser;
async function request(actor, path, method = "GET", payload) {
  const response = await app.inject({
    url: "/api/v1" + path,
    method,
    headers: {
      cookie: `scalengi_session=${actor.user.id}`,
      origin,
      "x-csrf-token": actor.csrfToken,
      ...(organization ? { "x-organization-id": organization } : {}),
    },
    ...(payload === undefined ? {} : { payload }),
  });
  assert.equal(response.statusCode, 200, `${path}: ${response.body}`);
  return response.json();
}
try {
  await database.ready();
  assert.equal((await app.inject("/health/ready")).statusCode, 200);
  const extensions = await app.inject("/api/v1/extensions");
  assert.equal(extensions.statusCode, 200);
  assert(!extensions.body.includes("telemetry"));
  for (const user of users) await request(user, "/workspace");
  organization = (
    await request(alice, "/organizations", "POST", {
      metamodel: "empty",
      name: "Sans extension",
    })
  ).id;
  await request(alice, "/members", "POST", {
    email: bob.user.email,
    role: "member",
  });
  const catalog = (
    await request(alice, "/catalogs", "POST", { name: "Collaboration à deux" })
  ).id;
  await request(alice, `/catalogs/${catalog}/permissions`, "POST", {
    userId: bob.user.id,
    permission: "manage",
  });
  const processId = (
    await request(alice, `/catalogs/${catalog}/processes`, "POST", {
      name: "Core seul",
    })
  ).id;
  const snapshot = await request(alice, `/processes/${processId}/document`);
  const document = addNode(
    snapshot.document,
    createRegistryFromLibraries(bundledLibraries),
    "bpmn:task",
    { x: 10, y: 10 },
    "Conservation à deux",
  );
  const editor = (
    await request(
      alice,
      `/processes/${processId}/document/live/sessions`,
      "POST",
      {},
    )
  ).sessionId;
  await request(
    alice,
    `/processes/${processId}/document/transactions`,
    "POST",
    {
      sessionId: editor,
      locks: [],
      transaction: createTransaction(snapshot.document, document, {
        id: randomUUID(),
        baseRevision: 0,
      }),
    },
  );
  await request(
    alice,
    `/processes/${processId}/document/live/${editor}`,
    "DELETE",
  );
  browser = await chromium.launch({ headless: true });
  const contexts = await Promise.all(
    users.map(async (user) => {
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
      return context;
    }),
  );
  const pages = await Promise.all(contexts.map((context) => context.newPage()));
  const errors = [],
    extensionRequests = [];
  for (const page of pages) {
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("request", (request) => {
      if (
        /\/extensions\/telemetry\/|\/api\/v1\/(?:telemetry|variables)(?:\/|$)/.test(
          new URL(request.url()).pathname,
        )
      )
        extensionRequests.push(request.url());
    });
  }
  await Promise.all(
    pages.map((page) =>
      page.goto(`${origin}/#modeling/${processId}?mode=edit`),
    ),
  );
  for (const page of pages) {
    await page.locator(".sd-workbench").waitFor();
    await expect(
      page
        .locator(".react-flow__node")
        .getByText("Conservation à deux", { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByLabel("Collaboration", { exact: true }),
    ).toContainText("2 participants connectés");
  }
  // A separate tab of the same account is a distinct editor session.
  const tab = await contexts[0].newPage();
  await tab.goto(`${origin}/#modeling/${processId}?mode=edit`);
  await expect(tab.getByLabel("Collaboration", { exact: true })).toContainText(
    "3 participants connectés",
  );
  await tab.close();
  await expect(
    pages[1].getByLabel("Collaboration", { exact: true }),
  ).toContainText("2 participants connectés");
  // Presence is for editing: a tab in reading mode shows nobody, shares no cursor
  // and is not counted by those editing.
  const reading = await contexts[0].newPage();
  await reading.goto(`${origin}/#modeling/${processId}?mode=view`);
  await reading.locator(".sd-workbench").waitFor();
  const pane = await pages[1].locator(".react-flow__pane").boundingBox();
  await pages[1].mouse.move(pane.x + 200, pane.y + 200);
  await pages[1].mouse.move(pane.x + 260, pane.y + 240);
  await reading.waitForTimeout(1000);
  await expect(reading.locator(".modeling-participants")).toHaveCount(0);
  await expect(reading.locator(".sd-peer-arrow")).toHaveCount(0);
  await expect(
    pages[1].getByLabel("Collaboration", { exact: true }),
  ).toContainText("2 participants connectés");
  await expect(pages[1].locator(".modeling-participants > span")).toHaveCount(
    2,
  );
  await reading.close();
  await pages[1].reload();
  await expect(
    pages[1].getByLabel("Collaboration", { exact: true }),
  ).toContainText("2 participants connectés");
  await mkdir(".tools/lot8-browser", { recursive: true });
  await pages[0].screenshot({
    path: ".tools/lot8-browser/collaboration.png",
    animations: "disabled",
  });
  // Existing open streams revalidate the identity; a revoked session cannot stay present.
  revoked.add(bob.user.id);
  await expect(
    pages[0].getByLabel("Collaboration", { exact: true }),
  ).toContainText("1 participant connecté", { timeout: 15000 });
  const denied = await app.inject({
    url: `/api/v1/processes/${processId}/document`,
    headers: {
      cookie: `scalengi_session=${bob.user.id}`,
      "x-organization-id": organization,
    },
  });
  assert.equal(denied.statusCode, 401);
  await browser.close();
  browser = undefined;
  // A process restart loses temporary presence, never the persisted process/document.
  await app.close();
  app = await createApp(config, dependencies);
  assert(
    (await request(alice, `/processes?catalogId=${catalog}`)).processes.some(
      (item) => item.id === processId && item.name === "Core seul",
    ),
  );
  const restored = await request(alice, `/processes/${processId}/document`);
  assert.equal(restored.revision, 1);
  assert.equal(restored.document.nodes[0].label, "Conservation à deux");
  assert.deepEqual(extensionRequests, []);
  assert.deepEqual(errors, []);
  console.log(
    `Two users browser passed: two users, tabs, reload, revocation, restart, no Telemetry`,
  );
} finally {
  if (browser) await browser.close();
  await app.close();
  await database.close();
  if (organization)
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
        [organization],
      );
  await admin.query("DELETE FROM accounts WHERE id=ANY($1::uuid[])", [
    users.map((user) => user.user.id),
  ]);
  await admin.end();
}

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium, expect } from "@playwright/test";
import { createApp } from "../../services/core-api/tests/rust-app.ts";
import { createDatabase } from "../../services/core-api/tests/support/database.ts";
import { FixtureIdentityError } from "../../services/core-api/tests/support/identity.ts";

// The diagram editor saves by itself. Leaving it right after a change waits for the
// save: through a link, through the browser's back button, and with a server that
// really stops, where Scalengi asks first and saves once the server is back.
assert(
  process.env.TEST_DATABASE_URL && process.env.TEST_ADMIN_DATABASE_URL,
  "Disposable PostgreSQL required",
);
const database = createDatabase(process.env.TEST_DATABASE_URL);
const user = {
  user: {
    id: randomUUID(),
    email: `leave-${randomUUID()}@scalengi.invalid`,
    displayName: "Alice Autrice",
    isActive: true,
  },
  csrfToken: randomUUID(),
  installationProfile: "standard",
};
const port = Number(process.env.LEAVE_EDITOR_PORT ?? 8327);
const origin = `http://127.0.0.1:${port}`;
const identity = {
  async ready() {},
  async session(cookie) {
    if (cookie !== `scalengi_session=${user.user.id}`)
      throw new FixtureIdentityError(401, "UNAUTHORIZED");
    return user;
  },
};
const start = () =>
  createApp(
    { WEB_ROOT: resolve("apps/web/dist") },
    { database, origin, identity },
  );
let app = await start();
const captures = resolve("reports/screenshots/leave-editor");
let organization, browser;
async function request(path, method = "GET", payload) {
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
  await request("/workspace");
  organization = (
    await request("/organizations", "POST", {
      name: "Départs",
      metamodel: "empty",
    })
  ).id;
  const catalog = (await request("/catalogs", "POST", { name: "Parcours" })).id;
  const diagram = (
    await request(`/catalogs/${catalog}/processes`, "POST", {
      name: "Commande",
    })
  ).id;
  const saved = async () =>
    (await request(`/processes/${diagram}/document`)).document.nodes.length;
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    locale: "fr-FR",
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
  await context.addInitScript(
    (id) => localStorage.setItem("scalengi.organization", id),
    organization,
  );
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await mkdir(captures, { recursive: true });
  const question = page.getByRole("dialog", {
    name: "Voulez-vous enregistrer vos modifications ?",
    exact: true,
  });
  const nodes = page.locator(".react-flow__node");
  const catalogs = page.getByRole("heading", { name: "Commande", exact: true });
  /** From the catalogs to the editor, inside the application: "back" stays in it. */
  const open = async (count) => {
    await page.goto(`${origin}/#processes`);
    await expect(nodes).toHaveCount(0);
    await expect(page).toHaveURL(/#processes$/);
    await expect(catalogs.first()).toBeVisible();
    await page.evaluate((id) => {
      location.hash = `#modeling/${id}?mode=edit`;
    }, diagram);
    await page
      .getByLabel("Collaboration", { exact: true })
      .getByText("1 participant connecté", { exact: true })
      .waitFor();
    await expect(nodes).toHaveCount(count);
  };
  let held = 0;
  await page.route("**/document/transactions", async (route) => {
    held++;
    await new Promise((done) => setTimeout(done, 1200));
    await route.continue().catch(() => {});
  });
  /** Duplicates a shape: a change whose save has just started. */
  const change = async (count) => {
    const before = held;
    await nodes.last().click();
    await page.keyboard.press("ControlOrMeta+d");
    await expect(nodes).toHaveCount(count);
    await expect.poll(() => held).toBeGreaterThan(before);
  };

  // A first shape.
  await open(0);
  await page
    .getByRole("button", { name: "Ouvrir la bibliothèque", exact: true })
    .click();
  await page.locator('[draggable="true"]').first().click();
  await expect(nodes).toHaveCount(1);
  await expect.poll(saved).toBe(1);

  // 1. A link while the change is being saved: no question, and nothing is lost.
  await open(1);
  await change(2);
  await page.evaluate(() => {
    location.hash = "#home";
  });
  await expect(page).toHaveURL(/#home$/);
  await expect(nodes).toHaveCount(0);
  await expect(question).toHaveCount(0);
  assert.equal(await saved(), 2, "saved before leaving through a link");

  // 2. The browser's back button, to a page of the application.
  await open(2);
  await change(3);
  await page.goBack();
  await expect(page).toHaveURL(/#processes$/);
  await expect(catalogs.first()).toBeVisible();
  await expect(nodes).toHaveCount(0);
  await expect(question).toHaveCount(0);
  assert.equal(await saved(), 3, "saved before going back");

  // 3. The server stops for good while saving: Scalengi asks. Staying keeps the change,
  // and it is saved when the server is back.
  await open(3);
  await change(4);
  await app.close();
  await page.goBack();
  await expect(question).toBeVisible({ timeout: 10000 });
  await page.screenshot({
    path: resolve(captures, "question-serveur-arrete.png"),
    animations: "disabled",
  });
  await question.getByRole("button", { name: "Annuler", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`#modeling/${diagram}`));
  await expect(nodes).toHaveCount(4);
  app = await start();
  await expect.poll(saved, { timeout: 45000 }).toBe(4);
  await page.goBack();
  await expect(nodes).toHaveCount(0);

  // 4. The same stop, leaving anyway: nothing blocks, and only that change is given up.
  await open(4);
  await change(5);
  await app.close();
  await page.evaluate(() => {
    location.hash = "#home";
  });
  await question
    .getByRole("button", { name: "Ne pas enregistrer", exact: true })
    .click({ timeout: 10000 });
  await expect(page).toHaveURL(/#home$/);
  await expect(nodes).toHaveCount(0);
  app = await start();
  assert.equal(await saved(), 4, "the change given up is the only one missing");

  assert.deepEqual(errors, []);
  console.log("leaving the diagram editor: ok");
} finally {
  await browser?.close();
  await app.close().catch(() => {});
  await database.close?.();
}

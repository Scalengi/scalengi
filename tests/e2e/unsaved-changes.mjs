import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium, expect } from "@playwright/test";
import { createApp } from "../../services/core-api/tests/rust-app.ts";
import { createDatabase } from "../../services/core-api/tests/support/database.ts";
import { FixtureIdentityError } from "../../services/core-api/tests/support/identity.ts";

// The tool settings save on demand. « Enregistrer » and « Annuler » appear
// in the page bar only once a card changed, and in a side panel only once its item
// changed; leaving with unsaved changes asks « Voulez-vous enregistrer vos
// modifications ? » (Enregistrer / Ne pas enregistrer / Annuler), and a reload gets
// the browser's own question.
assert(
  process.env.TEST_DATABASE_URL && process.env.TEST_ADMIN_DATABASE_URL,
  "Disposable PostgreSQL required",
);
const database = createDatabase(process.env.TEST_DATABASE_URL);
const user = {
  user: {
    id: randomUUID(),
    email: `unsaved126-${randomUUID()}@scalengi.invalid`,
    displayName: "Alice Admin",
    isActive: true,
  },
  csrfToken: randomUUID(),
  installationProfile: "standard",
};
const port = Number(process.env.UNSAVED_PORT ?? 8326);
const origin = `http://127.0.0.1:${port}`;
const identity = {
  async ready() {},
  async session(cookie) {
    if (cookie !== `scalengi_session=${user.user.id}`)
      throw new FixtureIdentityError(401, "UNAUTHORIZED");
    return user;
  },
};
const app = await createApp(
  { WEB_ROOT: resolve("apps/web/dist") },
  { database, origin, identity },
);
const captures = resolve("reports/screenshots/unsaved-changes");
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
const shot = (page, name) =>
  page.screenshot({
    path: resolve(captures, `${name}.png`),
    animations: "disabled",
  });
try {
  await database.ready();
  await request("/workspace");
  organization = (
    await request("/organizations", "POST", {
      name: "Thermalis",
      metamodel: "empty",
    })
  ).id;
  const catalog = (
    await request("/catalogs", "POST", {
      name: "Processus",
      libraryKeys: ["bpmn"],
    })
  ).id;
  const current = async () =>
    (await request("/workspace")).organizations.find(
      (o) => o.id === organization,
    );
  const orgName = async () => (await current()).name;
  await app.listen({ host: "127.0.0.1", port });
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

  const bar = page.locator(".page-bar");
  const changes = page.getByRole("group", {
    name: "Modifications non enregistrées",
    exact: true,
  });
  const question = page.getByRole("dialog", {
    name: "Voulez-vous enregistrer vos modifications ?",
    exact: true,
  });
  const name = page
    .getByRole("region", { name: "Votre organisation", exact: true })
    .getByLabel("Nom", { exact: true });
  const tabs = page.getByRole("navigation", {
    name: "Paramètres de l’outil",
    exact: true,
  });

  // Nothing changed: no save button anywhere on the page.
  await page.goto(origin + "/#settings/organization");
  await expect(name).toHaveValue("Thermalis");
  await expect(changes).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Enregistrer", exact: true }),
  ).toHaveCount(0);
  await shot(page, "general-sans-modification");

  // A change: « Annuler » and « Enregistrer » appear in the bar; Annuler restores.
  await name.fill("Thermalis Industries");
  await expect(
    bar.getByRole("button", { name: "Enregistrer", exact: true }),
  ).toBeVisible();
  await expect(
    bar.getByRole("button", { name: "Annuler", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Enregistrer", exact: true }),
  ).toHaveCount(1);
  await shot(page, "general-modifie");
  await changes.getByRole("button", { name: "Annuler", exact: true }).click();
  await expect(name).toHaveValue("Thermalis");
  await expect(changes).toHaveCount(0);

  // Two cards changed, one « Enregistrer » saves both.
  await name.fill("Thermalis Industries");
  const languages = page.getByRole("region", { name: "Langues", exact: true });
  await languages
    .getByRole("checkbox", { name: "Español", exact: true })
    .uncheck();
  await changes
    .getByRole("button", { name: "Enregistrer", exact: true })
    .click();
  await expect(changes).toHaveCount(0);
  await expect.poll(orgName).toBe("Thermalis Industries");
  assert.deepEqual((await current()).languages.available, ["fr", "en", "de"]);

  // Leaving with a change asks; Escape (or « Annuler ») stays with the change kept.
  await name.fill("Thermalis SA");
  await tabs.getByRole("button", { name: "Modélisation", exact: true }).click();
  await expect(question).toBeVisible();
  await expect(
    question.getByRole("button", { name: "Enregistrer", exact: true }),
  ).toBeFocused();
  await expect(
    question.getByRole("button", { name: "Ne pas enregistrer", exact: true }),
  ).toBeVisible();
  await shot(page, "question-avant-de-quitter");
  // The focus stays in the dialog.
  for (let i = 0; i < 6; i++) await page.keyboard.press("Tab");
  assert.equal(
    await page.evaluate(() =>
      Boolean(document.activeElement?.closest("dialog")),
    ),
    true,
    "focus kept in the dialog",
  );
  await page.keyboard.press("Escape");
  await expect(question).toHaveCount(0);
  await expect(page).toHaveURL(/#settings\/organization$/);
  await expect(name).toHaveValue("Thermalis SA");

  // « Ne pas enregistrer »: leaves, nothing saved.
  await tabs.getByRole("button", { name: "Modélisation", exact: true }).click();
  await question
    .getByRole("button", { name: "Ne pas enregistrer", exact: true })
    .click();
  await expect(page).toHaveURL(/#settings\/modeling$/);
  await expect(
    bar.getByRole("heading", { name: "Modélisation", exact: true }),
  ).toBeVisible();
  assert.equal(await orgName(), "Thermalis Industries");

  // « Enregistrer »: saves, then leaves — even through the browser's back button.
  await tabs.getByRole("button", { name: "Général", exact: true }).click();
  await name.fill("Thermalis Group");
  await page.goBack();
  await question
    .getByRole("button", { name: "Enregistrer", exact: true })
    .click();
  await expect(page).toHaveURL(/#settings\/modeling$/);
  await expect.poll(orgName).toBe("Thermalis Group");

  // A reload with a change gets the browser's own question.
  await tabs.getByRole("button", { name: "Général", exact: true }).click();
  await name.fill("Thermalis Reload");
  const unload = new Promise((done) =>
    page.once("dialog", (dialog) => {
      done(dialog.type());
      void dialog.accept();
    }),
  );
  await page.reload();
  assert.equal(await unload, "beforeunload");
  await expect(name).toHaveValue("Thermalis Group");

  // Catalogue panel: its buttons appear once the catalogue changed; closing asks.
  await page.goto(origin + `/#settings/catalogs/${catalog}`);
  const panel = page.getByRole("complementary", {
    name: "Processus",
    exact: true,
  });
  const catalogName = panel.getByLabel("Nom", { exact: true });
  await expect(catalogName).toHaveValue("Processus");
  await expect(
    panel.getByRole("button", { name: "Enregistrer", exact: true }),
  ).toHaveCount(0);
  await catalogName.fill("Processus métier");
  await expect(
    panel.getByRole("button", { name: "Enregistrer", exact: true }),
  ).toBeVisible();
  await expect(
    panel.getByRole("button", { name: "Annuler", exact: true }),
  ).toBeVisible();
  await shot(page, "catalogue-modifie");
  await panel.getByRole("button", { name: "Annuler", exact: true }).click();
  await expect(catalogName).toHaveValue("Processus");
  await expect(
    panel.getByRole("button", { name: "Enregistrer", exact: true }),
  ).toHaveCount(0);
  await catalogName.fill("Processus métier");
  // Another tab of the panel asks too.
  await panel
    .getByRole("navigation")
    .getByRole("button", { name: "Niveaux", exact: true })
    .click();
  await expect(question).toBeVisible();
  await question.getByRole("button", { name: "Annuler", exact: true }).click();
  await expect(catalogName).toHaveValue("Processus métier");
  await panel
    .getByRole("button", { name: "Fermer Processus", exact: true })
    .click();
  await expect(question).toBeVisible();
  await shot(page, "catalogue-question");
  await question
    .getByRole("button", { name: "Ne pas enregistrer", exact: true })
    .click();
  await expect(panel).toHaveCount(0);
  assert.equal(
    (await request(`/catalogs/${catalog}`)).catalog.name,
    "Processus",
  );
  // Saved from the question when closing.
  await page
    .getByRole("row", { name: /Processus/ })
    .first()
    .click();
  await panel.getByLabel("Nom", { exact: true }).fill("Processus métier");
  await panel
    .getByRole("button", { name: "Fermer Processus", exact: true })
    .click();
  await question
    .getByRole("button", { name: "Enregistrer", exact: true })
    .click();
  await expect
    .poll(async () => (await request(`/catalogs/${catalog}`)).catalog.name)
    .toBe("Processus métier");
  await expect(page).toHaveURL(/#settings\/catalogs$/);

  // Typing while data arrives: a render waiting behind the keystroke must not put the
  // old value back. React's scheduler is slowed down so that the render does wait.
  const slow = await context.newPage();
  slow.on("pageerror", (error) => errors.push(error.message));
  await slow.addInitScript(() => {
    const post = MessagePort.prototype.postMessage;
    MessagePort.prototype.postMessage = function (...values) {
      if (window.slowScheduler) setTimeout(() => post.apply(this, values), 1000);
      else post.apply(this, values);
    };
  });
  let release;
  const held = new Promise((done) => (release = done));
  await slow.route(`**/api/v1/catalogs/${catalog}/subjects`, async (route) => {
    await held;
    await route.continue();
  });
  await slow.goto(origin + `/#settings/catalogs/${catalog}`);
  const typed = slow
    .getByRole("complementary", { name: "Processus métier", exact: true })
    .getByLabel("Nom", { exact: true });
  await expect(typed).toHaveValue("Processus métier");
  await slow.evaluate(() => {
    window.slowScheduler = true;
  });
  const arrived = slow.waitForEvent("requestfinished", (r) =>
    r.url().endsWith("/subjects"),
  );
  release();
  await arrived;
  await typed.fill("Processus saisis");
  await slow.waitForTimeout(1500);
  await expect(typed).toHaveValue("Processus saisis");
  await slow.close();

  assert.deepEqual(errors, []);
  console.log("unsaved changes: ok");
} finally {
  await browser?.close();
  await app.close();
  await database.close?.();
}

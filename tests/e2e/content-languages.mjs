import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { mkdir } from "node:fs/promises";
import { chromium, expect } from "@playwright/test";
import { createApp } from "../../services/core-api/tests/rust-app.ts";
import { createDatabase } from "../../services/core-api/tests/support/database.ts";
import { FixtureIdentityError } from "../../services/core-api/tests/support/identity.ts";
// An administrator offers content in English; a diagram and an object are translated, then
// read by someone whose interface is in English, with a mark on what is not translated.
// Run: python3 scripts/test-workspace.py --content-languages-browser
const database = createDatabase(process.env.TEST_DATABASE_URL);
const session = (displayName) => ({
  user: {
    id: randomUUID(),
    email: `content-${randomUUID()}@scalengi.invalid`,
    displayName,
    isActive: true,
  },
  csrfToken: randomUUID(),
  installationProfile: "standard",
});
const owner = session("Claire Administratrice"),
  paul = session("Paul Lecteur");
const people = [owner, paul];
const port = Number(process.env.SCALENGI_BROWSER_PORT ?? 8348);
const origin = `http://127.0.0.1:${port}`;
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
        const found = people.find(
          (p) => cookie === `scalengi_session=${p.user.id}`,
        );
        if (!found) throw new FixtureIdentityError(401, "UNAUTHORIZED");
        return found;
      },
    },
  },
);
let organization, browser;
async function request(path, method = "GET", payload, as = owner) {
  const response = await app.inject({
    url: "/api/v1" + path,
    method,
    headers: {
      cookie: `scalengi_session=${as.user.id}`,
      origin,
      "x-csrf-token": as.csrfToken,
      ...(organization ? { "x-organization-id": organization } : {}),
    },
    ...(payload === undefined ? {} : { payload }),
  });
  assert.equal(response.statusCode, 200, `${path}: ${response.body}`);
  return response.json();
}
const attribute = (key, label, type, required = false) => ({
  id: randomUUID(),
  key,
  label,
  type,
  required,
});
const captures = resolve("reports/screenshots/content-languages");
const shot = (target, name) =>
  target.screenshot({
    path: resolve(captures, `${name}.png`),
    animations: "disabled",
  });
try {
  await database.ready();
  for (const person of people)
    await request("/workspace", "GET", undefined, person);
  organization = (
    await request("/organizations", "POST", {
      name: "Content languages",
      metamodel: "empty",
    })
  ).id;
  const reading = (
    await request("/access-roles", "POST", {
      name: "Lecture des processus",
      permissions: ["process.read", "inventory.read", "inventory.browse"],
    })
  ).id;
  await request("/members", "POST", {
    email: paul.user.email,
    role: "member",
    accessRoleId: reading,
  });
  const apps = randomUUID(),
    crm = randomUUID();
  await request(`/inventories/${apps}`, "PUT", {
    definition: {
      id: apps,
      name: "Applications",
      description: "",
      icon: "boxes",
      color: "#2563eb",
      attributes: [
        attribute("title", "Nom", "text", true),
        attribute("summary", "Résumé", "long_text"),
      ],
    },
    expectedVersion: null,
  });
  for (const [id, title, summary] of [
    [crm, "Zone client", "Suivi des clients"],
    [randomUUID(), "Messagerie", ""],
  ])
    await request(`/inventories/${apps}/objects/${id}`, "PUT", {
      values: { title, summary },
      expectedVersion: null,
    });
  const catalog = (await request("/catalogs", "POST", { name: "Processus" }))
    .id;
  const diagram = (
    await request(`/catalogs/${catalog}/processes`, "POST", {
      name: "Traiter une commande",
      description: "De la commande à la livraison",
      status: "active",
    })
  ).id;
  await request(`/catalogs/${catalog}/processes`, "POST", {
    name: "Facturer",
    status: "active",
  });
  await request(`/catalogs/${catalog}/permissions`, "POST", {
    userId: paul.user.id,
    roleId: null,
    permission: "view",
  });
  await mkdir(captures, { recursive: true });
  await app.listen({ host: "127.0.0.1", port });
  browser = await chromium.launch({ headless: true });
  const errors = [];
  const open = async (as, colorScheme = "light") => {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      locale: "fr-FR",
      colorScheme,
    });
    await context.addCookies([
      {
        name: "scalengi_session",
        value: as.user.id,
        url: origin,
        httpOnly: true,
        sameSite: "Lax",
      },
    ]);
    const opened = await context.newPage();
    opened.on("pageerror", (error) => errors.push(error.message));
    return opened;
  };

  // 1. The option is off: no translation anywhere.
  const page = await open(owner);
  await page.goto(`${origin}/#settings/organization`);
  const card = page.locator("#settings-general-content-languages");
  await card.getByRole("switch", { name: /Traduire les contenus/ }).check();
  await card.getByRole("checkbox", { name: "English" }).check();
  await card.getByRole("checkbox", { name: "Deutsch" }).check();
  await shot(page, "01-reglage");
  await page.getByRole("button", { name: "Enregistrer", exact: true }).click();
  await expect
    .poll(
      async () =>
        (await request("/workspace")).organizations.find(
          (o) => o.id === organization,
        ).contentLanguages,
    )
    .toEqual({ enabled: true, reference: "fr", languages: ["en", "de"] });

  // 2. The object: its translations sit under its fields.
  await page.goto(`${origin}/#inventory/${apps}/${crm}`);
  const form = page.locator(".object-form");
  await form.locator(".translations > summary").click();
  await form.getByLabel("Nom (English)").fill("Customer area");
  await shot(page, "02-objet");
  await form.getByRole("button", { name: "Enregistrer", exact: true }).click();
  await expect
    .poll(
      async () =>
        (await request(`/inventories/${apps}/objects/${crm}`)).translations,
    )
    .toEqual({ en: { title: "Customer area" } });

  // 3. The diagram, from its record.
  await page.goto(`${origin}/#modeling/${diagram}?mode=edit`);
  await page.getByRole("button", { name: "Fiche", exact: true }).click();
  await page.locator(".translations > summary").click();
  await page.getByLabel("Nom (English)").fill("Process an order");
  await shot(page, "03-diagramme");
  await page
    .getByRole("button", { name: "Enregistrer", exact: true })
    .last()
    .click();
  await expect
    .poll(
      async () =>
        (await request(`/processes/${diagram}/context`)).process.translations,
    )
    .toEqual({ en: { name: "Process an order" } });

  // 4. An English reader reads English, and French with a mark where it is missing.
  await request(
    "/preferences",
    "PUT",
    {
      locale: "en",
    },
    paul,
  );
  const reader = await open(paul);
  await reader.goto(`${origin}/#processes?catalogId=${catalog}`);
  await expect(reader.getByText("Process an order").first()).toBeVisible();
  await expect(reader.getByText("Traiter une commande")).toHaveCount(0);
  const missing = reader.locator("article", { hasText: "Facturer" });
  await expect(missing.locator(".untranslated")).toHaveText("FR");
  await shot(reader, "04-lecture");
  await reader.goto(`${origin}/#inventory/${apps}`);
  await expect(reader.getByText("Customer area").first()).toBeVisible();
  await shot(reader, "05-liste");
  await reader.goto(`${origin}/#inventory/${apps}/${crm}`);
  await expect(
    reader.getByRole("heading", { name: "Customer area" }),
  ).toBeVisible();
  await shot(reader, "06-objet-lecture");

  // 5. An editor in English changes the English text from the list, never the reference.
  await request("/preferences", "PUT", {
    theme: "dark",
    locale: "en",
  });
  await page.goto(`${origin}/#inventory/${apps}`);
  await page.reload();
  await page.getByText("Suivi des clients").first().dblclick();
  await page.getByLabel("Résumé (English)").fill("Customer follow-up");
  await page.getByLabel("Résumé (English)").press("Enter");
  await expect(page.getByText("Customer follow-up").first()).toBeVisible();
  await shot(page, "07-liste-sombre");
  const stored = await request(`/inventories/${apps}/objects/${crm}`);
  assert.equal(stored.values.summary, "Suivi des clients");
  assert.equal(stored.translations.en.summary, "Customer follow-up");
  assert.deepEqual(errors, []);
  console.log("Content languages browser check passed.");
} finally {
  await browser?.close();
  await app.close();
  await database.close();
}

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { mkdir } from "node:fs/promises";
import { chromium, expect } from "@playwright/test";
import { createApp } from "../../services/core-api/tests/rust-app.ts";
import { createDatabase } from "../../services/core-api/tests/support/database.ts";
import { FixtureIdentityError } from "../../services/core-api/tests/support/identity.ts";
// The catalogue's
// validation circuit set in its settings, the "Créer" level on a category
//, a submission by an author with Créer, the decision of a validator with the
// Lecteur role and the automatic publication, and the derived entry status.
// Run: python3 scripts/test-workspace.py --access-levels-circuit-browser
const database = createDatabase(process.env.TEST_DATABASE_URL);
const session = (displayName) => ({
  user: {
    id: randomUUID(),
    email: `levels-${randomUUID()}@scalengi.invalid`,
    displayName,
    isActive: true,
  },
  csrfToken: randomUUID(),
  installationProfile: "standard",
});
const owner = session("Claire Administratrice"),
  author = session("Arthur Auteur"),
  validator = session("Valérie Valideuse");
const people = [owner, author, validator];
const port = Number(process.env.SCALENGI_BROWSER_PORT ?? 8342);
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
      instanceAdmin: (value) => value.user.id === owner.user.id,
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
const captures = resolve("reports/screenshots/access-levels-circuit");
const shot = (target, name) =>
  target.screenshot({
    path: resolve(captures, `${name}.png`),
    animations: "disabled",
    fullPage: true,
  });
try {
  await database.ready();
  for (const person of people)
    await request("/workspace", "GET", undefined, person);
  organization = (
    await request("/organizations", "POST", {
      name: "Access levels and circuit",
      metamodel: "empty",
    })
  ).id;
  const roles = (await request("/access-roles")).roles;
  const role = (key) => roles.find((r) => r.systemKey === key).id;
  for (const [person, key] of [
    [author, "member"],
    [validator, "viewer"],
  ])
    await request("/members", "POST", {
      email: person.user.email,
      role: "member",
      accessRoleId: role(key),
    });
  const catalog = (
    await request("/catalogs", "POST", {
      name: "Processus",
      libraryKeys: ["bpmn"],
    })
  ).id;
  const pilotage = (
    await request(`/catalogs/${catalog}/categories`, "POST", {
      name: "Pilotage",
      description: "",
    })
  ).id;
  await request(`/catalogs/${catalog}/permissions`, "POST", {
    userId: validator.user.id,
    roleId: null,
    permission: "view",
  });

  await mkdir(captures, { recursive: true });
  await app.listen({ host: "127.0.0.1", port });
  browser = await chromium.launch({ headless: true });
  const errors = [];
  const open = async (as) => {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      locale: "fr-FR",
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
    opened.on("response", (response) => {
      if (response.status() >= 400)
        errors.push(`${response.status()} ${response.url()}`);
    });
    return opened;
  };

  // The circuit is set in the catalogue's settings, off by default.
  const page = await open(owner);
  await page.goto(`${origin}/#settings/catalogs/${catalog}`);
  const panel = page.getByRole("complementary", {
    name: "Processus",
    exact: true,
  });
  await panel
    .getByRole("navigation")
    .getByRole("button", { name: "Validation", exact: true })
    .click();
  // No workflow at first: adding one makes it the default.
  const fallback = panel.getByRole("combobox", {
    name: "Circuit par défaut",
    exact: true,
  });
  await expect(fallback).toHaveValue("");
  await panel
    .getByRole("button", { name: "Ajouter un circuit", exact: true })
    .click();
  await expect(
    panel.getByRole("region", { name: "Circuit Circuit 1", exact: true }),
  ).toBeVisible();
  // Its label follows the name typed below.
  const workflow = panel.locator("section.validation-workflow").first();
  await workflow.getByLabel("Nom du circuit", { exact: true }).fill("Qualité");
  await workflow
    .getByLabel("Nom de l’étape 1", { exact: true })
    .fill("Qualité");
  await workflow
    .getByRole("searchbox", { name: "Rechercher · Valideurs de l’étape 1" })
    .fill("Valérie");
  await workflow.getByRole("checkbox", { name: "Valérie Valideuse" }).check();
  await expect(fallback.locator("option:checked")).toHaveText("Qualité");
  await shot(page, "circuit-catalogue");
  await panel.getByRole("button", { name: "Enregistrer", exact: true }).click();
  await expect
    .poll(
      async () =>
        (await request(`/catalogs/${catalog}/validation`)).defaultWorkflowId,
    )
    .not.toBeNull();
  const saved = await request(`/catalogs/${catalog}/validation`);
  assert.deepEqual(saved.workflows[0].steps[0].validators, [
    { subjectType: "user", subjectId: validator.user.id },
  ]);
  assert.equal(saved.workflows[0].authorCanValidate, false);

  // The category offers Voir, Créer and Modifier; the author gets Créer.
  await panel
    .getByRole("navigation")
    .getByRole("button", { name: "Catégories", exact: true })
    .click();
  await panel
    .getByRole("button", { name: "Accès à Pilotage", exact: true })
    .click();
  const access = panel.getByRole("region", { name: "Accès à Pilotage" });
  const levels = await access
    .locator('select[name="permission"] option')
    .allTextContents();
  assert.deepEqual(levels, ["Voir", "Créer", "Modifier"]);
  await access
    .locator('select[name="target"]')
    .selectOption({ label: "Arthur Auteur" });
  await access.locator('select[name="permission"]').selectOption("create");
  await access
    .getByRole("button", { name: "Accorder l’accès", exact: true })
    .click();
  await expect(access.locator("small")).toContainText("Créer");

  // The author creates an entry, sees the circuit and submits a version.
  const entry = (
    await request(
      `/catalogs/${catalog}/processes`,
      "POST",
      { name: "Contrôler", description: "", categoryId: pilotage },
      author,
    )
  ).id;
  const authorPage = await open(author);
  await authorPage.goto(`${origin}/#modeling/${entry}?mode=view`);
  const actions = authorPage.getByRole("toolbar", {
    name: "Outils de lecture",
    exact: true,
  });
  await actions.waitFor();
  await actions
    .getByRole("button", { name: "Validation du schéma", exact: true })
    .click();
  // The chain on one line: one bubble per step, with who decides it.
  const chain = authorPage.getByRole("list", {
    name: "Circuit de validation",
    exact: true,
  });
  await expect(chain.getByRole("listitem")).toHaveAccessibleName(
    "Qualité · Valérie · à venir",
  );
  await expect(
    authorPage.getByRole("button", { name: "Publier", exact: true }),
  ).toHaveCount(0);
  await authorPage
    .getByRole("button", { name: "Soumettre à validation", exact: true })
    .click();
  await expect(chain.getByRole("listitem")).toHaveAccessibleName(
    "Qualité · Valérie · en attente",
  );
  // The author does not validate: no review entry for them.
  await expect(
    authorPage.getByRole("button", {
      name: "Examiner la proposition",
      exact: true,
    }),
  ).toHaveCount(0);
  await shot(authorPage, "soumission-auteur");
  assert.equal(
    (await request(`/processes/${entry}/context`)).process.status,
    "review",
  );

  // The validator, with the Lecteur role, decides; the version is published.
  const validatorPage = await open(validator);
  await validatorPage.goto(`${origin}/#modeling/${entry}`);
  // The stamp button shows a decision waits; its menu opens the review.
  const reviewButton = validatorPage.getByRole("button", {
    name: "Validation du schéma · Une décision vous attend",
    exact: true,
  });
  await reviewButton.click();
  await validatorPage
    .getByRole("button", { name: "Examiner la proposition", exact: true })
    .click();
  await validatorPage
    .getByRole("complementary", { name: "Changements" })
    .getByRole("button", { name: "Valider la version", exact: true })
    .click();
  await expect(reviewButton).toHaveCount(0);
  await shot(validatorPage, "validation-lecteur");
  const versions = await request(`/processes/${entry}/history`);
  assert.equal(versions.versions[0].status, "published");
  assert.equal(
    (await request(`/processes/${entry}/context`)).process.status,
    "active",
  );

  // The author's record: with a circuit, the status follows the versions.
  await authorPage.reload();
  const recordActions = authorPage.getByRole("toolbar", {
    name: "Actions du schéma",
    exact: true,
  });
  await recordActions.waitFor();
  await recordActions
    .getByRole("button", { name: "Mode édition", exact: true })
    .click();
  await recordActions
    .getByRole("button", { name: "Fiche", exact: true })
    .click();
  const status = authorPage.getByRole("combobox", { name: /^Statut/ });
  await status.waitFor();
  assert.deepEqual(await status.locator("option").allTextContents(), [
    "Publié",
  ]);
  await expect(
    authorPage.getByText(
      /Le circuit de validation du catalogue fixe le statut/,
    ),
  ).toBeVisible();
  await shot(authorPage, "statut-derive");

  assert.deepEqual(errors, []);
  console.log("Access levels and circuit browser checks passed");
} finally {
  await browser?.close();
  await app.close();
  await database.close();
}

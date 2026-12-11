import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { mkdir } from "node:fs/promises";
import { chromium, expect } from "@playwright/test";
import { createApp } from "../../services/core-api/tests/rust-app.ts";
import { createDatabase } from "../../services/core-api/tests/support/database.ts";
import { FixtureIdentityError } from "../../services/core-api/tests/support/identity.ts";
import {
  addNode,
  createRegistryFromLibraries,
  createTransaction,
  bundledLibraries,
} from "../../services/core-api/tests/support/presentation.ts";
// The validator is told a
// version waits for them (bell, "À valider" on the home page), reads a panel written
// for them and validates; the author hears of the publication, reads who did what and
// is not offered to save the same work twice.
// Run: python3 scripts/test-workspace.py --validator-notifications-browser
const registry = createRegistryFromLibraries(bundledLibraries);
const database = createDatabase(process.env.TEST_DATABASE_URL);
const session = (displayName) => ({
  user: {
    id: randomUUID(),
    email: `validn-${randomUUID()}@scalengi.invalid`,
    displayName,
    isActive: true,
  },
  csrfToken: randomUUID(),
  installationProfile: "standard",
});
const owner = session("Claire Administratrice"),
  validator = session("Valérie Valideuse");
const people = [owner, validator];
const port = Number(process.env.SCALENGI_BROWSER_PORT ?? 8344);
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
async function draw(id, label) {
  const before = await request(`/processes/${id}/document`);
  const after = addNode(
    before.document,
    registry,
    "bpmn:task",
    { x: 80 + before.document.nodes.length * 220, y: 120 },
    label,
  );
  const { sessionId } = await request(
    `/processes/${id}/document/live/sessions`,
    "POST",
    {},
  );
  await request(`/processes/${id}/document/transactions`, "POST", {
    sessionId,
    locks: [],
    transaction: createTransaction(before.document, after, {
      id: randomUUID(),
      baseRevision: before.revision,
    }),
  });
}
const captures = resolve("reports/screenshots/validator-notifications");
const shot = (target, name) =>
  target.screenshot({
    path: resolve(captures, `${name}.png`),
    animations: "disabled",
    fullPage: true,
  });
let catalog;
try {
  await database.ready();
  for (const person of people)
    await request("/workspace", "GET", undefined, person);
  organization = (
    await request("/organizations", "POST", {
      name: "Validator notifications",
      metamodel: "empty",
    })
  ).id;
  const roles = (await request("/access-roles")).roles;
  await request("/members", "POST", {
    email: validator.user.email,
    role: "member",
    accessRoleId: roles.find((r) => r.systemKey === "viewer").id,
  });
  catalog = (
    await request("/catalogs", "POST", {
      name: "Processus",
      libraryKeys: ["bpmn"],
    })
  ).id;
  await request(`/catalogs/${catalog}/permissions`, "POST", {
    userId: validator.user.id,
    roleId: null,
    permission: "view",
  });
  const circuit = await request(`/catalogs/${catalog}/validation`);
  await request(`/catalogs/${catalog}/validation`, "PUT", {
    revision: circuit.revision,
    enabled: true,
    steps: [
      {
        name: "Qualité",
        validators: [{ subjectType: "user", subjectId: validator.user.id }],
      },
    ],
    authorCanValidate: false,
    multiStepValidator: false,
    reminderDays: null,
    categories: [],
  });
  const entry = (
    await request(`/catalogs/${catalog}/processes`, "POST", {
      name: "Expédier",
      description: "",
    })
  ).id;
  await draw(entry, "Préparer la commande");
  await request(`/processes/${entry}/draft/submit`, "POST", {
    requestId: randomUUID(),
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

  // The author: diagram properties show where the approval stands (backlog item 35).
  const author = await open(owner);
  await author.goto(`${origin}/#modeling/${entry}?mode=edit`);
  const authorTools = author.getByRole("toolbar", {
    name: "Actions du schéma",
    exact: true,
  });
  await authorTools.waitFor();
  await authorTools.getByRole("button", { name: "Fiche", exact: true }).click();
  const timeline = author.getByRole("region", {
    name: "Avancement de la validation",
    exact: true,
  });
  await expect(timeline).toContainText("Proposition n°1 du");
  await expect(timeline.locator("li[aria-current=step]")).toHaveText(
    "Qualité · attend Valérie Valideuse",
  );
  await shot(author, "auteur-avancement");
  await author.context().close();

  // The validator: told on the home page and by the bell.
  const page = await open(validator);
  await page.goto(`${origin}/#home`);
  await expect(
    page.getByRole("button", { name: "À valider : 1", exact: true }),
  ).toBeVisible();
  const pending = page.locator(".dashboard-panel", {
    has: page.getByRole("heading", { name: "À valider", exact: true }),
  });
  await expect(pending.getByText("Expédier", { exact: true })).toBeVisible();
  const bell = page.getByRole("button", {
    name: "Notifications, 1 notification non lue",
    exact: true,
  });
  await bell.click();
  await expect(
    page.getByText("Version 1 de « Expédier » à valider", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText(
      "Claire Administratrice attend votre décision pour l’étape 1 « Qualité ».",
      { exact: true },
    ),
  ).toBeVisible();
  await shot(page, "valideur-accueil");
  await page
    .getByRole("link", { name: "Ouvrir le schéma", exact: true })
    .click();
  const actions = page.getByRole("toolbar", {
    name: "Actions du schéma",
    exact: true,
  });
  await actions.waitFor();
  await actions.getByRole("button", { name: "Versions", exact: true }).click();
  await expect(
    page.getByText(
      "Une proposition attend votre décision. Ouvrez-la pour donner votre accord ou la renvoyer.",
      { exact: true },
    ),
  ).toBeVisible();
  await expect(
    page.getByText("Votre rôle d’accès ne permet pas de gérer les versions."),
  ).toHaveCount(0);
  await page
    .getByRole("button", { name: "Examiner la proposition", exact: true })
    .click();
  const approve = page.getByRole("button", {
    name: "Valider la version",
    exact: true,
  });
  await expect(approve).toBeVisible();
  await shot(page, "valideur-version");
  await approve.click();
  await page
    .getByText("Votre décision est enregistrée.", { exact: true })
    .waitFor();

  // The author: told of the publication, reads who validated, no duplicate copy.
  const writer = await open(owner);
  await writer.goto(`${origin}/#home`);
  await writer
    .getByRole("button", {
      name: "Notifications, 1 notification non lue",
      exact: true,
    })
    .click();
  await expect(
    writer.getByText("Version 1 de « Expédier » publiée", { exact: true }),
  ).toBeVisible();
  await writer.keyboard.press("Escape");
  await writer.goto(`${origin}/#modeling/${entry}?mode=edit`);
  const tools = writer.getByRole("toolbar", {
    name: "Actions du schéma",
    exact: true,
  });
  await tools.waitFor();
  await tools.getByRole("button", { name: "Versions", exact: true }).click();
  await expect(
    writer.getByText("Le brouillon est identique à la version en vigueur.", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    writer.getByRole("button", { name: "Soumettre à validation", exact: true }),
  ).toHaveCount(0);
  await writer
    .getByRole("button", { name: "Consulter la version 1", exact: true })
    .click();
  const history = writer.locator("ol.version-events").last();
  await expect(history).toContainText("Version validée");
  await expect(history).toContainText("Valérie Valideuse");
  await expect(history).toContainText("Claire Administratrice");
  await shot(writer, "auteur-historique");

  assert.deepEqual(errors, []);
  console.log("Validator notifications browser checks passed");
} finally {
  await browser?.close();
  await app.close();
  await database.close();
}

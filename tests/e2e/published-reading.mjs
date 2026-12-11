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
// A reader
// reads the published version, frozen, with its number; the writer reads the work in
// progress and learns that it changed since; a Brouillon entry stays out of the reader's
// catalogue; the export says what it exports.
// Run: python3 scripts/test-workspace.py --published-reading-browser
const registry = createRegistryFromLibraries(bundledLibraries);
const database = createDatabase(process.env.TEST_DATABASE_URL);
const session = (displayName) => ({
  user: {
    id: randomUUID(),
    email: `pubread-${randomUUID()}@scalengi.invalid`,
    displayName,
    isActive: true,
  },
  csrfToken: randomUUID(),
  installationProfile: "standard",
});
const owner = session("Claire Administratrice"),
  reader = session("Rémi Lecteur");
const people = [owner, reader];
const port = Number(process.env.SCALENGI_BROWSER_PORT ?? 8343);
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
async function rename(id, changes) {
  const record = (await request(`/processes/${id}/context`)).process;
  await request(`/catalogs/${catalog}/processes/${id}`, "PUT", {
    name: record.name,
    description: record.description,
    categoryId: record.categoryId,
    status: record.status,
    version: record.version,
    ...changes,
  });
}
const captures = resolve("reports/screenshots/published-reading");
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
      name: "Published reading",
      metamodel: "empty",
    })
  ).id;
  const roles = (await request("/access-roles")).roles;
  await request("/members", "POST", {
    email: reader.user.email,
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
    userId: reader.user.id,
    roleId: null,
    permission: "view",
  });
  // A published entry, changed since, and a Brouillon entry.
  const entry = (
    await request(`/catalogs/${catalog}/processes`, "POST", {
      name: "Expédier",
      description: "",
      status: "active",
    })
  ).id;
  await draw(entry, "Préparer la commande");
  await request(`/processes/${entry}/draft/publish`, "POST", {
    requestId: randomUUID(),
  });
  // Without an approval workflow reading and writing share one document: the
  // published version is read apart only under a workflow.
  const circuit = await request(`/catalogs/${catalog}/validation`);
  await request(`/catalogs/${catalog}/validation`, "PUT", {
    revision: circuit.revision,
    defaultWorkflowId: "00000000-0000-4000-8000-0000000000a1",
    workflows: [
      {
        id: "00000000-0000-4000-8000-0000000000a1",
        name: "Circuit",
        steps: [
          {
            name: "Qualité",
            validators: [{ subjectType: "user", subjectId: owner.user.id }],
          },
        ],
        authorCanValidate: true,
        multiStepValidator: false,
      },
    ],
    categories: [],
  });
  await draw(entry, "Contrôle en préparation");
  await rename(entry, { name: "Expédier (refonte)" });
  await request(`/catalogs/${catalog}/processes`, "POST", {
    name: "Facturer",
    description: "",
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

  // The reader: the published version, its number and its name; not the draft work.
  const page = await open(reader);
  await page.goto(`${origin}/#modeling/${entry}?mode=edit`);
  await page.getByRole("heading", { name: "Expédier", exact: true }).waitFor();
  await expect(page.getByText("Publié · n°1", { exact: true })).toBeVisible();
  await expect(page.getByText("Préparer la commande").first()).toBeVisible();
  await expect(page.getByText("Contrôle en préparation")).toHaveCount(0);
  const download = page.getByRole("button", { name: "Exporter", exact: true });
  await expect(download).toBeEnabled();
  await download.click();
  await expect(
    page.getByText("Version publiée n°1 du schéma.", { exact: true }),
  ).toBeVisible();
  await shot(page, "lecteur-version-publiee");
  // The catalogue: the published name, and no Brouillon entry.
  await page.goto(`${origin}/#processes?catalogId=${catalog}`);
  await page.getByText("Expédier", { exact: true }).first().waitFor();
  await expect(page.getByText("Facturer", { exact: true })).toHaveCount(0);
  await expect(page.getByText("Expédier (refonte)")).toHaveCount(0);
  await shot(page, "lecteur-catalogue");

  // The writer: the work in progress, and the published version behind it.
  const writer = await open(owner);
  await writer.goto(`${origin}/#modeling/${entry}?mode=edit`);
  await writer
    .getByRole("heading", { name: "Expédier (refonte)", exact: true })
    .waitFor();
  await expect(writer.getByText("Brouillon", { exact: true })).toBeVisible();
  await expect(
    writer.getByText("Contrôle en préparation").first(),
  ).toBeVisible();
  await writer.getByRole("button", { name: "Exporter", exact: true }).click();
  await expect(
    writer.getByText("Travail courant du schéma, tel qu’il est enregistré.", {
      exact: true,
    }),
  ).toBeVisible();
  await shot(writer, "auteur-travail-courant");

  // Without mode=edit the writer lands on the published version, with the draft banner.
  const landing = await open(owner);
  await landing.goto(`${origin}/#modeling/${entry}`);
  await landing
    .getByRole("heading", { name: "Expédier", exact: true })
    .waitFor();
  const banner = landing.getByRole("group", {
    name: "Brouillon en cours",
    exact: true,
  });
  await expect(banner).toHaveAttribute(
    "title",
    /^Modifié par Claire Administratrice le /,
  );
  await expect(landing.getByText("Contrôle en préparation")).toHaveCount(0);
  await shot(landing, "auteur-version-publiee-bandeau");
  // Compare splits the canvas; the right panel lists the changes.
  await banner.getByRole("button", { name: "Comparer", exact: true }).click();
  const compare = landing.getByRole("complementary", {
    name: "Changements",
    exact: true,
  });
  const changeList = compare.getByRole("list", {
    name: "Changements du brouillon",
  });
  await changeList
    .getByRole("button", {
      name: "Forme ajoutée : Contrôle en préparation",
      exact: true,
    })
    .click();
  await expect(compare).toContainText("Fiche modifiée : nom.");
  const published = landing.getByRole("region", {
    name: "Version publiée n°1",
    exact: true,
  });
  const draftSide = landing.getByRole("region", {
    name: "Brouillon",
    exact: true,
  });
  await expect(published).toBeVisible();
  await expect(draftSide).toBeVisible();
  await expect(banner).toHaveCount(0);
  await landing.waitForTimeout(600);
  await shot(landing, "auteur-comparaison");
  await landing.emulateMedia({ colorScheme: "dark" });
  await landing.waitForTimeout(300);
  await shot(landing, "auteur-comparaison-sombre");
  await landing.emulateMedia({ colorScheme: "light" });
  // Narrow screens show one side at a time, behind tabs.
  await landing.setViewportSize({ width: 390, height: 844 });
  const publishedTab = landing.getByRole("tab", {
    name: "Version publiée n°1",
    exact: true,
  });
  await publishedTab.click();
  await expect(publishedTab).toHaveAttribute("aria-selected", "true");
  await expect(draftSide).toBeHidden();
  await shot(landing, "auteur-comparaison-mobile");
  await landing.setViewportSize({ width: 1440, height: 900 });
  await compare
    .getByRole("button", { name: "Fermer la comparaison", exact: true })
    .click();
  await expect(published).toHaveCount(0);
  // The badge reads the draft without editing it, then the published version again.
  const picker = landing.getByRole("combobox", { name: "Version affichée" });
  await picker.selectOption("draft");
  await expect(
    landing.getByText("Contrôle en préparation").first(),
  ).toBeVisible();
  await expect(
    landing.getByRole("button", { name: "Mode visualisation", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await picker.selectOption("published");
  await expect(landing.getByText("Contrôle en préparation")).toHaveCount(0);
  await banner
    .getByRole("button", { name: "Modifier le brouillon", exact: true })
    .click();
  await landing
    .getByRole("heading", { name: "Expédier (refonte)", exact: true })
    .waitFor();
  await expect(
    landing.getByText("Contrôle en préparation").first(),
  ).toBeVisible();
  await expect(banner).toHaveCount(0);
  // Changes are seen only in the side-by-side view: no toggle on the drawing.
  await expect(
    landing.getByRole("button", {
      name: "Afficher les changements",
      exact: true,
    }),
  ).toHaveCount(0);

  // Leaving after an edit and coming back opens the published version again.
  await landing.goto(`${origin}/#processes?catalogId=${catalog}`);
  await landing
    .getByText("Expédier (refonte)", { exact: true })
    .first()
    .waitFor();
  await landing.goto(`${origin}/#modeling/${entry}`);
  await expect(
    landing.getByRole("combobox", { name: "Version affichée" }),
  ).toHaveValue("published");
  await expect(landing.getByText("Contrôle en préparation")).toHaveCount(0);
  assert.deepEqual(errors, []);
  console.log("Published reading browser checks passed");
} finally {
  await browser?.close();
  await app.close();
  await database.close();
}

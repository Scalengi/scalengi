import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { mkdir, readFile } from "node:fs/promises";
import { chromium, expect } from "@playwright/test";
import { createRequire } from "node:module";
const requireService = createRequire(
  new URL("../../services/core-api/package.json", import.meta.url),
);
const pg = requireService("pg");
import { createApp } from "../../services/core-api/tests/rust-app.ts";
import { createDatabase } from "../../services/core-api/tests/support/database.ts";
import { FixtureIdentityError } from "../../services/core-api/tests/support/identity.ts";
const { TEST_DATABASE_URL, TEST_ADMIN_DATABASE_URL } = process.env;
assert(
  TEST_DATABASE_URL && TEST_ADMIN_DATABASE_URL,
  "Disposable PostgreSQL required",
);
const database = createDatabase(TEST_DATABASE_URL),
  admin = new pg.Pool({ connectionString: TEST_ADMIN_DATABASE_URL });
const user = {
  id: randomUUID(),
  email: `browser-${randomUUID()}@scalengi.invalid`,
  displayName: "Atelier Modeling",
  isActive: true,
};
const session = {
  user,
  csrfToken: randomUUID(),
  installationProfile: "standard",
};
const collaborator = {
  user: {
    id: randomUUID(),
    email: `collaborator-${randomUUID()}@scalengi.invalid`,
    displayName: "Collaborateur Modeling",
    isActive: true,
  },
  csrfToken: randomUUID(),
  installationProfile: "standard",
};
const sessions = [session, collaborator];
// One Core process serves both users (ADR 0042): live cursors and presence stay in it.
const origin = "http://127.0.0.1:8191";
// Identity fixture is confined to this executable test, never imported by runtime composition.
const identity = {
  async ready() {},
  async session(cookie) {
    const current = sessions.find(
      (s) => cookie === `scalengi_session=${s.user.id}`,
    );
    if (!current) throw new FixtureIdentityError(401, "UNAUTHORIZED");
    return current;
  },
  async relay() {
    throw new Error("No relay in browser fixture");
  },
};
const config = {
  WEB_ROOT: resolve(process.env.SCALENGI_BROWSER_WEB_ROOT ?? "apps/web/dist"),
};
async function switchToEditing(page) {
  await page
    .getByRole("button", { name: "Mode édition", exact: true })
    .first()
    .click();
  await page
    .getByRole("toolbar", { name: "Outils de l’éditeur", exact: true })
    .waitFor();
}
let app = await createApp(config, { database, origin, identity });
let organization, catalog, processId, browser;
async function request(
  path,
  method = "GET",
  payload,
  org = organization,
  actor = session,
) {
  const response = await app.inject({
    url: "/api/v1" + path,
    method,
    headers: {
      cookie: `scalengi_session=${actor.user.id}`,
      origin,
      "x-csrf-token": actor.csrfToken,
      ...(org ? { "x-organization-id": org } : {}),
    },
    ...(payload ? { payload } : {}),
  });
  assert.equal(response.statusCode, 200, `${path}: ${response.body}`);
  return response.json();
}
try {
  await database.ready();
  await request("/workspace");
  organization = (
    await request("/organizations", "POST", {
      metamodel: "empty",
      name: "Atelier de recette Modeling",
    })
  ).id;
  await request("/workspace", "GET", undefined, undefined, collaborator);
  await request("/members", "POST", {
    email: collaborator.user.email,
    role: "member",
  });
  catalog = (
    await request("/catalogs", "POST", {
      name: "Processus de recette",
      libraryKeys: ["bpmn"],
    })
  ).id;
  await request(`/catalogs/${catalog}/permissions`, "POST", {
    userId: collaborator.user.id,
    permission: "manage",
  });
  const grant = (
    await admin.query(
      "SELECT id FROM catalog_permissions WHERE org_id=$1 AND catalog_id=$2 AND user_id=$3",
      [organization, catalog, collaborator.user.id],
    )
  ).rows[0].id;
  processId = (
    await request(`/catalogs/${catalog}/processes`, "POST", {
      name: "Traitement des commandes",
      description: "Schéma fictif pour la recette Modeling",
    })
  ).id;
  await request(`/catalogs/${catalog}/processes`, "POST", {
    name: "Processus archivé de recette",
    status: "archived",
  });
  await app.listen({ host: "127.0.0.1", port: 8191 });
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 1920, height: 1080 },
  });
  await context.addCookies([
    {
      name: "scalengi_session",
      value: user.id,
      url: origin,
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
  const page = await context.newPage();
  const errors = [];
  let expectedDisconnect = false;
  // the canvas hides the navigation by default; it is shown, then expanded from the rail.
  const sidebar = page.locator("#scalengi-navigation");
  const navigationHiddenOnMobile = async () => {
    await page
      .getByRole("button", { name: "Afficher la navigation", exact: true })
      .waitFor();
    await sidebar.waitFor({ state: "hidden" });
  };
  const navigationExpanded = () =>
    page.waitForFunction(
      () =>
        document.querySelector("#scalengi-navigation")?.getBoundingClientRect()
          .width === 256,
    );
  const capture = (msg) => {
    if (
      msg.type() === "error" &&
      !(
        expectedDisconnect &&
        /ERR_INTERNET_DISCONNECTED|ERR_NETWORK_CHANGED|410|403|ERR_CONNECTION_CLOSED|ERR_CONNECTION_REFUSED|ERR_CONNECTION_RESET/.test(
          msg.text(),
        )
      )
    )
      errors.push(msg.text());
  };
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", capture);
  // The fixture has no identity service: answer as it does for a local member.
  await context.route("**/api/auth/administration", (route) =>
    route.fulfill({ json: { canManageIdentity: false, canLinkSso: false } }),
  );
  page.on("response", (response) => {
    if (response.status() >= 400 && !expectedDisconnect)
      console.log(
        "Browser HTTP failure",
        response.status(),
        new URL(response.url()).pathname,
      );
  });
  const processRoute = `#processes?catalogId=${catalog}&status=draft&mine=true`;
  await page.goto(`${origin}/${processRoute}`);
  await page
    .getByRole("link", {
      name: "Ouvrir le schéma Traitement des commandes",
      exact: true,
    })
    .waitFor();
  assert.equal(
    await page
      .getByRole("article", {
        name: "Processus archivé de recette",
        exact: true,
      })
      .count(),
    0,
    "Catalog status filter must exclude archived processes",
  );
  await page
    .getByRole("link", {
      name: "Ouvrir le schéma Traitement des commandes",
      exact: true,
    })
    .click();
  await page
    .getByRole("heading", { name: "Traitement des commandes" })
    .waitFor();
  await page.locator(".sd-workbench").waitFor();
  await page
    .getByLabel("Collaboration", { exact: true })
    .getByText("1 participant connecté", { exact: true })
    .waitFor();
  // A diagram opened from the catalog is read first; the author switches to editing.
  await switchToEditing(page);
  const editTools = page.getByRole("toolbar", {
    name: "Outils de l’éditeur",
    exact: true,
  });
  const management = page.getByRole("toolbar", {
    name: "Actions du schéma",
    exact: true,
  });
  await editTools.waitFor();
  // Comments belong to reading.
  assert.equal(
    await page.getByRole("button", { name: "Commenter", exact: true }).count(),
    0,
  );
  for (const label of ["Afficher les badges métier", "Tableau RACI"]) {
    assert.equal(
      await editTools.getByRole("button", { name: label, exact: true }).count(),
      1,
    );
    assert.equal(
      await management
        .getByRole("button", { name: label, exact: true })
        .count(),
      0,
    );
  }
  const managementBounds = await management.boundingBox(),
    surfaceBounds = await page.locator(".modeling-canvas").boundingBox(),
    editBounds = await editTools.boundingBox();
  assert(managementBounds && surfaceBounds && editBounds);
  assert(
    Math.abs(
      managementBounds.x +
        managementBounds.width -
        surfaceBounds.x -
        surfaceBounds.width +
        12,
    ) < 2 && managementBounds.y < surfaceBounds.y + 60,
    "Management stays at the top right",
  );
  assert(
    editBounds.y > surfaceBounds.y + surfaceBounds.height / 2,
    "Edition commands stay in the bottom bar",
  );
  const palette = page.locator('[draggable="true"]');
  await page.getByRole("button", { name: "Bibliothèque", exact: true }).click();
  await palette.first().waitFor();

  const source = await palette.first().boundingBox();
  const canvas = await page.locator(".react-flow").boundingBox();
  assert(source && canvas);
  await page.mouse.move(
    source.x + source.width / 2,
    source.y + source.height / 2,
  );
  await page.mouse.down();
  await page.mouse.move(
    canvas.x + canvas.width / 2,
    canvas.y + canvas.height / 2,
    { steps: 20 },
  );
  await page.mouse.up();
  await page.locator(".react-flow__node").first().waitFor();
  await page.waitForFunction(() =>
    document
      .querySelector('.modeling-sync[role="status"]')
      ?.textContent?.includes("Révision 1"),
  );
  const persisted = await request(`/processes/${processId}/document`);
  assert.equal(persisted.revision, 1);
  assert.equal(persisted.document.nodes.length, 1);
  const elementId = persisted.document.nodes[0].id;
  await page.reload();
  await page.locator(".react-flow__node").first().waitFor();
  await page
    .getByLabel("Collaboration", { exact: true })
    .getByText("1 participant connecté", { exact: true })
    .waitFor();
  // Reloaded without "mode=edit", the diagram opens for reading again.
  await switchToEditing(page);
  assert.equal(
    (await request(`/processes/${processId}/document`)).document.nodes[0].id,
    elementId,
  );
  const peerContext = await browser.newContext({
    viewport: { width: 1920, height: 1080 },
  });
  await peerContext.addCookies([
    {
      name: "scalengi_session",
      value: collaborator.user.id,
      url: origin,
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
  const peer = await peerContext.newPage();
  peer.on("pageerror", (e) => errors.push(e.message));
  peer.on("console", capture);
  await peer.goto(`${origin}/#modeling/${processId}?mode=edit`);
  await peer.locator(".react-flow__node").first().waitFor();
  await page
    .getByLabel("Collaboration", { exact: true })
    .getByText("2 participants connectés", { exact: true })
    .waitFor();
  await page.locator(".react-flow__node").first().click();
  await page.waitForFunction(
    () =>
      !document
        .querySelector('input[aria-label="Libellé"]')
        ?.matches(":disabled"),
  );
  // Historical compact responsibility UI, shared with future resource adapters.
  const functionId = (
    await request("/roles", "POST", {
      name: "Qualité de recette",
      aliases: ["QR"],
    })
  ).id;
  await page
    .getByRole("button", { name: "Ajouter une responsabilité", exact: true })
    .click();
  await page.waitForFunction(
    () =>
      document.querySelector('button[aria-label="Mode visualisation"]')
        ?.disabled === true,
  );
  await page
    .getByRole("combobox", {
      name: "Choisir un utilisateur ou une fonction",
      exact: true,
    })
    .click();
  const subjectSearch = page.getByRole("combobox", {
    name: "Rechercher un utilisateur ou une fonction",
    exact: true,
  });
  await subjectSearch.fill("Atelier");
  await page
    .getByRole("option", { name: "AT Atelier Modeling", exact: true })
    .waitFor();
  await subjectSearch.press("ArrowDown");
  await subjectSearch.press("Enter");
  await page
    .getByRole("button", {
      name: "Retirer Responsable : Atelier Modeling",
      exact: true,
    })
    .waitFor();
  await page
    .getByRole("button", { name: "Ajouter une responsabilité", exact: true })
    .click();
  await page
    .getByRole("button", {
      name: "Type de responsabilité : Responsable",
      exact: true,
    })
    .click();
  await page
    .getByRole("menuitemradio", { name: "Approbateur", exact: true })
    .click();
  await page.getByRole("button", { name: "Fonctions", exact: true }).click();
  await page
    .getByRole("combobox", {
      name: "Choisir un utilisateur ou une fonction",
      exact: true,
    })
    .click();
  await page
    .getByRole("option", { name: "Qualité de recette", exact: true })
    .click();
  await page
    .getByRole("button", {
      name: "Retirer Approbateur : Qualité de recette",
      exact: true,
    })
    .waitFor();
  const responsibilitiesPath = `/processes/${processId}/document/elements/${encodeURIComponent(elementId)}/responsibilities`;
  const assigned = await request(responsibilitiesPath);
  assert.equal(assigned.direct.length, 2);
  assert.equal(assigned.revision, 2);
  assert.ok(assigned.direct.some((item) => item.subjectId === functionId));
  const proportions = await page
    .locator(".responsibility-row")
    .first()
    .evaluate((row) => ({
      avatar: row
        .querySelector(".responsibility-avatar")
        .getBoundingClientRect().width,
      font: getComputedStyle(row.querySelector(".responsibility-name"))
        .fontSize,
    }));
  assert.deepEqual(proportions, { avatar: 20, font: "11px" });
  assert.equal(
    await page
      .locator(".responsibility-row")
      .first()
      .evaluate((e) => e.getBoundingClientRect().height),
    34,
  );
  assert.equal(
    await page
      .getByRole("button", { name: "Ajouter une responsabilité", exact: true })
      .evaluate((e) => getComputedStyle(e).fontSize),
    "10px",
  );
  await page.screenshot({
    animations: "disabled",
    path: "reports/screenshots/responsibilities-desktop.png",
    fullPage: true,
  });
  await page.evaluate(() => (document.documentElement.dataset.theme = "dark"));
  await page.screenshot({
    animations: "disabled",
    path: "reports/screenshots/responsibilities-dark.png",
    fullPage: true,
  });
  await page.evaluate(() => (document.documentElement.dataset.theme = "light"));
  await page
    .getByRole("button", { name: "Ajouter une responsabilité", exact: true })
    .click();
  assert.equal(
    await page
      .locator(".responsibility-add-row")
      .evaluate((row) => getComputedStyle(row).animationDuration),
    "0.2s",
  );
  await page
    .getByRole("combobox", {
      name: "Choisir un utilisateur ou une fonction",
      exact: true,
    })
    .click();
  await page
    .getByRole("option", { name: "AT Atelier Modeling", exact: true })
    .waitFor();
  await page.screenshot({
    animations: "disabled",
    path: "reports/screenshots/responsibilities-selector.png",
    fullPage: true,
  });
  await page
    .getByRole("combobox", {
      name: "Rechercher un utilisateur ou une fonction",
      exact: true,
    })
    .press("Escape");
  await page
    .getByRole("button", { name: "Annuler l’ajout", exact: true })
    .click();
  await page.setViewportSize({ width: 390, height: 844 });
  await navigationHiddenOnMobile();
  await page.screenshot({
    animations: "disabled",
    path: "reports/screenshots/responsibilities-mobile.png",
    fullPage: true,
  });
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth > innerWidth,
    ),
    false,
  );
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page
    .getByRole("button", { name: "Afficher la navigation", exact: true })
    .click();
  await sidebar
    .getByRole("button", { name: "Déplier la navigation", exact: true })
    .click();
  await navigationExpanded();

  // Bottom RACI panel, both entry points, native proportions and synchronized business inspector.
  await page
    .getByRole("button", { name: "Tableau RACI", exact: true })
    .last()
    .click();
  const matrix = page.getByRole("region", {
    name: "Tableau RACI",
    exact: true,
  });
  await matrix.getByRole("table").waitFor();
  // Names, not initials: a function shows its alias.
  assert.equal(await matrix.locator(".raci-name").count(), 2);
  assert.deepEqual(
    (await matrix.locator(".raci-name").allTextContents()).sort(),
    ["Atelier Modeling", "QR"],
  );
  assert.equal(
    await matrix
      .locator(".raci-heading")
      .evaluate((e) => e.getBoundingClientRect().height),
    44,
  );
  assert.equal(
    await matrix
      .locator(".raci-name")
      .first()
      .evaluate((e) => getComputedStyle(e).textOverflow),
    "ellipsis",
  );
  assert.equal(
    await matrix.evaluate((e) => getComputedStyle(e).animationDuration),
    "0.2s",
  );
  await page.screenshot({
    animations: "disabled",
    path: "reports/screenshots/raci-desktop.png",
    fullPage: true,
  });
  await page.evaluate(() => (document.documentElement.dataset.theme = "dark"));
  await page.screenshot({
    animations: "disabled",
    path: "reports/screenshots/raci-dark.png",
    fullPage: true,
  });
  await page.evaluate(() => (document.documentElement.dataset.theme = "light"));
  const separator = matrix.getByRole("separator", {
    name: "Hauteur du tableau RACI",
  });
  await separator.focus();
  const originalHeight = await matrix.evaluate(
    (e) => e.getBoundingClientRect().height,
  );
  await separator.press("ArrowUp");
  assert.equal(
    await matrix.evaluate((e) => e.getBoundingClientRect().height),
    originalHeight + 24,
  );
  const downloadPromise = page.waitForEvent("download");
  await matrix
    .getByRole("button", { name: "Exporter le tableau RACI en CSV" })
    .click();
  const downloaded = await downloadPromise;
  assert.ok(downloaded.suggestedFilename().endsWith(".csv"));
  const csv = await readFile(await downloaded.path(), "utf8");
  assert.ok(csv.includes("Atelier Modeling (Utilisateur)"));
  assert.ok(csv.includes("Qualité de recette (Fonction)"));
  await matrix.getByRole("rowheader").getByRole("button").first().click();
  // The element is selected on the canvas too, and brought into view.
  await page.locator(".react-flow__node.selected").first().waitFor();
  const businessInspector = page.getByRole("complementary", {
    name: /Responsabilités de/,
  });
  await businessInspector
    .getByRole("button", {
      name: "Retirer Responsable : Atelier Modeling",
      exact: true,
    })
    .waitFor();
  await businessInspector
    .getByRole("button", { name: "Ajouter une responsabilité", exact: true })
    .click();
  await businessInspector
    .getByRole("button", {
      name: "Type de responsabilité : Responsable",
      exact: true,
    })
    .click();
  await page
    .getByRole("menuitemradio", { name: "Informé", exact: true })
    .click();
  await businessInspector
    .getByRole("combobox", {
      name: "Choisir un utilisateur ou une fonction",
      exact: true,
    })
    .click();
  await page
    .getByRole("option", { name: "AT Atelier Modeling", exact: true })
    .click();
  await matrix.locator(".raci-name").nth(2).waitFor();
  await businessInspector
    .getByRole("button", {
      name: "Retirer Informé : Atelier Modeling",
      exact: true,
    })
    .click();
  await page.waitForFunction(
    () => document.querySelectorAll("#process-raci .raci-name").length === 2,
  );
  // In edit mode a cell adds a function or a person straight from the matrix.
  await matrix
    .getByRole("button", { name: /^Ajouter un Consulté à/ })
    .first()
    .click();
  const cellEditor = matrix.getByRole("dialog", { name: "Consulté" });
  await cellEditor
    .getByRole("combobox", { name: /^Fonction/ })
    .selectOption({ label: "Qualité de recette (QR)" });
  await page.waitForFunction(
    () => document.querySelectorAll("#process-raci .raci-name").length === 3,
  );
  await businessInspector
    .getByRole("button", {
      name: "Retirer Consulté : Qualité de recette",
      exact: true,
    })
    .click();
  await page.waitForFunction(
    () => document.querySelectorAll("#process-raci .raci-name").length === 2,
  );
  await page
    .getByRole("button", { name: "Fermer les responsabilités de l’élément" })
    .click();
  await page.setViewportSize({ width: 390, height: 844 });
  await navigationHiddenOnMobile();
  await page.screenshot({
    animations: "disabled",
    path: "reports/screenshots/raci-mobile.png",
    fullPage: true,
  });
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth > innerWidth,
    ),
    false,
  );
  await separator.focus();
  await separator.press("Escape");
  await matrix.waitFor({ state: "detached" });
  await page
    .getByRole("toolbar", { name: "Outils de l’éditeur", exact: true })
    .getByRole("button", { name: "Tableau RACI", exact: true })
    .click();
  await matrix.getByRole("table").waitFor();
  await matrix.getByRole("button", { name: "Fermer le tableau RACI" }).click();
  await page.setViewportSize({ width: 1920, height: 1080 });
  await navigationExpanded();

  await page
    .getByRole("textbox", { name: "Libellé", exact: true })
    .fill("Commande");
  await page.getByRole("heading", { name: "Traitement des commandes" }).click();
  await page.waitForFunction(() =>
    document
      .querySelector('.modeling-sync[role="status"]')
      ?.textContent?.includes("Révision 2"),
  );
  await peer.getByText("Commande", { exact: true }).waitFor();
  assert.equal(
    (await request(`/processes/${processId}/document`)).document.nodes[0].label,
    "Commande",
  );
  // Host-controlled visualization uses the public renderer without editing tools or leases.
  const beforeView = (await request(`/processes/${processId}/document`))
    .revision;
  const canvasBeforeMode = await page.locator(".react-flow").elementHandle();
  await page
    .getByRole("button", { name: "Mode visualisation", exact: true })
    .click();
  await page.locator(".modeling-viewer").waitFor();
  const readingTools = page.getByRole("toolbar", {
    name: "Outils de lecture",
    exact: true,
  });
  await readingTools.waitFor();
  assert.equal(await editTools.count(), 0);
  for (const label of [
    "Présentation",
    "Ajuster le diagramme",
    "Tableau RACI",
    "Commenter",
  ])
    assert.equal(
      await readingTools
        .getByRole("button", { name: label, exact: true })
        .count(),
      1,
    );
  await readingTools
    .getByRole("button", { name: "Ajuster le diagramme", exact: true })
    .click();

  assert(
    await canvasBeforeMode.evaluate(
      (element) => element === document.querySelector(".react-flow"),
    ),
    "Changing mode must keep the same canvas",
  );
  assert.equal(
    await page.getByRole("button", { name: "Relier", exact: true }).count(),
    0,
  );
  assert.equal(
    await page
      .getByRole("button", { name: "Bibliothèque", exact: true })
      .count(),
    0,
  );
  assert.equal(
    await page.getByRole("button", { name: "Fiche", exact: true }).count(),
    0,
  );
  assert.equal(
    await page.getByRole("button", { name: "Partager", exact: true }).count(),
    0,
  );
  await page.locator(".react-flow__node").first().click();
  await page
    .getByRole("complementary", { name: "Détails en visualisation" })
    .waitFor();
  assert.equal(
    await page
      .getByRole("button", { name: "Ajouter une responsabilité", exact: true })
      .count(),
    0,
  );
  await page.waitForFunction(
    () =>
      document.querySelectorAll(".sd-peer-selection.is-locked").length === 0,
  );
  await peer.locator(".react-flow__node").first().click();
  await peer.waitForFunction(
    () =>
      document
        .querySelector('input[aria-label="Libellé"]')
        ?.matches(":disabled") === false,
  );
  await peer
    .getByRole("button", { name: "Mode visualisation", exact: true })
    .click();
  await page.locator(".react-flow__node").first().focus();
  await page.keyboard.press("Delete");
  await page.keyboard.press("ControlOrMeta+z");
  assert.equal(
    (await request(`/processes/${processId}/document`)).revision,
    beforeView,
    "Visualization must not mutate through deletion or undo shortcuts",
  );
  await page
    .getByRole("button", { name: "Historique des versions", exact: true })
    .click();
  for (const action of ["Publier", "Soumettre à validation"])
    assert.equal(
      await page.getByRole("button", { name: action, exact: true }).count(),
      0,
    );
  assert.equal(
    await page
      .getByRole("button", { name: "Mode édition", exact: true })
      .isDisabled(),
    true,
  );
  await page.keyboard.press("Escape");
  // Versions and element details share the single inspector frame: return to the details.
  await page
    .getByRole("button", { name: "Fermer les versions", exact: true })
    .click();
  // The details come back with the selection, and the editor may pan to keep
  // it beside the panel: click only once the camera is still.
  await cameraSettled(page);
  // Deselect on a point of the pane that no shape covers: the camera may have
  // moved, and a click on the selected shape would not change the selection.
  await page
    .locator(".react-flow__pane")
    .click({ position: await emptyPanePoint(page) });
  await expect(page.locator(".react-flow__node.selected")).toHaveCount(0);
  await cameraSettled(page);
  await page.locator(".react-flow__node").first().click();
  await page
    .getByRole("complementary", { name: "Détails en visualisation" })
    .waitFor();
  await page.screenshot({
    animations: "disabled",
    path: "reports/screenshots/modeling-view-desktop.png",
    fullPage: true,
  });
  await page.evaluate(() => (document.documentElement.dataset.theme = "dark"));
  await page.screenshot({
    animations: "disabled",
    path: "reports/screenshots/modeling-view-dark.png",
    fullPage: true,
  });
  await page.evaluate(() => (document.documentElement.dataset.theme = "light"));
  await page.setViewportSize({ width: 390, height: 844 });
  await navigationHiddenOnMobile();
  await page.waitForFunction(
    () =>
      document.querySelector(".modeling-viewer-canvas")?.getBoundingClientRect()
        .width > 300,
  );
  const mobileCanvas = await page
    .locator(".modeling-viewer-canvas")
    .boundingBox();
  assert(
    mobileCanvas && mobileCanvas.width > 300,
    "Read-only details must overlay, never collapse, the mobile canvas",
  );
  assert.equal(
    await page
      .getByRole("button", { name: "Fermer les détails", exact: true })
      .isVisible(),
    true,
  );
  await page.screenshot({
    animations: "disabled",
    path: "reports/screenshots/modeling-view-mobile.png",
    fullPage: true,
  });
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth > innerWidth,
    ),
    false,
  );
  await page.setViewportSize({ width: 1920, height: 1080 });
  await navigationExpanded();
  assert.equal(
    (await request(`/processes/${processId}/document`)).revision,
    beforeView,
  );
  await page.getByRole("button", { name: "Mode édition", exact: true }).click();
  await page.locator(".sd-workbench").waitFor();
  await page.locator(".react-flow__node").first().click();
  await page.waitForFunction(
    () =>
      document
        .querySelector('input[aria-label="Libellé"]')
        ?.matches(":disabled") === false,
  );
  await page.screenshot({
    animations: "disabled",
    path: "reports/screenshots/modeling-edit-desktop.png",
    fullPage: true,
  });
  // Bob can inspect Alice's selected element, but cannot edit while her lease is held.
  await peer.getByRole("button", { name: "Mode édition", exact: true }).click();
  await peer.locator(".react-flow__node").first().click();
  await peer.waitForFunction(() =>
    document.querySelector('input[aria-label="Libellé"]')?.matches(":disabled"),
  );
  assert.equal(
    await peer
      .getByRole("textbox", { name: "Libellé", exact: true })
      .isDisabled(),
    true,
  );
  const beforeMove = (await request(`/processes/${processId}/document`))
    .document.nodes[0].position;
  const node = await page.locator(".react-flow__node").first().boundingBox();
  assert(node);
  await page.mouse.move(node.x + node.width / 2, node.y + node.height / 2);
  await peer.locator(".sd-peer-arrow").first().waitFor();
  await page.mouse.down();
  await page.mouse.move(
    node.x + node.width / 2 + 140,
    node.y + node.height / 2 + 65,
    { steps: 15 },
  );
  await peer.locator(".sd-peer-preview").first().waitFor();
  const during = await request(`/processes/${processId}/document`);
  assert.equal(
    during.revision,
    2,
    "Preview must not persist each pixel of a gesture",
  );
  assert.deepEqual(during.document.nodes[0].position, beforeMove);
  await mkdir("reports/screenshots", { recursive: true });
  await peer.screenshot({
    animations: "disabled",
    path: "reports/screenshots/modeling-collaboration.png",
    fullPage: true,
  });
  await page.mouse.up();
  await page.waitForFunction(() =>
    document
      .querySelector('.modeling-sync[role="status"]')
      ?.textContent?.includes("Révision 3"),
  );
  await peer.waitForFunction(() =>
    document
      .querySelector('.modeling-sync[role="status"]')
      ?.textContent?.includes("Révision 3"),
  );
  assert.notDeepEqual(
    (await request(`/processes/${processId}/document`)).document.nodes[0]
      .position,
    beforeMove,
  );
  await page
    .locator(".react-flow__pane")
    .click({ position: { x: 60, y: 150 } });
  await peer.mouse.move(700, 450);
  await peer.waitForFunction(
    () =>
      document
        .querySelector('input[aria-label="Libellé"]')
        ?.matches(":disabled") === false,
  );
  await peer
    .getByRole("textbox", { name: "Libellé", exact: true })
    .fill("Commande validée");
  await peer.getByRole("heading", { name: "Traitement des commandes" }).click();
  await peer.waitForFunction(() =>
    document
      .querySelector('.modeling-sync[role="status"]')
      ?.textContent?.includes("Révision 4"),
  );
  await page
    .locator(".react-flow__node")
    .getByText("Commande validée", { exact: true })
    .waitFor();
  const journal = await admin.query(
    "SELECT actor_id FROM modeling_commits WHERE org_id=$1 AND document_id=$2 ORDER BY revision",
    [organization, processId],
  );
  assert.deepEqual(
    journal.rows.map((c) => c.actor_id),
    [user.id, user.id, user.id, collaborator.user.id],
    "Saved edits must retain their authenticated authors",
  );
  // Reconnect after an expired editor lease; committed remote edits survive the interruption.
  expectedDisconnect = true;
  await context.setOffline(true);
  await page.waitForFunction(() =>
    document
      .querySelector('.modeling-sync[role="status"]')
      ?.textContent?.includes("Reconnexion"),
  );
  await admin.query(
    "UPDATE modeling_sessions SET expires_at=clock_timestamp()-interval '1 second' WHERE org_id=$1 AND document_id=$2 AND user_id=$3",
    [organization, processId, user.id],
  );
  await peer
    .getByRole("textbox", { name: "Libellé", exact: true })
    .fill("Commande après reconnexion");
  await peer.getByRole("heading", { name: "Traitement des commandes" }).click();
  await peer.waitForFunction(() =>
    document
      .querySelector('.modeling-sync[role="status"]')
      ?.textContent?.includes("Révision 5"),
  );
  await context.setOffline(false);
  await page
    .locator(".react-flow__node")
    .getByText("Commande après reconnexion", { exact: true })
    .waitFor();
  await page
    .getByLabel("Collaboration", { exact: true })
    .getByText("2 participants connectés", { exact: true })
    .waitFor();
  // A downgrade is reflected without remounting the editor.
  await request(`/catalogs/${catalog}/permissions`, "POST", {
    userId: collaborator.user.id,
    permission: "view",
  });
  // A viewer never reads a draft's live document: the access is withdrawn in place.
  await peer.waitForFunction(() =>
    document
      .querySelector('.modeling-sync[role="status"]')
      ?.textContent?.includes("Accès retiré"),
  );
  assert.equal(
    await peer.getByRole("textbox", { name: "Libellé", exact: true }).count(),
    0,
  );
  assert.equal(
    await peer
      .getByRole("button", { name: "Mode édition", exact: true })
      .count(),
    0,
  );
  await page
    .locator(".sd-peer-selection.is-locked")
    .waitFor({ state: "detached" });
  await request(`/catalogs/${catalog}/permissions`, "POST", {
    userId: collaborator.user.id,
    permission: "manage",
  });
  // A withdrawn access ends the collaborative session: the regained right applies on reopening.
  await peer.reload();
  await peer
    .getByRole("button", { name: "Mode édition", exact: true })
    .waitFor();
  // A draft reopens in edit mode for a manager.
  await expect(
    peer.getByRole("button", { name: "Mode édition", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await peer.locator(".react-flow__node").first().click();
  await peer.waitForFunction(
    () =>
      document
        .querySelector('input[aria-label="Libellé"]')
        ?.matches(":disabled") === false,
  );
  // Restart the Core: committed revisions and current leases live in PostgreSQL, and both
  // users reconnect.
  await app.close();
  app = await createApp(config, { database, origin, identity });
  await app.listen({ host: "127.0.0.1", port: 8191 });
  await peer
    .getByLabel("Collaboration", { exact: true })
    .getByText("2 participants connectés", { exact: true })
    .waitFor();
  await peer.waitForFunction(() =>
    document
      .querySelector('.modeling-sync[role="status"]')
      ?.textContent?.includes("Révision 5"),
  );
  assert.equal((await request(`/processes/${processId}/document`)).revision, 5);
  // Revocation must close Bob's live stream and remove his lease, not merely hide a toolbar.
  await request(`/catalogs/${catalog}/permissions/${grant}`, "DELETE");
  await peer.getByText("Accès retiré", { exact: false }).waitFor();
  assert.equal(
    await peer.getByRole("textbox", { name: "Libellé", exact: true }).count(),
    0,
  );
  await page
    .getByLabel("Collaboration", { exact: true })
    .getByText("1 participant connecté", { exact: true })
    .waitFor();
  await peer.close();
  await peerContext.close();
  expectedDisconnect = false;
  await page.getByRole("link", { name: "Retour aux schémas" }).click();
  // A catalog card shows the name, the description and "Open" only.
  const card = page.getByRole("article", {
    name: "Traitement des commandes",
    exact: true,
  });
  await card
    .getByText("Schéma fictif pour la recette Modeling", { exact: true })
    .waitFor();
  assert.equal(
    new URL(page.url()).hash,
    processRoute,
    "Editor return must preserve the catalogue and dashboard filters",
  );
  assert.equal(
    await page
      .getByRole("article", {
        name: "Processus archivé de recette",
        exact: true,
      })
      .count(),
    0,
  );
  assert.equal(
    await card.getByRole("button").count(),
    0,
    "No menu nor detail dialog on a catalog card",
  );
  await mkdir("reports/screenshots", { recursive: true });
  await page.screenshot({
    animations: "disabled",
    path: "reports/screenshots/modeling-processes.png",
    fullPage: true,
  });
  await card
    .getByRole("link", {
      name: "Ouvrir le schéma Traitement des commandes",
      exact: true,
    })
    .click();
  await page.locator(".react-flow__node").first().waitFor();
  await switchToEditing(page);
  // Host actions use the public inspector and existing accessible dialogs.
  const actions = page.getByRole("toolbar", {
    name: "Actions du schéma",
    exact: true,
  });
  const fiche = actions.getByRole("button", { name: "Fiche", exact: true });
  await fiche.click();
  await page
    .getByRole("heading", { name: "Fiche du schéma", exact: true })
    .waitFor();
  await page
    .getByLabel("Nom du schéma", { exact: true })
    .fill("Changement non enregistré");
  await page.keyboard.press("Escape");
  assert.equal(await fiche.evaluate((e) => e === document.activeElement), true);
  assert.equal(
    (await request(`/processes/${processId}/context`)).process.name,
    "Traitement des commandes",
  );
  await fiche.click();
  assert.equal(
    await page.getByLabel("Nom du schéma", { exact: true }).inputValue(),
    "Changement non enregistré",
  );
  await page.getByRole("button", { name: "Annuler", exact: true }).click();
  for (const action of ["Partager", "Exporter"]) {
    const trigger = actions.getByRole("button", { name: action, exact: true });
    assert.equal(await trigger.textContent(), "");
    await trigger.click();
    await page.getByRole("dialog").waitFor();
    await page.keyboard.press("Escape");
    assert.equal(
      await trigger.evaluate((e) => e === document.activeElement),
      true,
    );
  }
  await page
    .getByRole("button", { name: "Replier la navigation", exact: true })
    .press("Enter");
  await page
    .getByRole("button", { name: "Déplier la navigation", exact: true })
    .waitFor();
  await page
    .getByRole("button", { name: "Déplier la navigation", exact: true })
    .press("Enter");
  await page.screenshot({
    animations: "disabled",
    path: "reports/screenshots/modeling-desktop.png",
    fullPage: true,
  });
  await page.evaluate(() => {
    document.documentElement.dataset.theme = "dark";
  });
  await page.screenshot({
    animations: "disabled",
    path: "reports/screenshots/modeling-dark.png",
    fullPage: true,
  });
  await page.evaluate(() => {
    document.documentElement.dataset.theme = "light";
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await page.locator(".react-flow__node").first().waitFor();
  await page
    .getByLabel("Collaboration", { exact: true })
    .getByText("1 participant connecté", { exact: true })
    .waitFor();
  // Reloaded without "mode=edit", the diagram opens for reading again.
  await switchToEditing(page);
  assert.equal(
    await page.evaluate(() => document.documentElement.scrollWidth),
    390,
    "mobile page must not overflow",
  );
  assert.equal(
    await page
      .locator(".workspace-main")
      .evaluate((e) => e.getBoundingClientRect().width),
    390,
    "mobile canvas takes the full width while its navigation is hidden",
  );
  await page.getByRole("button", { name: "Fiche", exact: true }).click();
  await page
    .getByRole("heading", { name: "Fiche du schéma", exact: true })
    .waitFor();
  assert(await page.getByLabel("Nom du schéma", { exact: true }).isVisible());
  await page.keyboard.press("Escape");
  await page.screenshot({
    animations: "disabled",
    path: "reports/screenshots/modeling-mobile.png",
    fullPage: true,
  });
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto(`${origin}/#catalogs`);
  await page
    .getByRole("button", { name: "Créer un catalogue", exact: true })
    .click();
  await page
    .getByText(
      "Les familles disponibles sont appliquées à la palette Modeling. Sans sélection, toutes les familles disponibles sont proposées. Les éléments existants restent lisibles.",
    )
    .waitFor();
  await page.screenshot({
    animations: "disabled",
    path: "reports/screenshots/modeling-catalog-libraries.png",
    fullPage: true,
  });
  await page
    .getByRole("button", { name: "Fermer Nouveau catalogue", exact: true })
    .click();
  // Version lifecycle is exercised through the host UI; historical rendering stays native.
  // This cumulative automation exceeds a human request cadence; start the independent version lot in a fresh rate window.
  await page.goto("about:blank");
  await page.waitForTimeout(60000);
  // Submitting needs the catalogue's circuit; the last approval publishes.
  await request(`/catalogs/${catalog}/validation`, "PUT", {
    revision: 0,
    defaultWorkflowId: "00000000-0000-4000-8000-0000000000a1",
    workflows: [
      {
        id: "00000000-0000-4000-8000-0000000000a1",
        name: "Circuit",
        steps: [
          {
            name: "Revue",
            validators: [{ subjectType: "user", subjectId: session.user.id }],
          },
        ],
        authorCanValidate: true,
        multiStepValidator: true,
      },
    ],
    categories: [],
  });
  // Versions live in the reading bar; the validator decides in its own panel.
  await page.goto(`${origin}/#modeling/${processId}?mode=view`);
  const versionsButton = page.getByRole("button", {
    name: /^Validation du schéma/,
  });
  const reviewButton = page.getByRole("button", {
    name: "Examiner la proposition",
    exact: true,
  });
  await versionsButton.click();
  await page
    .getByRole("button", { name: "Soumettre à validation", exact: true })
    .click();
  await reviewButton.click();
  const review = page.getByRole("complementary", {
    name: "Changements",
    exact: true,
  });
  await review
    .getByRole("button", { name: "Valider la version", exact: true })
    .waitFor();
  await review.getByLabel("Motif du renvoi").fill("Compléter la revue");
  await review.getByRole("button", { name: "Renvoyer", exact: true }).click();
  await expect(reviewButton).toHaveCount(0);
  await versionsButton.click();
  await page
    .getByText("Compléter la revue", { exact: false })
    .first()
    .waitFor();
  await page
    .getByRole("button", { name: "Soumettre à validation", exact: true })
    .click();
  await reviewButton.click();
  await review
    .getByRole("button", { name: "Valider la version", exact: true })
    .click();
  await expect(reviewButton).toHaveCount(0);
  await versionsButton.click();
  await page
    .getByRole("button", { name: "Toutes les versions", exact: true })
    .click();
  const versions = await request(`/processes/${processId}/history`);
  assert.equal(versions.total, 1);
  assert.equal(versions.versions[0].status, "published");
  const versionRow = page.getByRole("gridcell", {
    name: `n°${versions.versions[0].number}`,
    exact: true,
  });
  await versionRow.waitFor();
  assert.equal(
    await page.getByRole("button", { name: "Publier", exact: true }).count(),
    0,
  );
  const savedVersion = await request(
    `/processes/${processId}/history/${versions.versions[0].id}`,
  );
  assert.deepEqual(
    savedVersion.events.map((e) => e.action),
    ["capture", "submit", "approve", "publish"],
  );
  assert.equal(savedVersion.snapshot.editable, false);
  assert.equal(savedVersion.responsibilities.length, 2);
  // Opening a version splits the canvas: published left, compared right.
  await versionRow.click();
  const sides = page.locator(".compare-side");
  await expect(sides).toHaveCount(2);
  for (const side of [0, 1])
    await expect(sides.nth(side).locator(".react-flow__node")).toHaveCount(
      savedVersion.snapshot.document.nodes.length,
    );
  const changesPanel = page.getByRole("complementary", {
    name: "Changements",
    exact: true,
  });
  await changesPanel.getByText("Aucun changement", { exact: false }).waitFor();
  await page.screenshot({
    animations: "disabled",
    path: "reports/screenshots/process-versions-desktop.png",
    fullPage: true,
  });
  await page.evaluate(() => {
    document.documentElement.dataset.theme = "dark";
  });
  await page.screenshot({
    animations: "disabled",
    path: "reports/screenshots/process-versions-dark.png",
    fullPage: true,
  });
  await page.evaluate(() => {
    document.documentElement.dataset.theme = "light";
  });
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(
    await page.evaluate(() => document.documentElement.scrollWidth),
    390,
  );
  // One side at a time on a phone, chosen by tabs.
  await page.getByRole("tab", { name: /^Version publiée n°/ }).click();
  await expect(sides.nth(1)).toBeHidden();
  await expect(sides.nth(0)).toBeVisible();
  await page.screenshot({
    animations: "disabled",
    path: "reports/screenshots/process-versions-mobile.png",
    fullPage: true,
  });
  await changesPanel
    .getByRole("button", { name: "Fermer la comparaison", exact: true })
    .click();
  await expect(sides).toHaveCount(0);
  await page.setViewportSize({ width: 1920, height: 1080 });
  const beforeVersionEdit = await request(`/processes/${processId}/context`);
  await request(`/catalogs/${catalog}/processes/${processId}`, "PUT", {
    version: beforeVersionEdit.process.version,
    name: beforeVersionEdit.process.name,
    description: "Fiche après publication",
    status: "draft",
  });
  // Closing the comparison returns to the Versions panel.
  // Only the record changed: the comparison names it and lists no shape.
  await versionsButton.click();
  await page
    .getByRole("button", { name: "Comparer", exact: true })
    .first()
    .click();
  await changesPanel.getByText("Fiche modifiée : description.").waitFor();
  assert.equal(await changesPanel.getByRole("grid").count(), 0);
  await changesPanel
    .getByRole("button", { name: "Fermer la comparaison", exact: true })
    .click();
  try {
    await versionsButton.click();
    await page
      .getByRole("button", { name: "Soumettre à validation", exact: true })
      .click();
    await reviewButton.click();
    await review
      .getByRole("button", { name: "Valider la version", exact: true })
      .click();
  } catch (error) {
    console.log(
      "Version transition failure",
      await page.getByRole("alert").allTextContents(),
    );
    await page.screenshot({
      path: ".tools/raci-version-failure.png",
      fullPage: true,
    });
    throw error;
  }
  await expect(reviewButton).toHaveCount(0);
  // The decision is saved after the panel closes: wait for the publication.
  await expect
    .poll(async () => (await request(`/processes/${processId}/history`)).total)
    .toBe(2);
  const nextVersions = await request(`/processes/${processId}/history`);
  assert.deepEqual(
    nextVersions.versions.map((v) => v.status),
    ["published", "archived"],
  );
  const retained = await request(
    `/processes/${processId}/history/${savedVersion.version.id}`,
  );
  assert.deepEqual(retained.snapshot, savedVersion.snapshot);
  assert.equal(
    retained.metadata.description,
    savedVersion.metadata.description,
  );
  await page.keyboard.press("Escape");
  // Readers consult the published diagram, never its versions. Revocation closes the open RACI panel.
  await request(`/processes/${processId}/permissions`, "POST", {
    userId: collaborator.user.id,
    permission: "view",
  });
  const versionReaderContext = await browser.newContext({
    viewport: { width: 1280, height: 720 },
  });
  await versionReaderContext.addCookies([
    {
      name: "scalengi_session",
      value: collaborator.user.id,
      url: origin,
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
  const versionReader = await versionReaderContext.newPage();
  versionReader.on("pageerror", (e) => errors.push(e.message));
  versionReader.on("console", capture);
  await versionReader.goto(`${origin}/#modeling/${processId}?mode=edit`);
  await versionReader
    .getByRole("button", { name: "Tableau RACI", exact: true })
    .click();
  await versionReader
    .getByRole("region", { name: "Tableau RACI" })
    .getByRole("table")
    .waitFor();
  await versionReader
    .getByRole("rowheader")
    .getByRole("button")
    .first()
    .click();
  assert.equal(
    await versionReader
      .getByRole("button", { name: "Ajouter une responsabilité", exact: true })
      .count(),
    0,
  );
  // Version history belongs to editors: a reader has no Versions entry at all.
  assert.equal(
    await versionReader
      .getByRole("button", {
        name: /^(Validation du schéma|Historique des versions)/,
      })
      .count(),
    0,
  );
  const versionGrant = (
    await request(`/processes/${processId}/permissions`)
  ).permissions.find((g) => g.userId === collaborator.user.id);
  expectedDisconnect = true;
  await request(
    `/processes/${processId}/permissions/${versionGrant.id}`,
    "DELETE",
  );
  await versionReader.getByText("Accès retiré", { exact: false }).waitFor();
  assert.equal(await versionReader.getByRole("dialog").count(), 0);
  assert.equal(
    await versionReader.getByRole("region", { name: "Tableau RACI" }).count(),
    0,
  );
  assert.equal(
    await versionReader
      .getByRole("button", {
        name: /^(Validation du schéma|Historique des versions)/,
      })
      .count(),
    0,
  );
  await versionReaderContext.close();
  // The host-owned menu creates all four newly selectable packs through public commands.
  const businessCatalog = await request("/catalogs", "POST", {
    name: "Bibliothèques métier",
    libraryKeys: ["organization", "capabilities", "sipoc", "c4"],
  });
  const businessProcess = await request(
    `/catalogs/${businessCatalog.id}/processes`,
    "POST",
    { name: "Architecture organisationnelle" },
  );
  await page.goto(`${origin}/#modeling/${businessProcess.id}?mode=edit`);
  await page.locator(".modeling-drawing-toolbar").waitFor();
  let packRevision = 0;
  for (const [library, shape] of [
    ["Organisation", "Unité organisationnelle"],
    ["Capacités métier", "Capacité métier"],
    ["SIPOC", "Entrée"],
    ["Architecture C4", "Système logiciel"],
  ]) {
    // The palette stays open between additions (alpha.14).
    if (packRevision === 0)
      await page
        .getByRole("button", { name: "Bibliothèque", exact: true })
        .click();
    await page
      .getByRole("button", { name: "Choisir une bibliothèque", exact: true })
      .click();
    await page
      .getByRole("menuitemradio", { name: library, exact: true })
      .click();
    await page
      .getByRole("button", { name: `Ajouter ${shape}`, exact: true })
      .click();
    packRevision++;
    await page.waitForFunction(
      (revision) =>
        [...document.querySelectorAll('[role="status"]')].some((element) =>
          element.textContent?.includes(`Révision ${revision}`),
        ),
      packRevision,
    );
  }
  const businessSaved = await request(
    `/processes/${businessProcess.id}/document`,
  );
  assert.deepEqual(
    businessSaved.document.nodes.map((node) => node.shapeId),
    [
      "organization:unit",
      "capabilities:capability",
      "sipoc:input",
      "c4:system",
    ],
  );
  await page.reload();
  await page.locator(".react-flow__node").first().waitFor();
  assert.deepEqual(
    (
      await request(`/processes/${businessProcess.id}/document`)
    ).document.nodes.map((node) => node.id),
    businessSaved.document.nodes.map((node) => node.id),
  );
  await page.getByRole("button", { name: "Bibliothèque", exact: true }).click();
  await page
    .getByRole("button", { name: "Choisir une bibliothèque", exact: true })
    .click();
  await page.screenshot({
    animations: "disabled",
    path: "reports/screenshots/modeling-business-packs.png",
    fullPage: true,
  });
  assert.deepEqual(errors, [], "Browser errors including CSP violations");
  console.log(
    "Browser parity smoke passed: host edition/visualization modes, guarded switches, mode-specific menus, read-only details without leases, rights downgrade and explicit return to editing, mobile details overlay, bottom RACI panel, both entry points, keyboard resize, 44 px header, names with aliases, CSV, synchronized business inspector, shared responsibility UI, keyboard/user/function selection, 20 px avatars, 34 px rows, 10/11 px text, 200 ms animation, dashboard filters, editor return, drag-and-drop, commit, reopen with stable ID, live collaboration between two accounts, Core restart, cursor/preview/fenced locks, expiry/reconnect/revocation, desktop/dark/mobile and immutable process version lifecycle, native preview, rejection, replacement and reader revocation.",
  );
} finally {
  if (browser) await browser.close();
  await app.close();
  await database.close();
  if (organization)
    for (const table of [
      "process_public_shares",
      "process_review_decisions",
      "process_reviews",
      "process_version_restores",
      "modeling_process_links",
      "modeling_link_heads",
      "modeling_responsibilities",
      "modeling_responsibility_heads",
      "process_version_events",
      "process_versions",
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
    sessions.map((s) => s.user.id),
  ]);
  await admin.end();
}

/** Waits until the canvas camera stops moving (the editor pans with an animation). */
async function cameraSettled(page) {
  let previous = null;
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const current = await page.evaluate(
      () =>
        document
          .querySelector(".react-flow__viewport")
          ?.getAttribute("style") ?? "",
    );
    if (current === previous) return;
    previous = current;
    await page.waitForTimeout(150);
  }
  throw new Error("The canvas camera did not settle");
}

/** A point of the pane, relative to it, where a click reaches the pane itself. */
async function emptyPanePoint(page) {
  const point = await page.evaluate(() => {
    const pane = document.querySelector(".react-flow__pane");
    const box = pane.getBoundingClientRect();
    const free = (x, y) =>
      [-16, 0, 16].every((dx) =>
        [-16, 0, 16].every(
          (dy) => document.elementFromPoint(x + dx, y + dy) === pane,
        ),
      );
    for (let y = box.top + 40; y < box.bottom - 40; y += 20)
      for (let x = box.left + 40; x < box.right - 40; x += 20)
        if (free(x, y)) return { x: x - box.left, y: y - box.top };
    return null;
  });
  if (!point) throw new Error("No empty point on the canvas");
  return point;
}

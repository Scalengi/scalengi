import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { createRequire } from "node:module";
import { chromium, expect } from "@playwright/test";
import { createApp } from "../../services/core-api/tests/rust-app.ts";
import { createDatabase } from "../../services/core-api/tests/support/database.ts";
import { FixtureIdentityError } from "../../services/core-api/tests/support/identity.ts";
import {
  addNode,
  createRegistryFromLibraries,
  createTransaction,
  transactionElementIds,
  bundledLibraries,
} from "../../services/core-api/tests/support/presentation.ts";

// The organization chooses who may be named responsible (functions, users or both).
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
const users = ["Alice Pilote", "Bruno Lecteur"].map((displayName) => ({
  user: {
    id: randomUUID(),
    email: `raci86-${randomUUID()}@scalengi.invalid`,
    displayName,
    isActive: true,
  },
  csrfToken: randomUUID(),
  installationProfile: "standard",
}));
const origin = "http://127.0.0.1:8286";
const app = await createApp(
  { WEB_ROOT: resolve("apps/web/dist") },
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
const captures = resolve("reports/screenshots/responsibility-mode");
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
      name: "Atelier responsabilités",
      metamodel: "empty",
    })
  ).id;
  await request("/members", "POST", {
    email: users[1].user.email,
    role: "member",
  });
  const quality = (await request("/roles", "POST", { name: "Qualité" })).id;
  const catalog = (
    await request("/catalogs", "POST", {
      name: "Processus",
      libraryKeys: ["bpmn"],
    })
  ).id;
  const process = (
    await request(`/catalogs/${catalog}/processes`, "POST", {
      name: "Traiter une réclamation",
    })
  ).id;
  const initial = await request(`/processes/${process}/document`);
  const registry = createRegistryFromLibraries(bundledLibraries);
  const document = addNode(
    initial.document,
    registry,
    "bpmn:task",
    { x: 240, y: 160 },
    "Analyser la réclamation",
  );
  const task = document.nodes.at(-1).id;
  const tx = createTransaction(initial.document, document, {
    id: randomUUID(),
    baseRevision: 0,
  });
  const sessionId = (
    await request(`/processes/${process}/document/live/sessions`, "POST", {})
  ).sessionId;
  const held = await request(
    `/processes/${process}/document/live/${sessionId}`,
    "POST",
    {
      sequence: 1,
      presence: { selectedElementIds: [] },
      lockIds: transactionElementIds(tx),
    },
  );
  await request(`/processes/${process}/document/transactions`, "POST", {
    transaction: tx,
    sessionId,
    locks: held.locks
      .filter((lock) => lock.token)
      .map(({ elementId, token }) => ({ elementId, token })),
  });
  await request(`/processes/${process}/document/live/${sessionId}`, "DELETE");
  // Assigned before any change of mode: one person, one function.
  const path = `/processes/${process}/document/elements/${encodeURIComponent(task)}/responsibilities`;
  await request(path, "PUT", {
    revision: 0,
    assignments: [
      { type: "executor", subjectType: "user", subjectId: users[1].user.id },
      { type: "supervisor", subjectType: "role", subjectId: quality },
    ],
  });
  await app.listen({ host: "127.0.0.1", port: 8286 });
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

  // Settings → Modélisation: three choices, "Les deux" by default.
  await page.goto(origin + "/#settings/modeling");
  const panel = page.getByRole("region", {
    name: "Responsabilités",
    exact: true,
  });
  await panel.getByRole("heading", { name: "Responsabilités" }).waitFor();
  await expect(panel.getByRole("radio", { name: /^Les deux/ })).toBeChecked();
  await expect(
    panel.getByRole("radio", { name: /^Fonctions métier/ }),
  ).not.toBeChecked();
  await panel.scrollIntoViewIfNeeded();
  await panel.screenshot({
    path: resolve(captures, "reglage-responsabilites.png"),
    animations: "disabled",
  });
  await panel.getByRole("radio", { name: /^Fonctions métier/ }).check();
  await page
    .getByRole("group", { name: "Modifications non enregistrées", exact: true })
    .getByRole("button", { name: "Enregistrer", exact: true })
    .click();
  await expect
    .poll(async () => (await request("/organization/responsibility-mode")).mode)
    .toBe("functions");

  const openTask = async () => {
    await page.goto(origin + `/#modeling/${process}?mode=edit`);
    await page.locator(".sd-workbench").waitFor();
    await page
      .getByLabel("Collaboration", { exact: true })
      .getByText("1 participant connecté", { exact: true })
      .waitFor();
    await page.locator(`.react-flow__node[data-id="${task}"]`).click();
    await page
      .getByRole("button", {
        name: "Retirer Approbateur : Qualité",
        exact: true,
      })
      .waitFor();
  };
  const startAdding = async () => {
    await page
      .getByRole("button", { name: "Ajouter une responsabilité", exact: true })
      .click();
  };

  // Mode "Fonctions métier": the person stays, marked; only functions are offered.
  await openTask();
  const userRow = page.locator(".responsibility-row", {
    hasText: "Bruno Lecteur",
  });
  await expect(userRow.locator(".responsibility-off-mode")).toHaveText(
    "Hors réglage",
  );
  await expect(
    page
      .locator(".responsibility-row", { hasText: "Qualité" })
      .locator(".responsibility-off-mode"),
  ).toHaveCount(0);
  await startAdding();
  await expect(
    page.getByRole("group", { name: "Sujet de la responsabilité" }),
  ).toHaveCount(0);
  await page
    .getByRole("combobox", { name: "Choisir une fonction", exact: true })
    .click();
  await page.getByRole("option", { name: "Qualité", exact: true }).waitFor();
  await expect(page.getByRole("option", { name: /Bruno Lecteur/ })).toHaveCount(
    0,
  );
  await page.screenshot({
    path: resolve(captures, "mode-fonctions.png"),
    animations: "disabled",
  });
  await page
    .getByRole("combobox", { name: "Rechercher une fonction", exact: true })
    .press("Escape");
  await page
    .getByRole("button", { name: "Annuler l’ajout", exact: true })
    .click();
  // Removing the kept person is still possible, then it is gone for good.
  await userRow
    .getByRole("button", {
      name: "Retirer Responsable : Bruno Lecteur",
      exact: true,
    })
    .click();
  await expect(userRow).toHaveCount(0);
  assert.deepEqual(
    (await request(path)).direct.map((item) => item.subjectType),
    ["role"],
  );

  // Mode "Utilisateurs": the function stays, marked; only users are offered.
  await request("/organization/responsibility-mode", "PUT", { mode: "users" });
  await openTask();
  await expect(
    page
      .locator(".responsibility-row", { hasText: "Qualité" })
      .locator(".responsibility-off-mode"),
  ).toHaveText("Hors réglage");
  await startAdding();
  await expect(
    page.getByRole("group", { name: "Sujet de la responsabilité" }),
  ).toHaveCount(0);
  await page
    .getByRole("combobox", { name: "Choisir un utilisateur", exact: true })
    .click();
  await page.getByRole("option", { name: /Bruno Lecteur/ }).click();
  await page
    .getByRole("button", {
      name: "Retirer Responsable : Bruno Lecteur",
      exact: true,
    })
    .waitFor();
  await expect(
    page
      .locator(".responsibility-row", { hasText: "Bruno Lecteur" })
      .locator(".responsibility-off-mode"),
  ).toHaveCount(0);
  await page.screenshot({
    path: resolve(captures, "mode-utilisateurs.png"),
    animations: "disabled",
  });

  // Mode "Les deux": both tabs again, nothing marked.
  await request("/organization/responsibility-mode", "PUT", { mode: "both" });
  await openTask();
  await expect(page.locator(".responsibility-off-mode")).toHaveCount(0);
  await startAdding();
  await expect(
    page
      .getByRole("group", { name: "Sujet de la responsabilité" })
      .getByRole("button"),
  ).toHaveCount(2);
  await page
    .getByRole("combobox", {
      name: "Choisir un utilisateur ou une fonction",
      exact: true,
    })
    .click();
  await page.getByRole("option", { name: /Bruno Lecteur/ }).waitFor();
  await page.screenshot({
    path: resolve(captures, "mode-les-deux.png"),
    animations: "disabled",
  });

  // A member does not open the modeling settings, so cannot change the mode.
  const readerContext = await browser.newContext();
  await readerContext.addCookies([
    { name: "scalengi_session", value: users[1].user.id, url: origin },
  ]);
  const reader = await readerContext.newPage();
  await reader.goto(origin + "/#settings/modeling");
  await expect(
    reader.getByText("Votre rôle d’accès n’ouvre pas cette rubrique.", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    reader.getByRole("radio", { name: /^Utilisateurs/ }),
  ).toHaveCount(0);
  await readerContext.close();
  assert.deepEqual(errors, []);
  console.log(
    "Responsibility mode browser passed: default both, admin setting, functions-only and users-only pickers, kept assignments marked and removable, reader restriction.",
  );
} finally {
  await browser?.close();
  await app.close();
  await database.close();
  if (organization)
    for (const table of [
      "modeling_responsibilities",
      "modeling_responsibility_heads",
      "audit_events",
      "modeling_sessions",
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

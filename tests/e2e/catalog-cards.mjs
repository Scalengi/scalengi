// catalog cards show the name, the description and "Open" only; deletion
// lives in the diagram record for its owner, administrators and catalog managers.
// `LOT84_PHASE=before` with a main build of the interface only captures the former cards.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { createRequire } from "node:module";
import { chromium, expect } from "@playwright/test";
import { createApp } from "../../services/core-api/tests/rust-app.ts";
import { createDatabase } from "../../services/core-api/tests/support/database.ts";
import { FixtureIdentityError } from "../../services/core-api/tests/support/identity.ts";

assert(
  process.env.TEST_DATABASE_URL && process.env.TEST_ADMIN_DATABASE_URL,
  "Disposable PostgreSQL required",
);
const before = process.env.LOT84_PHASE === "before";
const requireService = createRequire(
  new URL("../../services/core-api/package.json", import.meta.url),
);
const pg = requireService("pg");
const database = createDatabase(process.env.TEST_DATABASE_URL);
const admin = new pg.Pool({
  connectionString: process.env.TEST_ADMIN_DATABASE_URL,
});
const person = (name) => ({
  user: {
    id: randomUUID(),
    email: `catalog-cards-${randomUUID()}@scalengi.invalid`,
    displayName: name,
    isActive: true,
  },
  csrfToken: randomUUID(),
  installationProfile: "standard",
});
const administrator = person("Camille Administratrice"),
  owner = person("Lucas Responsable"),
  member = person("Inès Membre");
const people = [administrator, owner, member];
const origin = "http://127.0.0.1:8214";
const identity = {
  async ready() {},
  async session(cookie) {
    const session = people.find(
      (item) => cookie === `scalengi_session=${item.user.id}`,
    );
    if (!session) throw new FixtureIdentityError(401, "UNAUTHORIZED");
    return session;
  },
  async relay() {
    throw new Error("Test-only identity");
  },
};
const app = await createApp(
  {
    WEB_ROOT: resolve(process.env.SCALENGI_BROWSER_WEB_ROOT ?? "apps/web/dist"),
  },
  { database, origin, identity },
);
const captures = resolve("reports/screenshots/catalog-cards");
let organization, browser;
async function request(path, method = "GET", payload, session = administrator) {
  const response = await app.inject({
    url: "/api/v1" + path,
    method,
    headers: {
      cookie: `scalengi_session=${session.user.id}`,
      origin,
      "x-csrf-token": session.csrfToken,
      ...(organization ? { "x-organization-id": organization } : {}),
    },
    ...(payload ? { payload } : {}),
  });
  assert.equal(response.statusCode, 200, `${path}: ${response.body}`);
  return response.json();
}
async function pageFor(session) {
  const context = await browser.newContext({
    viewport: { width: 1366, height: 768 },
    locale: "fr-FR",
  });
  await context.addCookies([
    {
      name: "scalengi_session",
      value: session.user.id,
      url: origin,
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
  const page = await context.newPage();
  page.on("pageerror", (error) => {
    throw error;
  });
  return page;
}
try {
  await database.ready();
  for (const session of people)
    await request("/workspace", "GET", undefined, session);
  organization = (
    await request("/organizations", "POST", {
      name: "Atelier de maintenance",
      metamodel: "empty",
    })
  ).id;
  for (const session of [owner, member])
    await request("/members", "POST", {
      email: session.user.email,
      role: "member",
    });
  const catalog = (
    await request("/catalogs", "POST", { name: "Maintenance", libraryKeys: [] })
  ).id;
  for (const session of [owner, member])
    await request(`/catalogs/${catalog}/permissions`, "POST", {
      userId: session.user.id,
      permission: "create_process",
    });
  const breakdown = (
    await request(
      `/catalogs/${catalog}/processes`,
      "POST",
      {
        name: "Traiter une panne machine",
        description:
          "Du signalement de la panne à la remise en service, avec le diagnostic et la commande des pièces.",
        status: "draft",
      },
      owner,
    )
  ).id;
  // Creating gives a draft; setting it Actif needs Modifier, here the administrator.
  const record = (await request(`/processes/${breakdown}/context`)).process;
  await request(`/catalogs/${catalog}/processes/${breakdown}`, "PUT", {
    name: record.name,
    description: record.description,
    categoryId: record.categoryId,
    status: "active",
    version: record.version,
  });
  await request(`/catalogs/${catalog}/processes`, "POST", {
    name: "Planifier la maintenance préventive",
    description: "Calendrier des interventions par équipement.",
    status: "draft",
  });
  const obsolete = (
    await request(`/catalogs/${catalog}/processes`, "POST", {
      name: "Ancienne gamme de graissage",
      description: "",
      status: "archived",
    })
  ).id;
  // The member may edit the diagram, so its record opens, but is neither its owner nor a manager.
  // Sharing needs Gérer: the administrator shares it.
  await request(`/processes/${breakdown}/permissions`, "POST", {
    userId: member.user.id,
    permission: "edit",
  });
  await app.listen({ host: "127.0.0.1", port: 8214 });
  browser = await chromium.launch({ headless: true });
  await mkdir(captures, { recursive: true });

  const adminPage = await pageFor(administrator);
  await adminPage.goto(`${origin}/#processes?catalogId=${catalog}`);
  const card = adminPage
    .getByRole("article")
    .filter({ hasText: "Traiter une panne machine" });
  await expect(card).toBeVisible();
  if (before) {
    await adminPage.screenshot({
      animations: "disabled",
      path: `${captures}/avant-catalogue.png`,
    });
    await card.locator(".process-card-body").click();
    await adminPage.getByRole("dialog").waitFor();
    await adminPage.screenshot({
      animations: "disabled",
      path: `${captures}/avant-popup.png`,
    });
  } else {
    // 1. Card: name, description and "Open" only.
    await expect(
      card.getByRole("heading", {
        name: "Traiter une panne machine",
        exact: true,
      }),
    ).toBeVisible();
    await expect(
      card.getByText("Du signalement de la panne", { exact: false }),
    ).toBeVisible();
    await expect(card.getByRole("button")).toHaveCount(0);
    await expect(card.getByRole("link")).toHaveCount(1);
    const open = card.getByRole("link", {
      name: "Ouvrir le schéma Traiter une panne machine",
      exact: true,
    });
    await open.focus();
    await expect(open).toBeFocused();
    assert.equal(
      await card.evaluate((e) => getComputedStyle(e).cursor),
      "auto",
      "The card itself is not presented as clickable",
    );
    await adminPage.screenshot({
      animations: "disabled",
      path: `${captures}/apres-catalogue.png`,
    });
    await card.hover();
    await expect(adminPage.getByRole("dialog")).toHaveCount(0);

    // 2–3. Deletion in the diagram record: administrator and owner yes, member no.
    async function record(page) {
      await page.goto(`${origin}/#processes?catalogId=${catalog}`);
      await page
        .getByRole("link", {
          name: "Ouvrir le schéma Traiter une panne machine",
          exact: true,
        })
        .click();
      const actions = page.getByRole("toolbar", {
        name: "Actions du schéma",
        exact: true,
      });
      await actions.waitFor();
      await actions
        .getByRole("button", { name: "Mode édition", exact: true })
        .click();
      await actions.getByRole("button", { name: "Fiche", exact: true }).click();
      await page
        .getByRole("heading", { name: "Fiche du schéma", exact: true })
        .waitFor();
      await expect(
        page.getByLabel("Nom du schéma", { exact: true }),
      ).toHaveValue("Traiter une panne machine");
      await expect(
        page.getByRole("combobox", { name: "Catégorie", exact: true }),
      ).toBeVisible();
    }
    await record(adminPage);
    await expect(
      adminPage.getByRole("button", {
        name: "Supprimer le schéma",
        exact: true,
      }),
    ).toBeVisible();
    await adminPage.screenshot({
      animations: "disabled",
      path: `${captures}/apres-fiche-administrateur.png`,
    });
    const ownerPage = await pageFor(owner);
    await record(ownerPage);
    await expect(
      ownerPage.getByRole("button", {
        name: "Supprimer le schéma",
        exact: true,
      }),
    ).toBeVisible();
    await ownerPage.screenshot({
      animations: "disabled",
      path: `${captures}/apres-fiche-proprietaire.png`,
    });
    const memberPage = await pageFor(member);
    await record(memberPage);
    await expect(
      memberPage.getByRole("button", {
        name: "Supprimer le schéma",
        exact: true,
      }),
    ).toHaveCount(0);
    await memberPage.screenshot({
      animations: "disabled",
      path: `${captures}/apres-fiche-membre.png`,
    });
    // The API refuses the member even without the button.
    const refused = await app.inject({
      url: `/api/v1/catalogs/${catalog}/processes/${breakdown}`,
      method: "DELETE",
      headers: {
        cookie: `scalengi_session=${member.user.id}`,
        origin,
        "x-csrf-token": member.csrfToken,
        "x-organization-id": organization,
      },
    });
    assert.equal(refused.statusCode, 403);

    // Favorite toggle moved into the diagram header.
    const favorite = ownerPage.getByRole("button", {
      name: "Ajouter Traiter une panne machine aux favoris",
      exact: true,
    });
    await favorite.click();
    await expect(
      ownerPage.getByRole("button", {
        name: "Retirer Traiter une panne machine des favoris",
        exact: true,
      }),
    ).toHaveAttribute("aria-pressed", "true");

    // Real deletion by the administrator, with confirmation, back to the catalog.
    await adminPage.goto(
      `${origin}/#modeling/${obsolete}?mode=edit&organizationId=${organization}&returnTo=${encodeURIComponent(`#processes?catalogId=${catalog}`)}`,
    );
    const actions = adminPage.getByRole("toolbar", {
      name: "Actions du schéma",
      exact: true,
    });
    await actions
      .getByRole("button", { name: "Mode édition", exact: true })
      .click();
    await actions.getByRole("button", { name: "Fiche", exact: true }).click();
    await adminPage
      .getByRole("button", { name: "Supprimer le schéma", exact: true })
      .click();
    const confirm = adminPage.getByRole("dialog", {
      name: "Supprimer le schéma ?",
    });
    await expect(
      confirm.getByText("Le schéma « Ancienne gamme de graissage »", {
        exact: false,
      }),
    ).toBeVisible();
    await adminPage.screenshot({
      animations: "disabled",
      path: `${captures}/apres-confirmation.png`,
    });
    await confirm
      .getByRole("button", { name: "Confirmer la suppression", exact: true })
      .click();
    await adminPage
      .getByRole("heading", { name: "Maintenance", exact: true })
      .waitFor();
    await expect(
      adminPage.getByRole("article", { name: "Ancienne gamme de graissage" }),
    ).toHaveCount(0);
    // The count also shows in the category row; check the catalog heading.
    await expect(
      adminPage
        .locator(".explorer-heading")
        .getByText("2 schémas", { exact: true }),
    ).toBeVisible();
  }
  console.log(`${before ? "before" : "after"} recipe passed`);
} finally {
  await browser?.close();
  await app.close();
  if (organization)
    for (const table of [
      "audit_events",
      "favorites",
      "process_permissions",
      "processes",
      "catalog_permissions",
      "catalogs",
      "memberships",
    ])
      await admin
        .query(`DELETE FROM ${table} WHERE org_id=$1`, [organization])
        .catch(() => {});
  if (organization)
    await admin
      .query("DELETE FROM organizations WHERE id=$1", [organization])
      .catch(() => {});
  await admin.end();
  await database.close();
}

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { chromium, expect } from "@playwright/test";
import { createApp } from "../../services/core-api/tests/rust-app.ts";
import { createDatabase } from "../../services/core-api/tests/support/database.ts";
import { FixtureIdentityError } from "../../services/core-api/tests/support/identity.ts";
// Business functions as a tree in Administration › Fonctions. A function is
// dragged onto another to become its child or onto the top-level strip; a refused move
// is undone; the panel's parent choice does the same from the keyboard; deletion is
// confirmed in place, refused for a function with sub-functions, and removes members'
// assignments. Run: python3 scripts/test-workspace.py --function-tree-browser
const pg = createRequire(
  new URL("../../services/core-api/package.json", import.meta.url),
)("pg");
const database = createDatabase(process.env.TEST_DATABASE_URL),
  admin = new pg.Pool({
    connectionString: process.env.TEST_ADMIN_DATABASE_URL,
  });
const users = ["Propriétaire des fonctions", "Membre qualité"].map(
  (displayName) => ({
    user: {
      id: randomUUID(),
      email: `function-tree-${randomUUID()}@scalengi.invalid`,
      displayName,
      isActive: true,
    },
    csrfToken: randomUUID(),
    installationProfile: "standard",
  }),
);
const [owner, member] = users;
const port = Number(process.env.SCALENGI_BROWSER_PORT ?? 8227);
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
        const user = users.find(
          (user) => cookie === `scalengi_session=${user.user.id}`,
        );
        if (!user) throw new FixtureIdentityError(401, "UNAUTHORIZED");
        return user;
      },
    },
  },
);
let organization, browser, page;
async function call(path, method = "GET", payload, user = owner) {
  return app.inject({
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
}
async function request(path, method, payload, user) {
  const response = await call(path, method, payload, user);
  assert.equal(response.statusCode, 200, `${path}: ${response.body}`);
  return response.json();
}
const captures = resolve("reports/screenshots/function-tree");
const parentOf = async (name) => {
  const { roles } = await request("/roles");
  const role = roles.find((r) => r.name === name);
  return roles.find((r) => r.id === role.parentId)?.name ?? null;
};
try {
  await database.ready();
  for (const user of users) await request("/workspace", "GET", undefined, user);
  organization = (
    await request("/organizations", "POST", {
      name: "Fonctions en arbre",
      metamodel: "empty",
    })
  ).id;
  const create = async (name, parentId = null) =>
    (await request("/roles", "POST", { name, parentId })).id;
  const direction = await create("Direction");
  const finance = await create("Finance", direction);
  await create("Comptabilité", finance);
  const quality = await create("Qualité");
  await request("/members", "POST", {
    email: member.user.email,
    role: "member",
    roleIds: [quality],
  });

  // Server rule: a function with sub-functions is not deleted, and says why.
  const refused = await call(`/roles/${direction}`, "DELETE");
  assert.equal(refused.statusCode, 409);
  assert.match(refused.body, /ROLE_HAS_CHILDREN/);

  await mkdir(captures, { recursive: true });
  await app.listen({ host: "127.0.0.1", port });
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
  });
  await context.addCookies([
    {
      name: "scalengi_session",
      value: owner.user.id,
      url: origin,
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
  page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(origin + "/#admin/functions");
  const grid = page.locator(".function-list .data-grid");
  const names = () =>
    grid.locator(".function-cell").evaluateAll((cells) =>
      cells
        .filter((cell) => cell.closest(".ag-row"))
        .map((cell) => ({
          top: cell.closest(".ag-row").getBoundingClientRect().top,
          text:
            "·".repeat(
              Math.round(parseFloat(cell.style.paddingInlineStart || "0") / 20),
            ) + cell.querySelector("strong").textContent,
        }))
        .sort((a, b) => a.top - b.top)
        .map((cell) => cell.text),
    );
  await expect
    .poll(names)
    .toEqual(["Direction", "·Finance", "··Comptabilité", "Qualité"]);
  await page.screenshot({
    path: resolve(captures, "arbre.png"),
    animations: "disabled",
  });

  // Folding hides the branch.
  await page
    .getByRole("button", { name: "Replier Direction", exact: true })
    .click();
  await expect.poll(names).toEqual(["Direction", "Qualité"]);
  await page
    .getByRole("button", { name: "Déplier Direction", exact: true })
    .click();
  await expect.poll(names).toHaveLength(4);

  const row = (name) =>
    grid.locator(".ag-row", {
      has: page.locator(".function-cell strong", {
        hasText: new RegExp(`^${name}$`),
      }),
    });
  const drag = async (name, target) => {
    const handle = row(name).locator(".ag-row-drag");
    const from = await handle.boundingBox();
    const to = await target.boundingBox();
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(from.x + 10, from.y + 10, { steps: 4 });
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, {
      steps: 12,
    });
    await page.mouse.up();
  };

  // Qualité dragged onto Finance becomes its child.
  await drag("Qualité", row("Finance"));
  await expect(page.locator(".function-list [role=status]")).toHaveText(
    "« Qualité » est maintenant sous « Finance ».",
  );
  await expect.poll(() => parentOf("Qualité")).toBe("Finance");
  await expect
    .poll(names)
    .toEqual(["Direction", "·Finance", "··Comptabilité", "··Qualité"]);

  // Comptabilité dragged onto the strip goes to the top level.
  await drag("Comptabilité", page.locator(".function-root-zone"));
  await expect.poll(() => parentOf("Comptabilité")).toBe(null);
  await expect
    .poll(names)
    .toEqual(["Comptabilité", "Direction", "·Finance", "··Qualité"]);

  // A move refused by the server is undone and explained.
  await page.route("**/api/v1/roles/*", (route) =>
    route.request().method() === "PUT"
      ? route.fulfill({
          status: 409,
          contentType: "application/json",
          body: JSON.stringify({
            error: { code: "ROLE_CYCLE" },
            code: "ROLE_CYCLE",
          }),
        })
      : route.fallback(),
  );
  await drag("Comptabilité", row("Qualité"));
  await expect(page.getByRole("alert")).toContainText(
    "« Comptabilité » n’a pas été déplacée.",
  );
  await expect
    .poll(names)
    .toEqual(["Comptabilité", "Direction", "·Finance", "··Qualité"]);
  assert.equal(await parentOf("Comptabilité"), null);
  await page.unroute("**/api/v1/roles/*");

  // Keyboard alternative: the panel's parent choice, indented, without the branch.
  await page
    .getByRole("button", { name: "Modifier Comptabilité", exact: true })
    .click();
  const panel = page.getByRole("complementary", {
    name: "Modifier · Comptabilité",
    exact: true,
  });
  const parent = panel.locator("select[name=parentId]");
  await parent.selectOption({ label: "   Finance" });
  await panel.getByRole("button", { name: "Enregistrer", exact: true }).click();
  await expect.poll(() => parentOf("Comptabilité")).toBe("Finance");
  await expect
    .poll(names)
    .toEqual(["Direction", "·Finance", "··Comptabilité", "··Qualité"]);
  // Finance's own branch is not offered as its parent.
  await page
    .getByRole("button", { name: "Modifier Finance", exact: true })
    .click();
  const financePanel = page.getByRole("complementary", {
    name: "Modifier · Finance",
    exact: true,
  });
  const options = await financePanel
    .locator("select[name=parentId] option")
    .allTextContents();
  assert.deepEqual(
    options.map((o) => o.trim()),
    ["Aucune (premier niveau)", "Direction"],
  );
  await expect(financePanel).toContainText("Cette fonction a 2 sous-fonctions");

  // Delete: refused in the row for a function with sub-functions, confirmed in place.
  await expect(
    page.getByRole("button", { name: "Supprimer Finance", exact: true }),
  ).toBeDisabled();
  await page
    .getByRole("button", { name: "Supprimer Qualité", exact: true })
    .click();
  const qualityPanel = page.getByRole("complementary", {
    name: "Modifier · Qualité",
    exact: true,
  });
  await expect(qualityPanel.getByRole("alert")).toContainText(
    "Les membres qui l’occupent la perdent",
  );
  await expect(grid.locator(".data-grid-active .function-cell")).toHaveText(
    "Qualité",
  );
  await page.screenshot({
    path: resolve(captures, "suppression.png"),
    animations: "disabled",
  });
  await qualityPanel
    .getByRole("button", {
      name: "Confirmer la suppression",
      exact: true,
    })
    .click();
  await expect(qualityPanel).toHaveCount(0);
  await expect.poll(names).toEqual(["Direction", "·Finance", "··Comptabilité"]);
  const { members } = await request("/members");
  assert.deepEqual(members.find((m) => m.id === member.user.id).roleIds, []);
  assert.deepEqual(errors, []);
  console.log(
    "Function tree browser passed: tree with folding, drag onto a function and to the top level, refused move undone, keyboard parent choice, deletion rules.",
  );
} catch (error) {
  await page?.screenshot({ path: resolve(captures, "echec.png") });
  throw error;
} finally {
  await browser?.close();
  await app.close();
  if (organization)
    for (const table of [
      "audit_events",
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
    users.map((u) => u.user.id),
  ]);
  await admin.end();
  await database.close();
}

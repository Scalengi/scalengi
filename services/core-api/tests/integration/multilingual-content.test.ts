/**
 * Names and texts in several languages (ADR 0057): off by default, shown in the reader's
 * language or in the reference, found in any language, and under the same rights, versions
 * and approval as the texts they translate.
 */
import { afterAll, beforeAll, expect, it } from "vitest";
import pg from "pg";
import { randomUUID } from "node:crypto";
import {
  catalogDetailSchema,
  inventoryPageSchema,
  inventoryRepositorySchema,
  processVersionSchema,
  type IdentitySession,
} from "@scalengi/contracts";
import { createApp } from "../rust-app.js";
import { createDatabase } from "../support/database.js";
import { FixtureIdentityError } from "../support/identity.js";
import { circuitBody } from "../support/validation.js";
const url = process.env["TEST_DATABASE_URL"];
const adminUrl = process.env["TEST_ADMIN_DATABASE_URL"];
if (!url || !adminUrl)
  throw new Error(
    "Integration tests require an isolated PostgreSQL installation",
  );
const database = createDatabase(url);
const admin = new pg.Pool({ connectionString: adminUrl });
const users = ["owner", "reader", "validator"].map((name) => ({
  user: {
    id: randomUUID(),
    email: `content-${name}-${randomUUID()}@scalengi.invalid`,
    displayName: `Content ${name}`,
    isActive: true,
  },
  csrfToken: randomUUID(),
  installationProfile: "standard",
})) as IdentitySession[];
const [owner, reader, validator] = users as [
  IdentitySession,
  IdentitySession,
  IdentitySession,
];
const origin = "http://localhost";
const app = await createApp(
  {},
  {
    database,
    origin,
    identity: {
      async ready() {},
      async session(cookie) {
        const value = users.find(
          (u) => cookie === `scalengi_session=${u.user.id}`,
        );
        if (!value) throw new FixtureIdentityError(401, "UNAUTHORIZED");
        return value;
      },
      instanceAdmin: (session) => session.user.id === owner.user.id,
      async relay() {
        throw new Error("No identity relay in this isolated API fixture");
      },
    },
  },
);
let organization = "";
let catalog = "";
function request(
  user: IdentitySession,
  path: string,
  method: "GET" | "POST" | "PUT" | "DELETE" = "GET",
  body?: unknown,
  language?: string,
) {
  return app.inject({
    url: "/api/v1" + path,
    method,
    headers: {
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      cookie: `scalengi_session=${user.user.id}`,
      origin,
      "x-csrf-token": user.csrfToken,
      ...(organization ? { "x-organization-id": organization } : {}),
      ...(language ? { "x-scalengi-content-language": language } : {}),
    },
    ...(body === undefined ? {} : { payload: JSON.stringify(body) }),
  });
}
async function ok(
  user: IdentitySession,
  path: string,
  method: "GET" | "POST" | "PUT" | "DELETE" = "GET",
  body?: unknown,
  language?: string,
) {
  const response = await request(user, path, method, body, language);
  expect(response.statusCode, `${path}: ${response.body}`).toBe(200);
  return response.json();
}
beforeAll(async () => {
  await database.ready();
  for (const user of users)
    expect((await request(user, "/workspace")).statusCode).toBe(200);
  organization = (
    await ok(owner, "/organizations", "POST", {
      metamodel: "empty",
      name: "Multilingual content",
    })
  ).id;
  catalog = (await ok(owner, "/catalogs", "POST", { name: "Processus" })).id;
  const roles = (await ok(owner, "/access-roles")).roles as {
    id: string;
    systemKey: string | null;
  }[];
  const viewer = roles.find((r) => r.systemKey === "viewer")!.id;
  for (const user of [reader, validator]) {
    await ok(owner, "/members", "POST", {
      email: user.user.email,
      role: "member",
      accessRoleId: viewer,
    });
    await ok(owner, `/catalogs/${catalog}/permissions`, "POST", {
      userId: user.user.id,
      roleId: null,
      permission: "view",
    });
  }
});
afterAll(async () => {
  await app.close();
  await database.close();
  const tables = (
    await admin.query(
      "SELECT table_name FROM information_schema.columns WHERE table_schema='public' AND column_name='org_id'",
    )
  ).rows.map((r: { table_name: string }) => r.table_name);
  for (let pass = 0; pass < 6; pass++)
    for (const table of tables)
      await admin
        .query(`DELETE FROM ${table} WHERE org_id=$1`, [organization])
        .catch(() => undefined);
  await admin.query("DELETE FROM organizations WHERE id=$1", [organization]);
  await admin.query("DELETE FROM accounts WHERE id=ANY($1::uuid[])", [
    users.map((u) => u.user.id),
  ]);
  await admin.end();
});

const languages = "/organization/content-languages";
const inventory = randomUUID(),
  crm = randomUUID(),
  mail = randomUUID();
let diagram = "";
type Named = { id: string; name: string };
const update = async (changes: Record<string, unknown>) => {
  const { process: record } = await ok(owner, `/processes/${diagram}/context`);
  return request(owner, `/catalogs/${catalog}/processes/${diagram}`, "PUT", {
    name: record.name,
    description: record.description,
    categoryId: record.categoryId,
    status: record.status,
    version: record.version,
    ...changes,
  });
};
const listed = async (user: IdentitySession, language?: string) =>
  catalogDetailSchema
    .parse(await ok(user, `/catalogs/${catalog}`, "GET", undefined, language))
    .processes.find((p) => p.id === diagram)!;
const objects = async (query = "", language?: string) =>
  inventoryPageSchema.parse(
    await ok(
      owner,
      `/inventories/${inventory}/objects?${query}`,
      "GET",
      undefined,
      language,
    ),
  );

it("is off by default: nothing is returned nor accepted", async () => {
  const { organizations } = await ok(owner, "/workspace");
  expect(
    organizations.find((o: Named) => o.id === organization).contentLanguages,
  ).toMatchObject({ enabled: false, languages: [] });
  diagram = (
    await ok(owner, `/catalogs/${catalog}/processes`, "POST", {
      name: "Achats",
      description: "Du besoin à la facture",
      status: "active",
    })
  ).id;
  const record = await listed(owner, "en");
  expect(record.name).toBe("Achats");
  expect(record).not.toHaveProperty("translations");
  expect(record).not.toHaveProperty("reference");
  const refused = await update({
    translations: { en: { name: "Purchasing" } },
  });
  expect(refused.statusCode).toBe(409);
  expect(refused.json().error).toBe("CONTENT_LANGUAGES_OFF");
});

it("is set by whoever holds the organization settings", async () => {
  const body = { enabled: true, reference: "fr", languages: ["de", "en"] };
  expect((await request(reader, languages, "PUT", body)).statusCode).toBe(403);
  for (const wrong of [
    { ...body, languages: [] },
    { ...body, languages: ["fr", "en"] },
    { ...body, languages: ["en", "en"] },
    { ...body, languages: ["it"] },
  ])
    expect((await request(owner, languages, "PUT", wrong)).statusCode).toBe(
      400,
    );
  expect(await ok(owner, languages, "PUT", body)).toEqual({
    ...body,
    languages: ["en", "de"],
  });
});

it("shows a diagram in the reader's language, else in the reference", async () => {
  const saved = await update({
    translations: {
      en: { name: "Purchasing", description: "From need to invoice" },
      de: { name: "Einkauf", description: "" },
    },
  });
  expect(saved.statusCode, saved.body).toBe(200);
  // A request without a language reads what was entered.
  expect(await listed(reader)).toMatchObject({
    name: "Achats",
    translations: { de: { name: "Einkauf" } },
  });
  expect(await listed(reader)).not.toHaveProperty("reference");
  expect(await listed(reader, "en")).toMatchObject({
    name: "Purchasing",
    description: "From need to invoice",
    reference: { name: "Achats", description: "Du besoin à la facture" },
  });
  expect(await listed(reader, "de")).toMatchObject({
    name: "Einkauf",
    description: "Du besoin à la facture",
  });
  // Spanish is not offered: the reference.
  expect((await listed(reader, "es")).name).toBe("Achats");
  const context = await ok(
    reader,
    `/processes/${diagram}/context`,
    "GET",
    undefined,
    "en",
  );
  expect(context.process.name).toBe("Purchasing");
  // An update that says nothing of the translations keeps them.
  expect((await update({ description: "Texte revu" })).statusCode).toBe(200);
  expect((await listed(reader, "en")).name).toBe("Purchasing");
  expect(
    (await update({ translations: { es: { name: "X" } } })).statusCode,
  ).toBe(400);
});

it("finds a diagram by its name in any language", async () => {
  for (const search of ["achats", "PURCHASING", "einkauf"]) {
    const found = await ok(owner, `/processes?search=${search}`);
    expect(
      found.processes.map((p: Named) => p.id),
      search,
    ).toEqual([diagram]);
    const targets = await ok(
      owner,
      `/processes/${diagram}/link-targets?targetType=process&search=${search}&page=1&limit=10`,
      "GET",
      undefined,
      "en",
    );
    expect(targets.targets.map((t: { label: string }) => t.label)).toEqual([
      "Purchasing",
    ]);
  }
});

it("translates the texts of an inventory object, never its reference", async () => {
  await ok(owner, `/inventories/${inventory}`, "PUT", {
    definition: {
      id: inventory,
      name: "Applications",
      description: "",
      icon: "box",
      color: "#2563eb",
      attributes: [
        {
          id: randomUUID(),
          key: "title",
          label: "Nom",
          type: "text",
          required: true,
        },
        {
          id: randomUUID(),
          key: "summary",
          label: "Résumé",
          type: "long_text",
          required: false,
        },
        {
          id: randomUUID(),
          key: "users",
          label: "Utilisateurs",
          type: "number",
          required: false,
        },
      ],
    },
    expectedVersion: null,
  });
  const path = `/inventories/${inventory}/objects`;
  const saved = await ok(
    owner,
    `${path}/${crm}`,
    "PUT",
    {
      values: { title: "Zone client", summary: "Suivi", users: 12 },
      translations: { en: { title: "Customer area" }, de: { title: " " } },
      expectedVersion: null,
    },
    "en",
  );
  expect(saved.values.title).toBe("Zone client");
  expect(saved.translations).toEqual({ en: { title: "Customer area" } });
  await ok(owner, `${path}/${mail}`, "PUT", {
    values: { title: "Messagerie" },
    expectedVersion: null,
  });
  // A number is not a text to translate.
  expect(
    (
      await request(owner, `${path}/${crm}`, "PUT", {
        values: saved.values,
        translations: { en: { users: "12" } },
        expectedVersion: saved.version,
      })
    ).statusCode,
  ).toBe(400);
  // Saving values alone keeps the translations.
  const again = await ok(owner, `${path}/${crm}`, "PUT", {
    values: { ...saved.values, users: 13 },
    expectedVersion: saved.version,
  });
  expect(again.translations).toEqual({ en: { title: "Customer area" } });
  for (const search of ["zone", "customer"]) {
    const page = await objects(`search=${search}&page=1&limit=10`);
    expect(page.items.map((i) => i.values["title"])).toEqual(["Zone client"]);
    const targets = await ok(
      owner,
      `/processes/${diagram}/link-targets?targetType=inventory&search=${search}&page=1&limit=10`,
      "GET",
      undefined,
      "en",
    );
    expect(targets.targets.map((t: { label: string }) => t.label)).toEqual([
      "Customer area",
    ]);
  }
});

it("sorts and filters a list on what the reader sees", async () => {
  const query = async (body: Record<string, unknown>, language?: string) =>
    inventoryPageSchema
      .parse(
        await ok(
          owner,
          `/inventories/${inventory}/objects/query`,
          "POST",
          { search: "", page: 1, limit: 10, ...body },
          language,
        ),
      )
      .items.map((i) => i.id);
  const sort = [{ field: "title", direction: "desc" }];
  expect(await query({ sort })).toEqual([crm, mail]);
  expect(await query({ sort }, "en")).toEqual([mail, crm]);
  const filters = [{ field: "title", op: "contains", value: "customer" }];
  expect(await query({ filters })).toEqual([]);
  expect(await query({ filters }, "en")).toEqual([crm]);
});

it("exports every language, and leaves out those of a former text", async () => {
  const file = inventoryRepositorySchema.parse(
    await ok(owner, "/inventory/export"),
  );
  expect(file.items.find((i) => i.id === crm)?.translations).toEqual({
    en: { title: "Customer area" },
  });
  expect(file.items.find((i) => i.id === mail)).not.toHaveProperty(
    "translations",
  );
});

it("under a workflow, a reader keeps the translations in force", async () => {
  await ok(owner, `/processes/${diagram}/draft/publish`, "POST", {
    requestId: randomUUID(),
  });
  const circuit = await ok(owner, `/catalogs/${catalog}/validation`);
  await ok(
    owner,
    `/catalogs/${catalog}/validation`,
    "PUT",
    circuitBody({
      revision: circuit.revision,
      steps: [
        {
          name: "Qualité",
          validators: [{ subjectType: "user", subjectId: validator.user.id }],
        },
      ],
      authorCanValidate: true,
    }),
  );
  const renamed = await update({
    translations: { en: { name: "Procurement draft" } },
  });
  expect(renamed.statusCode, renamed.body).toBe(200);
  expect((await listed(owner, "en")).name).toBe("Procurement draft");
  expect((await listed(reader, "en")).name).toBe("Purchasing");
  const context = await ok(
    reader,
    `/processes/${diagram}/context`,
    "GET",
    undefined,
    "en",
  );
  expect(context.process.name).toBe("Purchasing");
  // The draft name is not found by someone who may not read it.
  const search = async (user: IdentitySession) =>
    (await ok(user, "/processes?search=procurement")).total;
  expect(await search(owner)).toBe(1);
  expect(await search(reader)).toBe(0);
  const changes = await ok(owner, `/processes/${diagram}/changes`);
  expect(changes.record).toEqual(["translations"]);
  const { published } = await ok(owner, `/processes/${diagram}/draft`);
  const version = processVersionSchema.parse(
    await ok(
      owner,
      `/processes/${diagram}/history/${published.id}`,
      "GET",
      undefined,
      "en",
    ),
  );
  expect(version.metadata.name).toBe("Purchasing");
  // Restoring the version brings its translations back.
  const draft = await ok(owner, `/processes/${diagram}/draft`);
  const { sessionId } = await ok(
    owner,
    `/processes/${diagram}/document/live/sessions`,
    "POST",
    {},
  );
  const preview = await ok(
    owner,
    `/processes/${diagram}/history/${published.id}/restore-preview`,
  );
  expect(preview.changes.metadata).toEqual(["translations"]);
  await ok(
    owner,
    `/processes/${diagram}/history/${published.id}/restore`,
    "POST",
    {
      requestId: randomUUID(),
      sessionId,
      reason: "Retour",
      documentRevision: draft.documentRevision,
      processVersion: draft.processVersion,
      responsibilityRevision: draft.responsibilityRevision,
      linkRevision: draft.linkRevision,
    },
  );
  expect((await listed(owner, "en")).name).toBe("Purchasing");
});

it("turned off, shows the reference and keeps the translations for later", async () => {
  const body = { reference: "fr", languages: ["en"] };
  await ok(owner, languages, "PUT", { ...body, enabled: false });
  const off = await listed(owner, "en");
  expect(off.name).toBe("Achats");
  expect(off).not.toHaveProperty("translations");
  expect((await objects("search=customer&page=1&limit=10")).total).toBe(0);
  await ok(owner, languages, "PUT", { ...body, enabled: true });
  expect((await listed(owner, "en")).name).toBe("Purchasing");
  // German is no longer offered: neither shown nor found.
  expect((await listed(owner, "de")).name).toBe("Achats");
  expect((await ok(owner, "/processes?search=einkauf")).total).toBe(0);
  const audit = await ok(owner, "/audit-events?limit=50");
  const actions = audit.events.map((e: { action: string }) => e.action);
  expect(actions).toContain("organization.content-languages.updated");
});

it("drops the translations of an attribute that is no longer a text", async () => {
  const page = await objects("search=&page=1&limit=10");
  const item = page.items.find((i) => i.id === crm)!;
  await ok(owner, `/inventories/${inventory}/objects/${crm}`, "PUT", {
    values: { ...item.values, summary: "2026-01-31" },
    translations: { en: { title: "Customer area", summary: "January" } },
    expectedVersion: item.version,
  });
  const { id, name, description, icon, color, attributes } = page.inventory;
  await ok(owner, `/inventories/${inventory}`, "PUT", {
    definition: {
      id,
      name,
      description,
      icon,
      color,
      attributes: attributes.map((a) =>
        a.key === "summary" ? { ...a, type: "date" } : a,
      ),
    },
    expectedVersion: page.inventory.version,
  });
  const after = await objects("search=&page=1&limit=10", "en");
  expect(after.items.find((i) => i.id === crm)?.translations).toEqual({
    en: { title: "Customer area" },
  });
  const file = await ok(owner, "/inventory/export");
  expect(
    file.items.find((i: { id: string }) => i.id === crm).translations,
  ).toEqual({ en: { title: "Customer area" } });
});

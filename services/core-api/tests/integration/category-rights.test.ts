// ADR 0041: rights on one category of a catalogue. "view" shows the catalogue
// with that category and its entries only; "edit" also creates, edits and draws there.
// A catalogue right covers every category; a category right adds to it. Entries without
// a category stay under the catalogue rights; sub-entries follow their parent.
import { beforeAll, afterAll, expect, it } from "vitest";
import pg from "pg";
import { randomUUID } from "node:crypto";
import { createApp } from "../rust-app.js";
import { createDatabase } from "../support/database.js";
import type { IdentitySession } from "@scalengi/contracts";
import { FixtureIdentityError } from "../support/identity.js";
const url = process.env["TEST_DATABASE_URL"];
const adminUrl = process.env["TEST_ADMIN_DATABASE_URL"];
if (!url || !adminUrl)
  throw new Error(
    "Integration tests require an isolated PostgreSQL installation",
  );
const database = createDatabase(url);
const admin = new pg.Pool({ connectionString: adminUrl });
const runtime = new pg.Pool({ connectionString: url });
const users = [
  "owner",
  "reader",
  "editor",
  "additive",
  "stranger",
  "outsider",
].map((name) => ({
  user: {
    id: randomUUID(),
    email: `${name}-${randomUUID()}@scalengi.invalid`,
    displayName: name,
    isActive: true,
  },
  csrfToken: randomUUID(),
  installationProfile: "standard",
})) as IdentitySession[];
const [owner, reader, editor, additive, stranger, outsider] = users as [
  IdentitySession,
  IdentitySession,
  IdentitySession,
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
      async relay() {
        throw new Error("No identity relay in this isolated API fixture");
      },
    },
  },
);
let organization = "",
  foreign = "",
  catalog = "",
  pilotage = "",
  support = "",
  quality = "";
const entries: Record<string, string> = {};
async function request(
  user: IdentitySession,
  path: string,
  method: "GET" | "POST" | "PUT" | "DELETE" = "GET",
  body?: unknown,
  org = organization,
) {
  return app.inject({
    url: "/api/v1" + path,
    method,
    headers: {
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      cookie: `scalengi_session=${user.user.id}`,
      origin,
      "x-csrf-token": user.csrfToken,
      ...(org ? { "x-organization-id": org } : {}),
    },
    ...(body === undefined ? {} : { payload: JSON.stringify(body) }),
  });
}
const create = (
  user: IdentitySession,
  name: string,
  extra: Record<string, unknown> = {},
) =>
  request(user, `/catalogs/${catalog}/processes`, "POST", {
    name,
    description: "",
    ...extra,
  });
const grant = (
  user: IdentitySession,
  categoryId: string,
  subject: { userId?: string; roleId?: string },
  permission: "view" | "edit",
) =>
  request(user, `/catalogs/${catalog}/category-permissions`, "POST", {
    categoryId,
    userId: subject.userId ?? null,
    roleId: subject.roleId ?? null,
    permission,
  });
type Detail = {
  catalog: { permission: string; creatableCategoryIds: string[] };
  categories: { id: string }[];
  processes: { id: string; name: string; version: number; status: string }[];
  categoryPermissions: {
    id: string;
    categoryId: string;
    label: string;
    permission: string;
  }[];
};
async function detail(user: IdentitySession): Promise<Detail> {
  const response = await request(user, `/catalogs/${catalog}`);
  expect(response.statusCode).toBe(200);
  return response.json();
}
const names = (d: Detail) => d.processes.map((p) => p.name).sort();
async function listed(user: IdentitySession) {
  const response = await request(user, "/catalogs");
  expect(response.statusCode).toBe(200);
  const body = response.json();
  const list = (Array.isArray(body) ? body : body.catalogs) as {
    id: string;
  }[];
  return list.some((c) => c.id === catalog);
}
beforeAll(async () => {
  await database.ready();
  for (const user of users)
    expect(
      (await request(user, "/workspace", "GET", undefined, "")).statusCode,
    ).toBe(200);
  organization = (
    await request(
      owner,
      "/organizations",
      "POST",
      { metamodel: "empty", name: "Droits par catégorie" },
      "",
    )
  ).json().id;
  foreign = (
    await request(
      outsider,
      "/organizations",
      "POST",
      { metamodel: "empty", name: "Ailleurs" },
      "",
    )
  ).json().id;
  for (const user of [reader, editor, additive, stranger])
    await admin.query("INSERT INTO memberships VALUES($1,$2,'member')", [
      organization,
      user.user.id,
    ]);
  catalog = (
    await request(owner, "/catalogs", "POST", { name: "Processus" })
  ).json().id;
  pilotage = (
    await request(owner, `/catalogs/${catalog}/categories`, "POST", {
      name: "Pilotage",
      description: "",
    })
  ).json().id;
  support = (
    await request(owner, `/catalogs/${catalog}/categories`, "POST", {
      name: "Support",
      description: "",
    })
  ).json().id;
  for (const [key, extra] of [
    ["Piloter", { categoryId: pilotage, diagram: false }],
    ["Acheter", { categoryId: support }],
    ["Divers", {}],
  ] as const) {
    // Readers see Actif entries, not Brouillon ones.
    const response = await create(owner, key, { ...extra, status: "active" });
    expect(response.statusCode).toBe(200);
    entries[key] = response.json().id;
  }
  const child = await create(owner, "Planifier", {
    parentId: entries["Piloter"],
    status: "active",
  });
  expect(child.statusCode).toBe(200);
  entries["Planifier"] = child.json().id;
  quality = (await request(owner, "/roles", "POST", { name: "Qualité" })).json()
    .id;
  await admin.query(
    "INSERT INTO role_members(org_id,user_id,role_id) VALUES($1,$2,$3)",
    [organization, editor.user.id, quality],
  );
}, 20000);
afterAll(async () => {
  await app.close();
  await database.close();
  await runtime.end();
  await admin.query(
    "UPDATE processes SET parent_id=NULL WHERE org_id=ANY($1::uuid[])",
    [[organization, foreign]],
  );
  for (const table of [
    "audit_events",
    "favorites",
    "modeling_documents",
    "processes",
    "category_permissions",
    "catalog_permissions",
    "categories",
    "catalogs",
    "role_members",
    "business_roles",
    "memberships",
    "organizations",
  ])
    await admin.query(
      `DELETE FROM ${table} WHERE ${table === "organizations" ? "id" : "org_id"} = ANY($1::uuid[])`,
      [[organization, foreign].filter(Boolean)],
    );
  await admin.query("DELETE FROM accounts WHERE id=ANY($1::uuid[])", [
    users.map((u) => u.user.id),
  ]);
  await admin.end();
});

it("reserves a category: without rights, a member sees nothing", async () => {
  expect(
    (await grant(owner, pilotage, { roleId: quality }, "edit")).statusCode,
  ).toBe(200);
  expect(await listed(stranger)).toBe(false);
  expect((await request(stranger, `/catalogs/${catalog}`)).statusCode).toBe(
    403,
  );
  expect(
    (await request(stranger, `/processes/${entries["Piloter"]}/context`))
      .statusCode,
  ).not.toBe(200);
});

it("only catalogue managers manage category rights, inside their catalogue", async () => {
  expect(
    (await grant(editor, pilotage, { userId: reader.user.id }, "view"))
      .statusCode,
  ).toBe(403);
  // A category of another catalogue is not found.
  const other = (
    await request(owner, "/catalogs", "POST", { name: "Autre" })
  ).json().id;
  const elsewhere = (
    await request(owner, `/catalogs/${other}/categories`, "POST", {
      name: "Ailleurs",
      description: "",
    })
  ).json().id;
  expect(
    (await grant(owner, elsewhere, { userId: reader.user.id }, "view"))
      .statusCode,
  ).toBe(404);
  // Another organization never reaches this catalogue.
  expect(
    (
      await request(
        outsider,
        `/catalogs/${catalog}/category-permissions`,
        "POST",
        {
          categoryId: pilotage,
          userId: outsider.user.id,
          roleId: null,
          permission: "edit",
        },
        foreign,
      )
    ).statusCode,
  ).toBe(404);
  await request(owner, `/catalogs/${other}`, "DELETE");
});

it("view: the catalogue shows that category and its branch only, read only", async () => {
  expect(
    (await grant(owner, pilotage, { userId: reader.user.id }, "view"))
      .statusCode,
  ).toBe(200);
  expect(await listed(reader)).toBe(true);
  const seen = await detail(reader);
  expect(seen.catalog.permission).toBe("view");
  expect(seen.catalog.creatableCategoryIds).toEqual([]);
  expect(seen.categories.map((c) => c.id)).toEqual([pilotage]);
  expect(names(seen)).toEqual(["Piloter", "Planifier"]);
  expect(seen.categoryPermissions).toEqual([]);
  const context = await request(
    reader,
    `/processes/${entries["Planifier"]}/context`,
  );
  expect(context.statusCode).toBe(200);
  expect(context.json().editable).toBe(false);
  expect(
    (await request(reader, `/processes/${entries["Acheter"]}/context`))
      .statusCode,
  ).not.toBe(200);
  expect(
    (await create(reader, "Non", { categoryId: pilotage })).statusCode,
  ).toBe(403);
  // Search and home indicators follow the same rights (diagrams only on the home).
  const search = await request(reader, `/processes?catalogId=${catalog}`);
  expect(search.statusCode).toBe(200);
  expect(
    (search.json().processes as { name: string }[]).map((p) => p.name).sort(),
  ).toEqual(["Piloter", "Planifier"]);
  const overview = await request(reader, "/overview");
  expect(overview.json().processCount).toBe(1);
});

it("edit: a function creates, edits and draws in its category, nowhere else", async () => {
  const seen = await detail(editor);
  expect(seen.catalog.permission).toBe("view");
  expect(seen.catalog.creatableCategoryIds).toEqual([pilotage]);
  const made = await create(editor, "Budgéter", {
    categoryId: pilotage,
    diagram: false,
  });
  expect(made.statusCode).toBe(200);
  entries["Budgéter"] = made.json().id;
  const drawn = await create(editor, "Mesurer", {
    parentId: entries["Piloter"],
  });
  expect(drawn.statusCode).toBe(200);
  expect(
    (await create(editor, "Non", { categoryId: support })).statusCode,
  ).toBe(403);
  expect((await create(editor, "Non")).statusCode).toBe(403);
  expect(
    (await create(editor, "Non", { parentId: entries["Acheter"] })).statusCode,
  ).not.toBe(200);
  // An entry without a diagram gets one; the diagram is editable.
  expect(
    (await request(editor, `/processes/${entries["Piloter"]}/diagram`, "POST"))
      .statusCode,
  ).toBe(200);
  const context = await request(
    editor,
    `/processes/${entries["Piloter"]}/context`,
  );
  expect(context.json().editable).toBe(true);
  const piloter = (await detail(editor)).processes.find(
    (p) => p.id === entries["Piloter"],
  )!;
  const renamed = await request(
    editor,
    `/catalogs/${catalog}/processes/${piloter.id}`,
    "PUT",
    {
      name: "Piloter l’entreprise",
      description: "",
      categoryId: pilotage,
      status: piloter.status,
      version: piloter.version,
    },
  );
  expect(renamed.statusCode).toBe(200);
  // Catalogue management stays with the catalogue managers.
  expect(
    (
      await request(editor, `/catalogs/${catalog}/categories`, "POST", {
        name: "Non",
        description: "",
      })
    ).statusCode,
  ).toBe(403);
});

it("moving to another category needs a right on both", async () => {
  const entry = (await detail(editor)).processes.find(
    (p) => p.id === entries["Budgéter"],
  )!;
  const move = (version: number) =>
    request(editor, `/catalogs/${catalog}/processes/${entry.id}`, "PUT", {
      name: "Budgéter",
      description: "",
      categoryId: support,
      status: entry.status,
      version,
    });
  expect((await move(entry.version)).statusCode).toBe(403);
  // Under a parent of a category the editor cannot write, refused too.
  expect(
    (
      await request(
        editor,
        `/catalogs/${catalog}/processes/${entry.id}/placement`,
        "PUT",
        {
          parentId: entries["Acheter"],
          childrenTitle: null,
        },
      )
    ).statusCode,
  ).not.toBe(200);
  expect(
    (await grant(owner, support, { userId: editor.user.id }, "edit"))
      .statusCode,
  ).toBe(200);
  expect((await move(entry.version)).statusCode).toBe(200);
  // Read only on the source: the entry cannot leave it.
  const acheter = (await detail(reader)).processes.find(
    (p) => p.id === entries["Acheter"],
  );
  expect(acheter).toBeUndefined();
  expect(
    (await grant(owner, support, { userId: reader.user.id }, "view"))
      .statusCode,
  ).toBe(200);
  const source = (await detail(reader)).processes.find(
    (p) => p.id === entries["Acheter"],
  )!;
  expect(
    (
      await request(
        reader,
        `/catalogs/${catalog}/processes/${source.id}`,
        "PUT",
        {
          name: "Acheter",
          description: "",
          categoryId: pilotage,
          status: source.status,
          version: source.version,
        },
      )
    ).statusCode,
  ).toBe(403);
});

it("adds a category right to a catalogue right", async () => {
  expect(
    (
      await request(owner, `/catalogs/${catalog}/permissions`, "POST", {
        userId: additive.user.id,
        roleId: null,
        permission: "view",
      })
    ).statusCode,
  ).toBe(200);
  const before = await detail(additive);
  expect(before.categories).toHaveLength(2);
  expect(names(before)).toContain("Divers");
  expect(
    (await create(additive, "Non", { categoryId: support })).statusCode,
  ).toBe(403);
  expect(
    (await grant(owner, support, { userId: additive.user.id }, "edit"))
      .statusCode,
  ).toBe(200);
  const after = await detail(additive);
  expect(after.catalog.creatableCategoryIds).toEqual([support]);
  expect(
    (await create(additive, "Payer", { categoryId: support })).statusCode,
  ).toBe(200);
  expect(
    (await create(additive, "Non", { categoryId: pilotage })).statusCode,
  ).toBe(403);
  expect((await create(additive, "Non")).statusCode).toBe(403);
});

it("lists, audits and revokes category rights", async () => {
  const managed = await detail(owner);
  const forReader = managed.categoryPermissions.find(
    (p) => p.categoryId === pilotage && p.label === "reader",
  );
  expect(forReader?.permission).toBe("view");
  expect(managed.categoryPermissions.some((p) => p.label === "Qualité")).toBe(
    true,
  );
  const audit = await admin.query(
    "SELECT action,details FROM audit_events WHERE org_id=$1 AND action LIKE 'category.permission.%' ORDER BY id",
    [organization],
  );
  expect(audit.rows[0]).toMatchObject({
    action: "category.permission.saved",
    details: { category: "Pilotage", level: "edit", subject: "Qualité" },
  });
  for (const p of managed.categoryPermissions.filter(
    (p) => p.label === "reader",
  ))
    expect(
      (
        await request(
          owner,
          `/catalogs/${catalog}/category-permissions/${p.id}`,
          "DELETE",
        )
      ).statusCode,
    ).toBe(200);
  expect(await listed(reader)).toBe(false);
  expect((await request(reader, `/catalogs/${catalog}`)).statusCode).toBe(403);
  const removed = await admin.query(
    "SELECT count(*)::int AS n FROM audit_events WHERE org_id=$1 AND action='category.permission.removed'",
    [organization],
  );
  expect(removed.rows[0].n).toBe(2);
});

it("forces RLS on category rights", async () => {
  const client = await runtime.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      "SELECT set_config('app.org_id',$1,true),set_config('app.user_id',$2,true)",
      [foreign, outsider.user.id],
    );
    expect(
      (await client.query("SELECT * FROM category_permissions")).rowCount,
    ).toBe(0);
    await client.query("ROLLBACK");
  } finally {
    client.release();
  }
  const forced = await admin.query(
    "SELECT relrowsecurity AND relforcerowsecurity AS forced FROM pg_class WHERE relname='category_permissions'",
  );
  expect(forced.rows[0].forced).toBe(true);
});

it("lists the same readable diagrams as the per-diagram check", async () => {
  // scalengi_readable_processes repeats scalengi_can_read_process for a whole
  // organization at once: compare them for every member and diagram of this suite.
  const differences = await admin.query(
    `WITH readable AS MATERIALIZED (
       SELECT m.user_id, r AS id FROM memberships m,
         scalengi_readable_processes(m.org_id, m.user_id) r WHERE m.org_id = $1)
     SELECT m.user_id, p.id FROM memberships m
     JOIN processes p ON p.org_id = m.org_id
     WHERE m.org_id = $1
       AND scalengi_can_read_process(p.org_id, p.id, m.user_id) IS DISTINCT FROM
           EXISTS(SELECT 1 FROM readable x WHERE x.user_id = m.user_id AND x.id = p.id)`,
    [organization],
  );
  expect(differences.rows).toEqual([]);
  const compared = await admin.query(
    "SELECT count(*)::int AS n FROM memberships m JOIN processes p ON p.org_id = m.org_id WHERE m.org_id = $1",
    [organization],
  );
  expect(compared.rows[0].n).toBeGreaterThan(0);
});

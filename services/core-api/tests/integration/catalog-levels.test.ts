// Catalog rows (category order), diagram levels (parent in the same catalog,
// no cycle) and the custom title of a sub-diagram band.
// Five levels (APQC-style hierarchy), explicit sibling order behind the hierarchy
// numbers, creation directly under a parent and the catalog's numbering switch.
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
const users = ["owner", "outsider", "reader"].map((name) => ({
  user: {
    id: randomUUID(),
    email: `${name}-${randomUUID()}@scalengi.invalid`,
    displayName: name,
    isActive: true,
  },
  csrfToken: randomUUID(),
  installationProfile: "standard",
})) as IdentitySession[];
const owner = users[0]!,
  outsider = users[1]!,
  reader = users[2]!;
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
let organization = "",
  foreign = "",
  catalog = "",
  other = "";
const categories: string[] = [];
const diagrams: Record<string, string> = {};
async function detail() {
  const response = await request(owner, `/catalogs/${catalog}`);
  expect(response.statusCode).toBe(200);
  return response.json();
}
function find(body: { processes: { id: string }[] }, key: string) {
  return body.processes.find((p) => p.id === diagrams[key]) as unknown as {
    parentId: string | null;
    categoryId: string | null;
    childrenTitle: string | null;
    version: number;
    position: number;
  };
}
const place = (
  key: string,
  parent: string | null,
  title: string | null = null,
) =>
  request(
    owner,
    `/catalogs/${catalog}/processes/${diagrams[key]}/placement`,
    "PUT",
    { parentId: parent && (diagrams[parent] ?? parent), childrenTitle: title },
  );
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
      { metamodel: "empty", name: "Niveaux" },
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
  await admin.query("INSERT INTO memberships VALUES($1,$2,'member')", [
    organization,
    reader.user.id,
  ]);
}, 15000);
afterAll(async () => {
  await app.close();
  await database.close();
  await admin.query(
    "UPDATE processes SET parent_id=NULL WHERE org_id=ANY($1::uuid[])",
    [[organization, foreign]],
  );
  for (const table of [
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
      `DELETE FROM ${table} WHERE ${table === "organizations" ? "id" : "org_id"} = ANY($1::uuid[])`,
      [[organization, foreign].filter(Boolean)],
    );
  await admin.query("DELETE FROM accounts WHERE id=ANY($1::uuid[])", [
    users.map((u) => u.user.id),
  ]);
  await admin.end();
});
it("stores level names and the band title of a catalog", async () => {
  const created = await request(owner, "/catalogs", "POST", {
    name: "Direction commerciale",
    levelLabels: [
      "Catégorie",
      "Groupe de processus",
      "Processus",
      "Activité",
      "Tâche",
    ],
    childrenTitle: "Étapes de {parent}",
    showNumbering: true,
  });
  expect(created.statusCode).toBe(200);
  catalog = created.json().id;
  other = (
    await request(owner, "/catalogs", "POST", { name: "Industrie" })
  ).json().id;
  const { catalog: saved } = await detail();
  expect(saved.levelLabels).toHaveLength(5);
  expect(saved.childrenTitle).toBe("Étapes de {parent}");
  expect(saved.showNumbering).toBe(true);
  // A catalog created without the switch hides the numbers.
  expect(
    (await request(owner, `/catalogs/${other}`)).json().catalog.showNumbering,
  ).toBe(false);
  const updated = await request(owner, `/catalogs/${catalog}`, "PUT", {
    name: saved.name,
    description: saved.description,
    icon: saved.icon,
    libraryKeys: saved.libraryKeys,
    levelLabels: ["Domaine", "Application"],
    childrenTitle: null,
    version: saved.version,
  });
  expect(updated.statusCode).toBe(200);
  const after = (await detail()).catalog;
  expect(after.levelLabels).toEqual(["Domaine", "Application"]);
  expect(after.childrenTitle).toBeNull();
  // Omitted by the update, the switch goes back to its default.
  expect(after.showNumbering).toBe(false);
  // Six names is one level too many.
  expect(
    (
      await request(owner, "/catalogs", "POST", {
        name: "Trop profond",
        levelLabels: ["1", "2", "3", "4", "5", "6"],
      })
    ).statusCode,
  ).toBe(400);
});
it("orders categories for the rows of the catalog page", async () => {
  for (const name of ["Vendre", "Produire", "Livrer"])
    categories.push(
      (
        await request(owner, `/catalogs/${catalog}/categories`, "POST", {
          name,
        })
      ).json().id,
    );
  expect(
    (await detail()).categories.map((c: { position: number }) => c.position),
  ).toEqual([0, 1, 2]);
  const order = [categories[2]!, categories[0]!, categories[1]!];
  expect(
    (
      await request(owner, `/catalogs/${catalog}/category-order`, "PUT", {
        ids: order,
      })
    ).statusCode,
  ).toBe(200);
  expect((await detail()).categories.map((c: { id: string }) => c.id)).toEqual(
    order,
  );
  expect(
    (
      await request(owner, `/catalogs/${catalog}/category-order`, "PUT", {
        ids: [order[0], order[0]],
      })
    ).statusCode,
  ).toBe(400);
  // Another organization cannot reorder them.
  expect(
    (
      await request(
        outsider,
        `/catalogs/${catalog}/category-order`,
        "PUT",
        { ids: order },
        foreign,
      )
    ).statusCode,
  ).toBe(404);
});
it("places diagrams under a parent, at most five levels deep, without cycles", async () => {
  for (const key of ["a", "b", "c", "d", "e", "f"])
    diagrams[key] = (
      await request(owner, `/catalogs/${catalog}/processes`, "POST", {
        name: `Schéma ${key}`,
        categoryId: key === "a" ? categories[0] : categories[1],
      })
    ).json().id;
  diagrams["x"] = (
    await request(owner, `/catalogs/${other}/processes`, "POST", {
      name: "Ailleurs",
    })
  ).json().id;
  expect((await place("b", "a", "Les étapes du devis")).statusCode).toBe(200);
  expect((await place("c", "b")).statusCode).toBe(200);
  expect((await place("d", "c")).statusCode).toBe(200);
  let body = await detail();
  // A child follows its parent's category; the band title is stored on the parent.
  expect(find(body, "b")).toMatchObject({
    parentId: diagrams["a"],
    categoryId: categories[0],
    childrenTitle: "Les étapes du devis",
  });
  expect(find(body, "d").categoryId).toBe(categories[0]);
  // The fifth level (a task) is accepted, a sixth and a cycle are refused.
  expect((await place("e", "d")).statusCode).toBe(200);
  const tooDeep = await place("f", "e");
  expect(tooDeep.statusCode).toBe(409);
  expect(tooDeep.json().error).toBe("PROCESS_PARENT_TOO_DEEP");
  expect((await place("a", "e")).statusCode).toBe(409);
  expect((await place("a", "a")).statusCode).toBe(409);
  // Moving the four-level branch b → c → d → e under a depth-2 parent would make six.
  expect((await place("f", "a")).statusCode).toBe(200);
  expect((await place("b", "f")).statusCode).toBe(409);
  // A parent in another catalog is not found.
  expect((await place("f", "x")).statusCode).toBe(404);
  // Another organization cannot place anything.
  expect(
    (
      await request(
        outsider,
        `/catalogs/${catalog}/processes/${diagrams["f"]}/placement`,
        "PUT",
        { parentId: null, childrenTitle: null },
        foreign,
      )
    ).statusCode,
  ).toBe(404);
  body = await detail();
  expect(find(body, "a").parentId).toBeNull();
  expect(find(body, "e").parentId).toBe(diagrams["d"]);
  expect(find(body, "f").parentId).toBe(diagrams["a"]);
  // A diagram given a new parent goes last among its siblings: b, then f.
  expect(find(body, "f").position).toBeGreaterThan(find(body, "b").position);
});
it("keeps a branch in its parent's category and shows the parent in searches", async () => {
  const a = find(await detail(), "a");
  const updated = await request(
    owner,
    `/catalogs/${catalog}/processes/${diagrams["a"]}`,
    "PUT",
    {
      name: "Schéma a",
      description: "",
      categoryId: categories[2],
      status: "draft",
      version: a.version,
    },
  );
  expect(updated.statusCode).toBe(200);
  let body = await detail();
  for (const key of ["a", "b", "c", "d", "e", "f"])
    expect(find(body, key).categoryId).toBe(categories[2]);
  // A child's own category change is overridden by its parent.
  const b = find(body, "b");
  await request(
    owner,
    `/catalogs/${catalog}/processes/${diagrams["b"]}`,
    "PUT",
    {
      name: "Schéma b",
      description: "",
      categoryId: categories[1],
      status: "draft",
      version: b.version,
    },
  );
  body = await detail();
  expect(find(body, "b").categoryId).toBe(categories[2]);
  const search = await request(
    owner,
    `/processes?catalogId=${catalog}&search=${encodeURIComponent("Schéma c")}`,
  );
  expect(search.statusCode).toBe(200);
  expect(search.json().processes[0]).toMatchObject({
    parentId: diagrams["b"],
    parentName: "Schéma b",
  });
});
it("lifts children one level when their parent is deleted", async () => {
  expect(
    (
      await request(
        owner,
        `/catalogs/${catalog}/processes/${diagrams["b"]}`,
        "DELETE",
      )
    ).statusCode,
  ).toBe(200);
  const body = await detail();
  expect(find(body, "c").parentId).toBe(diagrams["a"]);
  expect(find(body, "d").parentId).toBe(diagrams["c"]);
  // Back to the top, and the band title can be cleared.
  expect((await place("e", null)).statusCode).toBe(200);
  const e = find(await detail(), "e");
  expect(e.parentId).toBeNull();
  expect(e.childrenTitle).toBeNull();
});
const move = (user: IdentitySession, key: string, index: number) =>
  request(
    user,
    `/catalogs/${catalog}/processes/${diagrams[key]}/position`,
    "PUT",
    { index },
  );
/** Children of a diagram in their numbering order, as keys of `diagrams`. */
async function order(parent: string) {
  const keys = Object.fromEntries(
    Object.entries(diagrams).map(([k, v]) => [v, k]),
  );
  return (
    (await detail()).processes as {
      id: string;
      parentId: string | null;
      position: number;
      name: string;
    }[]
  )
    .filter((p) => p.parentId === diagrams[parent])
    .sort((x, y) => x.position - y.position || x.name.localeCompare(y.name))
    .map((p) => keys[p.id]);
}
it("creates a sub-diagram directly under its parent, last of its siblings", async () => {
  const before = (await detail()).processes.length;
  for (const key of ["s1", "s2"]) {
    const created = await request(
      owner,
      `/catalogs/${catalog}/processes`,
      "POST",
      {
        name: `Sous ${key}`,
        categoryId: categories[0],
        parentId: diagrams["a"],
      },
    );
    expect(created.statusCode).toBe(200);
    diagrams[key] = created.json().id;
  }
  const body = await detail();
  // The category asked for gives way to the parent's.
  expect(find(body, "s1")).toMatchObject({
    parentId: diagrams["a"],
    categoryId: categories[2],
  });
  expect((await order("a")).slice(-2)).toEqual(["s1", "s2"]);
  // A parent of another catalog is refused and nothing is created.
  expect(
    (
      await request(owner, `/catalogs/${catalog}/processes`, "POST", {
        name: "Orphelin",
        parentId: diagrams["x"],
      })
    ).statusCode,
  ).toBe(404);
  // a → c → d → e: a task may be created at the fifth level, not below it.
  expect((await place("e", "d")).statusCode).toBe(200);
  const task = await request(owner, `/catalogs/${catalog}/processes`, "POST", {
    name: "Tâche",
    parentId: diagrams["e"],
  });
  expect(task.statusCode).toBe(200);
  diagrams["t"] = task.json().id;
  expect(
    (
      await request(owner, `/catalogs/${catalog}/processes`, "POST", {
        name: "Sixième",
        parentId: diagrams["t"],
      })
    ).statusCode,
  ).toBe(409);
  expect((await detail()).processes.length).toBe(before + 3);
});
it("reorders siblings for the hierarchy numbers, with the edit right only", async () => {
  const start = await order("a");
  expect(start).toEqual(["c", "f", "s1", "s2"]);
  expect((await move(owner, "s2", 0)).statusCode).toBe(200);
  expect(await order("a")).toEqual(["s2", "c", "f", "s1"]);
  expect((await move(owner, "c", 3)).statusCode).toBe(200);
  expect(await order("a")).toEqual(["s2", "f", "s1", "c"]);
  // Beyond the last sibling, the diagram goes last.
  expect((await move(owner, "s2", 1000)).statusCode).toBe(200);
  expect(await order("a")).toEqual(["f", "s1", "c", "s2"]);
  // Positions are renumbered from 0.
  const positions = (await detail()).processes
    .filter((p: { parentId: string | null }) => p.parentId === diagrams["a"])
    .map((p: { position: number }) => p.position)
    .sort();
  expect(positions).toEqual([0, 1, 2, 3]);
  // Top diagrams are ordered within their category row only.
  for (const key of ["r1", "r2"])
    diagrams[key] = (
      await request(owner, `/catalogs/${catalog}/processes`, "POST", {
        name: `Racine ${key}`,
        categoryId: categories[0],
      })
    ).json().id;
  let roots = await detail();
  expect([find(roots, "r1").position, find(roots, "r2").position]).toEqual([
    0, 1,
  ]);
  const aPosition = find(roots, "a").position;
  expect((await move(owner, "r2", 0)).statusCode).toBe(200);
  roots = await detail();
  expect([find(roots, "r2").position, find(roots, "r1").position]).toEqual([
    0, 1,
  ]);
  expect(find(roots, "a").position).toBe(aPosition);
  // A reader of the catalog sees the order but cannot change it.
  expect(
    (
      await request(owner, `/catalogs/${catalog}/permissions`, "POST", {
        userId: reader.user.id,
        permission: "view",
      })
    ).statusCode,
  ).toBe(200);
  const read = await request(reader, `/catalogs/${catalog}`);
  expect(read.statusCode).toBe(200);
  expect(
    read.json().processes.every((p: { position: number }) => p.position >= 0),
  ).toBe(true);
  expect((await move(reader, "f", 3)).statusCode).toBe(403);
  // Another organization does not find the diagram; an invalid rank is refused.
  expect(
    (
      await request(
        outsider,
        `/catalogs/${catalog}/processes/${diagrams["f"]}/position`,
        "PUT",
        { index: 0 },
        foreign,
      )
    ).statusCode,
  ).toBe(404);
  expect((await move(owner, "f", -1)).statusCode).toBe(400);
  expect(await order("a")).toEqual(["f", "s1", "c", "s2"]);
});

import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { writeFile } from "node:fs/promises";
import { cpus, arch, platform } from "node:os";
import { createApp } from "../rust-app.ts";
import { createDatabase } from "../support/database.ts";
import { FixtureIdentityError } from "../support/identity.ts";
const pg = createRequire(new URL("../../package.json", import.meta.url))("pg");
const db = createDatabase(process.env.TEST_DATABASE_URL),
  admin = new pg.Pool({
    connectionString: process.env.TEST_ADMIN_DATABASE_URL,
  });
const u = {
  user: {
    id: randomUUID(),
    email: `benchmark-${randomUUID()}@scalengi.invalid`,
    displayName: "Benchmark fictif",
    isActive: true,
  },
  csrfToken: randomUUID(),
  installationProfile: "standard",
};
const app = await createApp(
  {},
  {
    database: db,
    origin: "http://localhost",
    identity: {
      async session(c) {
        if (c !== `scalengi_session=${u.user.id}`)
          throw new FixtureIdentityError(401, "UNAUTHORIZED");
        return u;
      },
    },
  },
);
let org, processId;
async function req(path, method = "GET", payload) {
  const r = await app.inject({
    url: "/api/v1" + path,
    method,
    headers: {
      cookie: `scalengi_session=${u.user.id}`,
      origin: "http://localhost",
      "x-csrf-token": u.csrfToken,
      ...(org ? { "x-organization-id": org } : {}),
    },
    ...(payload === undefined ? {} : { payload }),
  });
  if (r.statusCode !== 200)
    throw new Error(`${path}: ${r.statusCode} ${r.body}`);
  return r;
}
const results = {
  date: "2026-10-19",
  hardware: {
    platform: platform(),
    arch: arch(),
    cpu: cpus()[0]?.model,
    logicalCpus: cpus().length,
  },
  scope:
    "Disposable PostgreSQL, native Rust HTTP, runtime role/RLS, one client, synthetic payloads; empirical small sample, not a production capacity claim",
  samples: [],
};
try {
  await req("/workspace");
  org = (
    await req("/organizations", "POST", {
      name: "Benchmark feedback",
      metamodel: "empty",
    })
  ).json().id;
  const catalog = (
    await req("/catalogs", "POST", {
      name: "Benchmark",
      description: "",
      icon: "Folder",
      libraryKeys: ["diagram"],
    })
  ).json().id;
  processId = (
    await req(`/catalogs/${catalog}/processes`, "POST", {
      name: "Benchmark",
      description: "",
      status: "draft",
      categoryId: null,
    })
  ).json().id;
  let current = 0;
  for (const count of [1000, 10000]) {
    const sql = await admin.connect();
    try {
      await sql.query("BEGIN");
      await sql.query(
        "INSERT INTO feedback_threads(org_id,id,process_id) SELECT $1,gen_random_uuid(),$2 FROM generate_series(1,$3::integer)",
        [org, processId, count - current],
      );
      await sql.query(
        "INSERT INTO feedback_messages(org_id,id,thread_id,process_id,author_id,author_name,content,fingerprint) SELECT f.org_id,f.id,f.id,f.process_id,$3,'Synthétique','Un commentaire de recette',repeat('a',64) FROM feedback_threads f WHERE f.org_id=$1 AND f.process_id=$2 AND NOT EXISTS(SELECT 1 FROM feedback_messages m WHERE m.org_id=f.org_id AND m.id=f.id)",
        [org, processId, u.user.id],
      );
      await sql.query("COMMIT");
    } catch (e) {
      await sql.query("ROLLBACK");
      throw e;
    } finally {
      sql.release();
    }
    current = count;
    const head = (
      await req(`/feedbacks?processId=${processId}&limit=20`)
    ).json().items[0].id;
    for (const [kind, path] of [
      ["page20", `/feedbacks?processId=${processId}&limit=20`],
      ["thread50", `/feedbacks/${head}`],
      ["summary", `/processes/${processId}/feedback-summary`],
    ]) {
      const times = [];
      let bytes = 0;
      for (let i = 0; i < 10; i++) {
        const start = performance.now();
        const r = await req(path);
        times.push(performance.now() - start);
        bytes = Buffer.byteLength(r.body);
      }
      times.sort((a, b) => a - b);
      results.samples.push({
        roots: count,
        kind,
        requests: 10,
        p50ms: +times[4].toFixed(2),
        p95ms: +times[9].toFixed(2),
        responseBytes: bytes,
      });
      console.log(results.samples.at(-1));
    }
  }
  await writeFile(
    "docs/performance/feedback-2026-10-19.json",
    JSON.stringify(results, null, 2) + "\n",
  );
} finally {
  await app.close();
  await db.close();
  if (org)
    for (const table of [
      "audit_events",
      "favorites",
      "processes",
      "catalog_permissions",
      "categories",
      "catalogs",
      "role_members",
      "memberships",
      "organizations",
    ])
      await admin.query(
        `DELETE FROM ${table} WHERE ${table === "organizations" ? "id" : "org_id"}=$1`,
        [org],
      );
  await admin.query("DELETE FROM accounts WHERE id=$1", [u.user.id]);
  await admin.end();
}

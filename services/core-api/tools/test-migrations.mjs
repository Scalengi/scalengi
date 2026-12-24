import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import pg from "pg";
const url = process.env.TEST_ADMIN_DATABASE_URL;
const withTelemetry =
  process.env.SCALENGI_BASE_EDITION !== "1" &&
  process.env.SCALENGI_CORE_EDITION !== "1";
assert.equal(new URL(url).hostname, "127.0.0.1");
assert.equal(
  new URL(url).port,
  "5458",
  "Only the disposable integration database is allowed",
);
const binary =
  process.env.SCALENGI_CORE_API_BINARY ??
  fileURLToPath(
    new URL(
      "../../extensions/telemetry/target/debug/scalengi-full-api",
      import.meta.url,
    ),
  );
const run = (target, ...args) =>
  execFileSync(binary, ["migrate", ...args], {
    env: { ...process.env, MIGRATION_DATABASE_URL: target },
    stdio: "pipe",
    timeout: 60000,
  });
const rejected = (target, pattern) => {
  let error;
  try {
    run(target);
  } catch (caught) {
    error = caught;
  }
  assert.ok(error, "Corrupt or unverified history must refuse migration");
  assert.match(error.stderr.toString(), pattern);
};
const main = new pg.Client({ connectionString: url });
await main.connect();
try {
  // Adopts an existing disposable database, including history moved to extensions.
  run(url, "--adopt-existing");
  if (withTelemetry)
    assert.equal(
      (
        await main.query(
          "SELECT count(*)::int AS n FROM extension_migrations WHERE extension='telemetry'",
        )
      ).rows[0].n,
      7,
    );
  assert.equal(
    (
      await main.query(
        "SELECT count(*)::int AS n FROM schema_migrations WHERE version IN ('012','013','014','017','018')",
      )
    ).rows[0].n,
    0,
  );
  const prior = (
    await main.query(
      "SELECT sha256 FROM schema_migration_checksums WHERE version='001'",
    )
  ).rows[0].sha256;
  try {
    await main.query(
      "DELETE FROM schema_migration_checksums WHERE version='001'",
    );
    rejected(url, /Missing checksum/);
    run(url, "--adopt-existing");
    await main.query(
      "UPDATE schema_migration_checksums SET sha256=$1 WHERE version='001'",
      ["0".repeat(64)],
    );
    rejected(url, /Applied migration changed/);
  } finally {
    await main.query(
      "INSERT INTO schema_migration_checksums(version,sha256) VALUES('001',$1) ON CONFLICT(version) DO UPDATE SET sha256=excluded.sha256",
      [prior],
    );
  }
  if (withTelemetry) {
    const moved = (
      await main.query(
        "SELECT sha256 FROM extension_migrations WHERE extension='telemetry' AND version='012'",
      )
    ).rows[0].sha256;
    try {
      await main.query(
        "UPDATE extension_migrations SET sha256=$1 WHERE extension='telemetry' AND version='012'",
        ["0".repeat(64)],
      );
      rejected(url, /Applied migration changed: telemetry 012/);
    } finally {
      await main.query(
        "UPDATE extension_migrations SET sha256=$1 WHERE extension='telemetry' AND version='012'",
        [moved],
      );
    }
  }
  run(url);

  // An upgrade that stops half way leaves the schema of the previous version, which
  // refuses any other one; once the cause is gone, the same command completes.
  {
    const name = "migration_stopped_" + randomUUID().replaceAll("-", "");
    const files = new URL("../../../db/", import.meta.url);
    const { migrations } = JSON.parse(
      readFileSync(new URL("manifest.json", files), "utf8"),
    );
    const previous = migrations.filter((item) => item.version < "012");
    await main.query("CREATE DATABASE " + name);
    const stopped = new URL(url);
    stopped.pathname = "/" + name;
    const target = new pg.Client({ connectionString: stopped.toString() });
    await target.connect();
    try {
      await target.query(
        "CREATE TABLE schema_migration_checksums (version text PRIMARY KEY, sha256 text NOT NULL)",
      );
      for (const item of previous) {
        await target.query(
          readFileSync(new URL("migrations/" + item.file, files), "utf8"),
        );
        await target.query(
          "INSERT INTO schema_migration_checksums VALUES($1,$2)",
          [item.version, item.sha256],
        );
      }
      await target.query("CREATE TABLE audit_seals(occupied integer)");
      rejected(stopped.toString(), /Migration 024 stopped[^]*No migration/);
      const applied = async () =>
        (
          await target.query(
            "SELECT version FROM schema_migrations ORDER BY version",
          )
        ).rows.map((row) => row.version);
      assert.deepEqual(
        await applied(),
        previous.map((item) => item.version),
      );
      assert.equal(
        (
          await target.query(
            "SELECT to_regclass('catalog_inventory_scopes') AS name",
          )
        ).rows[0].name,
        null,
      );
      await target.query("DROP TABLE audit_seals");
      run(stopped.toString(), "--core-only");
      assert.deepEqual(
        await applied(),
        migrations.map((item) => item.version),
      );
    } finally {
      await target.end();
      await main.query("DROP DATABASE " + name);
    }
  }

  // A new installation contains no extension table until the extension is added.
  const name = "migration_fresh_" + randomUUID().replaceAll("-", "");
  await main.query("CREATE DATABASE " + name);
  const fresh = new URL(url);
  fresh.pathname = "/" + name;
  const target = new pg.Client({ connectionString: fresh.toString() });
  await target.connect();
  const count = async (sql) => (await target.query(sql)).rows[0].n;
  const tables =
    "SELECT count(*)::int AS n FROM pg_class WHERE relkind='r' AND relname LIKE ANY(ARRAY['telemetry_%','variable_%'])";
  try {
    run(fresh.toString(), "--core-only");
    assert.equal(
      await count(tables),
      0,
      "Core installation contains Telemetry tables",
    );
    run(fresh.toString());
    if (!withTelemetry) {
      assert.equal(
        await count(tables),
        0,
        "Core migration created commercial extension tables",
      );
      assert.equal(
        await count(
          "SELECT count(*)::int AS n FROM schema_migrations WHERE version='001'",
        ),
        1,
      );
      run(fresh.toString());
    } else {
      assert.ok(
        (await count(tables)) > 0,
        "Extension migrations were not applied",
      );
      assert.equal(
        await count(
          "SELECT count(*)::int AS n FROM extension_migrations WHERE extension='telemetry'",
        ),
        7,
      );
      assert.equal(
        await count(
          "SELECT count(*)::int AS n FROM schema_migrations WHERE version='012'",
        ),
        0,
      );
      assert.equal(
        await count(
          "SELECT count(*)::int AS n FROM pg_class WHERE relkind='r' AND relname LIKE 'variable_%' AND NOT relrowsecurity",
        ),
        0,
        "Extension table without RLS",
      );
      run(fresh.toString());

      // Older history is adopted without replaying any DDL (a replay would fail on existing tables).
      // Only the migrations that once belonged to the Core have such a history.
      await target.query(`BEGIN;
        INSERT INTO schema_migrations(version) SELECT version FROM extension_migrations WHERE version<'020';
        INSERT INTO schema_migration_checksums(version,sha256) SELECT version,sha256 FROM extension_migrations WHERE version<'020';
        DELETE FROM extension_migrations WHERE version<'020';
        COMMIT;`);
      run(fresh.toString());
      assert.equal(
        await count(
          "SELECT count(*)::int AS n FROM extension_migrations WHERE extension='telemetry'",
        ),
        7,
      );
      assert.equal(
        await count(
          "SELECT count(*)::int AS n FROM schema_migrations WHERE version='012'",
        ),
        0,
      );
    }
  } finally {
    await target.end();
    await main.query("DROP DATABASE " + name);
  }
  console.log(
    `Migration history: adoption, mismatch rejection, stopped upgrade, fresh installation and idempotence passed (${withTelemetry ? "with extensions" : "Core"})`,
  );
} finally {
  await main.end();
}

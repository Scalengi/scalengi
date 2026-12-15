#!/usr/bin/env node
// Builds THIRD-PARTY-NOTICES.md from the exact locked dependencies that ship in the
// Scalengi images: Rust crates of the Core and identity binaries (normal dependencies,
// Linux targets) and npm packages bundled into the web application.
//
//   node scripts/third-party-notices.mjs          regenerate the file (needs cargo and pnpm)
//   node scripts/third-party-notices.mjs --licenses  only check every license, write nothing
//   node scripts/third-party-notices.mjs --check  offline: the file matches the lockfiles
//
// CI checks the licenses on every change; the file itself is regenerated with each release.
// Generation and --licenses fail when a dependency has no license or a license outside ALLOWED.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const output = join(root, "THIRD-PARTY-NOTICES.md");
const locks = [
  "pnpm-lock.yaml",
  "services/core-api/Cargo.lock",
  "services/identity-api/Cargo.lock",
];
const crates = ["services/core-api", "services/identity-api"];
const platforms = ["x86_64-unknown-linux-gnu", "aarch64-unknown-linux-gnu"];
const webPackage = "@scalengi/web";

// Permissive licenses, plus MPL-2.0 (file-level copyleft, met by shipping unmodified files).
const ALLOWED = new Set([
  "0BSD",
  "Apache-2.0",
  "Apache-2.0 WITH LLVM-exception",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "BSL-1.0",
  "CC0-1.0",
  "CDLA-Permissive-2.0",
  "ISC",
  "MIT",
  "MIT-0",
  "MPL-2.0",
  "Unicode-3.0",
  "Unicode-DFS-2016",
  "Unlicense",
  "Zlib",
]);

function lockDigest() {
  const hash = createHash("sha256");
  for (const lock of locks)
    hash.update(`${lock}\n`).update(readFileSync(join(root, lock)));
  return hash.digest("hex");
}

if (process.argv.includes("--check")) {
  const recorded =
    existsSync(output) &&
    /lockfiles-sha256: ([0-9a-f]{64})/.exec(readFileSync(output, "utf8"));
  if (!recorded || recorded[1] !== lockDigest()) {
    console.error(
      "THIRD-PARTY-NOTICES.md is out of date: run node scripts/third-party-notices.mjs",
    );
    process.exit(1);
  }
  console.log("THIRD-PARTY-NOTICES.md matches the lockfiles.");
  process.exit(0);
}

// Minimal SPDX expression check: AND binds tighter than OR; "A/B" is the legacy OR.
function allowed(expression) {
  const tokens =
    expression.replaceAll("/", " OR ").match(/\(|\)|[^\s()]+/g) ?? [];
  let index = 0;
  const primary = () => {
    if (tokens[index] === "(") {
      index += 1;
      const value = or();
      index += 1;
      return value;
    }
    let id = tokens[index++];
    if (tokens[index] === "WITH") {
      id = `${id} WITH ${tokens[index + 1]}`;
      index += 2;
    }
    return ALLOWED.has(id);
  };
  const and = () => {
    let value = primary();
    while (tokens[index] === "AND") {
      index += 1;
      value = primary() && value;
    }
    return value;
  };
  const or = () => {
    let value = and();
    while (tokens[index] === "OR") {
      index += 1;
      value = and() || value;
    }
    return value;
  };
  return tokens.length > 0 && or() && index === tokens.length;
}

function licenseFiles(directory) {
  const files = [];
  for (const name of readdirSync(directory)
    .filter((entry) => /^(licen[cs]e|copying|notice|copyright)/i.test(entry))
    .sort()) {
    const path = join(directory, name);
    // Some packages keep their texts in a LICENSES/ folder.
    const entries = statSync(path).isDirectory()
      ? readdirSync(path)
          .sort()
          .map((child) => [`${name}/${child}`, join(path, child)])
      : [[name, path]];
    for (const [label, file] of entries) {
      if (!statSync(file).isFile()) continue;
      const text = readFileSync(file, "utf8").trim();
      if (text.length > 0) files.push({ name: label, text });
    }
  }
  return files;
}

const components = new Map();
function add(ecosystem, name, version, license, homepage, directory) {
  const key = `${ecosystem} ${name} ${version}`;
  if (components.has(key)) return;
  components.set(key, {
    ecosystem,
    name,
    version,
    license,
    homepage,
    files: licenseFiles(directory),
  });
}

for (const crate of crates) {
  for (const platform of platforms) {
    const metadata = JSON.parse(
      execFileSync(
        "cargo",
        [
          "metadata",
          "--locked",
          "--format-version",
          "1",
          "--filter-platform",
          platform,
          "--manifest-path",
          join(root, crate, "Cargo.toml"),
        ],
        { maxBuffer: 1 << 28, encoding: "utf8" },
      ),
    );
    const packages = new Map(metadata.packages.map((item) => [item.id, item]));
    const nodes = new Map(
      metadata.resolve.nodes.map((node) => [node.id, node]),
    );
    const seen = new Set();
    const pending = [metadata.resolve.root];
    while (pending.length > 0) {
      const id = pending.pop();
      if (seen.has(id)) continue;
      seen.add(id);
      // Only normal dependencies end up in the binary; build and dev dependencies do not.
      for (const dependency of nodes.get(id).deps) {
        if (dependency.dep_kinds.some((kind) => kind.kind === null))
          pending.push(dependency.pkg);
      }
    }
    for (const id of seen) {
      const item = packages.get(id);
      if (!item.source) continue; // first-party crate
      add(
        "Rust",
        item.name,
        item.version,
        item.license ?? "",
        item.repository ?? item.homepage ?? "",
        dirname(item.manifest_path),
      );
    }
  }
}

let modelingNotices = "";
const npm = JSON.parse(
  execFileSync(
    "pnpm",
    ["--filter", `${webPackage}...`, "licenses", "list", "--prod", "--json"],
    { cwd: root, encoding: "utf8", maxBuffer: 1 << 26 },
  ),
);
for (const entries of Object.values(npm)) {
  for (const item of entries) {
    if (item.name.startsWith("@types/")) continue; // type declarations, not shipped
    if (item.name === "@scalengi/modeling") {
      const notices = join(item.paths[0], "THIRD_PARTY_NOTICES.txt");
      if (existsSync(notices))
        modelingNotices = readFileSync(notices, "utf8").trim();
      continue; // first-party, same license as Scalengi
    }
    if (item.name.startsWith("@scalengi/")) continue;
    item.versions.forEach((version, index) =>
      add(
        "npm",
        item.name,
        version,
        item.license ?? "",
        item.homepage ?? "",
        item.paths[index] ?? item.paths[0],
      ),
    );
  }
}

const refused = [...components.values()].filter(
  (item) => !allowed(item.license),
);
if (refused.length > 0) {
  for (const item of refused)
    console.error(
      `${item.ecosystem} ${item.name} ${item.version}: license "${item.license || "none"}" is not allowed`,
    );
  process.exit(1);
}

if (process.argv.includes("--licenses")) {
  console.log(`${components.size} shipped components, every license allowed.`);
  process.exit(0);
}

const sorted = [...components.values()].sort(
  (a, b) =>
    a.ecosystem.localeCompare(b.ecosystem) ||
    a.name.localeCompare(b.name) ||
    a.version.localeCompare(b.version, undefined, { numeric: true }),
);
// Identical license texts (Apache-2.0, for instance) are printed once.
const texts = new Map();
for (const item of sorted) {
  for (const file of item.files) {
    if (!texts.has(file.text)) texts.set(file.text, []);
    texts.get(file.text).push(`${item.name} ${item.version} (${file.name})`);
  }
}
const counts = new Map();
for (const item of sorted)
  counts.set(item.license, (counts.get(item.license) ?? 0) + 1);
const fence = (text) =>
  "`".repeat(
    Math.max(
      3,
      ...[...text.matchAll(/`+/g)].map((match) => match[0].length + 1),
    ),
  );

const lines = [
  "# Third-party notices",
  "",
  "Scalengi includes the open source components listed below. Each keeps its own license;",
  "the Scalengi license (LICENSE) does not apply to them. This file is generated by",
  "`node scripts/third-party-notices.mjs` from the lockfiles and covers what ships in the",
  "Core and identity images: Rust crates linked into the binaries and npm packages bundled",
  "into the web application. Development tools are not distributed and are not listed.",
  "",
  `<!-- lockfiles-sha256: ${lockDigest()} -->`,
  "",
  "## Summary",
  "",
  `${sorted.length} components (${sorted.filter((item) => item.ecosystem === "Rust").length} Rust crates, ${sorted.filter((item) => item.ecosystem === "npm").length} npm packages).`,
  "",
  "| License | Components |",
  "| --- | --- |",
  ...[...counts]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([license, count]) => `| ${license} | ${count} |`),
  "",
  "## Components",
  "",
  "| Component | Version | Ecosystem | License | Source |",
  "| --- | --- | --- | --- | --- |",
  ...sorted.map(
    (item) =>
      `| ${item.name} | ${item.version} | ${item.ecosystem} | ${item.license} | ${item.homepage} |`,
  ),
  "",
  "## License texts",
  "",
  "Texts shipped by the components themselves. Identical texts are shown once, with the",
  "components that carry them. A component without a license file is covered by the",
  "standard text of the SPDX license named in the table above.",
  "",
];
for (const [text, owners] of texts) {
  lines.push(
    `### ${owners.length === 1 ? owners[0] : `${owners.length} components`}`,
    "",
  );
  if (owners.length > 1) lines.push(owners.join(", "), "");
  lines.push(fence(text), text, fence(text), "");
}
if (modelingNotices) {
  lines.push(
    "## Scalengi Modeling",
    "",
    "Notices shipped with the bundled `@scalengi/modeling` package:",
    "",
    fence(modelingNotices),
    modelingNotices,
    fence(modelingNotices),
    "",
  );
}
writeFileSync(output, `${lines.join("\n").trimEnd()}\n`);
console.log(
  `${relative(root, output)}: ${sorted.length} components, ${texts.size} license texts.`,
);

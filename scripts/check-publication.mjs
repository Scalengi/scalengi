#!/usr/bin/env node
// Publication policy: what may appear in this public repository.
//
// The same check runs in the Git hooks (.githooks) and in CI, so a change that
// passes locally passes on GitHub. Rules and their exceptions live in
// .github/publication-policy.json; every exception carries a written reason.
// Secrets are not checked here: Gitleaks and GitHub push protection do that.
//
//   node scripts/check-publication.mjs                  tracked files of the working tree
//   node scripts/check-publication.mjs --staged         the index (pre-commit)
//   node scripts/check-publication.mjs --rev <commit>   files of one commit (pre-push)
//   node scripts/check-publication.mjs --messages <a..b>  commit messages in a range
//   node scripts/check-publication.mjs --message-file <file>  one message (commit-msg)
//
// Standard library only.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const root = execFileSync("git", ["rev-parse", "--show-toplevel"], {
  encoding: "utf8",
}).trim();
const policy = JSON.parse(
  readFileSync(resolve(root, ".github/publication-policy.json"), "utf8"),
);

function git(args, options = {}) {
  return execFileSync("git", ["-C", root, ...args], {
    maxBuffer: 1 << 30,
    ...options,
  });
}

function globToRegExp(glob) {
  let source = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === "*" && glob[i + 1] === "*") {
      // "**/" matches zero or more directories, a trailing "**" matches everything.
      if (glob[i + 2] === "/") {
        source += "(?:.*/)?";
        i += 2;
      } else {
        source += ".*";
        i += 1;
      }
    } else if (c === "*") source += "[^/]*";
    else if (c === "?") source += "[^/]";
    else source += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${source}$`);
}
const matches = (globs, path) => globs.some((g) => globToRegExp(g).test(path));

const rules = policy.rules.map((rule) => ({
  ...rule,
  regex: new RegExp(rule.pattern, rule.flags ?? "g"),
  scope: rule.scope ?? ["content", "messages"],
}));
const allow = policy.allow ?? [];
for (const entry of allow)
  if (!entry.reason?.trim())
    throw new Error(`Exception without a reason: ${JSON.stringify(entry)}`);
const allowed = (rule, path, text = "") =>
  allow.some(
    (a) =>
      a.rule === rule &&
      (!a.path || globToRegExp(a.path).test(path)) &&
      (!a.match || text.includes(a.match)),
  );

const findings = [];
const report = (rule, where, detail) =>
  findings.push(`${where}: [${rule}] ${detail}`);

function checkText(text, where, scope, path = "") {
  const lines = text.split("\n");
  for (const rule of rules) {
    if (!rule.scope.includes(scope)) continue;
    if (rule.paths && !matches(rule.paths, path)) continue;
    if (rule.ignorePaths && matches(rule.ignorePaths, path)) continue;
    lines.forEach((line, index) => {
      for (const m of line.matchAll(rule.regex)) {
        if (allowed(rule.id, path, m[0]) || allowed(rule.id, path, line))
          continue;
        report(
          rule.id,
          `${where}:${index + 1}`,
          `${rule.message} (« ${m[0].slice(0, 60)} »)`,
        );
      }
    });
  }
}

function checkFile(path, readBytes) {
  if (
    matches(policy.forbiddenPaths, path) &&
    !matches(policy.allowedPaths ?? [], path)
  ) {
    if (!allowed("forbidden-path", path))
      report(
        "forbidden-path",
        path,
        "this path never belongs in the public repository",
      );
    return;
  }
  const bytes = readBytes();
  if (bytes.length > policy.maxFileBytes && !allowed("file-size", path))
    report(
      "file-size",
      path,
      `${Math.round(bytes.length / 1024)} KiB, limit ${policy.maxFileBytes / 1024} KiB`,
    );
  if (bytes.subarray(0, 8000).includes(0)) return; // binary
  if (path === ".github/publication-policy.json") return; // it quotes every pattern
  checkText(bytes.toString("utf8"), path, "content", path);
}

const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(name);
  return i === -1 ? undefined : (args[i + 1] ?? "");
};

if (args.includes("--staged")) {
  const names = git(
    ["diff", "--cached", "--name-only", "--diff-filter=ACMR", "-z"],
    { encoding: "utf8" },
  )
    .split("\0")
    .filter(Boolean);
  for (const path of names) checkFile(path, () => git(["show", `:${path}`]));
} else if (flag("--rev") !== undefined) {
  const rev = flag("--rev");
  const names = git(["ls-tree", "-r", "-z", "--name-only", rev], {
    encoding: "utf8",
  })
    .split("\0")
    .filter(Boolean);
  for (const path of names)
    checkFile(path, () => git(["show", `${rev}:${path}`]));
} else if (flag("--messages") !== undefined) {
  const out = git(["log", "--format=%H%x00%B%x1e", flag("--messages")], {
    encoding: "utf8",
  });
  for (const record of out.split("\x1e")) {
    const [sha, body] = record.replace(/^\n/, "").split("\0");
    if (sha) checkText(body ?? "", `commit ${sha.slice(0, 10)}`, "messages");
  }
} else if (flag("--message-file") !== undefined) {
  const text = readFileSync(flag("--message-file"), "utf8").replace(
    /^#.*$/gm,
    "",
  );
  checkText(text, "commit message", "messages");
} else {
  const names = git(["ls-files", "-z"], { encoding: "utf8" })
    .split("\0")
    .filter(Boolean);
  for (const path of names) {
    let bytes;
    try {
      bytes = readFileSync(resolve(root, path));
    } catch {
      continue; // deleted in the working tree, not yet staged
    }
    checkFile(path, () => bytes);
  }
}

if (findings.length) {
  console.error(findings.join("\n"));
  console.error(
    `\nPublication policy: ${findings.length} finding(s). Fix them, or add an exception with a reason to .github/publication-policy.json.`,
  );
  process.exit(1);
}
console.log("Publication policy: clean.");

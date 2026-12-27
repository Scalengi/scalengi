// Which lines of the web application the browser recipes run. Preloaded into a recipe by
// scripts/test-workspace.py when SCALENGI_COVERAGE is set; the recipe itself is unchanged.
// The application must be built with that variable too, for its source maps.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { chromium } from "@playwright/test";

const ROOT = resolve(import.meta.dirname, "..");
const BUILDS = ["apps/web/dist", "apps/web/dist-core"];
const DIGITS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** Source map mappings, as [generated offset, source index, source line]. */
export function segments(map, code) {
  const starts = [0];
  for (let at = code.indexOf("\n"); at !== -1; at = code.indexOf("\n", at + 1))
    starts.push(at + 1);
  const found = [];
  let source = 0;
  let line = 0;
  map.mappings.split(";").forEach((row, generated) => {
    let column = 0;
    for (const segment of row ? row.split(",") : []) {
      const fields = [];
      let value = 0;
      let shift = 0;
      for (const character of segment) {
        const digit = DIGITS.indexOf(character);
        value |= (digit & 31) << shift;
        shift += 5;
        if (digit & 32) continue;
        fields.push(value & 1 ? -(value >> 1) : value >> 1);
        value = shift = 0;
      }
      column += fields[0];
      if (fields.length < 4) continue;
      source += fields[1];
      line += fields[2];
      found.push([starts[generated] + column, source, line + 1]);
    }
  });
  return found;
}

/** Whether each offset (ascending) ran: the innermost V8 range around it decides. */
export function ran(functions, offsets) {
  const ranges = functions
    .flatMap((item) => item.ranges)
    .sort((a, b) => a.startOffset - b.startOffset || b.endOffset - a.endOffset);
  const open = [];
  let next = 0;
  return offsets.map((offset) => {
    for (; next < ranges.length && ranges[next].startOffset <= offset; next++) {
      while (open.length && open.at(-1).endOffset <= ranges[next].startOffset)
        open.pop();
      open.push(ranges[next]);
    }
    while (open.length && open.at(-1).endOffset <= offset) open.pop();
    return Boolean(open.at(-1)?.count);
  });
}

const chunks = new Map();
/** The source map of a served script, whichever build it comes from. */
function chunk(url, code) {
  const name = basename(new URL(url).pathname);
  if (!chunks.has(name)) {
    let known = null;
    for (const build of BUILDS) {
      const file = join(ROOT, build, "assets", name + ".map");
      try {
        const map = JSON.parse(readFileSync(file, "utf8"));
        const sources = map.sources.map((source) =>
          relative(ROOT, resolve(dirname(file), source)),
        );
        const own = segments(map, code)
          .filter(([, source]) => sources[source]?.startsWith("apps/web/src/"))
          .sort((a, b) => a[0] - b[0]);
        known = { sources, own };
        break;
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
    }
    chunks.set(name, known);
  }
  return chunks.get(name);
}

const lines = new Map();
function record(entries) {
  for (const { url, source, functions } of entries) {
    const known = source && /\/assets\/[^/]+\.js$/.test(url) && chunk(url, source);
    if (!known) continue;
    const covered = ran(
      functions,
      known.own.map(([offset]) => offset),
    );
    known.own.forEach(([, file, line], index) => {
      if (!covered[index]) return;
      const name = known.sources[file];
      if (!lines.has(name)) lines.set(name, new Set());
      lines.get(name).add(line);
    });
  }
}

function write() {
  if (!lines.size) return;
  const directory = join(ROOT, "reports/coverage/browser");
  mkdirSync(directory, { recursive: true });
  const report = [...lines].map(
    ([file, found]) =>
      `SF:${file}\n${[...found].map((line) => `DA:${line},1\n`).join("")}end_of_record\n`,
  );
  const recipe = basename(process.argv[1] ?? "recipe", ".mjs");
  writeFileSync(join(directory, `${recipe}-${process.pid}.lcov`), report.join(""));
}

const tracked = new Set();
async function start(page) {
  if (tracked.has(page) || page.isClosed()) return;
  tracked.add(page);
  // A page that closes by itself takes its coverage with it: fewer lines, never a failure.
  await page.coverage.startJSCoverage({ resetOnNavigation: false }).catch(() => {});
}
async function stop(pages) {
  await Promise.all(
    pages
      .filter((page) => tracked.delete(page) && !page.isClosed())
      .map(async (page) =>
        record(await page.coverage.stopJSCoverage().catch(() => [])),
      ),
  );
}
/** Runs `before` ahead of a method, and `after` on its result. */
function around(target, name, { before, after }) {
  const original = target[name].bind(target);
  target[name] = async (...values) => {
    await before?.();
    const result = await original(...values);
    await after?.(result);
    return result;
  };
}
const watched = new Set();
function watchPage(page) {
  if (watched.has(page)) return;
  watched.add(page);
  around(page, "close", { before: () => stop([page]) });
  // The browser forgets the scripts of the page it leaves: collect them first.
  for (const name of ["goto", "reload", "goBack", "goForward"])
    around(page, name, {
      before: async () => {
        await stop([page]);
        await start(page);
      },
    });
  return start(page);
}
function watchContext(context) {
  context.on("page", (page) => void watchPage(page));
  around(context, "newPage", { after: watchPage });
  around(context, "close", { before: () => stop(context.pages()) });
}
around(chromium, "launch", {
  after(browser) {
    around(browser, "newContext", { after: watchContext });
    around(browser, "newPage", { after: watchPage });
    around(browser, "close", {
      before: async () => {
        await stop(browser.contexts().flatMap((context) => context.pages()));
        write();
      },
    });
  },
});

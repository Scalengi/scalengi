import assert from "node:assert/strict";
import { test } from "node:test";
import { ran, segments } from "../../scripts/browser-coverage.mjs";

test("a source map gives the source line of each offset of the served script", () => {
  // Two generated lines: "ab" maps to lines 1 and 2 of source 0, "c" to line 1 of source 1.
  const map = { mappings: "AAAA,CACA;ACDA" };
  assert.deepEqual(segments(map, "ab\nc"), [
    [0, 0, 1],
    [1, 0, 2],
    [3, 1, 1],
  ]);
});

test("the innermost range decides whether an offset ran", () => {
  const functions = [
    { ranges: [{ startOffset: 0, endOffset: 100, count: 1 }] },
    {
      ranges: [
        { startOffset: 10, endOffset: 50, count: 2 },
        { startOffset: 20, endOffset: 30, count: 0 },
      ],
    },
    { ranges: [{ startOffset: 60, endOffset: 70, count: 0 }] },
  ];
  assert.deepEqual(
    ran(functions, [0, 10, 20, 29, 30, 60, 70, 99, 100]),
    [true, true, false, false, true, false, true, true, false],
  );
});

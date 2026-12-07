import { describe, expect, it } from "vitest";
import { spreadsheetCell } from "../src/shared/csv.js";

describe("spreadsheet exports", () => {
  it.each([
    '=HYPERLINK("https://example.invalid/collect";"Open")',
    "+1+1",
    "-1+1",
    "@SUM(1)",
    "\t=1+1",
    "\r=1+1",
    "\n=1+1",
    "  =1+1",
    "＝1+1",
    "＋1",
    "－1",
    "＠SUM(1)",
  ])("keeps an untrusted cell as text: %s", (payload) => {
    expect(spreadsheetCell(payload)).toBe(
      `"'${payload.replaceAll('"', '""')}"`,
    );
  });
  it("contains delimiters, quotes and carriage returns within one cell", () => {
    expect(spreadsheetCell('A;"B"\r\nC')).toBe('"A;""B""\r\nC"');
  });
  it("preserves actual numbers and ordinary text", () => {
    expect(spreadsheetCell(-42.5)).toBe("-42.5");
    expect(spreadsheetCell("Atelier")).toBe('"Atelier"');
    expect(spreadsheetCell(true)).toBe("true");
  });
});

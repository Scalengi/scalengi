/** CSV for opening in a spreadsheet, not a lossless interchange format. */
export function spreadsheetCell(value: string | number | boolean): string {
  if (typeof value !== "string") return String(value);
  // Quoting alone does not stop a spreadsheet from evaluating untrusted formulas.
  // Keep a text marker inside the quoted cell, including for leading controls and
  // full-width formula starters. Native numeric values retain their numeric type.
  const text = /^[\s]*[=+\-@＝＋－＠]|^[\t\r\n]/u.test(value)
    ? `'${value}`
    : value;
  return `"${text.replaceAll('"', '""')}"`;
}

/** The lines as one file that spreadsheets open with its accents and columns. */
export const csvFile = (
  lines: readonly (readonly (string | number | boolean)[])[],
): string =>
  "\uFEFF" +
  lines.map((line) => line.map(spreadsheetCell).join(";")).join("\r\n");

/** Saves a CSV text as `<name>-<today>.csv`. */
export function downloadCsv(name: string, text: string): void {
  const link = document.createElement("a");
  const url = URL.createObjectURL(
    new Blob([text], { type: "text/csv;charset=utf-8" }),
  );
  link.href = url;
  link.download = `${name}-${new Date().toISOString().slice(0, 10)}.csv`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
